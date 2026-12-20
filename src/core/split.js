/**
 * 消息切分状态机（splitMessages）
 * 修复审计问题 #4：
 *   - 支持同行 "昵称 时间"（如 "旗舰MALL 22:03"、"店长甲 2026年11月20日 0:08"、"[22:03] 青溪街"）及同行尾随数据
 *   - 支持微信三行导出格式（昵称行 + 时间行 + 数据行，无论消息间有无空行都能精准把昵称弹出给新消息）
 *   - 支持同一店长多段汇报中间夹空行（timestamped 模式下空行不断消息）
 *   - 支持微信引用回复块（「...」、> ...、- - - 分隔线）隔离到 quotes，绝不污染指标取值
 *   - 支持纯文本无时间戳模式下的多店汇报（按 "店名: 数据"、"店名 数据" 或 "昵称换行数据" 切分）
 */

import { normalizeText } from './normalize.js';
import { findLabelHits } from './labels.js';
import { matchStoreForMessage } from './match.js';

// 独立时间部分模式（日期可选 + 时间，或纯完整日期）
const DATE_PART =
  '(?:20\\d{2}\\s*[年\\-/.]\\s*\\d{1,2}\\s*[月\\-/.]\\s*\\d{1,2}\\s*[日号]?|\\d{1,2}\\s*月\\s*\\d{1,2}\\s*[日号]|(?:0?[1-9]|1[0-2])[\\-/](?:0?[1-9]|[12]\\d|3[01])|昨天|今日|今天|前天)';
const TIME_PART = '(?:(?:凌晨|早上|上午|中午|下午|晚上|傍晚)?\\s*(?:[01]?\\d|2[0-3]):[0-5]\\d(?::[0-5]\\d)?)';
const FULL_TS_STR = `(?:${DATE_PART}\\s+${TIME_PART}|${TIME_PART}|20\\d{2}\\s*[年\\-/.]\\s*\\d{1,2}\\s*[月\\-/.]\\s*\\d{1,2}\\s*[日号]?)`;

const PURE_TS_RE = new RegExp(`^\\[?\\s*${FULL_TS_STR}\\s*\\]?$`);
// 发送者在前，时间在后（允许时间后还跟同行数据）：如 "旗舰MALL 22:03" 或 "旗舰MALL 22:03 试飞8"
const SENDER_TS_RE = new RegExp(
  `^(.{1,45}?)\\s+\\[?(${DATE_PART}\\s+${TIME_PART}|${TIME_PART})\\]?(?:\\s+(.*))?$`
);
// 时间在前，发送者在后：如 "22:03 旗舰MALL" 或 "[2026-11-20 22:03] 旗舰MALL"
const TS_SENDER_RE = new RegExp(
  `^\\[?(${DATE_PART}\\s+${TIME_PART}|${TIME_PART})\\]?\\s+([^\\d\\s].{0,44})$`
);

const QUOTE_DIVIDER_RE = /^(?:-\s*){3,}$/;
const QUOTE_LINE_RE = /^(?:>|》|引用\s*.+\s*的消息[:：]?)/;
const SENTENCE_END_RE = /[。！？!?~～…]$/;

/**
 * 判断一行普通文本是否具备"群昵称行"特征
 */
function isNickCandidateText(line, metricsConfig) {
  if (!line || line.length > 20) return false;
  if (/^\d+$/.test(line)) return false;
  if (SENTENCE_END_RE.test(line)) return false;
  if (findLabelHits(line, metricsConfig).length > 0) return false;
  return true;
}

/**
 * 对预处理后的每一行进行语法角色分类
 */
