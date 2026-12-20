/**
 * AI 解析契约、提示词构建、视觉能力校验与逐指标规则复核合并（审计修复 #8、#16）
 * 纯函数模块（网络请求由外部注入或 UI 层发起，本模块零 fetch 依赖）。
 */

import { METRIC_KEYS, DEFAULT_METRICS, createSeedStores } from './constants.js';
import { normalizeText } from './normalize.js';
import { findLabelHits } from './labels.js';
import { scrubNoiseWithMask } from './scrub.js';
import { parseChineseInteger, parseFuzzyChinese } from './numbers.js';
import { parseMessageValues } from './values.js';
import {
  buildStoreIndex,
  findStoreProtectedSpans,
  matchStoreForMessage,
} from './match.js';
import { parseChat, mergeIntoStoreRow, recomputeParseStats } from './parser.js';

/**
 * 构建 AI 系统提示词（包含 spec §4.10 全部硬约束，且删除多余自相矛盾的 date 字段输出，修复 #16）
 */
export function buildSystemPrompt(metricsConfig = DEFAULT_METRICS) {
  const metricDesc = (metricsConfig || DEFAULT_METRICS)
    .map((m) => `- ${m.key}（${m.name}）：识别词 [${[m.name, ...(m.aliases || [])].join('、')}]`)
    .join('\n');

  return `你是门店日常巡店数据提取助手。请从群聊记录中逐条提取门店汇报的四项指标数值。
指标定义：
${metricDesc}

必须严格遵守以下硬约束（任何一条违反即视为错误）：
1. 逐项对应：每个数字只归属它紧挨着的那个指标标签；严禁把四项相加，严禁只输出一个总数。
2. 缺数字记0：标签后没有数字时该项记 0，严禁挪用后面其他指标的数字。
3. 发送者隔离：不同发送者的消息严禁合并；日期时间（如 2026、11、20、22:03、0:08）以及完成率百分比（85%）、用时时长（30分钟）绝不能当成指标值。
4. 1min保护："1min / 1分钟 / 一分钟 / 1min视频" 中的 1 是指标名称的一部分，绝不是数值。
5. 禁止输出日期：无论消息里出现"今日/昨日/今天"，都不要输出 date 字段，日期完全由系统界面控制。
6. 补报全有效：跨零点、凌晨、早上的补报以及无时间戳的消息全部有效，不得因时间早于 22:00 而丢弃。
7. 原文逐字保留：每条结果的 raw 字段必须逐字保留该条原始消息文本，供规则引擎二次复核。
8. 同店不累加：若同一发送者在同一消息内重复提到指标或同店多条，严禁把数值相加。
9. 纯 JSON 输出：只输出严格合法的 JSON，不要任何解释，不要 Markdown 代码块。

输出 JSON 结构（严禁输出 date 字段）：
{"rows":[{"nickname":"群昵称或空","store":"门店名或空","trial_flight":0,"revisit":0,"mystery_drill":0,"video_1min":0,"raw":"该条原始消息逐字原文"}]}`;
}

/**
 * 构建用户提示词
 */
export function buildUserPrompt(text, metricsConfig = DEFAULT_METRICS, stores = []) {
  const storeList = (stores || [])
    .filter((s) => s.active !== false)
    .map((s) => `${s.name}（简称：${s.short_name}；别名：${(s.aliases || []).map((a) => a.text || a).join('、')}）`)
    .join('\n');
  return `已知门店名单：\n${storeList}\n\n待解析群聊原文：\n${text}`;
}

/**
 * 检查当前 AI 配置是否支持聊天截图识别（spec §9 用例 20）
 */
export function checkVisionSupport(llmConfig) {
  if (!llmConfig || !llmConfig.base_url || !llmConfig.model) {
    return {
      ok: false,
      reason: 'not_configured',
      message: '当前尚未配置视觉大模型接口，无法直接解析聊天截图。请改用文字粘贴聊天记录，或前往「设置 → 解析与 AI」配置支持图片的模型。',
    };
  }
  if (!llmConfig.vision) {
    return {
      ok: false,
      reason: 'no_vision',
      message: `当前模型「${llmConfig.model}」未开启图片视觉能力，不支持直接识别截图。请改用文字复制粘贴聊天记录，或在设置中切换为支持视觉的模型。`,
    };
  }
  return { ok: true, reason: 'ok', message: '' };
}

function clampNonNegInt(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0) return null;
  return Math.floor(n);
}

/**
 * 清洗并归一化 AI 输出 JSON（自动剥离代码块，忽略多余 date 字段，校验非负整数）
 */
