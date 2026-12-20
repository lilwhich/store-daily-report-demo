/**
 * 位置感知门店匹配与结构化昵称提取（审计修复 #5、#6、#16）
 * - 位置优先级：昵称位（sender） > 前缀位（首个标签前文本 + 消息内候选昵称行） > 正文（去标签后）
 * - 边界守卫：单字别名（如 "K"）仅允许与发送者/前缀精确相等，绝不做子串匹配；ASCII 词（如 "SKP"）遵守字母数字词边界
 * - 影子歧义守卫：非 strong 别名若是其他启用门店别名/名称的真子串（如 "中心城" ⊂ "东城中心城"），返回 ambiguous 进待确认
 * - 昵称提取：仅取切分状态机识别的结构化发送者，无结构时返回 null（界面展示"未知"），绝不从正文首 token 乱猜
 */

import { normKey, toHalfWidthAlphaNum } from './normalize.js';
import { parseAliasEntry } from './constants.js';
import { findLabelHits } from './labels.js';

const PURE_ASCII_WORD_RE = /^[a-z0-9]+$/i;

/**
 * 构建启用门店的匹配字典与影子子串索引
 */
export function buildStoreIndex(stores = [], nickMap = {}) {
  const activeStores = (stores || []).filter((s) => s && s.active !== false);
  const storeById = new Map(activeStores.map((s) => [s.id, s]));

  // 收集每家门店的全部规范化词条
  const entries = [];
  for (const s of activeStores) {
    const rawItems = [
      { text: s.name, strong: true, kind: 'name' },
      { text: s.short_name, strong: true, kind: 'short_name' },
      ...(s.aliases || []).map((a) => ({
        ...parseAliasEntry(a, s.short_name, s.name),
        kind: 'alias',
      })),
    ];
    const seenForStore = new Map();
    for (const item of rawItems) {
      const nk = normKey(item.text);
      if (!nk) continue;
      const existing = seenForStore.get(nk);
      if (!existing || (item.strong && !existing.strong)) {
        seenForStore.set(nk, {
          storeId: s.id,
          rawText: item.text,
          key: nk,
          len: nk.length,
          strong: Boolean(item.strong),
          isSingleChar: Array.from(nk).length === 1,
          isPureAscii: PURE_ASCII_WORD_RE.test(nk),
        });
      }
    }
    entries.push(...seenForStore.values());
  }

  // 按 key 长度降序
  entries.sort((a, b) => b.len - a.len);

  // 规范化 nick_map: normKey(nick) -> storeId（仅保留指向启用门店的映射）
  const cleanNickMap = new Map();
  for (const [k, storeId] of Object.entries(nickMap || {})) {
    const nk = normKey(k);
    if (nk && storeById.has(storeId)) {
      cleanNickMap.set(nk, storeId);
    }
  }

  return { activeStores, storeById, entries, cleanNickMap };
}

/**
 * 在原始单行中查找已知长度 >= 2 的门店名/别名区间，用于噪声清洗前遮蔽（如保护 "山城"、"云境广场二店"）
 */
export function findStoreProtectedSpans(line, storeIndex) {
  if (!line || !storeIndex) return [];
  const half = toHalfWidthAlphaNum(line).toLowerCase().replace(/（/g, '(').replace(/）/g, ')');
  const spans = [];
  for (const e of storeIndex.entries) {
    if (e.isSingleChar) continue;
    let idx = 0;
    while (idx <= half.length - e.len) {
      const found = half.indexOf(e.key, idx);
      if (found === -1) break;
      const end = found + e.len;
      if (
        e.isPureAscii &&
        ((found > 0 && /[a-z0-9]/i.test(half[found - 1])) ||
          (end < half.length && /[a-z0-9]/i.test(half[end])))
      ) {
        idx = found + 1;
        continue;
      }
      spans.push({ start: found, end });
      idx = end;
    }
  }
  return spans;
}

/**
 * 检查命中项 entry 是否被另一家门店的更长别名"投下影子"（如 "中心城" ⊂ "东城中心城"）
 */
function findShadowStores(entry, allEntries) {
  if (entry.strong) return [];
  const shadowedIds = new Set([entry.storeId]);
  for (const other of allEntries) {
    if (other.storeId === entry.storeId) continue;
    if (other.len > entry.len && other.key.includes(entry.key)) {
      shadowedIds.add(other.storeId);
    }
  }
  return shadowedIds.size > 1 ? Array.from(shadowedIds) : [];
}

