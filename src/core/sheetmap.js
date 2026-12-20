/**
 * 目标表 .xlsx 结构自动采集器与映射过期检测（审计修复 #9、#10、#14）
 * 支持：
 *   - 自动识别 4 张目标工作表（试飞 / 1min视频 / 回访 / 神访演练），也允许人工重映射工作表名
 *   - 自动定位表头行与门店名称列、动态读取门店行序 row_order（绝不写死 26 行）
 *   - 识别各类表头日期（"12月16号"、"12月16日"、"2026-12-16"、"12/16"、"12-16"、Excel 日期序列）
 *   - 跨年自动推算完整日期键 YYYY-MM-DD（如 12月31号 -> 1月1号 年份自动 +1）
 *   - 门店行名与当前系统门店名单对齐校验 + 智能改名对齐建议（解决 spec Q7 / 用例 23）
 *   - 映射过期检测（任一工作表 max_date < 今日北京时间 -> 显著告警）
 */

import { METRIC_KEYS } from './constants.js';
import { addDays, cnDateLabel, colLetter } from './date.js';
import { normKey } from './normalize.js';
import { excelSerialToDateStr } from './xlsx.js';

const SHEET_MATCH_RULES = [
  { metric: 'trial_flight', label: '试飞', test: (n) => n === '试飞' || n.includes('试飞') },
  {
    metric: 'video_1min',
    label: '1min视频',
    test: (n) => /1\s*min|1\s*分钟|一分钟|短视频/i.test(n),
  },
  { metric: 'revisit', label: '回访', test: (n) => n === '回访' || n.includes('回访') },
  {
    metric: 'mystery_drill',
    label: '神访演练',
    test: (n) => n.includes('神访') || n.includes('演练') || n.includes('神秘'),
  },
];

const SUMMARY_ROW_RE = /^(?:合计|总计|汇总|平均|均值|完成率|达成率|小计)|^(?:total|sum)\b/i;

/**
 * 解析表头单个单元格是否为日期，返回 { year: number|null, month: number, day: number, label: string } 或 null
 */
export function parseHeaderDateCell(cellVal) {
  if (cellVal === null || cellVal === undefined || cellVal === '') return null;

  // 若是尚未被样式识别的纯数字且落在合理近期 Excel 日期序列区间（2020-01-01 ~ 2035-12-31: 43831 ~ 49674）
  if (typeof cellVal === 'number') {
    if (Number.isInteger(cellVal) && cellVal >= 43831 && cellVal <= 49674) {
      const iso = excelSerialToDateStr(cellVal);
      if (iso) {
        const [, y, m, d] = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
        return {
          year: Number(y),
          month: Number(m),
          day: Number(d),
          label: `${Number(m)}月${Number(d)}号`,
        };
      }
    }
    return null;
  }

  const s = String(cellVal).trim();
  if (!s || s.length > 24) return null;
  // 排除包含"周汇总/合计/目标"等汇总列标题
  if (/汇总|合计|完成|达成|目标|均值|平均|周/.test(s)) return null;

  // 1. 带年份完整日期：2026-12-16 / 2026/12/16 / 2026年12月16号 / 2026.12.16
  let m = /^(20\d{2})\s*[年\-/.]\s*(0?[1-9]|1[0-2])\s*[月\-/.]\s*(0?[1-9]|[12]\d|3[01])\s*[日号]?$/.exec(s);
  if (m) {
    return {
      year: Number(m[1]),
      month: Number(m[2]),
      day: Number(m[3]),
      label: s.includes('月') ? s : `${Number(m[2])}月${Number(m[3])}号`,
    };
  }

  // 2. 中文月日：12月16号 / 12月16日 / 12月16
  m = /^(0?[1-9]|1[0-2])\s*月\s*(0?[1-9]|[12]\d|3[01])\s*[日号]?$/.exec(s);
  if (m) {
    return { year: null, month: Number(m[1]), day: Number(m[2]), label: s };
  }

  // 3. 斜杠/横杠/点月日：12/16 / 12-16 / 12.16
  m = /^(0?[1-9]|1[0-2])\s*[/\-.]\s*(0?[1-9]|[12]\d|3[01])$/.exec(s);
  if (m) {
    return { year: null, month: Number(m[1]), day: Number(m[2]), label: s };
  }

  return null;
}

