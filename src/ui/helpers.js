/**
 * UI 通用辅助工具（HTML 安全转义、来源徽章、剪贴板可靠写入、二进制文件下载）
 */

export function esc(val) {
  return String(val ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export const SRC_LABELS = {
  rule: { text: '规则', cls: 'src-rule', title: '由本地确定性规则引擎从原文标签提取' },
  ai: { text: 'AI', cls: 'src-ai', title: '由 AI 提取并经规则引擎校验保留' },
  zero: { text: '补0', cls: 'src-zero', title: '未在消息中提及，按业务规则自动补 0' },
  manual: { text: '人工', cls: 'src-manual', title: '人工手动修改（重复导入时默认受保护不被冲掉）' },
};

export function renderSrcBadge(srcKey) {
  const info = SRC_LABELS[srcKey] || SRC_LABELS.zero;
  return `<span class="src-tag ${info.cls}" title="${esc(info.title)}">${info.text}</span>`;
}

/**
 * 可靠复制到系统剪贴板（优先 Clipboard API，降级隐藏 textarea，失败抛明确中文建议）
 */
export async function copyTextToClipboard(text) {
  if (navigator.clipboard && window.isSecureContext) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // 继续尝试传统 execCommand 降级
    }
  }
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.setAttribute('readonly', 'readonly');
  ta.style.position = 'fixed';
  ta.style.top = '-9999px';
  ta.style.opacity = '0';
  document.body.appendChild(ta);
  ta.select();
  let ok = false;
  try {
    ok = document.execCommand('copy');
  } finally {
    document.body.removeChild(ta);
  }
  if (!ok) {
    throw new Error('浏览器拦截了剪贴板权限，请允许页面访问剪贴板或手动全选复制预览数值');
  }
  return true;
}

/**
 * 触发浏览器下载字节流文件
 */
export function downloadBytes(bytes, fileName, mime = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet') {
  const blob = new Blob([bytes], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}