/**
 * 在一段规范化文本 targetKey 中执行匹配
 * @param {string} targetRaw
 * @param {ReturnType<typeof buildStoreIndex>} index
 * @param {{ allowSubstring: boolean }} opts
 */
function matchInSegment(targetRaw, index, opts = { allowSubstring: true, useNickMap: true }) {
  const targetKey = normKey(targetRaw);
  if (!targetKey) return null;

  // 1. 已记住的昵称/发送者映射精确匹配优先（用户显式指定过的最高优）
  if (opts.useNickMap !== false && index.cleanNickMap.has(targetKey)) {
    return {
      status: 'matched',
      storeId: index.cleanNickMap.get(targetKey),
      candidates: [index.cleanNickMap.get(targetKey)],
      matchedBy: targetRaw.trim(),
      via: 'nick_map',
    };
  }

  // 2. 精确全等匹配（支持单字别名如 "K"，也支持多店同别名歧义检测）
  const exactHits = index.entries.filter((e) => e.key === targetKey);
  if (exactHits.length > 0) {
    const distinctStoreIds = Array.from(new Set(exactHits.map((h) => h.storeId)));
    if (distinctStoreIds.length > 1) {
      return {
        status: 'ambiguous',
        storeId: null,
        candidates: distinctStoreIds,
        matchedBy: exactHits[0].rawText,
        via: 'exact_multi',
      };
    }
    const onlyHit = exactHits[0];
    const shadows = findShadowStores(onlyHit, index.entries);
    if (shadows.length > 1) {
      return {
        status: 'ambiguous',
        storeId: null,
        candidates: shadows,
        matchedBy: onlyHit.rawText,
        via: 'shadow_ambiguous',
      };
    }
    return {
      status: 'matched',
      storeId: onlyHit.storeId,
      candidates: [onlyHit.storeId],
      matchedBy: onlyHit.rawText,
      via: 'exact',
    };
  }

  if (!opts.allowSubstring) return null;

  // 3. 边界安全的子串匹配（严禁单字别名参与子串匹配！）
  const rawHits = [];
  for (const e of index.entries) {
    if (e.isSingleChar) continue;
    let from = 0;
    while (from <= targetKey.length - e.len) {
      const pos = targetKey.indexOf(e.key, from);
      if (pos === -1) break;
      const end = pos + e.len;
      // 纯 ASCII 词边界守卫（防止 "SKP" 命中 "SKYPE"）
      if (
        e.isPureAscii &&
        ((pos > 0 && /[a-z0-9]/i.test(targetKey[pos - 1])) ||
          (end < targetKey.length && /[a-z0-9]/i.test(targetKey[end])))
      ) {
        from = pos + 1;
        continue;
      }
      rawHits.push({ entry: e, start: pos, end });
      from = pos + 1;
    }
  }

  if (rawHits.length === 0) return null;

  // 淘汰在字符区间上被其他更长命中完全覆盖的子串命中（例如 "东城中心城" 覆盖其中的 "中心城"）
  const maximalHits = rawHits.filter(
    (h) =>
      !rawHits.some(
        (other) =>
          other !== h &&
          other.start <= h.start &&
          other.end >= h.end &&
          (other.end - other.start > h.end - h.start ||
            (other.end - other.start === h.end - h.start && other.entry.strong && !h.entry.strong))
      )
  );

  const distinctStores = Array.from(new Set(maximalHits.map((h) => h.entry.storeId)));
  if (distinctStores.length > 1) {
    return {
      status: 'ambiguous',
      storeId: null,
      candidates: distinctStores,
      matchedBy: maximalHits.map((h) => h.entry.rawText).join(' / '),
      via: 'multi_hit',
    };
  }

  // 唯一门店命中 -> 执行影子歧义守卫（如文本里只写了 "中心城"，未写 "东城" 也非完整门店名）
  const bestEntry = maximalHits.sort((a, b) => b.entry.len - a.entry.len)[0].entry;
  const shadows = findShadowStores(bestEntry, index.entries);
  if (shadows.length > 1) {
    return {
      status: 'ambiguous',
      storeId: null,
      candidates: shadows,
      matchedBy: bestEntry.rawText,
      via: 'shadow_ambiguous',
    };
  }

  return {
    status: 'matched',
    storeId: bestEntry.storeId,
    candidates: [bestEntry.storeId],
    matchedBy: bestEntry.rawText,
    via: 'substring',
  };
}

