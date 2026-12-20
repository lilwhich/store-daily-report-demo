/**
 * 零依赖 .xlsx 读写模块（支持 WPS / 金山文档 / Microsoft Excel 标准 OOXML）
 * 纯函数模块：仅使用标准 Uint8Array / DataView / TextEncoder / TextDecoder / DecompressionStream。
 */

import { colLetter, letterToCol } from './date.js';

const ENC = new TextEncoder();
const DEC = new TextDecoder('utf-8');

// 预计算标准 CRC32 查表
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

export function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) {
    c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

export function escapeXml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export function unescapeXml(str) {
  return String(str ?? '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10)))
    .replace(/&amp;/g, '&');
}

/**
 * 清理 Excel 工作表名称（<=31 字符，剔除非法符号 : \ / ? * [ ]）
 */
function sanitizeSheetName(name, index) {
  const cleaned = String(name || `Sheet${index + 1}`)
    .replace(/[:\\/?*[\]]/g, '_')
    .trim()
    .slice(0, 31);
  return cleaned || `Sheet${index + 1}`;
}

/**
 * 将多个文件打包为标准 PKZIP（STORE 模式，零异步开销，兼容所有表格软件）
 * @param {Array<{name: string, data: Uint8Array|string}>} files
 * @returns {Uint8Array}
 */
export function buildZipStore(files) {
  const entries = files.map((f) => {
    const nameBytes = ENC.encode(f.name);
    const dataBytes = typeof f.data === 'string' ? ENC.encode(f.data) : f.data;
    return {
      nameBytes,
      dataBytes,
      crc: crc32(dataBytes),
      offset: 0,
    };
  });

  let localTotal = 0;
  let cdTotal = 0;
  for (const e of entries) {
    e.offset = localTotal;
    localTotal += 30 + e.nameBytes.length + e.dataBytes.length;
    cdTotal += 46 + e.nameBytes.length;
  }

  const out = new Uint8Array(localTotal + cdTotal + 22);
  const view = new DataView(out.buffer);
  let pos = 0;

  // 1. Local File Headers + File Data
  for (const e of entries) {
    view.setUint32(pos, 0x04034b50, true);
    view.setUint16(pos + 4, 20, true); // version needed 2.0
    view.setUint16(pos + 6, 0x0800, true); // UTF-8 filename bit
    view.setUint16(pos + 8, 0, true); // method 0 = STORE
    view.setUint16(pos + 10, 0, true);
    view.setUint16(pos + 12, 0x21, true);
    view.setUint32(pos + 14, e.crc, true);
    view.setUint32(pos + 18, e.dataBytes.length, true);
    view.setUint32(pos + 22, e.dataBytes.length, true);
    view.setUint16(pos + 26, e.nameBytes.length, true);
    view.setUint16(pos + 28, 0, true);
    pos += 30;
    out.set(e.nameBytes, pos);
    pos += e.nameBytes.length;
    out.set(e.dataBytes, pos);
    pos += e.dataBytes.length;
  }

  const cdStart = pos;

  // 2. Central Directory
  for (const e of entries) {
    view.setUint32(pos, 0x02014b50, true);
    view.setUint16(pos + 4, 20, true);
    view.setUint16(pos + 6, 20, true);
    view.setUint16(pos + 8, 0x0800, true);
    view.setUint16(pos + 10, 0, true);
    view.setUint16(pos + 12, 0, true);
    view.setUint16(pos + 14, 0x21, true);
    view.setUint32(pos + 16, e.crc, true);
    view.setUint32(pos + 20, e.dataBytes.length, true);
    view.setUint32(pos + 24, e.dataBytes.length, true);
    view.setUint16(pos + 28, e.nameBytes.length, true);
    view.setUint16(pos + 30, 0, true);
    view.setUint16(pos + 32, 0, true);
    view.setUint16(pos + 34, 0, true);
    view.setUint16(pos + 36, 0, true);
    view.setUint32(pos + 38, 0, true);
    view.setUint32(pos + 42, e.offset, true);
    pos += 46;
    out.set(e.nameBytes, pos);
    pos += e.nameBytes.length;
  }

  // 3. End of Central Directory
  view.setUint32(pos, 0x06054b50, true);
  view.setUint16(pos + 4, 0, true);
  view.setUint16(pos + 6, 0, true);
  view.setUint16(pos + 8, entries.length, true);
  view.setUint16(pos + 10, entries.length, true);
  view.setUint32(pos + 12, cdTotal, true);
  view.setUint32(pos + 16, cdStart, true);
  view.setUint16(pos + 20, 0, true);

  return out;
}

/**
 * 生成标准 .xlsx 二进制字节流
 * @param {Array<{name: string, rows: Array<Array<string|number|null|undefined>>}>} sheets
 * @returns {Uint8Array}
 */
export function writeWorkbookXlsx(sheets) {
  if (!Array.isArray(sheets) || sheets.length === 0) {
    throw new Error('至少需要一个工作表才能生成 xlsx');
  }

  const usedNames = new Set();
  const safeSheets = sheets.map((s, idx) => {
    let base = sanitizeSheetName(s.name, idx);
    let candidate = base;
    let suffix = 2;
    while (usedNames.has(candidate.toLowerCase())) {
      const tag = `_${suffix++}`;
      candidate = base.slice(0, 31 - tag.length) + tag;
    }
    usedNames.add(candidate.toLowerCase());
    return { name: candidate, rows: s.rows || [] };
  });

  const files = [];

  const sheetOverrides = safeSheets
    .map(
      (_, i) =>
        `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`
    )
    .join('');

  files.push({
    name: '[Content_Types].xml',
    data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  <Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
  ${sheetOverrides}
</Types>`,
  });

  files.push({
    name: '_rels/.rels',
    data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`,
  });

  const wbSheetsXml = safeSheets
    .map(
      (s, i) =>
        `<sheet name="${escapeXml(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`
    )
    .join('');

  files.push({
    name: 'xl/workbook.xml',
    data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets>${wbSheetsXml}</sheets>
</workbook>`,
  });

  const wbRelsXml = safeSheets
    .map(
      (_, i) =>
        `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`
    )
    .join('');

  files.push({
    name: 'xl/_rels/workbook.xml.rels',
    data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  ${wbRelsXml}
  <Relationship Id="rId${safeSheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`,
  });

  files.push({
    name: 'xl/styles.xml',
    data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <fonts count="1"><font><sz val="11"/><name val="Calibri"/></font></fonts>
  <fills count="1"><fill><patternFill patternType="none"/></fill></fills>
  <borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>
  <cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
  <cellXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/></cellXfs>
</styleSheet>`,
  });

  for (let sIdx = 0; sIdx < safeSheets.length; sIdx += 1) {
    const rows = safeSheets[sIdx].rows;
    const rowXmlParts = [];
    for (let r = 0; r < rows.length; r += 1) {
      const row = rows[r] || [];
      const cellParts = [];
      for (let c = 0; c < row.length; c += 1) {
        const val = row[c];
        if (val === null || val === undefined || val === '') continue;
        const addr = `${colLetter(c)}${r + 1}`;
        if (typeof val === 'number' && Number.isFinite(val)) {
          cellParts.push(`<c r="${addr}"><v>${val}</v></c>`);
        } else {
          cellParts.push(
            `<c r="${addr}" t="inlineStr"><is><t xml:space="preserve">${escapeXml(String(val))}</t></is></c>`
          );
        }
      }
      rowXmlParts.push(`<row r="${r + 1}">${cellParts.join('')}</row>`);
    }

    files.push({
      name: `xl/worksheets/sheet${sIdx + 1}.xml`,
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetData>${rowXmlParts.join('')}</sheetData>
</worksheet>`,
    });
  }

  return buildZipStore(files);
}

/**
 * 使用内置 DecompressionStream 解压 deflate-raw 数据块
 */
async function inflateRaw(compressedBytes) {
  const ds = new DecompressionStream('deflate-raw');
  const writer = ds.writable.getWriter();
  writer.write(compressedBytes);
  writer.close();
  const ab = await new Response(ds.readable).arrayBuffer();
  return new Uint8Array(ab);
}

/**
 * 从 PKZIP 二进制读取所有条目（通过 Central Directory 定位，支持 WPS/Excel 流式 Data Descriptor）
 */
export async function readZipEntries(inputBuffer) {
  const bytes =
    inputBuffer instanceof Uint8Array
      ? inputBuffer
      : inputBuffer instanceof ArrayBuffer
        ? new Uint8Array(inputBuffer)
        : new Uint8Array(inputBuffer.buffer, inputBuffer.byteOffset, inputBuffer.byteLength);

  if (bytes.length < 22 || bytes[0] !== 0x50 || bytes[1] !== 0x4b) {
    throw new Error('文件不是有效的 .xlsx（ZIP 格式签名校验失败，若为旧版 .xls 请另存为 .xlsx）');
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let eocdPos = -1;
  const minSearch = Math.max(0, bytes.length - 65557);
  for (let i = bytes.length - 22; i >= minSearch; i -= 1) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocdPos = i;
      break;
    }
  }
  if (eocdPos === -1) {
    throw new Error('无法定位 xlsx 文件目录（EOCD 损坏）');
  }

  const totalEntries = view.getUint16(eocdPos + 10, true);
  let cdPos = view.getUint32(eocdPos + 16, true);
  const fileMap = new Map();

  for (let idx = 0; idx < totalEntries; idx += 1) {
    if (view.getUint32(cdPos, true) !== 0x02014b50) {
      throw new Error('xlsx 中央目录条目签名异常');
    }
    const method = view.getUint16(cdPos + 10, true);
    const compSize = view.getUint32(cdPos + 20, true);
    const nameLen = view.getUint16(cdPos + 28, true);
    const extraLen = view.getUint16(cdPos + 30, true);
    const commentLen = view.getUint16(cdPos + 32, true);
    const localOffset = view.getUint32(cdPos + 42, true);

    const name = DEC.decode(bytes.subarray(cdPos + 46, cdPos + 46 + nameLen));
    cdPos += 46 + nameLen + extraLen + commentLen;

    if (name.endsWith('/')) continue;

    if (view.getUint32(localOffset, true) !== 0x04034b50) {
      throw new Error(`xlsx 本地文件头损坏: ${name}`);
    }
    const lfNameLen = view.getUint16(localOffset + 26, true);
    const lfExtraLen = view.getUint16(localOffset + 28, true);
    const dataStart = localOffset + 30 + lfNameLen + lfExtraLen;
    const rawSlice = bytes.subarray(dataStart, dataStart + compSize);

    if (method === 0) {
      fileMap.set(name, rawSlice);
    } else if (method === 8) {
      fileMap.set(name, await inflateRaw(rawSlice));
    } else {
      throw new Error(`不支持的压缩算法 (${method}): ${name}`);
    }
  }

  return fileMap;
}

