/**
 * 逐标签数值绑定与防偷守卫（parseMetricValues / parseMessageValues）
 * 解决审计问题 #2（数字在标签前/混合写法/防偷守卫）与 #12（真实报0 vs 未提补0）与 #17（中文数字/模糊值）。
 */

import { METRIC_KEYS } from './constants.js';
import { findLabelHits } from './labels.js';
import { scrubNoiseWithMask } from './scrub.js';
import { extractSegmentNumbers } from './numbers.js';

const CLAUSE_BREAK_RE = /[，,、；;。！!？?｜|/]/;
const PREFIX_GAP_RE = /^\s*(?:[个次条单位人组场支台份])?\s*$/;
const LIST_INDEX_HEAD_RE = /^\s*\d+\s*(?:[.)）]|[、](?=\s*[^\d\s]))/;

/**
 * 判断段 S_i 内的令牌 token 是否可作为左邻标签 L_i 的后缀值
 */
function isSuffixAttachable(segmentText, token) {
  const gap = segmentText.slice(0, token.start);
  return !CLAUSE_BREAK_RE.test(gap);
}

/**
 * 判断段 S_{i-1} 内的令牌 token 是否可作为右邻标签 L_i 的前缀值
 */
function isPrefixAttachable(segmentText, allTokensInSeg, token) {
  if (!allTokensInSeg.length) return false;
  const lastToken = allTokensInSeg[allTokensInSeg.length - 1];
  if (lastToken !== token) return false;
  const gap = segmentText.slice(token.end);
  return PREFIX_GAP_RE.test(gap);
}

/**
 * 模拟在给定 preferPrefixFirst 策略下一行的绑定结果（纯函数无副作用，用于选择最优确定性方向）
 */
function simulateLineBinding(hits, segTexts, segTokensInput, preferPrefixFirst) {
  const segTokens = segTokensInput.map((list) => list.map((t) => ({ ...t })));
  const bindings = [];

  for (let i = 0; i < hits.length; i += 1) {
    const leftSeg = segTexts[i];
    const rightSeg = segTexts[i + 1];
    const leftList = segTokens[i];
    const rightList = segTokens[i + 1];

    const unconsumedPrefix = leftList.find(
      (t) => !t.consumed && isPrefixAttachable(leftSeg, leftList, t)
    );
    const unconsumedSuffix = rightList.find(
      (t) => !t.consumed && isSuffixAttachable(rightSeg, t)
    );

    let chosen = null;
    let mode = 'none';

    if (preferPrefixFirst) {
      if (unconsumedPrefix) {
        chosen = unconsumedPrefix;
        mode = 'prefix';
      } else if (unconsumedSuffix && (i === hits.length - 1 || rightList.filter((t) => !t.consumed).length > 1)) {
        chosen = unconsumedSuffix;
        mode = 'suffix';
      }
    } else {
      // 默认后缀优先；仅当本标签右侧无可用后缀数字、而左侧存在未被前序标签消费的紧邻前缀数字时，才绑定前缀数字
      if (unconsumedSuffix) {
        chosen = unconsumedSuffix;
        mode = 'suffix';
      } else if (unconsumedPrefix) {
        chosen = unconsumedPrefix;
        mode = 'prefix';
      }
    }

    if (chosen) {
      chosen.consumed = true;
    }
    bindings.push({ hit: hits[i], token: chosen, mode });
  }

  const boundCount = bindings.filter((b) => b.token !== null).length;
  const orphans = [];
  for (const list of segTokens) {
    for (const t of list) {
      if (!t.consumed) orphans.push(t.value);
    }
  }

  return { bindings, boundCount, orphans };
}

/**
 * 解析单行（已完成跨行续行合并）的标签与数值绑定
 */
export function parseLineMetricValues(line, metricsConfig, extraProtectedSpans = []) {
  // 先屏蔽行首列表序号（如 "1. 试飞 8 回访"），保持等长不偏移
  let preLine = line;
  const listHead = LIST_INDEX_HEAD_RE.exec(preLine);
  if (listHead) {
    const restHits = findLabelHits(preLine.slice(listHead[0].length), metricsConfig);
    if (restHits.length > 0) {
      preLine = ' '.repeat(listHead[0].length) + preLine.slice(listHead[0].length);
    }
  }

  const hits = findLabelHits(preLine, metricsConfig);
  if (hits.length === 0) {
    return { bindings: [], orphans: [], hits: [] };
  }

  const { numberSafe } = scrubNoiseWithMask(preLine, hits, extraProtectedSpans);

  // 按 k 个标签切分为 k + 1 个区间 S_0 .. S_k
  const segTexts = [];
  const segTokens = [];
  let cursor = 0;
  for (let i = 0; i <= hits.length; i += 1) {
    const end = i < hits.length ? hits[i].start : numberSafe.length;
    const seg = numberSafe.slice(cursor, end);
    segTexts.push(seg);
    segTokens.push(
      extractSegmentNumbers(seg, {
        hasLeftLabel: i > 0,
        hasRightLabel: i < hits.length,
      })
    );
    if (i < hits.length) {
      cursor = hits[i].end;
    }
  }

  const s0HasPrefix = segTokens[0].some((t) => isPrefixAttachable(segTexts[0], segTokens[0], t));
  const skHasSuffix = segTokens[hits.length].some((t) =>
    isSuffixAttachable(segTexts[hits.length], t)
  );
  const firstLabelFollowedByColon = /^\s*:/.test(segTexts[1]);

  // 纯前缀行（如 "8 试飞 30 回访"）：S_0 有紧邻前缀数字 且 S_k 无后缀数字
  if (s0HasPrefix && !skHasSuffix && !firstLabelFollowedByColon) {
    const res = simulateLineBinding(hits, segTexts, segTokens, true);
    return { ...res, hits };
  }

  // 若 S_0 有紧邻前缀数字且 L_1 后无冒号，比较前缀优先与后缀优先的成功绑定数（解决 "8 试飞 30 回访 神访 2"）
  const suffixRes = simulateLineBinding(hits, segTexts, segTokens, false);
  if (s0HasPrefix && !firstLabelFollowedByColon) {
    const prefixRes = simulateLineBinding(hits, segTexts, segTokens, true);
    if (prefixRes.boundCount > suffixRes.boundCount) {
      return { ...prefixRes, hits };
    }
  }

  return { ...suffixRes, hits };
}

