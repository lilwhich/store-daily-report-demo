/**
 * 全景数据看板纯函数聚合模块（src/core/dashboard.js）
 * 聚合系统全部维度数据：日报台账、门店×日期矩阵、四表回填打卡状态、督导汇总、
 * 门店与微信名绑定全景、异常告警、冲突与审计日志、分析快照与映射/同步健康度。
 * 严格纯函数：零 DOM / 零 window / 零 fetch / 零存储副作用。
 */

import { DEFAULT_METRICS, METRIC_KEYS } from './constants.js';
import { addDays, enumerateDates } from './date.js';
import { analyzeLedger, formatRatePercent, isEffectiveReportRecord } from './analysis.js';
import { buildSingleDayFill } from './fill.js';
import { checkSheetMapExpiry } from './sheetmap.js';

const METRIC_META = Object.freeze(
  Object.fromEntries(DEFAULT_METRICS.map((m) => [m.key, m]))
);

/**
 * 判定审计日志条目是否属于发送者映射变更审计
 */
export function isMappingAuditLog(log) {
  if (!log) return false;
  if (log.entity_type === 'sender_mapping') return true;
  return String(log.resolution_strategy || '').startsWith('mapping_');
}

/**
 * 收集全库所有出现过的日期（升序去重）
 */
export function collectAllDates(records = [], fillStatuses = []) {
  const set = new Set();
  for (const r of records || []) {
    if (r?.record_date && /^\d{4}-\d{2}-\d{2}$/.test(r.record_date)) {
      set.add(r.record_date);
    }
  }
  for (const f of fillStatuses || []) {
    if (f?.date && /^\d{4}-\d{2}-\d{2}$/.test(f.date)) {
      set.add(f.date);
    }
  }
  return Array.from(set).sort();
}

/**
 * 解析看板日期范围：
 *   - all: 自动覆盖全库已有数据的最早日 ~ 最晚日（无数据时回退 fallbackDate）
 *   - 7 / 14 / 30: 以 anchorDate（已有最新日或 fallbackDate）为截止向前推 N 天
 *   - custom: 使用自定义起止日（自动纠偏起 > 止）
 */
export function resolveDashboardDateRange({
  allDates = [],
  rangeMode = 'all',
  customStart = '',
  customEnd = '',
  fallbackDate = '',
}) {
  const safeFallback =
    fallbackDate && /^\d{4}-\d{2}-\d{2}$/.test(fallbackDate)
      ? fallbackDate
      : allDates[allDates.length - 1] || new Date().toISOString().slice(0, 10);

  if (rangeMode === 'all') {
    if (allDates.length > 0) {
      return {
        rangeMode: 'all',
        startDate: allDates[0],
        endDate: allDates[allDates.length - 1],
      };
    }
    return {
      rangeMode: 'all',
      startDate: safeFallback,
      endDate: safeFallback,
    };
  }

  if (rangeMode === 'custom' && customStart && customEnd) {
    const startDate = customStart <= customEnd ? customStart : customEnd;
    const endDate = customStart <= customEnd ? customEnd : customStart;
    return { rangeMode: 'custom', startDate, endDate };
  }

  const days = Number(rangeMode);
  if (Number.isFinite(days) && days > 0) {
    const anchor = allDates.length > 0 ? allDates[allDates.length - 1] : safeFallback;
    return {
      rangeMode: String(Math.floor(days)),
      startDate: addDays(anchor, -(Math.floor(days) - 1)),
      endDate: anchor,
    };
  }

  return {
    rangeMode: 'all',
    startDate: allDates[0] || safeFallback,
    endDate: allDates[allDates.length - 1] || safeFallback,
  };
}

function sumMetricValues(values = {}) {
  let sum = 0;
  for (const k of METRIC_KEYS) {
    sum += Math.max(0, Math.floor(Number(values?.[k]) || 0));
  }
  return sum;
}

function hasManualLock(rec) {
  return Boolean(rec?.manual && typeof rec.manual === 'object' && Object.keys(rec.manual).length > 0);
}

/**
 * 构建全景数据看板所需的全部视图模型数据
 */