function extractAttr(tagAttrs, attrName) {
  const re = new RegExp(`(?:^|\\s)${attrName}\\s*=\\s*"([^"]*)"`);
  const m = re.exec(tagAttrs);
  return m ? unescapeXml(m[1]) : null;
}

function extractAllTextNodes(xmlFragment) {
  // 先剔除 Excel/WPS 拼音注音块 <rPh>...</rPh>，防止把拼音拼接到中文门店名后面
  const noPhonetic = xmlFragment.replace(/<rPh\b[\s\S]*?<\/rPh>/g, '');
  const parts = [];
  const tRe = /<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g;
  let m;
  while ((m = tRe.exec(noPhonetic)) !== null) {
    parts.push(unescapeXml(m[1]));
  }
  return parts.join('');
}

function parseSharedStrings(xmlText) {
  if (!xmlText) return [];
  const out = [];
  const siRe = /<si\b[^>]*>([\s\S]*?)<\/si>/g;
  let m;
  while ((m = siRe.exec(xmlText)) !== null) {
    out.push(extractAllTextNodes(m[1]));
  }
  return out;
}

/**
 * 解析 styles.xml，找出所有代表"日期格式"的 cellXfs 样式索引
 */
function parseDateStyleIndices(stylesXml) {
  const dateStyleSet = new Set();
  if (!stylesXml) return dateStyleSet;

  const dateNumFmtIds = new Set([
    14, 15, 16, 17, 18, 19, 20, 21, 22, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 45, 46, 47, 50, 51,
    52, 53, 54, 55, 56, 57, 58,
  ]);

  const numFmtRe = /<numFmt\b([^>]*)\/?>/g;
  let m;
  while ((m = numFmtRe.exec(stylesXml)) !== null) {
    const id = Number(extractAttr(m[1], 'numFmtId'));
    const code = extractAttr(m[1], 'formatCode') || '';
    const stripped = code.replace(/\[[^\]]*\]/g, '').replace(/"[^"]*"/g, '');
    if (Number.isFinite(id) && (/[ymdYMD]/.test(stripped) || /[年月日号]/.test(code))) {
      dateNumFmtIds.add(id);
    }
  }

  const cellXfsMatch = /<cellXfs\b[^>]*>([\s\S]*?)<\/cellXfs>/.exec(stylesXml);
  if (cellXfsMatch) {
    const xfRe = /<xf\b([^>]*?)(?:\/>|>[\s\S]*?<\/xf>)/g;
    let idx = 0;
    let xm;
    while ((xm = xfRe.exec(cellXfsMatch[1])) !== null) {
      const fmtId = Number(extractAttr(xm[1], 'numFmtId'));
      const applyNumFmt = extractAttr(xm[1], 'applyNumberFormat');
      if (dateNumFmtIds.has(fmtId) && applyNumFmt !== '0') {
        dateStyleSet.add(idx);
      }
      idx += 1;
    }
  }

  return dateStyleSet;
}