/**
 * 为从左向右排列的日期表头推断年份，支持跨年（12月 -> 1月 年份自动 +1）
 * @param {Array<{col: number, year: number|null, month: number, day: number, label: string}>} rawDateCols
 * @param {{ today?: string, baseYear?: number }} [opts]
 */
export function resolveCrossYearDates(rawDateCols, opts = {}) {
  if (!rawDateCols || rawDateCols.length === 0) return {};

  const today = opts.today || '2026-12-17';
  const todayYear = Number(today.slice(0, 4)) || 2026;
  const maxAllowedFuture = addDays(today, 90);

  // 计算每列的相对年份偏移 offset（每当无显式年份且 month < prevMonth 时跨年 +1）
  const offsets = [];
  let relOffset = 0;
  let explicitAnchor = null;

  for (let i = 0; i < rawDateCols.length; i += 1) {
    const cur = rawDateCols[i];
    if (i > 0 && cur.month < rawDateCols[i - 1].month) {
      relOffset += 1;
    }
    offsets.push(relOffset);
    if (cur.year !== null && explicitAnchor === null) {
      explicitAnchor = { index: i, year: cur.year, offsetAtAnchor: relOffset };
    }
  }

  let startYear;
  if (typeof opts.baseYear === 'number' && Number.isFinite(opts.baseYear)) {
    startYear = opts.baseYear;
  } else if (explicitAnchor) {
    startYear = explicitAnchor.year - explicitAnchor.offsetAtAnchor;
  } else {
    // 无显式年份时：选择使最后一列日期 <= today + 90天 的最大起始年份
    const lastIdx = rawDateCols.length - 1;
    const lastCol = rawDateCols[lastIdx];
    const lastOffset = offsets[lastIdx];
    let candidateStart = todayYear - lastOffset + 1;
    while (candidateStart > 2020) {
      const endY = candidateStart + lastOffset;
      const endDateStr = `${endY}-${String(lastCol.month).padStart(2, '0')}-${String(lastCol.day).padStart(2, '0')}`;
      if (endDateStr <= maxAllowedFuture) break;
      candidateStart -= 1;
    }
    startYear = candidateStart;
  }

  const dateCols = {};
  for (let i = 0; i < rawDateCols.length; i += 1) {
    const item = rawDateCols[i];
    const y = item.year !== null ? item.year : startYear + offsets[i];
    const fullDate = `${y}-${String(item.month).padStart(2, '0')}-${String(item.day).padStart(2, '0')}`;
    dateCols[fullDate] = {
      col: item.col,
      letter: colLetter(item.col),
      label: item.label || cnDateLabel(fullDate),
    };
  }

  return dateCols;
}

/**
 * 分析单张工作表的网格，定位表头行、门店名称列、门店行序与全部日期列
 */