export function classifyLines(lines, metricsConfig) {
  const out = [];
  let inBracketQuote = false;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];

    if (!line) {
      out.push({ idx: i, type: 'BLANK', raw: '' });
      continue;
    }

    // 1. 跨行或单行微信「引用内容」块
    if (inBracketQuote) {
      if (line.includes('」')) {
        inBracketQuote = false;
      }
      out.push({ idx: i, type: 'QUOTE', raw: line });
      continue;
    }
    if (line.startsWith('「')) {
      if (!line.includes('」')) {
        inBracketQuote = true;
      }
      out.push({ idx: i, type: 'QUOTE', raw: line });
      continue;
    }
    if (QUOTE_DIVIDER_RE.test(line) || QUOTE_LINE_RE.test(line)) {
      out.push({ idx: i, type: 'QUOTE', raw: line });
      continue;
    }

    // 2. 独占一行的纯日期/时间行
    if (PURE_TS_RE.test(line)) {
      out.push({ idx: i, type: 'TS', raw: line, time: line.replace(/^\[|\]$/g, '').trim() });
      continue;
    }

    // 3. 同行 "发送者 + 时间 (+ 可选同行数据)"
    const m1 = SENDER_TS_RE.exec(line);
    if (m1) {
      const candSender = m1[1].trim();
      const ts = m1[2].trim();
      const tail = (m1[3] || '').trim();
      const senderHasLabel = findLabelHits(candSender, metricsConfig).length > 0;
      const tailIsCleanOrData = !tail || findLabelHits(tail, metricsConfig).length > 0;
      if (
        candSender &&
        !senderHasLabel &&
        !/^\d+$/.test(candSender) &&
        !PURE_TS_RE.test(candSender) &&
        tailIsCleanOrData
      ) {
        out.push({
          idx: i,
          type: 'HEADER',
          raw: line,
          sender: candSender,
          time: ts,
          inlineData: tail || null,
        });
        continue;
      }
    }

    const m2 = TS_SENDER_RE.exec(line);
    if (m2) {
      const ts = m2[1].trim();
      const candSender = m2[2].trim();
      if (candSender && findLabelHits(candSender, metricsConfig).length === 0) {
        out.push({
          idx: i,
          type: 'HEADER',
          raw: line,
          sender: candSender,
          time: ts,
          inlineData: null,
        });
        continue;
      }
    }

    // 4. 含指标标签的数据行
    const hits = findLabelHits(line, metricsConfig);
    if (hits.length > 0) {
      out.push({ idx: i, type: 'DATA', raw: line, hits });
      continue;
    }

    // 5. 普通文本行（闲聊或昵称行）
    out.push({
      idx: i,
      type: 'TEXT',
      raw: line,
      isNickCandidate: isNickCandidateText(line, metricsConfig),
    });
  }

  return out;
}

/**
 * 将整段粘贴文本切分为一条条独立消息
 * @param {string} rawText
 * @param {Array} metricsConfig
 * @param {Array} [stores]
 * @param {Record<string, string>} [nickMap]
 */