/**
 * 将纯数字续行合并到上一条末尾缺少数字的标签行（如 "试飞：" 换行 "8"）
 */
function mergeContinuationLines(lines, metricsConfig) {
  const merged = [];
  for (const rawLine of lines || []) {
    const line = String(rawLine || '').trim();
    if (!line) continue;
    const hits = findLabelHits(line, metricsConfig);
    const isPureNumberContinuation =
      hits.length === 0 &&
      /^(?:[:=\-]?\s*)?(?:\d+|[零一二两三四五六七八九十百]+|十几|几十|[二三四五六七八九]十几|破百|上百)(?:\s*[个次条单位人组场支台份])?$/.test(
        line
      );

    if (isPureNumberContinuation && merged.length > 0) {
      const prev = merged[merged.length - 1];
      const prevHits = findLabelHits(prev, metricsConfig);
      if (prevHits.length > 0) {
        const tailAfterLastHit = prev.slice(prevHits[prevHits.length - 1].end);
        if (!/\d/.test(tailAfterLastHit)) {
          merged[merged.length - 1] = `${prev} ${line}`;
          continue;
        }
      }
    }
    merged.push(line);
  }
  return merged;
}

/**
 * 解析一条消息（可含多行）的四项指标值
 * @param {string[]} lines 消息正文行（已排除引用块）
 * @param {Array} metricsConfig 指标配置
 * @param {object} [opts]
 * @returns {{
 *   valid: boolean,
 *   values: Record<string, number>,
 *   src: Record<string, 'rule'|'zero'>,
 *   mentioned: Record<string, boolean>,
 *   hasNumber: Record<string, boolean>,
 *   fuzzyMetrics: Array<{metric: string, raw: string, value: number}>,
 *   trace: Record<string, string>,
 *   orphanNumbers: number[],
 *   duplicateMetrics: string[],
 *   zeroFilledCount: number
 * }}
 */
export function parseMessageValues(lines, metricsConfig, opts = {}) {
  const zeroFillMetric = opts.zeroFillMetric !== false;
  const getProtectedSpans = typeof opts.getProtectedSpans === 'function' ? opts.getProtectedSpans : () => [];

  const values = {};
  const src = {};
  const mentioned = {};
  const hasNumber = {};
  const trace = {};
  for (const k of METRIC_KEYS) {
    values[k] = 0;
    src[k] = 'zero';
    mentioned[k] = false;
    hasNumber[k] = false;
  }

  const seenMetric = new Set();
  const duplicateMetrics = [];
  const fuzzyMetrics = [];
  const orphanNumbers = [];
  let anyLabelWithNumber = false;

  const effectiveLines = mergeContinuationLines(lines, metricsConfig);

  for (const line of effectiveLines) {
    const extraSpans = getProtectedSpans(line);
    const lineRes = parseLineMetricValues(line, metricsConfig, extraSpans);
    if (lineRes.hits.length === 0) continue;

    orphanNumbers.push(...lineRes.orphans);

    for (const b of lineRes.bindings) {
      const mKey = b.hit.metric;
      // spec §4.6：同一指标在一条消息里出现多次时，取第一次命中
      if (seenMetric.has(mKey)) {
        duplicateMetrics.push(mKey);
        continue;
      }
      seenMetric.add(mKey);
      mentioned[mKey] = true;

      if (b.token !== null) {
        anyLabelWithNumber = true;
        hasNumber[mKey] = true;
        values[mKey] = b.token.value;
        src[mKey] = 'rule';
        trace[mKey] = line;
        if (b.token.fuzzy) {
          fuzzyMetrics.push({
            metric: mKey,
            raw: b.token.raw,
            value: b.token.value,
            line,
          });
        }
      } else {
        // 标签出现了但没带数字 -> 记 0，不偷后面指标的数字（spec §4.6）
        values[mKey] = 0;
        src[mKey] = 'zero';
        trace[mKey] = line;
      }
    }
  }

  let zeroFilledCount = 0;
  if (anyLabelWithNumber && zeroFillMetric) {
    for (const k of METRIC_KEYS) {
      if (!hasNumber[k]) {
        values[k] = 0;
        src[k] = 'zero';
        zeroFilledCount += 1;
      }
    }
  }

  return {
    valid: anyLabelWithNumber,
    values,
    src,
    mentioned,
    hasNumber,
    fuzzyMetrics,
    trace,
    orphanNumbers,
    duplicateMetrics,
    zeroFilledCount,
  };
}

/**
 * 单行/单段快捷解析接口（兼容单测直接传入字符串）
 */
export function parseMetricValues(text, metricsConfig, opts = {}) {
  const lines = String(text || '').split('\n');
  return parseMessageValues(lines, metricsConfig, opts);
}
