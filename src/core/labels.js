/**
 * 指标标签定位（findLabelHits）
 * - 汇总指标名称与全部别名，按字符长度降序扫描
 * - 区间互斥：长标签优先（神访演练 不被 神访 拆开，1min视频 不被 1min 拆开）
 * - 数字左邻守卫：21分钟 / 二十一分钟 / 3点1分 不会误命中 1分钟 / 1分（审计修复 #3）
 */

import { toHalfWidthAlphaNum } from './normalize.js';

const NUM_PREFIX_RE = /^[0-9零一二两三四五六七八九十百]/;
const NUM_NEIGHBOR_RE = /[0-9.零一二两三四五六七八九十百千万]/;
const CLOCK_MINUTE_LABEL_RE = /^(?:1|一)分$/;
const CLOCK_PREFIX_RE = /(?:\d|[零一二两三四五六七八九十])点\s*$/;
const PURE_ASCII_RE = /^[a-z0-9]+$/i;

/**
 * 构建按长度降序排列的候选标签表
 */
export function buildLabelCandidates(metricsConfig) {
  const seen = new Set();
  const list = [];
  for (const m of metricsConfig || []) {
    const rawTerms = [m.name, ...(Array.isArray(m.aliases) ? m.aliases : [])];
    for (const raw of rawTerms) {
      const term = toHalfWidthAlphaNum(String(raw || '').trim());
      if (!term) continue;
      const lower = term.toLowerCase();
      const dedupKey = `${m.key}::${lower}`;
      if (seen.has(dedupKey)) continue;
      seen.add(dedupKey);
      list.push({
        metric: m.key,
        term,
        lower,
        len: term.length,
        startsWithNum: NUM_PREFIX_RE.test(term),
        isClockAmbiguousMin: CLOCK_MINUTE_LABEL_RE.test(term),
        isPureAscii: PURE_ASCII_RE.test(term),
      });
    }
  }
  // 严格按长度降序，同长度保持定义顺序
  list.sort((a, b) => b.len - a.len);
  return list;
}

/**
 * 在单行或多行文本中定位所有指标标签命中区间
 * @param {string} text 已 normalize 的文本
 * @param {Array} metricsConfig 指标配置
 * @returns {Array<{metric: string, label: string, start: number, end: number}>}
 */
export function findLabelHits(text, metricsConfig) {
  if (!text) return [];
  const norm = toHalfWidthAlphaNum(String(text));
  const lowerText = norm.toLowerCase();
  const candidates = buildLabelCandidates(metricsConfig);
  const occupied = new Uint8Array(norm.length);
  const hits = [];

  for (const cand of candidates) {
    let fromIdx = 0;
    while (fromIdx <= lowerText.length - cand.len) {
      const idx = lowerText.indexOf(cand.lower, fromIdx);
      if (idx === -1) break;
      const end = idx + cand.len;

      // 1. 检查区间是否已被更长标签占用
      let overlap = false;
      for (let i = idx; i < end; i += 1) {
        if (occupied[i]) {
          overlap = true;
          break;
        }
      }
      if (overlap) {
        fromIdx = idx + 1;
        continue;
      }

      // 2. 数字左邻守卫：防止 "21分钟"、"二十一分钟"、"0.1分钟" 命中 "1分钟"/"一分钟"
      if (cand.startsWithNum && idx > 0 && NUM_NEIGHBOR_RE.test(norm[idx - 1])) {
        fromIdx = idx + 1;
        continue;
      }

      // 3. 时刻左邻守卫：防止 "3点1分" 命中 "1分"
      if (cand.isClockAmbiguousMin && idx > 0) {
        const prefix = norm.slice(Math.max(0, idx - 5), idx);
        if (CLOCK_PREFIX_RE.test(prefix)) {
          fromIdx = idx + 1;
          continue;
        }
      }

      // 4. 纯英文/数字别名右邻字母守卫（1min3 允许命中，1minute 不误拆）
      if (cand.isPureAscii && end < norm.length && /[a-z]/i.test(norm[end])) {
        fromIdx = idx + 1;
        continue;
      }

      for (let i = idx; i < end; i += 1) {
        occupied[i] = 1;
      }
      hits.push({
        metric: cand.metric,
        label: norm.slice(idx, end),
        start: idx,
        end,
      });
      fromIdx = end;
    }
  }

  hits.sort((a, b) => a.start - b.start);
  return hits;
}
