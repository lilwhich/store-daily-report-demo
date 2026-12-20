/**
 * 规则解析引擎主入口（parseChat / parseLocal）与待确认消歧合并
 * 纯函数模块：无 DOM、无网络、无全局副作用。
 */

import { METRIC_KEYS, DEFAULT_METRICS, createSeedStores } from './constants.js';
import { normKey } from './normalize.js';
import { splitMessages } from './split.js';
import { parseMessageValues } from './values.js';
import {
  buildStoreIndex,
  findStoreProtectedSpans,
  matchStoreForMessage,
} from './match.js';
import { buildActiveSenderNickMap } from './sender-mapping.js';

/**
 * 将单条已确定门店的汇报合并入按 store_id 聚合的字典（各项取最大值，绝不累加！）
 */
export function mergeIntoStoreRow(rowMap, item, store) {
  const existing = rowMap.get(store.id);
  if (!existing) {
    const values = {};
    const src = {};
    const trace = {};
    for (const k of METRIC_KEYS) {
      values[k] = Number(item.values[k]) || 0;
      src[k] = item.src?.[k] || 'zero';
      trace[k] = item.trace?.[k] || item.raw || '';
    }
    rowMap.set(store.id, {
      store_id: store.id,
      store_name: store.name,
      short_name: store.short_name,
      nickname: item.nickname || '',
      values,
      src,
      trace,
      raw: item.raw || '',
      raw_list: item.raw ? [item.raw] : [],
      report_count: 1,
      edited: {},
    });
    return;
  }

  existing.report_count += 1;
  if (!existing.nickname && item.nickname) {
    existing.nickname = item.nickname;
  }
  if (item.raw && !existing.raw_list.includes(item.raw)) {
    existing.raw_list.push(item.raw);
    existing.raw = existing.raw_list.join(' ｜ ');
  }

  for (const k of METRIC_KEYS) {
    const nextVal = Number(item.values[k]) || 0;
    const prevVal = Number(existing.values[k]) || 0;
    const nextSrc = item.src?.[k] || 'zero';
    const prevSrc = existing.src[k] || 'zero';

    if (nextVal > prevVal) {
      existing.values[k] = nextVal;
      existing.src[k] = nextSrc;
      existing.trace[k] = item.trace?.[k] || item.raw || existing.trace[k];
    } else if (nextVal === prevVal && prevSrc === 'zero' && nextSrc !== 'zero') {
      // 例如第一条没提试飞（补0），第二条显式报了 "试飞0"（真实上报0）-> 升级来源标记
      existing.src[k] = nextSrc;
      existing.trace[k] = item.trace?.[k] || item.raw || existing.trace[k];
    }
  }
}

/**
 * 重新计算 ParseResult 的汇总统计数据
 */
export function recomputeParseStats(result) {
  let zeroFilledMetrics = 0;
  for (const r of result.rows) {
    for (const k of METRIC_KEYS) {
      if (r.src[k] === 'zero') zeroFilledMetrics += 1;
    }
  }
  for (const p of result.pending) {
    for (const k of METRIC_KEYS) {
      if (p.src?.[k] === 'zero') zeroFilledMetrics += 1;
    }
  }
  const fuzzyCount = result.pending.filter((p) => p.fuzzyMetrics && p.fuzzyMetrics.length > 0).length;
  return {
    ...result.stats,
    matchedStores: result.rows.length,
    zeroFilledMetrics,
    pendingCount: result.pending.length,
    fuzzyCount,
    discardedCount: result.discarded.length,
  };
}

/**
 * 核心规则解析管线：
 * 预处理 -> 状态机切分 -> 标签定位 & 店名保护 -> 噪声清洗 -> 逐标签取值(防偷) -> 位置感知门店匹配 -> 同店取最大值聚合
 */