/**
 * Excel 序列号转 YYYY-MM-DD（Excel 1900 日期系统基准为 1899-12-30）
 */
export function excelSerialToDateStr(serial) {
  const days = Math.floor(Number(serial));
  if (!Number.isFinite(days) || days < 20000 || days > 80000) return null;
  const epochMs = Date.UTC(1899, 11, 30) + days * 86400000;
  const d = new Date(epochMs);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const da = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${da}`;
}

function parseWorksheetRows(sheetXml, sharedStrings, dateStyleSet) {
  const rows = [];
  const rowRe = /<row\b([^>]*)>([\s\S]*?)<\/row>/g;
  let rm;
  let nextRowIdx = 0;

  while ((rm = rowRe.exec(sheetXml)) !== null) {
    const rAttr = extractAttr(rm[1], 'r');
    const rowIdx = rAttr ? Math.max(0, Number(rAttr) - 1) : nextRowIdx;
    nextRowIdx = rowIdx + 1;

    const rowArr = rows[rowIdx] || [];
    const cellRe = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g;
    let cm;
    let nextColIdx = 0;

    while ((cm = cellRe.exec(rm[2])) !== null) {
      const cAttrs = cm[1];
      const inner = cm[2] || '';
      const addr = extractAttr(cAttrs, 'r');
      let colIdx = nextColIdx;
      if (addr) {
        const lm = /^([A-Za-z]+)/.exec(addr);
        if (lm) colIdx = letterToCol(lm[1]);
      }
      nextColIdx = colIdx + 1;

      if (!inner) continue;
      const cellType = extractAttr(cAttrs, 't') || '';
      const styleIdx = Number(extractAttr(cAttrs, 's'));

      let val = '';
      if (cellType === 'inlineStr') {
        val = extractAllTextNodes(inner);
      } else {
        const vm = /<v(?:\s[^>]*)?>([\s\S]*?)<\/v>/.exec(inner);
        const rawV = vm ? unescapeXml(vm[1]) : '';
        if (cellType === 's') {
          const sIdx = Number(rawV);
          val = sharedStrings[sIdx] ?? '';
        } else if (cellType === 'str' || cellType === 'e') {
          val = rawV;
        } else if (cellType === 'b') {
          val = rawV === '1' ? 'TRUE' : 'FALSE';
        } else if (rawV !== '') {
          const num = Number(rawV);
          if (Number.isFinite(num)) {
            if (dateStyleSet.has(styleIdx)) {
              val = excelSerialToDateStr(num) ?? num;
            } else {
              val = num;
            }
          } else {
            val = rawV;
          }
        }
      }

      rowArr[colIdx] = val;
    }

    rows[rowIdx] = rowArr;
  }

  // 将稀疏空洞规范化为空串 ''
  for (let r = 0; r < rows.length; r += 1) {
    if (!rows[r]) {
      rows[r] = [];
    } else {
      for (let c = 0; c < rows[r].length; c += 1) {
        if (rows[r][c] === undefined) rows[r][c] = '';
      }
    }
  }

  return rows;
}

/**
 * 读取 .xlsx 二进制缓冲区，返回所有工作表的二维单元格网格
 * @param {ArrayBuffer|Uint8Array} buffer
 * @returns {Promise<{ sheets: Array<{ name: string, rows: Array<Array<string|number>> }> }>}
 */
export async function readWorkbookXlsx(buffer) {
  const entries = await readZipEntries(buffer);
  const getText = (p) => (entries.has(p) ? DEC.decode(entries.get(p)) : null);

  const workbookXml = getText('xl/workbook.xml');
  if (!workbookXml) {
    throw new Error('xlsx 中缺少 xl/workbook.xml');
  }

  const relsXml = getText('xl/_rels/workbook.xml.rels') || '';
  const relTargetById = new Map();
  const relRe = /<Relationship\b([^>]*)\/?>/g;
  let m;
  while ((m = relRe.exec(relsXml)) !== null) {
    const id = extractAttr(m[1], 'Id');
    const target = extractAttr(m[1], 'Target');
    if (id && target) {
      const normalizedPath = target.startsWith('/')
        ? target.slice(1)
        : target.startsWith('xl/')
          ? target
          : `xl/${target}`;
      relTargetById.set(id, normalizedPath);
    }
  }

  const sharedStrings = parseSharedStrings(getText('xl/sharedStrings.xml'));
  const dateStyleSet = parseDateStyleIndices(getText('xl/styles.xml'));

  const sheets = [];
  const sheetTagRe = /<sheet\b([^>]*)\/?>/g;
  let sm;
  let fallbackIdx = 1;
  while ((sm = sheetTagRe.exec(workbookXml)) !== null) {
    const name = extractAttr(sm[1], 'name') || `Sheet${fallbackIdx}`;
    const rId = extractAttr(sm[1], 'r:id') || extractAttr(sm[1], 'id');
    const path =
      (rId && relTargetById.get(rId)) || `xl/worksheets/sheet${fallbackIdx}.xml`;
    fallbackIdx += 1;

    const sheetXml = getText(path);
    if (!sheetXml) continue;
    sheets.push({
      name,
      rows: parseWorksheetRows(sheetXml, sharedStrings, dateStyleSet),
    });
  }

  return { sheets };
}

/**
 * 将上传的聊天导出 xlsx 转换为可供规则引擎解析的纯文本（spec §4.11）
 */
export function workbookToPlainText(workbook) {
  const chunks = [];
  for (const sheet of workbook?.sheets || []) {
    for (const row of sheet.rows || []) {
      const nonEmpty = (row || [])
        .map((c) => String(c ?? '').trim())
        .filter(Boolean);
      if (nonEmpty.length > 0) {
        chunks.push(nonEmpty.join(' '));
      }
    }
  }
  return chunks.join('\n');
}