export function normalizeAiResult(rawOutput) {
  let obj = rawOutput;
  if (typeof rawOutput === 'string') {
    const cleaned = rawOutput
      .trim()
      .replace(/^```(?:json)?\s*/i, '')
      .replace(/\s*```$/i, '')
      .trim();
    if (!cleaned) return [];
    obj = JSON.parse(cleaned);
  }
  if (!obj || typeof obj !== 'object') return [];
  const list = Array.isArray(obj) ? obj : Array.isArray(obj.rows) ? obj.rows : [];

  const out = [];
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const raw = String(item.raw || '').trim();
    const nickname = String(item.nickname || '').trim();
    const store = String(item.store || '').trim();
    const values = {};
    let hasAnyPositiveOrRaw = Boolean(raw);
    for (const k of METRIC_KEYS) {
      const val = clampNonNegInt(item[k]);
      values[k] = val;
      if (val !== null && val > 0) hasAnyPositiveOrRaw = true;
    }
    if (!hasAnyPositiveOrRaw) continue;
    out.push({
      nickname,
      store,
      values,
      raw,
    });
  }
  return out;
}

/**
 * 逐指标合并 AI 结果与确定性规则引擎复核（审计修复 #8 & #16）
 * 规则：
 *   1. 对每条 AI 行的 raw 原文运行规则引擎：
 *      - 某指标在 raw 中被规则引擎定位到指标标签 -> 强制使用规则值（src = 'rule'）；若 AI 给的值与规则值不同，计入 autoCorrected
 *      - 某指标在 raw 中完全无规则标签（如口语无标签描述或截图识别文本）且 AI 提供了有效非负整数 (>0) -> 保留 AI 值（src = 'ai'）
 *      - 其余情况记 0（src = 'zero'）
 *   2. AI 返回的 store 字符串绝不直接采信，必须送入同一 matchStoreForMessage 管线校验；匹配不上或有歧义一律进入 pending！
 *   3. 规则引擎从全文切分识别出、但被 AI 遗漏的消息照常保留。
 */