export function parseChat(rawText, options = {}) {
  const stores = options.stores || createSeedStores();
  const metrics = options.metrics || DEFAULT_METRICS;
  const nickMap = options.senderMappings
    ? buildActiveSenderNickMap(options.senderMappings, options.nickMap || {})
    : options.nickMap || {};
  const zeroFillMetric = options.zeroFillMetric !== false;
  const dataDate = options.dataDate || '';

  const storeIndex = buildStoreIndex(stores, nickMap);
  const messages = splitMessages(rawText, metrics, stores, nickMap);

  const rowMap = new Map();
  const pending = [];
  const discarded = [];
  let validMessages = 0;
  let orphanNumbers = 0;
  let pendingSeq = 1;

  for (const msg of messages) {
    const valRes = parseMessageValues(msg.lines, metrics, {
      zeroFillMetric,
      getProtectedSpans: (line) => findStoreProtectedSpans(line, storeIndex),
    });

    if (!valRes.valid) {
      if (msg.raw) {
        discarded.push({
          sender: msg.sender || null,
          time: msg.time || null,
          raw: msg.raw,
          reason: '无有效指标与数字',
        });
      }
      continue;
    }

    validMessages += 1;
    orphanNumbers += valRes.orphanNumbers.length;

    const matchRes = matchStoreForMessage(msg, stores, nickMap, metrics);
    const hasFuzzy = valRes.fuzzyMetrics.length > 0;

    if (matchRes.status === 'matched' && !hasFuzzy) {
      const store = storeIndex.storeById.get(matchRes.storeId);
      if (store) {
        mergeIntoStoreRow(
          rowMap,
          {
            nickname: matchRes.nickname,
            values: valRes.values,
            src: valRes.src,
            trace: valRes.trace,
            raw: msg.raw,
          },
          store
        );
        continue;
      }
    }

    // 未识别门店 / 多店歧义 / 映射与正文冲突 / 含模糊口语数值 -> 全部进待确认清单，绝不静默选或静默按昵称合并
    let reason = 'unmatched';
    if (matchRes.via === 'sender_body_conflict') reason = 'conflict';
    else if (matchRes.status === 'ambiguous') reason = 'ambiguous';
    else if (matchRes.status === 'matched' && hasFuzzy) reason = 'fuzzy';

    pending.push({
      id: `p_${pendingSeq++}`,
      reason,
      nickname: matchRes.nickname, // 无结构发送者时为 null（界面展示"未知"）
      time: msg.time || null,
      matchedStoreId: matchRes.status === 'matched' ? matchRes.storeId : null,
      candidates: matchRes.candidates.map((id) => {
        const s = storeIndex.storeById.get(id);
        return s ? { id: s.id, name: s.name, short_name: s.short_name } : { id, name: id, short_name: id };
      }),
      matchedBy: matchRes.matchedBy || '',
      values: { ...valRes.values },
      src: { ...valRes.src },
      trace: { ...valRes.trace },
      fuzzyMetrics: valRes.fuzzyMetrics,
      raw: msg.raw,
    });
  }

  // 按门店 sort_order 排序输出已匹配门店行
  const storeOrder = new Map(stores.map((s, i) => [s.id, s.sort_order ?? i]));
  const rows = Array.from(rowMap.values()).sort(
    (a, b) => (storeOrder.get(a.store_id) ?? 999) - (storeOrder.get(b.store_id) ?? 999)
  );

  const baseResult = {
    date: dataDate,
    rows,
    pending,
    discarded,
    stats: {
      totalMessages: messages.length,
      validMessages,
      matchedStores: rows.length,
      autoCorrected: 0,
      zeroFilledMetrics: 0,
      pendingCount: pending.length,
      fuzzyCount: 0,
      discardedCount: discarded.length,
      orphanNumbers,
    },
  };
  baseResult.stats = recomputeParseStats(baseResult);
  return baseResult;
}

/**
 * 处理一条待确认项（指定门店 / 确认模糊值 / 忽略此条），纯函数返回新 ParseResult 与可选新 nickMap 键值
 * @param {ReturnType<typeof parseChat>} parseResult
 * @param {string} pendingId
 * @param {{ action: 'resolve' | 'dismiss', storeId?: string, values?: Record<string, number>, rememberNick?: boolean }} resolution
 * @param {Array} stores
 */