export function analyzeSingleWorksheet(sheet, stores = [], opts = {}) {
  const rows = sheet?.rows || [];
  const maxHeaderScan = Math.min(12, rows.length);

  let bestHeaderRow = 0;
  let bestDateHits = [];

  for (let r = 0; r < maxHeaderScan; r += 1) {
    const row = rows[r] || [];
    const hits = [];
    for (let c = 0; c < row.length; c += 1) {
      const parsed = parseHeaderDateCell(row[c]);
      if (parsed) {
        hits.push({ col: c, ...parsed });
      }
    }
    if (hits.length > bestDateHits.length) {
      bestDateHits = hits;
      bestHeaderRow = r;
    }
  }

  // 在前 6 列且位于首个日期列左侧的列中寻找门店名称列
  const firstDateCol = bestDateHits.length > 0 ? bestDateHits[0].col : 8;
  const maxNameCol = Math.min(6, Math.max(1, firstDateCol));
  const storeNormKeys = new Set();
  for (const s of stores || []) {
    if (s.name) storeNormKeys.add(normKey(s.name));
    if (s.short_name) storeNormKeys.add(normKey(s.short_name));
  }

  let bestNameCol = 0;
  let bestNameScore = -1;

  for (let c = 0; c < maxNameCol; c += 1) {
    let score = 0;
    for (let r = bestHeaderRow + 1; r < rows.length; r += 1) {
      const cell = String(rows[r]?.[c] ?? '').trim();
      if (!cell) continue;
      if (SUMMARY_ROW_RE.test(cell)) break;
      const nk = normKey(cell);
      if (storeNormKeys.has(nk)) score += 5;
      else if (/demo|示例|店|俱乐部|星光|阳光|中心城|旗舰|滨河|天街/i.test(cell)) score += 3;
      else if (cell.length >= 3 && !/^\d+$/.test(cell)) score += 1;
    }
    if (score > bestNameScore) {
      bestNameScore = score;
      bestNameCol = c;
    }
  }

  // 提取门店行序 row_order（从表头下一行起，遇到汇总行或连续空行即停止）
  const rowOrder = [];
  let firstDataRow = bestHeaderRow + 2; // 1 基行号
  let started = false;
  let emptyStreak = 0;

  for (let r = bestHeaderRow + 1; r < rows.length; r += 1) {
    const val = String(rows[r]?.[bestNameCol] ?? '').trim();
    if (!val) {
      if (started) {
        emptyStreak += 1;
        if (emptyStreak >= 2) break;
      }
      continue;
    }
    if (SUMMARY_ROW_RE.test(val)) break;
    // 跳过明显的表头子标题行（如 "门店名称" / "店铺"）
    if (!started && /^(?:门店|门店名称|店铺|店铺名称|体验店)$/.test(val)) {
      continue;
    }
    if (!started) {
      started = true;
      firstDataRow = r + 1; // 1 基行号
    }
    emptyStreak = 0;
    rowOrder.push(val);
  }

  const dateCols = resolveCrossYearDates(bestDateHits, opts);
  const allDates = Object.keys(dateCols).sort();
  const maxDate = allDates.length > 0 ? allDates[allDates.length - 1] : null;
  const minDate = allDates.length > 0 ? allDates[0] : null;

  // 识别元数据列（分组/督导、门店、目标、合计、完成度）及每日数据列范围（全由表头特征动态定位，不写死列号）
  const headerRowArr = rows[bestHeaderRow] || [];
  let targetCol = null;
  let totalCol = null;
  let completionCol = null;
  for (let c = bestNameCol + 1; c < firstDateCol; c += 1) {
    const label = String(headerRowArr[c] ?? '').replace(/\s+/g, '');
    if (!label) continue;
    if (targetCol === null && label.includes('目标')) targetCol = c;
    else if (totalCol === null && (label.includes('合计') || label.includes('总计'))) totalCol = c;
    else if (completionCol === null && (label.includes('完成度') || label.includes('完成率') || label.includes('达成率'))) {
      completionCol = c;
    }
  }

  // 若门店列左侧有分组/督导列（兼容合并单元格：仅每组首行有值，向下填充）
  const groupCol = bestNameCol > 0 ? bestNameCol - 1 : null;
  const rowGroups = [];
  if (groupCol !== null) {
    let curGroup = '';
    for (let i = 0; i < rowOrder.length; i += 1) {
      const rIdx = firstDataRow - 1 + i;
      const gVal = String(rows[rIdx]?.[groupCol] ?? '').trim();
      if (gVal) curGroup = gVal;
      rowGroups.push({ rowName: rowOrder[i], group: curGroup });
    }
  }

  const firstDateHit = bestDateHits.length > 0 ? bestDateHits[0] : null;
  const lastDateHit = bestDateHits.length > 0 ? bestDateHits[bestDateHits.length - 1] : null;
  const metaCols = {
    group_col: groupCol,
    group_letter: groupCol !== null ? colLetter(groupCol) : null,
    name_col: bestNameCol,
    name_letter: colLetter(bestNameCol),
    target_col: targetCol,
    target_letter: targetCol !== null ? colLetter(targetCol) : null,
    total_col: totalCol,
    total_letter: totalCol !== null ? colLetter(totalCol) : null,
    completion_col: completionCol,
    completion_letter: completionCol !== null ? colLetter(completionCol) : null,
    first_date_col: firstDateHit ? firstDateHit.col : null,
    first_date_letter: firstDateHit ? colLetter(firstDateHit.col) : null,
    last_date_col: lastDateHit ? lastDateHit.col : null,
    last_date_letter: lastDateHit ? colLetter(lastDateHit.col) : null,
  };

  return {
    sheet_name: sheet.name,
    header_row: bestHeaderRow + 1,
    first_data_row: firstDataRow,
    name_col: bestNameCol,
    meta_cols: metaCols,
    row_order: rowOrder,
    row_groups: rowGroups,
    date_cols: dateCols,
    date_count: allDates.length,
    min_date: minDate,
    max_date: maxDate,
  };
}