export function splitMessages(rawText, metricsConfig, stores = [], nickMap = {}) {
  const normalized = normalizeText(rawText);
  if (!normalized) return [];

  const rawLines = normalized.split('\n');
  const classified = classifyLines(rawLines, metricsConfig);
  const isTimestampedDoc = classified.some((c) => c.type === 'HEADER' || c.type === 'TS');

  const messages = [];
  let cur = null;
  let state = 'IDLE'; // 'IDLE' | 'OPEN' | 'SOFT'

  const finalizeCurrent = () => {
    if (!cur) return;
    const bodyLines = cur.entries.map((e) => e.text);
    const hasAnyContent = cur.sender || cur.time || bodyLines.length > 0;
    if (hasAnyContent) {
      const rawParts = [];
      if (cur.headerRaw) {
        rawParts.push(cur.headerRaw);
      } else {
        if (cur.sender) rawParts.push(cur.sender);
        if (cur.time) rawParts.push(cur.time);
      }
      for (const q of cur.quotes) rawParts.push(q);
      for (const l of bodyLines) {
        if (l !== cur.headerInlineData) rawParts.push(l);
      }
      messages.push({
        sender: cur.sender,
        time: cur.time,
        lines: bodyLines,
        quotes: [...cur.quotes],
        raw: rawParts.join('\n').trim(),
        startLine: cur.startLine,
      });
    }
    cur = null;
    state = 'IDLE';
  };

  const openMessage = ({ sender = null, time = null, startLine = 0, headerRaw = null, inlineData = null }) => {
    finalizeCurrent();
    cur = {
      sender,
      time,
      startLine,
      headerRaw,
      headerInlineData: inlineData,
      entries: inlineData ? [{ kind: 'DATA', text: inlineData, isNickCandidate: false }] : [],
      quotes: [],
    };
    state = 'OPEN';
  };

  const curHasData = () => Boolean(cur && cur.entries.some((e) => e.kind === 'DATA'));

  const nextNonBlankItem = (fromIndex) => {
    for (let j = fromIndex + 1; j < classified.length; j += 1) {
      if (classified[j].type !== 'BLANK' && classified[j].type !== 'QUOTE') {
        return classified[j];
      }
    }
    return null;
  };

  const prefixMatchesAnyStore = (prefixText) => {
    if (!prefixText || !stores || stores.length === 0) return false;
    const res = matchStoreForMessage({ sender: prefixText, lines: [] }, stores, nickMap, metricsConfig);
    return res.status === 'matched' || res.status === 'ambiguous';
  };

  for (let i = 0; i < classified.length; i += 1) {
    const item = classified[i];

    if (item.type === 'BLANK') {
      if (state === 'OPEN') state = 'SOFT';
      continue;
    }

    if (item.type === 'QUOTE') {
      if (cur) {
        cur.quotes.push(item.raw);
      }
      continue;
    }

    if (item.type === 'HEADER') {
      openMessage({
        sender: item.sender,
        time: item.time,
        startLine: item.idx + 1,
        headerRaw: item.raw,
        inlineData: item.inlineData,
      });
      continue;
    }

    if (item.type === 'TS') {
      // 检查当前消息末尾是否刚暂存了一条昵称候选行（微信导出 "昵称\n时间\n数据" 三行结构）
      if (cur && cur.entries.length > 0) {
        const lastEntry = cur.entries[cur.entries.length - 1];
        if (lastEntry.kind === 'TEXT' && lastEntry.isNickCandidate) {
          cur.entries.pop();
          const poppedNick = lastEntry.text;
          // 若弹出昵称后原消息变成了没有任何有效内容的空壳，直接丢弃原空壳
          if (!cur.sender && !cur.time && cur.entries.length === 0) {
            cur = null;
            state = 'IDLE';
          }
          openMessage({
            sender: poppedNick,
            time: item.time,
            startLine: item.idx,
          });
          continue;
        }
      }
      openMessage({
        sender: null,
        time: item.time,
        startLine: item.idx + 1,
      });
      continue;
    }

    if (item.type === 'DATA') {
      // 检查 "昵称: 试飞8 回访30"（全角冒号已被 normalizeText 统一为 :）单行带冒号前缀汇报
      const colonMatch = /^([^:]{1,24}):\s*(.+)$/.exec(item.raw);
      if (colonMatch) {
        const candPrefix = colonMatch[1].trim();
        const restData = colonMatch[2].trim();
        if (
          candPrefix &&
          findLabelHits(candPrefix, metricsConfig).length === 0 &&
          findLabelHits(restData, metricsConfig).length > 0 &&
          !PURE_TS_RE.test(candPrefix) &&
          (!isTimestampedDoc || state !== 'OPEN' || prefixMatchesAnyStore(candPrefix))
        ) {
          openMessage({
            sender: candPrefix,
            time: null,
            startLine: item.idx + 1,
          });
          cur.entries.push({ kind: 'DATA', text: restData, isNickCandidate: false });
          continue;
        }
      }

      // 提取首个标签前的文本前缀（如 "青溪街 试飞5 回访10" 中的 "青溪街"）
      const firstHit = item.hits[0];
      const headBeforeLabel =
        firstHit && firstHit.start > 0
          ? item.raw.slice(0, firstHit.start).replace(/[:\-—，,、]+$/, '').trim()
          : '';
      const headHasStore = headBeforeLabel ? prefixMatchesAnyStore(headBeforeLabel) : false;

      if (!cur) {
        openMessage({ sender: null, time: null, startLine: item.idx + 1 });
        cur.entries.push({ kind: 'DATA', text: item.raw, isNickCandidate: false });
        continue;
      }

      if (!isTimestampedDoc && curHasData() && headHasStore) {
        // plain 模式下连续多行，每行自带店名前缀 -> 按店切开
        openMessage({ sender: null, time: null, startLine: item.idx + 1 });
        cur.entries.push({ kind: 'DATA', text: item.raw, isNickCandidate: false });
        continue;
      }

      if (state === 'SOFT') {
        if (isTimestampedDoc) {
          // 带时间戳的聊天记录中，同一发送者多段汇报中间有空行 -> 续接同一消息
          cur.entries.push({ kind: 'DATA', text: item.raw, isNickCandidate: false });
          state = 'OPEN';
          continue;
        }
        // plain 模式下遇到空行后：仅当当前消息有明确 sender 且新行无其他门店前缀时才续接，否则视作下一条消息
        if (cur.sender && !headHasStore) {
          cur.entries.push({ kind: 'DATA', text: item.raw, isNickCandidate: false });
          state = 'OPEN';
        } else {
          openMessage({ sender: null, time: null, startLine: item.idx + 1 });
          cur.entries.push({ kind: 'DATA', text: item.raw, isNickCandidate: false });
        }
        continue;
      }

      cur.entries.push({ kind: 'DATA', text: item.raw, isNickCandidate: false });
      state = 'OPEN';
      continue;
    }

    // item.type === 'TEXT'
    const nextItem = nextNonBlankItem(i);
    if (
      !isTimestampedDoc &&
      item.isNickCandidate &&
      nextItem &&
      nextItem.type === 'DATA' &&
      (state === 'IDLE' || state === 'SOFT' || curHasData())
    ) {
      openMessage({ sender: item.raw, time: null, startLine: item.idx + 1 });
      continue;
    }

    if (!cur) {
      openMessage({ sender: null, time: null, startLine: item.idx + 1 });
    }
    cur.entries.push({
      kind: 'TEXT',
      text: item.raw,
      isNickCandidate: Boolean(item.isNickCandidate),
    });
    state = 'OPEN';
  }

  finalizeCurrent();
  return messages;
}