/**
 * 清理结构化发送者昵称（绝不从无结构正文猜测！）
 */
export function extractStructuredNickname(sender) {
  if (sender == null) return null;
  const cleaned = String(sender)
    .replace(/^[@＠]+/, '')
    .trim();
  return cleaned.length > 0 ? cleaned : null;
}

/**
 * 对切分后的单条消息执行位置感知门店匹配
 * @param {{ sender: string|null, lines: string[], textLines?: string[] }} msg
 * @param {Array} stores
 * @param {Record<string, string>} nickMap
 * @param {Array} metricsConfig
 */
export function matchStoreForMessage(msg, stores, nickMap = {}, metricsConfig = []) {
  const index = buildStoreIndex(stores, nickMap);
  const nickname = extractStructuredNickname(msg.sender);

  // 优先级 1：结构化昵称位（sender）
  if (nickname) {
    const senderRes = matchInSegment(nickname, index, { allowSubstring: true, useNickMap: true });
    if (senderRes) {
      // 发送者命中映射（nick_map / sender_mappings）时，检查正文是否同时出现明确但冲突的门店名 -> 进待确认，不自动覆盖！
      if (senderRes.via === 'nick_map' && (msg.lines || []).length > 0) {
        const bodyChunks = [];
        for (const line of msg.lines || []) {
          const hits = findLabelHits(line, metricsConfig);
          if (hits.length === 0) {
            bodyChunks.push(line);
          } else {
            let cur = 0;
            for (const h of hits) {
              if (h.start > cur) bodyChunks.push(line.slice(cur, h.start));
              cur = h.end;
            }
            if (cur < line.length) bodyChunks.push(line.slice(cur));
          }
        }
        const bodyRes = matchInSegment(bodyChunks.join(' '), index, {
          allowSubstring: true,
          useNickMap: false,
        });
        if (bodyRes && bodyRes.status === 'matched' && bodyRes.storeId !== senderRes.storeId) {
          return {
            status: 'ambiguous',
            storeId: null,
            candidates: [senderRes.storeId, bodyRes.storeId],
            matchedBy: `${nickname}(映射) vs ${bodyRes.matchedBy}(正文)`,
            via: 'sender_body_conflict',
            nickname,
            level: 'sender',
          };
        }
      }
      return { ...senderRes, nickname, level: 'sender' };
    }
  }

  // 优先级 2：前缀位（独立候选昵称行 + 首条数据行第一个指标标签前的文字）
  const prefixCandidates = [];
  for (const line of msg.lines || []) {
    const hits = findLabelHits(line, metricsConfig);
    if (hits.length === 0) {
      if (line.length <= 20) prefixCandidates.push(line);
    } else {
      if (hits[0].start > 0) {
        const head = line
          .slice(0, hits[0].start)
          .replace(/[:\-—，,、]+$/, '')
          .trim();
        if (head) prefixCandidates.push(head);
      }
      break;
    }
  }

  for (const pref of prefixCandidates) {
    const prefRes = matchInSegment(pref, index, { allowSubstring: true });
    if (prefRes) {
      return { ...prefRes, nickname, level: 'prefix' };
    }
  }

  // 优先级 3：正文（剥离指标标签区间后的剩余文本，单字别名严禁匹配）
  const bodyChunks = [];
  for (const line of msg.lines || []) {
    const hits = findLabelHits(line, metricsConfig);
    if (hits.length === 0) {
      bodyChunks.push(line);
    } else {
      let cur = 0;
      for (const h of hits) {
        if (h.start > cur) bodyChunks.push(line.slice(cur, h.start));
        cur = h.end;
      }
      if (cur < line.length) bodyChunks.push(line.slice(cur));
    }
  }
  const bodyText = bodyChunks.join(' ');
  const bodyRes = matchInSegment(bodyText, index, { allowSubstring: true });
  if (bodyRes) {
    return { ...bodyRes, nickname, level: 'body' };
  }

  return {
    status: 'unmatched',
    storeId: null,
    candidates: [],
    matchedBy: '',
    via: 'none',
    nickname,
    level: 'none',
  };
}

/**
 * 兼容简写接口：直接对单段字符串做门店匹配
 */
export function matchStore(text, stores, nickMap = {}, metricsConfig = []) {
  return matchStoreForMessage(
    { sender: null, lines: String(text || '').split('\n') },
    stores,
    nickMap,
    metricsConfig
  );
}
