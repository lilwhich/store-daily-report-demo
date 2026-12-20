/**
 * 单日回填列构建与多日批量回填连续列段分组（审计修复 #1、#9、#10、#13、#14）
 * 纯函数模块：
 *   - 行数与行序 100% 来自 sheetMap.sheets[i].row_order（绝不写死 26 行）
 *   - 用户界面只给 Excel 列字母 + 起始单元格地址（如 AB2 / JT2）+ 列头日期，不暴露 0 基列号
 *   - 批量回填按 col 严格连续（col === prev.col + 1）分组为多个连续矩形段，跳过周汇总列，绝不覆写非日期列
 *   - 复制内容仅含纯整数（单列 \n 分隔；多列段行内 \t、行间 \n）
 */

import { DEFAULT_METRICS } from './constants.js';
import { cnDateLabel, colLetter, enumerateDates } from './date.js';
import { normKey } from './normalize.js';

const METRIC_META = new Map(DEFAULT_METRICS.map((m) => [m.key, m]));

/**
 * 计算数值序列的确定性哈希（FNV-1a 32-bit），用于检测打卡后数据是否被再次改动
 */
export function valuesHash(valuesArray) {
  const str = (valuesArray || []).join(',');
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i += 1) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

/**
 * 将表格行名定位到 Store 实体（优先全称完全相等，其次忽略中英文括号/空格的规范化全称相等）
 */
export function buildRowNameToStoreMap(stores = []) {
  const exactMap = new Map();
  const normMap = new Map();
  for (const s of stores || []) {
    exactMap.set(s.name, s);
    normMap.set(normKey(s.name), s);
  }
  return {
    resolve(rowName) {
      if (exactMap.has(rowName)) return { store: exactMap.get(rowName), exact: true };
      const nk = normKey(rowName);
      if (normMap.has(nk)) return { store: normMap.get(nk), exact: false };
      return { store: null, exact: false };
    },
  };
}

/**
 * 构建指定日期的四张工作表回填卡片数据
 * @param {string} dateStr "YYYY-MM-DD"
 * @param {object} sheetMap
 * @param {Array} recordsForDate 当日台账记录（引用 store_id）
 * @param {Array} stores 门店列表
 * @param {Array} [fillStatusesForDate] 当日打卡记录
 */
export function buildSingleDayFill(
  dateStr,
  sheetMap,
  recordsForDate = [],
  stores = [],
  fillStatusesForDate = []
) {
  const recByStoreId = new Map((recordsForDate || []).map((r) => [r.store_id, r]));
  const fillByMetric = new Map((fillStatusesForDate || []).map((f) => [f.metric, f]));
  const resolver = buildRowNameToStoreMap(stores);
  const firstDataRow = Number(sheetMap?.first_data_row) || 2;
  const isProvisional = Boolean(sheetMap?.provisional);

  return (sheetMap?.sheets || []).map((sheet) => {
    const meta = METRIC_META.get(sheet.metric) || { name: sheet.metric, color: '#2563eb' };
    const rowOrder = sheet.row_order || [];
    const values = [];
    const previewRows = [];
    const unmatchedRowNames = [];

    for (let idx = 0; idx < rowOrder.length; idx += 1) {
      const rowName = rowOrder[idx];
      const { store } = resolver.resolve(rowName);
      let val = 0;
      let reported = false;
      let src = 'zero';

      if (!store) {
        unmatchedRowNames.push(rowName);
      } else {
        const rec = recByStoreId.get(store.id);
        if (rec) {
          val = Math.max(0, Math.floor(Number(rec.values?.[sheet.metric]) || 0));
          reported = Boolean(rec.reported);
          src = rec.src?.[sheet.metric] || 'zero';
        }
      }

      values.push(val);
      previewRows.push({
        rowNumber: firstDataRow + idx,
        rowName,
        shortName: store ? store.short_name : '⚠️ 未对齐门店',
        storeMatched: Boolean(store),
        value: val,
        reported,
        src,
      });
    }

    const tsv = values.join('\n');
    const hash = valuesHash(values);
    const savedStatus = fillByMetric.get(sheet.metric);
    const isFilled = Boolean(savedStatus?.filled);
    const isStale = Boolean(isFilled && savedStatus.values_hash && savedStatus.values_hash !== hash);

    const colEntry = !isProvisional && sheet.date_cols ? sheet.date_cols[dateStr] || null : null;
    let colStatus = 'ready';
    let warning = '';
    let letter = null;
    let startCell = null;
    let endCell = null;
    let headerLabel = cnDateLabel(dateStr);

    if (isProvisional) {
      colStatus = 'provisional';
      warning = '当前为 spec 附录 A.2 占位行序，未采集目标表，暂无列地址（禁止盲粘，请核对目标表行序或先导入目标表 xlsx）';
    } else if (!colEntry) {
      colStatus = 'missing_date';
      warning = `目标表「${sheet.sheet_name}」中还没有 ${cnDateLabel(dateStr)}（${dateStr}）这一列，请先在金山在线表格新增该日期列并重新导入 xlsx 更新映射`;
    } else {
      letter = colEntry.letter || colLetter(colEntry.col);
      startCell = `${letter}${firstDataRow}`;
      endCell = `${letter}${firstDataRow + Math.max(0, rowOrder.length - 1)}`;
      headerLabel = colEntry.label || headerLabel;
    }

    return {
      metric: sheet.metric,
      metricName: meta.name,
      color: meta.color,
      sheetName: sheet.sheet_name,
      rowCount: rowOrder.length,
      colStatus, // 'ready' | 'missing_date' | 'provisional'
      warning,
      letter,
      startCell,
      endCell,
      headerLabel,
      values,
      tsv,
      hash,
      previewRows,
      unmatchedRowNames,
      filled: isFilled && !isStale,
      filledRaw: isFilled,
      stale: isStale,
      filledAt: savedStatus?.filled_at || '',
    };
  });
}

