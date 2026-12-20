/**
 * 台账入表合并、人工修正保护、上报覆盖率与近 7/30 天趋势统计（审计修复 #7、#11、#12）
 * 纯函数模块。
 */

import { METRIC_KEYS } from './constants.js';
import { addDays, enumerateDates } from './date.js';

/**
 * 规划本次确认入表的变更，默认保护已有人工修正单元格不被重复导入静默覆盖（审计修复 #7）
 *
 * @param {Array} existingRecordsForDate 当日已存在于台账中的记录
 * @param {Array} parsedRows 核对表准备入表的门店行
 * @param {string} dataDate "YYYY-MM-DD"
 * @param {Array} stores 门店列表
 * @param {object} config 应用配置（含 zero_fill_store）
 * @param {Set<string>} [forceOverwriteManualKeys] 用户显式勾选允许覆盖的人工单元格集合 "${store_id}|${metric}"
 * @param {string} [nowIso]
 */
export function planImport(
  existingRecordsForDate = [],
  parsedRows = [],
  dataDate,
  stores = [],
  config = { zero_fill_store: true },
  forceOverwriteManualKeys = new Set(),
  nowIso = new Date().toISOString()
) {
  const existingByStore = new Map((existingRecordsForDate || []).map((r) => [r.store_id, r]));
  const incomingByStore = new Map((parsedRows || []).map((r) => [r.store_id, r]));
  const activeStores = (stores || []).filter((s) => s.active !== false);
  const zeroFillStore = config?.zero_fill_store !== false;

  const nextRecords = [];
  const diffs = [];
  let protectedCount = 0;

  for (const store of activeStores) {
    const prev = existingByStore.get(store.id) || null;
    const incoming = incomingByStore.get(store.id) || null;
    const id = `${dataDate}|${store.id}`;

    if (incoming) {
      const values = {};
      const src = {};
      const manual = { ...(prev?.manual || {}) };
      const trace = { ...(prev?.trace || {}), ...(incoming.trace || {}) };

      for (const k of METRIC_KEYS) {
        const incomingVal = Math.max(0, Math.floor(Number(incoming.values?.[k]) || 0));
        const incomingEditedInWorkbench =
          Boolean(incoming.edited?.[k]) || incoming.src?.[k] === 'manual';
        const lockKey = `${store.id}|${k}`;
        const hasExistingManualLock = Boolean(prev?.manual?.[k]);

        if (incomingEditedInWorkbench) {
          // 用户在本次核对表刚刚手动改过该格 -> 视为最新人工修正并加锁
          values[k] = incomingVal;
          src[k] = 'manual';
          manual[k] = { value: incomingVal, at: nowIso };
        } else if (hasExistingManualLock && !forceOverwriteManualKeys.has(lockKey)) {
          // 台账已有人工修正锁且用户未勾选强制覆盖 -> 默认保留人工值！
          const keptVal = prev.manual[k].value;
          values[k] = keptVal;
          src[k] = 'manual';
          if (keptVal !== incomingVal) {
            protectedCount += 1;
            diffs.push({
              store_id: store.id,
              store_name: store.name,
              short_name: store.short_name,
              metric: k,
              manualValue: keptVal,
              incomingValue: incomingVal,
              action: 'kept_manual',
            });
          }
        } else {
          // 正常覆盖（或用户显式勾选了解除该格人工锁改用新解析值）
          if (hasExistingManualLock && forceOverwriteManualKeys.has(lockKey)) {
            delete manual[k];
          }
          values[k] = incomingVal;
          src[k] = incoming.src?.[k] || 'rule';
          if (prev && prev.reported && prev.values?.[k] !== incomingVal) {
            diffs.push({
              store_id: store.id,
              store_name: store.name,
              short_name: store.short_name,
              metric: k,
              previousValue: prev.values?.[k] ?? 0,
              incomingValue: incomingVal,
              action: 'updated',
            });
          }
        }
      }

      nextRecords.push({
        id,
        record_date: dataDate,
        store_id: store.id,
        store_name_snapshot: store.name,
        short_name_snapshot: store.short_name,
        reported: true,
        values,
        src,
        manual,
        trace,
        reporter_nickname: incoming.nickname || prev?.reporter_nickname || '',
        raw_text: incoming.raw || prev?.raw_text || '',
        note: prev?.note || '',
        updated_at: nowIso,
      });
    } else if (prev) {
      // 本批未出现但当日已有记录 -> 原样保留（同步最新门店名快照）
      nextRecords.push({
        ...prev,
        store_name_snapshot: store.name,
        short_name_snapshot: store.short_name,
      });
    } else if (zeroFillStore) {
      // 未上报门店按配置自动补 0 建行，reported = false 与真实报 0 严格区分（审计修复 #12）
      nextRecords.push({
        id,
        record_date: dataDate,
        store_id: store.id,
        store_name_snapshot: store.name,
        short_name_snapshot: store.short_name,
        reported: false,
        values: {
          trial_flight: 0,
          revisit: 0,
          mystery_drill: 0,
          video_1min: 0,
        },
        src: {
          trial_flight: 'zero',
          revisit: 'zero',
          mystery_drill: 'zero',
          video_1min: 'zero',
        },
        manual: {},
        trace: {},
        reporter_nickname: '',
        raw_text: '',
        note: '',
        updated_at: nowIso,
      });
    }
  }

  return {
    nextRecords,
    diffs,
    protectedCount,
  };
}

/**
 * 在台账中直接人工修改单个单元格（打上 manual 保护标记）
 */