export function buildDashboardData({
  records = [],
  stores = [],
  fillStatuses = [],
  senderMappings = [],
  conflictLogs = [],
  analysisSnapshots = [],
  sheetMap = null,
  syncSummary = null,
  analysisConfig = undefined,
  rangeMode = 'all',
  startDate = '',
  endDate = '',
  fallbackDate = '',
  supervisorFilter = '__all__',
  metricFilter = 'all',
  statusFilter = 'all',
  keyword = '',
  onlyReported = false,
  logTypeFilter = 'all',
}) {
  const allDates = collectAllDates(records, fillStatuses);
  const resolvedRange = resolveDashboardDateRange({
    allDates,
    rangeMode,
    customStart: startDate,
    customEnd: endDate,
    fallbackDate,
  });

  const calendarDays = enumerateDates(resolvedRange.startDate, resolvedRange.endDate);
  const safeMetricFilter = METRIC_KEYS.includes(metricFilter) ? metricFilter : 'all';
  const kw = String(keyword || '').trim().toLowerCase();

  const storeById = new Map();
  const activeStores = [];
  for (const s of stores || []) {
    if (!s?.id) continue;
    storeById.set(s.id, s);
    if (s.active !== false) activeStores.push(s);
  }

  // 全库发送者映射按门店聚合（含生效与停用历史）
  const activeMappingsByStore = new Map();
  const disabledMappingsByStore = new Map();
  let activeMappingCount = 0;
  let disabledMappingCount = 0;
  for (const m of senderMappings || []) {
    if (!m?.store_id) continue;
    if (m.active !== false) {
      activeMappingCount += 1;
      if (!activeMappingsByStore.has(m.store_id)) activeMappingsByStore.set(m.store_id, []);
      activeMappingsByStore.get(m.store_id).push(m);
    } else {
      disabledMappingCount += 1;
      if (!disabledMappingsByStore.has(m.store_id)) disabledMappingsByStore.set(m.store_id, []);
      disabledMappingsByStore.get(m.store_id).push(m);
    }
  }

  // 全库历史累计统计（不随当前日期筛选变化）
  const allTimeTotals = { trial_flight: 0, revisit: 0, mystery_drill: 0, video_1min: 0 };
  let allTimeReportedRecords = 0;
  const allTimeStoreStats = new Map();
  const recordByDateStore = new Map();

  for (const r of records || []) {
    if (!r?.record_date || !r?.store_id) continue;
    const key = `${r.record_date}|${r.store_id}`;
    recordByDateStore.set(key, r);

    const eff = isEffectiveReportRecord(r);
    if (eff) allTimeReportedRecords += 1;

    if (!allTimeStoreStats.has(r.store_id)) {
      allTimeStoreStats.set(r.store_id, {
        reportedDays: 0,
        recordCount: 0,
        totals: { trial_flight: 0, revisit: 0, mystery_drill: 0, video_1min: 0 },
        sumAll: 0,
        lastReportedDate: '',
      });
    }
    const stAgg = allTimeStoreStats.get(r.store_id);
    stAgg.recordCount += 1;
    if (eff) {
      stAgg.reportedDays += 1;
      if (!stAgg.lastReportedDate || r.record_date > stAgg.lastReportedDate) {
        stAgg.lastReportedDate = r.record_date;
      }
    }
    for (const k of METRIC_KEYS) {
      const v = Math.max(0, Math.floor(Number(r.values?.[k]) || 0));
      allTimeTotals[k] += v;
      stAgg.totals[k] += v;
      stAgg.sumAll += v;
    }
  }

  const allTimeSumAll = sumMetricValues(allTimeTotals);

  // 复用分析层纯函数计算督导汇总、门店完成率、异常清单与趋势序列
  const analysis = analyzeLedger({
    records,
    stores,
    startDate: resolvedRange.startDate,
    endDate: resolvedRange.endDate,
    config: analysisConfig,
  });

  const storeStatById = new Map(analysis.storeStats.map((s) => [s.store_id, s]));
  const supervisors = Array.from(
    new Set(
      (stores || []).map((s) => String(s?.supervisor || '').trim() || '未分配督导')
    )
  );

  // 区间内台账记录
  const recordsInRange = (records || []).filter(
    (r) =>
      r?.record_date &&
      r.record_date >= resolvedRange.startDate &&
      r.record_date <= resolvedRange.endDate
  );

  // 门店过滤函数（供矩阵与门店全景表共用）
  const matchesStoreFilter = (s, stat) => {
    const sup = String(s?.supervisor || '').trim() || '未分配督导';
    if (supervisorFilter !== '__all__' && sup !== supervisorFilter) return false;
    if (statusFilter === 'anomalous' && !stat?.isAnomalous) return false;
    if (statusFilter === 'missed' && (!stat || stat.missedDays <= 0)) return false;
    if (kw) {
      const activeNames = (activeMappingsByStore.get(s.id) || []).map((m) => m.sender).join(' ');
      const disabledNames = (disabledMappingsByStore.get(s.id) || []).map((m) => m.sender).join(' ');
      const aliasText = (s.aliases || [])
        .map((a) => (typeof a === 'string' ? a : a?.text || ''))
        .join(' ');
      const hay = `${s.id} ${s.name || ''} ${s.short_name || ''} ${sup} ${aliasText} ${activeNames} ${disabledNames}`.toLowerCase();
      if (!hay.includes(kw)) return false;
    }
    return true;
  };

  // 构建 门店 × 日期 全景矩阵
  const filteredActiveStores = activeStores.filter((s) =>
    matchesStoreFilter(s, storeStatById.get(s.id))
  );

  const matrixRows = filteredActiveStores.map((s) => {
    const sup = String(s.supervisor || '').trim() || '未分配督导';
    const stat = storeStatById.get(s.id) || null;
    const activeSenders = (activeMappingsByStore.get(s.id) || []).map((m) => m.sender);
    let rangeSum = 0;
    let rangeReported = 0;
    let rangeManualCount = 0;
    const cells = calendarDays.map((d) => {
      const rec = recordByDateStore.get(`${d}|${s.id}`) || null;
      if (!rec) {
        return {
          date: d,
          store_id: s.id,
          exists: false,
          reported: false,
          manual: false,
          displayVal: null,
          sumAll: 0,
          values: null,
          hitTarget: false,
        };
      }
      const eff = isEffectiveReportRecord(rec);
      const manual = hasManualLock(rec);
      const sumAll = sumMetricValues(rec.values);
      const metricVal =
        safeMetricFilter === 'all'
          ? sumAll
          : Math.max(0, Math.floor(Number(rec.values?.[safeMetricFilter]) || 0));
      const target =
        safeMetricFilter === 'all'
          ? 0
          : Math.max(0, Math.floor(Number(analysis.config.dailyTargets?.[safeMetricFilter]) || 0));

      rangeSum += metricVal;
      if (eff) rangeReported += 1;
      if (manual) rangeManualCount += 1;

      return {
        date: d,
        store_id: s.id,
        exists: true,
        reported: eff,
        manual,
        displayVal: metricVal,
        sumAll,
        values: {
          trial_flight: Math.max(0, Math.floor(Number(rec.values?.trial_flight) || 0)),
          revisit: Math.max(0, Math.floor(Number(rec.values?.revisit) || 0)),
          mystery_drill: Math.max(0, Math.floor(Number(rec.values?.mystery_drill) || 0)),
          video_1min: Math.max(0, Math.floor(Number(rec.values?.video_1min) || 0)),
        },
        src: rec.src || {},
        manualMap: rec.manual || {},
        reporter_nickname: rec.reporter_nickname || '',
        raw_text: rec.raw_text || '',
        hitTarget: eff && target > 0 && metricVal >= target,
      };
    });

    return {
      store_id: s.id,
      name: s.name,
      short_name: s.short_name,
      supervisor: sup,
      activeSenders,
      cells,
      rangeReported,
      rangeDenom: calendarDays.length,
      rangeSum,
      overallCompletionRate: stat?.overallCompletionRate ?? null,
      isAnomalous: Boolean(stat?.isAnomalous),
      anomalyCount: stat?.anomalyTypes?.length || 0,
      rangeManualCount,
    };
  });

  // 矩阵列汇总（每日上报家数与合计）
  const matrixColTotals = calendarDays.map((d, ci) => {
    let reportedCount = 0;
    let sum = 0;
    let manualCount = 0;
    for (const row of matrixRows) {
      const cell = row.cells[ci];
      if (!cell?.exists) continue;
      if (cell.reported) reportedCount += 1;
      if (cell.manual) manualCount += 1;
      sum += Number(cell.displayVal) || 0;
    }
    return { date: d, reportedCount, sum, manualCount };
  });
  const matrixGrandSum = matrixColTotals.reduce((acc, c) => acc + c.sum, 0);

  // 回填打卡状态全景（按区间内有数据的日期或存在打卡记录的日期）
  const fillDatesSet = new Set(analysis.range.activeDays);
  for (const f of fillStatuses || []) {
    if (f?.date && f.date >= resolvedRange.startDate && f.date <= resolvedRange.endDate) {
      fillDatesSet.add(f.date);
    }
  }
  const fillDatesDesc = Array.from(fillDatesSet).sort().reverse();
  let fillReadyCount = 0;
  let fillDoneCount = 0;
  let fillStaleCount = 0;

  const fillOverviewRows = fillDatesDesc.map((d) => {
    const dayRecords = records.filter((r) => r?.record_date === d);
    const dayStatuses = (fillStatuses || []).filter((f) => f?.date === d);
    const cards = sheetMap
      ? buildSingleDayFill(d, sheetMap, dayRecords, stores, dayStatuses)
      : [];
    const byMetric = {};
    for (const k of METRIC_KEYS) {
      const c = cards.find((x) => x.metric === k);
      const status = c?.filled ? 'filled' : c?.stale ? 'stale' : 'pending';
      if (status === 'filled') fillDoneCount += 1;
      else if (status === 'stale') fillStaleCount += 1;
      else fillReadyCount += 1;
      byMetric[k] = {
        metric: k,
        sheetName: c?.sheetName || METRIC_META[k]?.name || k,
        status,
        filledAt: c?.filledAt || '',
        colStatus: c?.colStatus || 'missing_date',
        colLetter: c?.colLetter || '',
      };
    }
    return {
      date: d,
      byMetric,
      doneCount: METRIC_KEYS.filter((k) => byMetric[k].status === 'filled').length,
      staleCount: METRIC_KEYS.filter((k) => byMetric[k].status === 'stale').length,
    };
  });

  // 全量台账明细筛选（按日期倒序 + 门店 ID 升序）
  const filteredRecords = recordsInRange
    .filter((r) => {
      const st = storeById.get(r.store_id);
      const sup = String(st?.supervisor || '').trim() || '未分配督导';
      if (supervisorFilter !== '__all__' && sup !== supervisorFilter) return false;
      if (onlyReported && !isEffectiveReportRecord(r)) return false;
      if (statusFilter === 'anomalous' && !storeStatById.get(r.store_id)?.isAnomalous) return false;
      if (statusFilter === 'missed' && isEffectiveReportRecord(r)) return false;
      if (kw) {
        const hay = `${r.record_date} ${r.store_id} ${st?.name || r.store_name_snapshot || ''} ${st?.short_name || r.short_name_snapshot || ''} ${sup} ${r.reporter_nickname || ''} ${r.raw_text || ''}`.toLowerCase();
        if (!hay.includes(kw)) return false;
      }
      return true;
    })
    .map((r) => {
      const st = storeById.get(r.store_id);
      const values = {
        trial_flight: Math.max(0, Math.floor(Number(r.values?.trial_flight) || 0)),
        revisit: Math.max(0, Math.floor(Number(r.values?.revisit) || 0)),
        mystery_drill: Math.max(0, Math.floor(Number(r.values?.mystery_drill) || 0)),
        video_1min: Math.max(0, Math.floor(Number(r.values?.video_1min) || 0)),
      };
      const manualKeys = r.manual && typeof r.manual === 'object' ? Object.keys(r.manual) : [];
      return {
        ...r,
        short_name: st?.short_name || r.short_name_snapshot || r.store_id,
        store_name: st?.name || r.store_name_snapshot || r.store_id,
        supervisor: String(st?.supervisor || '').trim() || '未分配督导',
        values,
        sumAll: sumMetricValues(values),
        reported: Boolean(r.reported),
        effectiveReported: isEffectiveReportRecord(r),
        manualKeys,
      };
    })
    .sort((a, b) => b.record_date.localeCompare(a.record_date) || a.store_id.localeCompare(b.store_id));

  // 全量门店与微信名绑定全景（包含已停用门店）
  const storeDirectory = (stores || [])
    .filter((s) => s?.id && matchesStoreFilter(s, storeStatById.get(s.id)))
    .map((s) => {
      const agg = allTimeStoreStats.get(s.id) || {
        reportedDays: 0,
        recordCount: 0,
        totals: { trial_flight: 0, revisit: 0, mystery_drill: 0, video_1min: 0 },
        sumAll: 0,
        lastReportedDate: '',
      };
      const stat = storeStatById.get(s.id) || null;
      return {
        id: s.id,
        active: s.active !== false,
        supervisor: String(s.supervisor || '').trim() || '未分配督导',
        short_name: s.short_name || s.name,
        name: s.name || s.short_name,
        aliases: (s.aliases || []).map((a) => (typeof a === 'string' ? a : `${a.strong ? '!' : ''}${a.text}`)),
        activeSenders: (activeMappingsByStore.get(s.id) || []).map((m) => m.sender),
        disabledSenders: (disabledMappingsByStore.get(s.id) || []).map((m) => m.sender),
        allTimeReportedDays: agg.reportedDays,
        allTimeSumAll: agg.sumAll,
        lastReportedDate: agg.lastReportedDate,
        rangeCompletionRate: stat?.overallCompletionRate ?? null,
        isAnomalous: Boolean(stat?.isAnomalous),
      };
    });

  // 审计与冲突日志分类
  let syncConflictCount = 0;
  let mappingAuditCount = 0;
  const typedLogs = (conflictLogs || []).map((l) => {
    const isMapping = isMappingAuditLog(l);
    if (isMapping) mappingAuditCount += 1;
    else syncConflictCount += 1;
    return { ...l, _category: isMapping ? 'mapping' : 'sync_conflict' };
  });

  const filteredLogs = typedLogs
    .filter((l) => {
      if (logTypeFilter === 'sync_conflict' && l._category !== 'sync_conflict') return false;
      if (logTypeFilter === 'mapping' && l._category !== 'mapping') return false;
      if (kw) {
        const hay = `${l.resolved_at || ''} ${l.record_date || ''} ${l.store_id || ''} ${l.metric || ''} ${l.resolution_strategy || ''} ${l.reason || ''}`.toLowerCase();
        if (!hay.includes(kw)) return false;
      }
      return true;
    })
    .sort((a, b) => String(b.resolved_at || '').localeCompare(String(a.resolved_at || '')));

  // 映射健康度（对照区间截止日或最新日期）
  const sheetMapExpiry = sheetMap
    ? checkSheetMapExpiry(sheetMap, resolvedRange.endDate)
    : { provisional: true, expired: false, minMaxDate: null, message: '未加载映射' };

  const sheetColStats = (sheetMap?.sheets || []).map((sh) => ({
    metric: sh.metric,
    sheetName: sh.sheet_name,
    rowCount: sh.row_order?.length || 0,
    dateColCount: Object.keys(sh.date_cols || {}).length,
    maxDate: sh.max_date || '',
  }));

  const sortedSnapshots = [...(analysisSnapshots || [])].sort((a, b) =>
    String(b.computed_at || '').localeCompare(String(a.computed_at || ''))
  );

  return {
    range: {
      ...resolvedRange,
      calendarDays,
      calendarDayCount: calendarDays.length,
      activeDayCount: analysis.range.activeDayCount,
      denominatorDays: analysis.range.denominatorDays,
      denominatorMode: analysis.range.denominatorMode,
      allDates,
      allDatesCount: allDates.length,
    },
    filters: {
      supervisorFilter,
      metricFilter: safeMetricFilter,
      statusFilter,
      keyword: String(keyword || '').trim(),
      onlyReported: Boolean(onlyReported),
      logTypeFilter,
    },
    supervisors,
    overview: {
      totalStores: (stores || []).length,
      activeStores: activeStores.length,
      supervisorGroupCount: supervisors.length,
      activeMappingCount,
      disabledMappingCount,
      totalMappingCount: activeMappingCount + disabledMappingCount,
      allTimeRecordCount: (records || []).length,
      allTimeReportedRecords,
      allTimeTotals,
      allTimeSumAll,
      rangeRecordCount: recordsInRange.length,
      rangeTotals: analysis.summary.grandTotals,
      rangeSumAll: analysis.summary.sumAll,
      rangeCompletionRates: analysis.summary.completionRates,
      rangeOverallCompletionRate: analysis.summary.overallCompletionRate,
      rangeReportRate: analysis.summary.reportRate,
      grandReportedStoreDays: analysis.summary.grandReportedStoreDays,
      grandTotalStoreDays: analysis.summary.grandTotalStoreDays,
      anomalousStoreCount: analysis.summary.anomalousStoreCount,
      anomalyEventCount: analysis.summary.anomalyEventCount,
      fillDoneCount,
      fillStaleCount,
      fillPendingCount: fillReadyCount,
      syncConflictCount,
      mappingAuditCount,
      totalLogCount: typedLogs.length,
      snapshotCount: sortedSnapshots.length,
      sheetMapExpiry,
      sheetColStats,
      syncSummary,
    },
    analysis,
    matrix: {
      dates: calendarDays,
      rows: matrixRows,
      colTotals: matrixColTotals,
      grandSum: matrixGrandSum,
      metricFilter: safeMetricFilter,
    },
    fillOverviewRows,
    filteredRecords,
    storeDirectory,
    filteredLogs,
    snapshots: sortedSnapshots,
  };
}