/**
 * 为表格中未精确匹配系统门店全称的行名生成智能对齐建议（例如 "示例俱乐部" -> "示例品牌体验俱乐部(湖滨路店)"）
 */
export function suggestStoreAlignments(rowOrder = [], stores = []) {
  const exactNames = new Set((stores || []).map((s) => s.name));
  const unmatchedRows = [];

  for (const rowName of rowOrder) {
    if (exactNames.has(rowName)) continue;
    const rowNk = normKey(rowName);

    let suggestedStore = null;
    let bestScore = 0;

    for (const s of stores || []) {
      const candStrings = [
        s.name,
        s.short_name,
        ...(s.aliases || []).map((a) => a.text || a),
      ].filter(Boolean);

      for (const c of candStrings) {
        const ck = normKey(c);
        if (!ck || ck.length < 2) continue;
        if (ck === rowNk) {
          suggestedStore = s;
          bestScore = 100;
          break;
        }
        if (rowNk.includes(ck) || ck.includes(rowNk)) {
          const score = Math.min(ck.length, rowNk.length);
          if (score > bestScore) {
            bestScore = score;
            suggestedStore = s;
          }
        }
      }
      if (bestScore === 100) break;
    }

    unmatchedRows.push({
      rowName,
      suggestedStoreId: suggestedStore ? suggestedStore.id : null,
      suggestedStoreName: suggestedStore ? suggestedStore.name : null,
      suggestedShortName: suggestedStore ? suggestedStore.short_name : null,
    });
  }

  return unmatchedRows;
}

/**
 * 检查整个目标表工作簿，自动匹配四张目标工作表并产出完整预览诊断
 */