export function resolvePendingItem(parseResult, pendingId, resolution, stores = []) {
  const idx = (parseResult.pending || []).findIndex((p) => p.id === pendingId);
  if (idx === -1) return { result: parseResult, rememberedNick: null };

  const target = parseResult.pending[idx];
  const nextPending = parseResult.pending.filter((_, i) => i !== idx);

  if (resolution.action === 'dismiss') {
    const next = {
      ...parseResult,
      pending: nextPending,
      discarded: [
        ...parseResult.discarded,
        { sender: target.nickname, time: target.time, raw: target.raw, reason: '人工忽略待确认项' },
      ],
    };
    next.stats = recomputeParseStats(next);
    return { result: next, rememberedNick: null };
  }

  const finalStoreId = resolution.storeId || target.matchedStoreId;
  const store = (stores || []).find((s) => s.id === finalStoreId);
  if (!store) {
    throw new Error('请选择有效的目标门店后再确认');
  }

  const finalValues = { ...target.values };
  const finalSrc = { ...target.src };
  if (resolution.values) {
    for (const k of METRIC_KEYS) {
      if (resolution.values[k] !== undefined) {
        const num = Math.max(0, Math.floor(Number(resolution.values[k]) || 0));
        if (num !== target.values[k] || (target.fuzzyMetrics || []).some((f) => f.metric === k)) {
          finalSrc[k] = 'manual';
        }
        finalValues[k] = num;
      }
    }
  } else if (target.fuzzyMetrics && target.fuzzyMetrics.length > 0) {
    for (const f of target.fuzzyMetrics) {
      finalSrc[f.metric] = 'manual';
    }
  }

  const rowMap = new Map();
  for (const r of parseResult.rows) {
    rowMap.set(r.store_id, {
      ...r,
      values: { ...r.values },
      src: { ...r.src },
      trace: { ...r.trace },
      raw_list: [...(r.raw_list || [r.raw])],
      edited: { ...(r.edited || {}) },
    });
  }

  mergeIntoStoreRow(
    rowMap,
    {
      nickname: target.nickname,
      values: finalValues,
      src: finalSrc,
      trace: target.trace,
      raw: target.raw,
    },
    store
  );

  // 若用户在核对时手动改了模糊值，确保即使原本已有更小值也记录人工确认标记
  const mergedRow = rowMap.get(store.id);
  for (const k of METRIC_KEYS) {
    if (finalSrc[k] === 'manual' && mergedRow.values[k] === finalValues[k]) {
      mergedRow.src[k] = 'manual';
      mergedRow.edited[k] = true;
    }
  }

  const storeOrder = new Map(stores.map((s, i) => [s.id, s.sort_order ?? i]));
  const nextRows = Array.from(rowMap.values()).sort(
    (a, b) => (storeOrder.get(a.store_id) ?? 999) - (storeOrder.get(b.store_id) ?? 999)
  );

  let rememberedNick = null;
  if (resolution.rememberNick && target.nickname) {
    rememberedNick = {
      key: normKey(target.nickname),
      rawNick: target.nickname,
      storeId: store.id,
    };
  }

  const next = {
    ...parseResult,
    rows: nextRows,
    pending: nextPending,
  };
  next.stats = recomputeParseStats(next);
  return { result: next, rememberedNick };
}

/**
 * 兼容 spec §10.2 签名的快捷包装
 */
export function parseLocal(text, date, metrics, stores, nickMap = {}) {
  const res = parseChat(text, { stores, metrics, nickMap, dataDate: date });
  return {
    date,
    rows: res.rows.map((r) => ({
      store_id: r.store_id,
      store: r.store_name,
      short_name: r.short_name,
      nickname: r.nickname,
      ...r.values,
      src: r.src,
      raw: r.raw,
    })),
    unknown: res.pending,
    discarded: res.discarded,
    stats: res.stats,
  };
}