/**
 * CSV 单元格安全转义（处理逗号、双引号、换行）
 */
export function escapeCsvCell(val) {
  const s = val === null || val === undefined ? '' : String(val);
  if (/[",\r\n]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

/**
 * 生成带 UTF-8 BOM 的台账明细 CSV 字符串（Excel 可直接打开无乱码）
 */
export function buildDashboardRecordsCsv(filteredRecords = []) {
  const header = [
    '日期',
    '门店ID',
    '督导分组',
    '门店简称',
    '门店全称',
    '状态',
    '试飞',
    '回访',
    '神访演练',
    '1min视频',
    '合计',
    '上报微信名',
    '人工锁定项',
    '原始消息',
  ];
  const lines = [header.map(escapeCsvCell).join(',')];
  for (const r of filteredRecords) {
    const statusText = r.reported
      ? '真实上报'
      : r.manualKeys?.length
        ? '人工补录'
        : '未报补0';
    lines.push(
      [
        r.record_date,
        r.store_id,
        r.supervisor,
        r.short_name,
        r.store_name,
        statusText,
        r.values?.trial_flight ?? 0,
        r.values?.revisit ?? 0,
        r.values?.mystery_drill ?? 0,
        r.values?.video_1min ?? 0,
        r.sumAll ?? 0,
        r.reporter_nickname || '',
        (r.manualKeys || []).join('/'),
        r.raw_text || '',
      ]
        .map(escapeCsvCell)
        .join(',')
    );
  }
  return `\uFEFF${lines.join('\r\n')}`;
}

/**
 * 生成全景数据看板多工作表 .xlsx 结构（可直接传入 writeWorkbookXlsx）
 */
export function buildDashboardWorkbookSheets(dash) {
  const ov = dash.overview;
  const overviewRows = [
    ['数据维度', '指标项', '数值'],
    ['时间范围', '起止日期', `${dash.range.startDate} ~ ${dash.range.endDate}`],
    ['时间范围', '区间日历日 / 有效基准日', `${dash.range.calendarDayCount} / ${dash.range.activeDayCount}`],
    ['时间范围', '全库累计天数 / 记录数', `${dash.range.allDatesCount} / ${ov.allTimeRecordCount}`],
    ['门店与人员', '启用门店 / 总门店', `${ov.activeStores} / ${ov.totalStores}`],
    ['门店与人员', '督导分组数', ov.supervisorGroupCount],
    ['门店与人员', '生效微信名绑定 / 总绑定', `${ov.activeMappingCount} / ${ov.totalMappingCount}`],
    ['区间业绩', '试飞总量 / 达标率', `${ov.rangeTotals.trial_flight} / ${formatRatePercent(ov.rangeCompletionRates.trial_flight)}`],
    ['区间业绩', '回访总量 / 达标率', `${ov.rangeTotals.revisit} / ${formatRatePercent(ov.rangeCompletionRates.revisit)}`],
    ['区间业绩', '神访演练总量 / 达标率', `${ov.rangeTotals.mystery_drill} / ${formatRatePercent(ov.rangeCompletionRates.mystery_drill)}`],
    ['区间业绩', '1min视频总量 / 达标率', `${ov.rangeTotals.video_1min} / ${formatRatePercent(ov.rangeCompletionRates.video_1min)}`],
    ['区间业绩', '四项合计 / 综合完成率 / 上报率', `${ov.rangeSumAll} / ${formatRatePercent(ov.rangeOverallCompletionRate)} / ${formatRatePercent(ov.rangeReportRate)}`],
    ['健康度', '异常门店 / 告警事件数', `${ov.anomalousStoreCount} / ${ov.anomalyEventCount}`],
    ['健康度', '回填打卡（已填/过期/待填）', `${ov.fillDoneCount} / ${ov.fillStaleCount} / ${ov.fillPendingCount}`],
    ['健康度', '审计日志（同步冲突/映射变更）', `${ov.syncConflictCount} / ${ov.mappingAuditCount}`],
    ['健康度', '分析快照数', ov.snapshotCount],
  ];

  const matrixHeader = [
    '门店ID',
    '督导分组',
    '门店简称',
    '绑定微信名',
    ...dash.matrix.dates,
    '上报天数',
    '合计',
    '综合完成率',
  ];
  const matrixRows = [
    matrixHeader,
    ...dash.matrix.rows.map((r) => [
      r.store_id,
      r.supervisor,
      r.short_name,
      r.activeSenders.join(' / '),
      ...r.cells.map((c) => (c.exists ? c.displayVal : '')),
      `${r.rangeReported}/${r.rangeDenom}`,
      r.rangeSum,
      formatRatePercent(r.overallCompletionRate),
    ]),
  ];

  const supervisorRows = [
    ['督导分组', '门店数', '上报率', '综合完成率', '试飞', '回访', '神访演练', '1min视频', '四项合计', '异常门店', '最长连续未报(天)'],
    ...dash.analysis.supervisorSummary.map((g) => [
      g.supervisor,
      g.storeCount,
      formatRatePercent(g.reportRate),
      formatRatePercent(g.overallCompletionRate),
      g.totals.trial_flight,
      g.totals.revisit,
      g.totals.mystery_drill,
      g.totals.video_1min,
      g.sumAll,
      g.anomalyStoreCount,
      g.maxConsecutiveMissedDays,
    ]),
  ];

  const recordRows = [
    ['日期', '门店ID', '督导分组', '门店简称', '门店全称', '状态', '试飞', '回访', '神访演练', '1min视频', '合计', '上报微信名', '人工锁定项', '原始消息'],
    ...dash.filteredRecords.map((r) => [
      r.record_date,
      r.store_id,
      r.supervisor,
      r.short_name,
      r.store_name,
      r.reported ? '真实上报' : r.manualKeys.length ? '人工补录' : '未报补0',
      r.values.trial_flight,
      r.values.revisit,
      r.values.mystery_drill,
      r.values.video_1min,
      r.sumAll,
      r.reporter_nickname || '',
      r.manualKeys.join('/'),
      r.raw_text || '',
    ]),
  ];

  const storeDirRows = [
    ['门店ID', '启用', '督导分组', '显示简称', '门店全称', '生效微信名', '停用历史微信名', '正文别名', '累计上报天数', '累计四项总量', '最近上报日'],
    ...dash.storeDirectory.map((s) => [
      s.id,
      s.active ? '启用' : '停用',
      s.supervisor,
      s.short_name,
      s.name,
      s.activeSenders.join(' / '),
      s.disabledSenders.join(' / '),
      s.aliases.join('、'),
      s.allTimeReportedDays,
      s.allTimeSumAll,
      s.lastReportedDate || '',
    ]),
  ];

  const logRows = [
    ['时间', '分类', '日期', '对象/门店', '指标', '本地值', '远端值', '裁决值', '策略', '原因说明'],
    ...dash.filteredLogs.map((l) => [
      String(l.resolved_at || '').slice(0, 19).replace('T', ' '),
      l._category === 'mapping' ? '映射审计' : '同步冲突',
      l.record_date || '',
      l.store_id || '',
      l.metric || '',
      l.local_value ?? '',
      l.remote_value ?? '',
      l.resolved_value ?? '',
      l.resolution_strategy || '',
      l.reason || '',
    ]),
  ];

  return [
    { name: '看板总览', rows: overviewRows },
    { name: '门店日期矩阵', rows: matrixRows },
    { name: '督导汇总', rows: supervisorRows },
    { name: '台账明细', rows: recordRows },
    { name: '门店与微信名', rows: storeDirRows },
    { name: '审计与冲突日志', rows: logRows },
  ];
}