export function inspectTargetWorkbook(workbook, options = {}) {
  const today = options.today || '2026-12-17';
  const stores = options.stores || [];
  const fileName = options.fileName || '每日定式工作.xlsx';
  const sheetOverrides = options.sheetOverrides || {}; // { [metric]: sheetName }

  const wbSheets = workbook?.sheets || [];
  const availableSheetNames = wbSheets.map((s) => s.name);

  const matchedSheets = [];
  const missingMetrics = [];

  for (const rule of SHEET_MATCH_RULES) {
    const forcedName = sheetOverrides[rule.metric];
    let targetSheet = forcedName
      ? wbSheets.find((s) => s.name === forcedName)
      : wbSheets.find((s) => rule.test(s.name.trim()));

    if (!targetSheet) {
      missingMetrics.push({ metric: rule.metric, label: rule.label });
      continue;
    }

    const analysis = analyzeSingleWorksheet(targetSheet, stores, {
      today,
      baseYear: options.baseYear,
    });
    matchedSheets.push({
      metric: rule.metric,
      metricLabel: rule.label,
      ...analysis,
    });
  }

  const primaryRowOrder = matchedSheets[0]?.row_order || [];
  const rowOrderConsistent = matchedSheets.every(
    (s) =>
      s.row_order.length === primaryRowOrder.length &&
      s.row_order.every((name, idx) => name === primaryRowOrder[idx])
  );

  const alignments = suggestStoreAlignments(primaryRowOrder, stores);

  // 若工作簿含汇总表（如「汇总」），提取门店行序与分组/督导映射（向下填充合并单元格）
  const summarySheet = wbSheets.find((s) => s.name.trim() === '汇总' || s.name.includes('汇总'));
  const summaryGroups = [];
  if (summarySheet && summarySheet.rows?.length > 1) {
    let curGroup = '';
    for (let r = 1; r < summarySheet.rows.length; r += 1) {
      const gVal = String(summarySheet.rows[r]?.[0] ?? '').trim();
      const sName = String(summarySheet.rows[r]?.[1] ?? '').trim();
      if (gVal) curGroup = gVal;
      if (!sName) continue;
      if (SUMMARY_ROW_RE.test(sName)) break;
      summaryGroups.push({ rowName: sName, supervisor: curGroup });
    }
  }

  return {
    ok: missingMetrics.length === 0 && matchedSheets.every((s) => s.row_order.length > 0),
    fileName,
    today,
    availableSheetNames,
    matchedSheets,
    missingMetrics,
    rowOrderConsistent,
    alignments,
    summaryGroups,
  };
}

/**
 * 从预览诊断结果正式构建持久化 SheetMap 对象
 */
export function buildSheetMapFromInspection(inspection) {
  if (!inspection || inspection.missingMetrics?.length > 0) {
    throw new Error(
      `无法生成映射：未找到工作表 ${inspection?.missingMetrics?.map((m) => m.label).join('、') || ''}`
    );
  }
  const first = inspection.matchedSheets[0];
  return {
    provisional: false,
    source: 'xlsx',
    file_name: inspection.fileName,
    captured_at: inspection.today,
    header_row: first?.header_row || 1,
    first_data_row: first?.first_data_row || 2,
    sheets: inspection.matchedSheets.map((s) => ({
      metric: s.metric,
      sheet_name: s.sheet_name,
      meta_cols: s.meta_cols ? { ...s.meta_cols } : null,
      row_order: [...s.row_order],
      date_cols: { ...s.date_cols },
      max_date: s.max_date,
    })),
  };
}

/**
 * 检查当前 SheetMap 是否处于占位或已过期状态（审计修复 #9、#10）
 */
export function checkSheetMapExpiry(sheetMap, todayStr) {
  if (!sheetMap || sheetMap.provisional) {
    return {
      provisional: true,
      expired: false,
      minMaxDate: null,
      message:
        '当前使用 spec 附录 A.2 占位映射（未采集目标表，无任何日期列号）—— 请在「设置 → 目标表映射」上传目标表 xlsx 生成正式映射。',
    };
  }

  const maxDates = (sheetMap.sheets || [])
    .map((s) => s.max_date)
    .filter(Boolean)
    .sort();

  const minMaxDate = maxDates.length > 0 ? maxDates[0] : null;
  if (!minMaxDate || (todayStr && minMaxDate < todayStr)) {
    return {
      provisional: false,
      expired: true,
      minMaxDate,
      message: minMaxDate
        ? `目标表映射已过期（映射中最大日期为 ${minMaxDate}，早于当前数据日期 ${todayStr}）。请从金山文档重新导出最新 xlsx 并上传更新映射。`
        : '目标表映射中未识别到任何日期列，请重新上传目标表 xlsx。',
    };
  }

  // 验证 4 个指标表是否齐全
  const presentMetrics = new Set((sheetMap.sheets || []).map((s) => s.metric));
  const missing = METRIC_KEYS.filter((k) => !presentMetrics.has(k));
  if (missing.length > 0) {
    return {
      provisional: false,
      expired: true,
      minMaxDate,
      message: `目标表映射缺少指标工作表（${missing.join(', ')}），请重新导入完整 xlsx。`,
    };
  }

  return {
    provisional: false,
    expired: false,
    minMaxDate,
    message: '',
  };
}
