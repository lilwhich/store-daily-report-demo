/**
 * 北京时间（Asia/Shanghai）日期与开报轮次计算、Excel 列字母转换
 * 纯函数模块，不依赖宿主设备本地时区（审计修复 #14、#18）。
 */

const SHANGHAI_FMT = new Intl.DateTimeFormat('en-US', {
  timeZone: 'Asia/Shanghai',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
});

/**
 * 提取任意时刻在 Asia/Shanghai 时区下的日历分量
 * @param {Date|number|string} [now]
 */
export function nowInShanghai(now = new Date()) {
  const d = now instanceof Date ? now : new Date(now);
  const parts = {};
  for (const p of SHANGHAI_FMT.formatToParts(d)) {
    if (p.type !== 'literal') parts[p.type] = p.value;
  }
  const year = Number(parts.year);
  const month = Number(parts.month);
  const day = Number(parts.day);
  const hour = Number(parts.hour);
  const minute = Number(parts.minute);
  const second = Number(parts.second);
  const dateStr = `${parts.year}-${parts.month}-${parts.day}`;
  const timeStr = `${parts.hour}:${parts.minute}`;
  return { year, month, day, hour, minute, second, dateStr, timeStr };
}

/**
 * 解析 "HH:MM" 为当天分钟数
 */
export function parseTimeToMinutes(hhmm = '22:00') {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(hhmm || '22:00').trim());
  if (!m) return 22 * 60;
  const h = Math.min(23, Math.max(0, Number(m[1])));
  const min = Math.min(59, Math.max(0, Number(m[2])));
  return h * 60 + min;
}

/**
 * 纯日历日加减（与时区无关）
 * @param {string} dateStr "YYYY-MM-DD"
 * @param {number} deltaDays
 * @returns {string} "YYYY-MM-DD"
 */
export function addDays(dateStr, deltaDays) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateStr).trim());
  if (!m) throw new Error(`无效的日期格式: ${dateStr}`);
  const utc = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + Number(deltaDays)));
  const y = utc.getUTCFullYear();
  const mo = String(utc.getUTCMonth() + 1).padStart(2, '0');
  const da = String(utc.getUTCDate()).padStart(2, '0');
  return `${y}-${mo}-${da}`;
}

/**
 * 枚举闭区间 [startDate, endDate] 内的所有日期字符串
 */
export function enumerateDates(startDate, endDate) {
  if (!startDate || !endDate || startDate > endDate) return [];
  const out = [];
  let cur = startDate;
  let guard = 0;
  while (cur <= endDate && guard < 1500) {
    out.push(cur);
    cur = addDays(cur, 1);
    guard += 1;
  }
  return out;
}

/**
 * 计算某时刻所属的开报日 D（窗口 [D reportStart, D+1 reportStart)）
 */
export function reportDayOf(now = new Date(), reportStart = '22:00') {
  const sh = nowInShanghai(now);
  const nowMinutes = sh.hour * 60 + sh.minute;
  const startMinutes = parseTimeToMinutes(reportStart);
  return nowMinutes >= startMinutes ? sh.dateStr : addDays(sh.dateStr, -1);
}

/**
 * 计算默认数据归属日期 = 开报日 + offsetDays（默认 0）
 */
export function defaultDataDate(now = new Date(), reportStart = '22:00', offsetDays = 0) {
  const reportDay = reportDayOf(now, reportStart);
  return addDays(reportDay, Number(offsetDays) || 0);
}

/**
 * 返回用于界面常驻展示的完整轮次信息与北京时间依据
 */
export function reportWindowInfo(now = new Date(), reportStart = '22:00', offsetDays = 0) {
  const sh = nowInShanghai(now);
  const reportDay = reportDayOf(now, reportStart);
  const nextDay = addDays(reportDay, 1);
  const dataDate = addDays(reportDay, Number(offsetDays) || 0);
  const normStart = String(reportStart || '22:00').padStart(5, '0');
  return {
    timezone: 'Asia/Shanghai',
    shanghaiDateStr: sh.dateStr,
    shanghaiTimeStr: sh.timeStr,
    shanghaiNowText: `${sh.dateStr} ${sh.timeStr}`,
    reportDay,
    dataDate,
    windowStart: `${reportDay} ${normStart}`,
    windowEnd: `${nextDay} ${normStart}`,
    basisText: `按北京时间 ${sh.dateStr.slice(5)} ${sh.timeStr} 推算 · 开报日 ${reportDay} · 轮次窗口 [${reportDay.slice(5)} ${normStart}, ${nextDay.slice(5)} ${normStart})`,
  };
}

/**
 * "2026-12-16" -> "12月16号"
 */
export function cnDateLabel(dateStr) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateStr || '').trim());
  if (!m) return String(dateStr || '');
  return `${Number(m[2])}月${Number(m[3])}号`;
}

/**
 * 0 基列索引 -> Excel 列字母（0 -> 'A', 25 -> 'Z', 26 -> 'AA', 273 -> 'JN', 279 -> 'JT'）
 */
export function colLetter(colIndex) {
  if (!Number.isInteger(colIndex) || colIndex < 0) {
    throw new Error(`无效的列索引: ${colIndex}`);
  }
  let n = colIndex + 1;
  let s = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    s = String.fromCharCode(65 + rem) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

/**
 * Excel 列字母 -> 0 基列索引（'A' -> 0, 'Z' -> 25, 'AA' -> 26）
 */
export function letterToCol(letter) {
  const clean = String(letter || '').trim().toUpperCase();
  if (!/^[A-Z]+$/.test(clean)) throw new Error(`无效的列字母: ${letter}`);
  let n = 0;
  for (let i = 0; i < clean.length; i += 1) {
    n = n * 26 + (clean.charCodeAt(i) - 64);
  }
  return n - 1;
}
