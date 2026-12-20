/**
 * 文本预处理与比对键规范化
 * 纯函数模块。
 */

/**
 * 将全角数字、全角英文字母转为半角，全角冒号转半角冒号
 */
export function toHalfWidthAlphaNum(str) {
  let out = '';
  for (let i = 0; i < str.length; i += 1) {
    const code = str.charCodeAt(i);
    // 全角数字 ０-９ (0xFF10-0xFF19) 与 全角字母 Ａ-Ｚ (0xFF21-0xFF3A) ａ-ｚ (0xFF41-0xFF5A)
    if (
      (code >= 0xff10 && code <= 0xff19) ||
      (code >= 0xff21 && code <= 0xff3a) ||
      (code >= 0xff41 && code <= 0xff5a)
    ) {
      out += String.fromCharCode(code - 0xfee0);
    } else if (code === 0xff1a) {
      // 全角冒号 ： -> :
      out += ':';
    } else if (code === 0x00a0 || code === 0x3000 || code === 0x200b || code === 0xfeff) {
      out += ' ';
    } else {
      out += str[i];
    }
  }
  return out;
}

/**
 * 预处理整段聊天文本：统一换行、全半角数字字母与冒号、不换行空格、逐行 trim
 */
export function normalizeText(raw) {
  if (raw == null) return '';
  const unified = toHalfWidthAlphaNum(String(raw).replace(/\r\n?/g, '\n'));
  return unified
    .split('\n')
    .map((line) => line.replace(/[ \t]+/g, ' ').trim())
    .join('\n');
}

/**
 * 门店名称 / 别名 / 群昵称的统一比对键（忽略大小写、空白与中英文括号差异）
 */
export function normKey(str) {
  if (!str) return '';
  return toHalfWidthAlphaNum(String(str))
    .toLowerCase()
    .replace(/（/g, '(')
    .replace(/）/g, ')')
    .replace(/[\s]+/g, '');
}
