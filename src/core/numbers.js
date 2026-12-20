/**
 * 数值与中文口语数字提取器（审计修复 #17）
 * 支持：
 *   1. 阿拉伯非负整数（自动跳过小数如 3.5、产品型号如 4K / Air3 / Mini4、序数词如 第1）
 *   2. 常见中文数字（零~百组合：八、十、十二、二十五、一百、一百零五、一百二）+ 量词后缀（个/次/条/单等）
 *   3. 模糊口语量（十几、几十、二十几、破百、上百、过百）-> 标记 fuzzy: true，进待确认
 */

const CN_DIGITS = {
  零: 0,
  一: 1,
  二: 2,
  两: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9,
};

const QUANTIFIER_RE = /^[个次条单位人组场支台份]/;
const CN_HEAD_FILLER_RE = /^[\s:=\-—~共为是有]*$/;

/**
 * 解析确定性中文数词为非负整数，非法返回 null
 */
export function parseChineseInteger(raw) {
  const s = String(raw || '').trim();
  if (!s) return null;

  // 口语简写："一百二" -> 120，"两百五" -> 250
  const colloquialHundred = /^([一二两三四五六七八九])百([一二三四五六七八九])$/.exec(s);
  if (colloquialHundred) {
    return CN_DIGITS[colloquialHundred[1]] * 100 + CN_DIGITS[colloquialHundred[2]] * 10;
  }

  if (!/^[零一二两三四五六七八九十百]+$/.test(s)) return null;
  if (s === '百') return null;

  let total = 0;
  let current = 0;
  let hasUnit = false;
  for (let i = 0; i < s.length; i += 1) {
    const ch = s[i];
    if (ch === '十') {
      hasUnit = true;
      total += (current === 0 ? 1 : current) * 10;
      current = 0;
    } else if (ch === '百') {
      hasUnit = true;
      total += (current === 0 ? 1 : current) * 100;
      current = 0;
    } else if (ch in CN_DIGITS) {
      if (!hasUnit && s.length > 1 && i > 0) {
        // 连续纯数字如 "一二" 不当成整数，避免误伤普通词
        return null;
      }
      current = CN_DIGITS[ch];
    }
  }
  return total + current;
}

/**
 * 解析模糊口语数字，返回预填下限值
 */
export function parseFuzzyChinese(raw) {
  const s = String(raw || '').trim();
  if (s === '十几' || s === '几十') return 10;
  const tens = /^([二三四五六七八九])十几$/.exec(s);
  if (tens) return CN_DIGITS[tens[1]] * 10;
  if (s === '破百' || s === '上百' || s === '过百' || s === '百来') return 100;
  return null;
}

/**
 * 在一个已被标签切开的文本段 segment 中提取所有候选数值令牌
 * @param {string} segment numberSafe 的子段（受保护区间为 \u0001）
 * @param {{ hasLeftLabel: boolean, hasRightLabel: boolean }} ctx
 */
export function extractSegmentNumbers(segment, ctx = { hasLeftLabel: false, hasRightLabel: false }) {
  if (!segment) return [];

  // 先遮蔽小数（如 8.5）与序数词（如 第1、第二），使其不被拆成整数
  const masked = segment
    .replace(/\d+\.\d+/g, (m) => ' '.repeat(m.length))
    .replace(/第\s*(?:\d+|[一二三四五六七八九十百]+)/g, (m) => ' '.repeat(m.length));

  const tokens = [];
  const combinedRe =
    /(?<![a-zA-Z0-9.\u0001_])\d+(?![a-zA-Z0-9.])|(?:\d+(?![a-zA-Z0-9.]))|(?:[二三四五六七八九]十几|十几|几十|破百|上百|过百|百来)|(?:[零一二两三四五六七八九十百]+)/g;

  let m;
  while ((m = combinedRe.exec(masked)) !== null) {
    const raw = m[0];
    const start = m.index;
    const end = start + raw.length;

    // 1. 阿拉伯整数
    if (/^\d+$/.test(raw)) {
      // 若左邻紧贴普通英文字母（非 \u0001 遮蔽标签），例如 Air3 / Mini4 / MP4，则属于型号名而非数量
      if (start > 0 && /[a-zA-Z]/.test(masked[start - 1])) {
        continue;
      }
      tokens.push({
        value: Number(raw),
        raw,
        start,
        end,
        fuzzy: false,
        consumed: false,
      });
      continue;
    }

    // 2. 模糊口语数字（十几 / 几十 / 二十几 / 破百 / 上百）
    const fuzzyVal = parseFuzzyChinese(raw);
    if (fuzzyVal !== null) {
      tokens.push({
        value: fuzzyVal,
        raw,
        start,
        end,
        fuzzy: true,
        consumed: false,
      });
      continue;
    }

    // 3. 确定性中文数字：需满足位置/量词守卫，杜绝把闲聊词里的"一/十"当成数值
    const cnVal = parseChineseInteger(raw);
    if (cnVal !== null) {
      const before = masked.slice(0, start);
      const after = masked.slice(end);
      const hasQuantifier = QUANTIFIER_RE.test(after);
      const tightAfterLeftLabel = ctx.hasLeftLabel && CN_HEAD_FILLER_RE.test(before);
      const tightBeforeRightLabel =
        ctx.hasRightLabel && /^\s*(?:[个次条单位人组场支台份])?\s*$/.test(after) && raw !== '一';

      // 若中文数字后面紧跟普通汉字（非量词、非空白标点，如 "一起"、"十分努力"、"一般"），绝不当数字
      if (!hasQuantifier && /^[\u4e00-\u9fa5]/.test(after)) {
        continue;
      }
      // 左邻若是普通汉字（如 "统一"、"唯一"），也不当数字
      if (/[\u4e00-\u9fa5]$/.test(before)) {
        continue;
      }

      if (hasQuantifier || tightAfterLeftLabel || tightBeforeRightLabel) {
        tokens.push({
          value: cnVal,
          raw,
          start,
          end,
          fuzzy: false,
          consumed: false,
        });
      }
    }
  }

  return tokens;
}