export function mergeAiWithRules(rawText, aiInput, options = {}) {
  const stores = options.stores || createSeedStores();
  const metrics = options.metrics || DEFAULT_METRICS;
  const nickMap = options.nickMap || {};
  const zeroFillMetric = options.zeroFillMetric !== false;
  const dataDate = options.dataDate || '';

  const aiRows = Array.isArray(aiInput) ? aiInput : normalizeAiResult(aiInput);
  const storeIndex = buildStoreIndex(stores, nickMap);

  // 先对全文跑纯规则引擎作为基准，确保 AI 漏掉的消息绝不丢失
  const ruleBase = parseChat(rawText, { stores, metrics, nickMap, zeroFillMetric, dataDate });
  if (aiRows.length === 0) {
    return ruleBase;
  }

  const rowMap = new Map();
  const pending = [];
  let autoCorrected = 0;
  let pendingSeq = 1;

  // 记录已被 AI 行覆盖到的原文（规范化去空白比对），避免与 ruleBase 重复计入同一条待确认
  const coveredNormRaws = [];

  for (const aiRow of aiRows) {
    const rawNorm = normalizeText(aiRow.raw || '');
    if (rawNorm) {
      coveredNormRaws.push(rawNorm.replace(/\s+/g, ''));
    }

    const rawLines = rawNorm ? rawNorm.split('\n').filter(Boolean) : [];
    const ruleCheck = parseMessageValues(rawLines, metrics, {
      zeroFillMetric,
      getProtectedSpans: (line) => findStoreProtectedSpans(line, storeIndex),
    });

    // 收集原文中所有尚未被规则标签消费的真实候选数字（含无规则标签行上的阿拉伯/中文数字），防止 AI 凭空捏造或把总和塞进未提指标
    const unconsumedPool = [...ruleCheck.orphanNumbers];
    for (const line of rawLines) {
      if (findLabelHits(line, metrics).length === 0) {
        const { numberSafe } = scrubNoiseWithMask(
          line,
          [],
          findStoreProtectedSpans(line, storeIndex)
        );
        for (const m of numberSafe.matchAll(/\d+|[零一二两三四五六七八九十百]+|十几|几十|[二三四五六七八九]十几|破百|上百/g)) {
          const tok = m[0];
          if (/^\d+$/.test(tok)) {
            unconsumedPool.push(Number(tok));
          } else {
            const fz = parseFuzzyChinese(tok);
            const cn = fz ?? parseChineseInteger(tok);
            if (cn !== null) unconsumedPool.push(cn);
          }
        }
      }
    }

    const mergedValues = {};
    const mergedSrc = {};
    const mergedTrace = {};
    let anyEffective = false;

    for (const k of METRIC_KEYS) {
      const aiVal = aiRow.values?.[k];
      if (ruleCheck.mentioned[k]) {
        // 规则识别到了该指标标签 -> 严格以规则为准（即使规则判定标签后无数字=0，也纠正 AI 偷数字/求和）
        const rVal = ruleCheck.values[k];
        mergedValues[k] = rVal;
        mergedSrc[k] = ruleCheck.hasNumber[k] ? 'rule' : 'zero';
        mergedTrace[k] = ruleCheck.trace[k] || aiRow.raw || '';
        if (ruleCheck.hasNumber[k]) anyEffective = true;
        if (aiVal !== null && aiVal !== undefined && aiVal !== rVal) {
          autoCorrected += 1;
        }
      } else if (aiVal !== null && aiVal !== undefined && aiVal > 0) {
        // 规则未识别到该指标标签：仅当是截图模式（options.isImage）或原文确实存在对应未消费数字时保留 AI 补充结果；否则拦截 AI 幻觉/加总
        const poolIdx = unconsumedPool.indexOf(aiVal);
        if (options.isImage || poolIdx !== -1) {
          if (poolIdx !== -1) unconsumedPool.splice(poolIdx, 1);
          mergedValues[k] = aiVal;
          mergedSrc[k] = 'ai';
          mergedTrace[k] = aiRow.raw || 'AI 识别';
          anyEffective = true;
        } else {
          mergedValues[k] = 0;
          mergedSrc[k] = 'zero';
          mergedTrace[k] = '';
          autoCorrected += 1;
        }
      } else {
        mergedValues[k] = 0;
        mergedSrc[k] = 'zero';
        mergedTrace[k] = '';
      }
    }

    if (!anyEffective) {
      // AI 误把闲聊/时间行当成了全0数据行 -> 若规则也判无效，直接丢弃并计一次修正
      if (aiRow.values && METRIC_KEYS.some((k) => (aiRow.values[k] || 0) > 0)) {
        autoCorrected += 1;
      }
      continue;
    }

    // 门店匹配：严格走同一管线（先试原文结构/昵称，再试 AI 给出的 store 字段；名单外店名必落入 unmatched -> pending）
    let matchRes = matchStoreForMessage(
      { sender: aiRow.nickname || null, lines: rawLines },
      stores,
      nickMap,
      metrics
    );
    if (matchRes.status === 'unmatched' && aiRow.store) {
      const storeFieldMatch = matchStoreForMessage(
        { sender: aiRow.store, lines: [] },
        stores,
        nickMap,
        metrics
      );
      if (storeFieldMatch.status !== 'unmatched') {
        matchRes = {
          ...storeFieldMatch,
          nickname: matchRes.nickname || aiRow.nickname || null,
        };
      }
    }

    const hasFuzzy = ruleCheck.fuzzyMetrics.length > 0;
    if (matchRes.status === 'matched' && !hasFuzzy) {
      const store = storeIndex.storeById.get(matchRes.storeId);
      if (store) {
        mergeIntoStoreRow(
          rowMap,
          {
            nickname: matchRes.nickname || aiRow.nickname || '',
            values: mergedValues,
            src: mergedSrc,
            trace: mergedTrace,
            raw: aiRow.raw,
          },
          store
        );
        continue;
      }
    }

    let reason = 'unmatched';
    if (matchRes.status === 'ambiguous') reason = 'ambiguous';
    else if (matchRes.status === 'matched' && hasFuzzy) reason = 'fuzzy';

    pending.push({
      id: `p_ai_${pendingSeq++}`,
      reason,
      nickname: matchRes.nickname || aiRow.nickname || null,
      time: null,
      matchedStoreId: matchRes.status === 'matched' ? matchRes.storeId : null,
      candidates: (matchRes.candidates || []).map((id) => {
        const s = storeIndex.storeById.get(id);
        return s ? { id: s.id, name: s.name, short_name: s.short_name } : { id, name: id, short_name: id };
      }),
      matchedBy: matchRes.matchedBy || aiRow.store || '',
      values: mergedValues,
      src: mergedSrc,
      trace: mergedTrace,
      fuzzyMetrics: ruleCheck.fuzzyMetrics,
      aiStoreClaim: aiRow.store || '',
      raw: aiRow.raw,
    });
  }

  // 把纯规则已识别出的门店结果也合并进来（同店取最大值，确保规则识别到的绝不因 AI 漏行而丢失）
  for (const rRow of ruleBase.rows) {
    const store = storeIndex.storeById.get(rRow.store_id);
    if (store) {
      mergeIntoStoreRow(rowMap, rRow, store);
    }
  }

  // 把纯规则中未被 AI raw 覆盖到的待确认项保留下来
  for (const rPend of ruleBase.pending) {
    const compact = normalizeText(rPend.raw || '').replace(/\s+/g, '');
    const alreadyCovered = coveredNormRaws.some(
      (c) => c && compact && (c.includes(compact) || compact.includes(c))
    );
    if (!alreadyCovered) {
      pending.push({ ...rPend, id: `p_rule_${pendingSeq++}` });
    }
  }

  const storeOrder = new Map(stores.map((s, i) => [s.id, s.sort_order ?? i]));
  const rows = Array.from(rowMap.values()).sort(
    (a, b) => (storeOrder.get(a.store_id) ?? 999) - (storeOrder.get(b.store_id) ?? 999)
  );

  const result = {
    date: dataDate,
    rows,
    pending,
    discarded: ruleBase.discarded,
    stats: {
      ...ruleBase.stats,
      autoCorrected,
    },
  };
  result.stats = recomputeParseStats(result);
  return result;
}