export function applyManualCellEdit(
  existingRecord,
  { dataDate, store, metric, value },
  nowIso = new Date().toISOString()
) {
  const cleanVal = Math.max(0, Math.floor(Number(value) || 0));
  const base = existingRecord || {
    id: `${dataDate}|${store.id}`,
    record_date: dataDate,
    store_id: store.id,
    store_name_snapshot: store.name,
    short_name_snapshot: store.short_name,
    reported: false,
    values: { trial_flight: 0, revisit: 0, mystery_drill: 0, video_1min: 0 },
    src: { trial_flight: 'zero', revisit: 'zero', mystery_drill: 'zero', video_1min: 'zero' },
    manual: {},
    trace: {},
    reporter_nickname: '',
    raw_text: '',
    note: '',
  };

  return {
    ...base,
    store_name_snapshot: store.name,
    short_name_snapshot: store.short_name,
    values: {
      ...base.values,
      [metric]: cleanVal,
    },
    src: {
      ...base.src,
      [metric]: 'manual',
    },
    manual: {
      ...(base.manual || {}),
      [metric]: { value: cleanVal, at: nowIso },
    },
    updated_at: nowIso,
  };
}

/**
 * 统计某日上报覆盖率与未上报门店清单（spec §9 用例 14）
 */
export function computeCoverage(recordsForDate = [], stores = []) {
  const activeStores = (stores || []).filter((s) => s.active !== false);
  const recByStore = new Map((recordsForDate || []).map((r) => [r.store_id, r]));
  const reportedStores = [];
  const unreportedStores = [];

  for (const s of activeStores) {
    const r = recByStore.get(s.id);
    // 真实上报 或 人工录入过正数 均计为已有数据门店；纯自动补0（reported === false 且无 manual）计为未上报
    const hasManual = r && r.manual && Object.keys(r.manual).length > 0;
    if (r && (r.reported || hasManual)) {
      reportedStores.push(s);
    } else {
      unreportedStores.push(s);
    }
  }

  return {
    reportedCount: reportedStores.length,
    totalActive: activeStores.length,
    ratio: activeStores.length > 0 ? reportedStores.length / activeStores.length : 0,
    reportedStores,
    unreportedStores,
  };
}

/**
 * 计算近 N 天（7/30天）四项指标趋势、门店排行榜与未上报次数统计（spec §6.3）
 */
export function computeTrends(allRecords = [], stores = [], endDate, windowDays = 7) {
  const startDate = addDays(endDate, -(Math.max(1, windowDays) - 1));
  const dates = enumerateDates(startDate, endDate);
  const activeStores = (stores || []).filter((s) => s.active !== false);

  const byDate = new Map();
  const datesWithAnyData = new Set();
  for (const d of dates) {
    byDate.set(d, new Map());
  }

  for (const r of allRecords || []) {
    if (r.record_date >= startDate && r.record_date <= endDate && byDate.has(r.record_date)) {
      byDate.get(r.record_date).set(r.store_id, r);
      if (r.reported || (r.manual && Object.keys(r.manual).length > 0)) {
        datesWithAnyData.add(r.record_date);
      }
    }
  }

  const dailySeries = dates.map((d) => {
    const recMap = byDate.get(d);
    const totals = { trial_flight: 0, revisit: 0, mystery_drill: 0, video_1min: 0 };
    let reportedCount = 0;
    for (const s of activeStores) {
      const r = recMap.get(s.id);
      if (r) {
        for (const k of METRIC_KEYS) totals[k] += Number(r.values?.[k]) || 0;
        if (r.reported || (r.manual && Object.keys(r.manual).length > 0)) reportedCount += 1;
      }
    }
    return {
      date: d,
      hasData: datesWithAnyData.has(d),
      reportedCount,
      totals,
      sumAll:
        totals.trial_flight + totals.revisit + totals.mystery_drill + totals.video_1min,
    };
  });

  const storeStats = activeStores.map((s) => {
    const totals = { trial_flight: 0, revisit: 0, mystery_drill: 0, video_1min: 0 };
    let missedDays = 0;
    let reportedDays = 0;
    for (const d of dates) {
      if (!datesWithAnyData.has(d)) continue; // 当天全群尚未录数据时不计漏报
      const r = byDate.get(d).get(s.id);
      const isRep = r && (r.reported || (r.manual && Object.keys(r.manual).length > 0));
      if (isRep) {
        reportedDays += 1;
      } else {
        missedDays += 1;
      }
      if (r) {
        for (const k of METRIC_KEYS) totals[k] += Number(r.values?.[k]) || 0;
      }
    }
    return {
      store_id: s.id,
      store_name: s.name,
      short_name: s.short_name,
      totals,
      sumAll:
        totals.trial_flight + totals.revisit + totals.mystery_drill + totals.video_1min,
      reportedDays,
      missedDays,
      activeRecordDays: datesWithAnyData.size,
    };
  });

  const grandTotals = { trial_flight: 0, revisit: 0, mystery_drill: 0, video_1min: 0 };
  for (const d of dailySeries) {
    for (const k of METRIC_KEYS) grandTotals[k] += d.totals[k];
  }

  return {
    startDate,
    endDate,
    windowDays,
    activeRecordDays: datesWithAnyData.size,
    grandTotals,
    dailySeries,
    rankingByTotal: [...storeStats].sort((a, b) => b.sumAll - a.sumAll),
    rankingByMissed: [...storeStats].sort((a, b) => b.missedDays - a.missedDays || a.sumAll - b.sumAll),
  };
}