/**
 * 构建多日批量回填的"连续列段"（审计修复 #1，spec §9 用例 22）
 * 遇到周汇总列等非日期列导致列号跳号时，自动断开为多个连续矩形段，每段独立给出 startCell 与 TSV。
 *
 * @param {string} startDate "YYYY-MM-DD"
 * @param {string} endDate "YYYY-MM-DD"
 * @param {object} sheetMap
 * @param {Array} allRecords 区间内的全部台账记录
 * @param {Array} stores
 */
export function buildBatchFillSegments(startDate, endDate, sheetMap, allRecords = [], stores = []) {
  const dates = enumerateDates(startDate, endDate);
  const recMap = new Map(); // "${date}|${store_id}" -> record
  for (const r of allRecords || []) {
    recMap.set(`${r.record_date}|${r.store_id}`, r);
  }

  const resolver = buildRowNameToStoreMap(stores);
  const firstDataRow = Number(sheetMap?.first_data_row) || 2;
  const isProvisional = Boolean(sheetMap?.provisional);

  return (sheetMap?.sheets || []).map((sheet) => {
    const meta = METRIC_META.get(sheet.metric) || { name: sheet.metric, color: '#2563eb' };
    const rowOrder = sheet.row_order || [];

    if (isProvisional) {
      return {
        metric: sheet.metric,
        metricName: meta.name,
        color: meta.color,
        sheetName: sheet.sheet_name,
        provisional: true,
        rowCount: rowOrder.length,
        segments: [],
        missingDates: dates,
        warning: '占位映射无日期列坐标，无法执行按列段批量粘贴，请先上传目标表 xlsx 生成映射。',
      };
    }

    const foundCols = [];
    const missingDates = [];

    for (const d of dates) {
      const info = sheet.date_cols?.[d];
      if (!info) {
        missingDates.push(d);
      } else {
        foundCols.push({
          date: d,
          col: info.col,
          letter: info.letter || colLetter(info.col),
          label: info.label || cnDateLabel(d),
        });
      }
    }

    // 按实际物理列索引升序排列
    foundCols.sort((a, b) => a.col - b.col);

    // 按 col === prev.col + 1 切分为连续列段（跳过中间周汇总/非日期列）
    const rawSegments = [];
    for (const item of foundCols) {
      const lastSeg = rawSegments[rawSegments.length - 1];
      if (lastSeg && item.col === lastSeg[lastSeg.length - 1].col + 1) {
        lastSeg.push(item);
      } else {
        rawSegments.push([item]);
      }
    }

    const segments = rawSegments.map((cols, segIdx) => {
      const firstCol = cols[0];
      const lastCol = cols[cols.length - 1];
      const startCell = `${firstCol.letter}${firstDataRow}`;
      const endCell = `${lastCol.letter}${firstDataRow + Math.max(0, rowOrder.length - 1)}`;

      // 构建 N 行 × k 列 矩形纯数字矩阵
      const matrix = rowOrder.map((rowName) => {
        const { store } = resolver.resolve(rowName);
        return cols.map((c) => {
          if (!store) return 0;
          const rec = recMap.get(`${c.date}|${store.id}`);
          return rec ? Math.max(0, Math.floor(Number(rec.values?.[sheet.metric]) || 0)) : 0;
        });
      });

      const tsv = matrix.map((row) => row.join('\t')).join('\n');

      return {
        segmentIndex: segIdx + 1,
        colCount: cols.length,
        rowCount: rowOrder.length,
        startCell,
        endCell,
        startLetter: firstCol.letter,
        endLetter: lastCol.letter,
        startDate: firstCol.date,
        endDate: lastCol.date,
        startLabel: firstCol.label,
        endLabel: lastCol.label,
        dates: cols.map((c) => c.date),
        labels: cols.map((c) => c.label),
        letters: cols.map((c) => c.letter),
        matrix,
        tsv,
      };
    });

    return {
      metric: sheet.metric,
      metricName: meta.name,
      color: meta.color,
      sheetName: sheet.sheet_name,
      provisional: false,
      rowCount: rowOrder.length,
      segments,
      missingDates,
      skippedGapCount: Math.max(0, segments.length - 1),
      warning:
        missingDates.length > 0
          ? `其中 ${missingDates.map(cnDateLabel).join('、')} 在目标表中尚无对应列，已自动排除`
          : '',
    };
  });
}
