/**
 * 受保护的噪声清洗（scrubNoise）
 * 处理顺序铁律（审计修复 #3）：
 *   1. 调用方先定位指标标签（如 "1分钟"、"1min视频"）与已知门店别名区间（如 "山城"、"云境广场二店"）
 *   2. 将上述保护区间替换为等长占位符 \u0001
 *   3. 仅在保护区间之外清洗日期、时间、百分比、时长（如 "30分钟"、"2小时"）、金额等噪声，替换为等长空格
 *   4. 返回与输入严格等长的 numberSafe（保护区仍为 \u0001，供取值器提取数字）与 cleaned（恢复保护区原字符）
 */

const NOISE_PATTERNS = [
  // 1. 完整年月日：2026年11月20日 / 2026-11-20 / 2026/11/20 / 2026.11.20
  /20\d{2}\s*[年\-/.]\s*\d{1,2}\s*[月\-/.]\s*\d{1,2}\s*[日号]?/g,
  /20\d{2}\s*年/g,
  // 2. 月日与星期：11月20日 / 11月20号 / 11-20 / 11/20 / 12.16 / 20号 / 周一~周日 / 星期一~日
  /\d{1,2}\s*月\s*\d{1,2}\s*[日号]?/g,
  /(?:星期|礼拜|周)[一二三四五六日天]/g,
  /(?<![0-9.])(?:0?[1-9]|1[0-2])\s*[/\-]\s*(?:0?[1-9]|[12]\d|3[01])(?![0-9])/g,
  /(?<![0-9.])(?:0?[1-9]|1[0-2])\.(?:0?[1-9]|[12]\d|3[01])(?![0-9])/g,
  /(?<!\d)(?:[12]?\d|3[01])\s*[日号]/g,
  // 3. 时间时刻：22:03 / 0:08:15 / 3点半 / 3点20分 / 3点
  /(?<!\d)(?:[01]?\d|2[0-3]):[0-5]\d(?::[0-5]\d)?(?!\d)/g,
  /(?<!\d)(?:[01]?\d|2[0-4])\s*点(?:\s*(?:半|[0-5]?\d\s*分?))?/g,
  // 4. 百分比：85% / 92.5%
  /\d+(?:\.\d+)?\s*[%％]/g,
  // 5. 时长 / 周期 / 金额 / 距离：30分钟 / 2小时 / 15秒 / 3天 / 2周 / 300元
  /(?:\d+(?:\.\d+)?|[零一二两三四五六七八九十百]+)\s*(?:分钟|小时|钟头|秒钟?|天|周|个月|星期|元|块|万|千|公里)/g,
];

/**
 * 执行受保护的等长噪声清洗
 * @param {string} text 单行文本
 * @param {Array<{start:number,end:number}>} [labelHits] 标签区间
 * @param {Array<{start:number,end:number}>} [extraProtectedSpans] 门店名等额外保护区间
 * @returns {{ cleaned: string, numberSafe: string }}
 */
export function scrubNoiseWithMask(text, labelHits = [], extraProtectedSpans = []) {
  if (!text) return { cleaned: '', numberSafe: '' };
  const chars = text.split('');
  const allSpans = [...(labelHits || []), ...(extraProtectedSpans || [])];

  for (const span of allSpans) {
    const s = Math.max(0, span.start);
    const e = Math.min(chars.length, span.end);
    for (let i = s; i < e; i += 1) {
      chars[i] = '\u0001';
    }
  }

  let working = chars.join('');
  for (const re of NOISE_PATTERNS) {
    working = working.replace(re, (match) => ' '.repeat(match.length));
  }

  // cleaned 还原受保护标签与店名原文；numberSafe 保持保护区为 \u0001 杜绝从标签名（如 1min）里抠数字
  const restoredChars = working.split('');
  for (const span of allSpans) {
    const s = Math.max(0, span.start);
    const e = Math.min(text.length, span.end);
    for (let i = s; i < e; i += 1) {
      restoredChars[i] = text[i];
    }
  }

  return {
    cleaned: restoredChars.join(''),
    numberSafe: working,
  };
}

/**
 * 兼容简写接口：直接返回还原了标签但清除了噪声的等长文本
 */
export function scrubNoise(text, labelHits = [], extraProtectedSpans = []) {
  return scrubNoiseWithMask(text, labelHits, extraProtectedSpans).cleaned;
}
