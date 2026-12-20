/**
 * 分析层纯函数模块（src/core/analysis.js）
 * 数据中台第四层：基于已沉淀的日报台账进行多维统计与异常识别。
 * 统计口径详见《规范.md》§9，零 DOM / 零网络 / 零副作用。
 *
 * 输出：
 *   - 门店维度完成率、目标达成率、上报率、当前/区间最长连续未报天数
 *   - 督导维度店日加权汇总（门店完全数据驱动：store.supervisor || '未分配督导'）
 *   - 三类异常门店识别：连续未报（consecutive_missed）、完成率低于阈值（low_completion）、数据突变（data_spike_drop）
 *   - 每日趋势序列与可持久化分析快照（供 CloudBase analysis_snapshots 表存储）
 */

import { DEFAULT_ANALYSIS_CONFIG, DEFAULT_METRICS, METRIC_KEYS } from './constants.js';
import { enumerateDates } from './date.js';

const METRIC_NAME_MAP = Object.freeze(
  Object.fromEntries(DEFAULT_METRICS.map((m) => [m.key, m.name]))
);

/**
 * 规范化分析层阈值配置（确保边界合法且不产生 NaN）
 */
export function normalizeAnalysisConfig(raw = {}) {
  const def = DEFAULT_ANALYSIS_CONFIG;
  const targetsRaw = raw?.dailyTargets || {};
  const dailyTargets = {};
  for (const k of METRIC_KEYS) {
    const v = Number(targetsRaw[k]);
    dailyTargets[k] = Number.isFinite(v) && v >= 0 ? Math.floor(v) : def.dailyTargets[k];
  }

  const clampNum = (val, fallback, min, max, isInt = false) => {
    const n = Number(val);
    if (!Number.isFinite(n)) return fallback;
    const c = Math.min(max, Math.max(min, n));
    return isInt ? Math.floor(c) : c;
  };

  return {
    denominatorMode:
      raw?.denominatorMode === 'calendar_days' ? 'calendar_days' : 'active_days',
    dailyTargets,
    consecutiveMissedThreshold: clampNum(
      raw?.consecutiveMissedThreshold,
      def.consecutiveMissedThreshold,
      1,
      30,
      true
    ),
    lowCompletionThreshold: clampNum(
      raw?.lowCompletionThreshold,
      def.lowCompletionThreshold,
      0,
      1,
      false
    ),
    mutationRatioThreshold: clampNum(
      raw?.mutationRatioThreshold,
      def.mutationRatioThreshold,
      0.1,
      5,
      false
    ),
    mutationMinBaseAvg: clampNum(
      raw?.mutationMinBaseAvg,
      def.mutationMinBaseAvg,
      0.5,
      100,
      false
    ),
    mutationMinAbsDiff: clampNum(
      raw?.mutationMinAbsDiff,
      def.mutationMinAbsDiff,
      1,
      100,
      false
    ),
    mutationBaselineDays: clampNum(
      raw?.mutationBaselineDays,
      def.mutationBaselineDays,
      2,
      30,
      true
    ),
    mutationMinHistoryDays: clampNum(
      raw?.mutationMinHistoryDays,
      def.mutationMinHistoryDays,
      1,
      14,
      true
    ),
  };
}

/**
 * 判断一条记录是否算作“有效上报店日”：
 * - rec.reported === true（包含显式上报 0）
 * - 或 rec.manual 存在至少一个人工修正锁（人工补录）
 * 自动补 0 建行（reported === false && 无 manual）算缺报。
 */
export function isEffectiveReportRecord(rec) {
  if (!rec) return false;
  if (rec.reported === true) return true;
  if (rec.manual && typeof rec.manual === 'object' && Object.keys(rec.manual).length > 0) {
    return true;
  }
  return false;
}

/**
 * 格式化百分比显示（纯工具，null 返回 '—'，杜绝 NaN 或 0/0 误显示 0%）
 */
export function formatRatePercent(rate, digits = 1) {
  if (rate === null || rate === undefined || !Number.isFinite(rate)) return '—';
  const pct = rate * 100;
  return `${pct % 1 === 0 ? pct.toFixed(0) : pct.toFixed(digits)}%`;
}

/**
 * 计算区间内的当前连续未报天数与区间最长连续未报天数
 * @param {string[]} evalDays 升序排列的评估日期数组
 * @param {(dateStr: string) => boolean} isReportedOn
 */
export function computeMissedStreaks(evalDays, isReportedOn) {
  if (!evalDays || evalDays.length === 0) {
    return {
      currentConsecutiveMissedDays: 0,
      maxConsecutiveMissedDays: 0,
      currentMissedRange: null,
    };
  }

  let running = 0;
  let maxStreak = 0;
  for (const d of evalDays) {
    if (isReportedOn(d)) {
      running = 0;
    } else {
      running += 1;
      if (running > maxStreak) maxStreak = running;
    }
  }

  let current = 0;
  let rangeStart = null;
  let rangeEnd = null;
  for (let i = evalDays.length - 1; i >= 0; i -= 1) {
    if (isReportedOn(evalDays[i])) break;
    current += 1;
    rangeStart = evalDays[i];
    if (!rangeEnd) rangeEnd = evalDays[i];
  }

  return {
    currentConsecutiveMissedDays: current,
    maxConsecutiveMissedDays: maxStreak,
    currentMissedRange: current > 0 ? { start: rangeStart, end: rangeEnd } : null,
  };
}

/**
 * 核心分析计算入口（支持任意日期范围筛选）
 * @param {object} params
 * @param {Array} params.records 台账记录（可传入全量记录，函数内部自动按区间筛选；历史更早记录用于突变基线！）
 * @param {Array} params.stores 门店列表（数据驱动，含可选 supervisor 字段）
 * @param {string} params.startDate "YYYY-MM-DD"
 * @param {string} params.endDate "YYYY-MM-DD"
 * @param {object} [params.config] 分析口径与阈值配置
 */
export function analyzeLedger({
  records = [],
  stores = [],
  startDate,
  endDate,
  config = DEFAULT_ANALYSIS_CONFIG,
}) {
  const cfg = normalizeAnalysisConfig(config);
  const safeStart = startDate && endDate && startDate > endDate ? endDate : startDate;
  const safeEnd = startDate && endDate && startDate > endDate ? startDate : endDate;
  const calendarDays = enumerateDates(safeStart, safeEnd);
  const activeStores = (stores || []).filter((s) => s && s.active !== false);

  // 建立索引：store_id -> Map<dateStr, record>（保留早于 safeStart 的记录供突变基线回看）
  const historyByStore = new Map();
  const inRangeByDate = new Map(calendarDays.map((d) => [d, new Map()]));
  const activeDaysSet = new Set();

  for (const r of records || []) {
    if (!r || !r.record_date || !r.store_id) continue;
    if (!historyByStore.has(r.store_id)) {
      historyByStore.set(r.store_id, new Map());
    }
    historyByStore.get(r.store_id).set(r.record_date, r);

    if (r.record_date >= safeStart && r.record_date <= safeEnd && inRangeByDate.has(r.record_date)) {
      inRangeByDate.get(r.record_date).set(r.store_id, r);
      if (isEffectiveReportRecord(r)) {
        activeDaysSet.add(r.record_date);
      }
    }
  }

  const activeDays = calendarDays.filter((d) => activeDaysSet.has(d));
  const evalDays = cfg.denominatorMode === 'calendar_days' ? calendarDays : activeDays;
  const denominatorDays = evalDays.length;

  const activeTargetMetrics = METRIC_KEYS.filter((k) => cfg.dailyTargets[k] > 0);

  // 1. 每日序列（用于趋势堆叠柱状图）
  const dailySeries = calendarDays.map((d) => {
    const dayMap = inRangeByDate.get(d);
    const totals = { trial_flight: 0, revisit: 0, mystery_drill: 0, video_1min: 0 };
    let reportedCount = 0;
    for (const s of activeStores) {
      const rec = dayMap.get(s.id);
      if (rec) {
        for (const k of METRIC_KEYS) {
          totals[k] += Math.max(0, Math.floor(Number(rec.values?.[k]) || 0));
        }
        if (isEffectiveReportRecord(rec)) reportedCount += 1;
      }
    }
    return {
      date: d,
      hasData: activeDaysSet.has(d),
      reportedCount,
      totalStores: activeStores.length,
      reportRate: activeStores.length > 0 ? reportedCount / activeStores.length : null,
      totals,
      sumAll:
        totals.trial_flight + totals.revisit + totals.mystery_drill + totals.video_1min,
    };
  });

  // 2. 门店维度明细 + 三类异常识别
  const storeStats = [];
  const anomalies = [];

  for (const store of activeStores) {
    const supervisor = String(store.supervisor || '').trim() || '未分配督导';
    const storeAllMap = historyByStore.get(store.id) || new Map();
    const allReportedDatesAsc = Array.from(storeAllMap.entries())
      .filter(([, rec]) => isEffectiveReportRecord(rec))
      .map(([d]) => d)
      .sort();

    const totals = { trial_flight: 0, revisit: 0, mystery_drill: 0, video_1min: 0 };
    const achievedDays = { trial_flight: 0, revisit: 0, mystery_drill: 0, video_1min: 0 };
    let reportedDays = 0;

    for (const d of evalDays) {
      const rec = inRangeByDate.get(d)?.get(store.id) || null;
      const effective = isEffectiveReportRecord(rec);
      if (effective) reportedDays += 1;
      for (const k of METRIC_KEYS) {
        const val = rec ? Math.max(0, Math.floor(Number(rec.values?.[k]) || 0)) : 0;
        totals[k] += val;
        if (effective && cfg.dailyTargets[k] > 0 && val >= cfg.dailyTargets[k]) {
          achievedDays[k] += 1;
        }
      }
    }

    const reportRate = denominatorDays > 0 ? reportedDays / denominatorDays : null;
    const completionRates = {};
    const targetAchievementRates = {};
    for (const k of METRIC_KEYS) {
      const target = cfg.dailyTargets[k];
      if (denominatorDays === 0 || target === 0) {
        completionRates[k] = null;
        targetAchievementRates[k] = null;
      } else {
        completionRates[k] = achievedDays[k] / denominatorDays;
        targetAchievementRates[k] = totals[k] / (denominatorDays * target);
      }
    }

    const validCompRates = activeTargetMetrics
      .map((k) => completionRates[k])
      .filter((v) => v !== null);
    const overallCompletionRate =
      validCompRates.length > 0
        ? validCompRates.reduce((a, b) => a + b, 0) / validCompRates.length
        : null;

    const streaks = computeMissedStreaks(evalDays, (d) =>
      isEffectiveReportRecord(inRangeByDate.get(d)?.get(store.id))
    );

    const storeAnomalyTypes = [];

    // 异常规则 A：连续未报异常
    if (
      denominatorDays > 0 &&
      (streaks.currentConsecutiveMissedDays >= cfg.consecutiveMissedThreshold ||
        streaks.maxConsecutiveMissedDays >= cfg.consecutiveMissedThreshold)
    ) {
      const peak = Math.max(
        streaks.currentConsecutiveMissedDays,
        streaks.maxConsecutiveMissedDays
      );
      const severity =
        peak >= Math.max(4, cfg.consecutiveMissedThreshold * 2) ? 'high' : 'medium';
      storeAnomalyTypes.push('consecutive_missed');
      anomalies.push({
        id: `anom|missed|${store.id}|${safeEnd}`,
        type: 'consecutive_missed',
        typeLabel: '连续未报',
        severity,
        store_id: store.id,
        store_name: store.name,
        short_name: store.short_name,
        supervisor,
        date: streaks.currentMissedRange?.end || safeEnd,
        metric: null,
        value: peak,
        threshold: cfg.consecutiveMissedThreshold,
        detail: `当前连续未报 ${streaks.currentConsecutiveMissedDays} 天（区间最长 ${streaks.maxConsecutiveMissedDays} 天，告警阈值 ≥ ${cfg.consecutiveMissedThreshold} 天）`,
      });
    }

    // 异常规则 B：完成率低于阈值异常
    if (denominatorDays > 0 && activeTargetMetrics.length > 0) {
      const lowMetrics = activeTargetMetrics.filter(
        (k) => completionRates[k] !== null && completionRates[k] < cfg.lowCompletionThreshold
      );
      const overallLow =
        overallCompletionRate !== null && overallCompletionRate < cfg.lowCompletionThreshold;

      if (overallLow || lowMetrics.length > 0) {
        const severity =
          overallCompletionRate !== null &&
          overallCompletionRate < cfg.lowCompletionThreshold * 0.5
            ? 'high'
            : 'medium';
        const metricDetails = lowMetrics
          .map((k) => `${METRIC_NAME_MAP[k]} ${formatRatePercent(completionRates[k])}`)
          .join('、');
        storeAnomalyTypes.push('low_completion');
        anomalies.push({
          id: `anom|lowcomp|${store.id}|${safeStart}_${safeEnd}`,
          type: 'low_completion',
          typeLabel: '完成率偏低',
          severity,
          store_id: store.id,
          store_name: store.name,
          short_name: store.short_name,
          supervisor,
          date: safeEnd,
          metric: null,
          value: overallCompletionRate,
          threshold: cfg.lowCompletionThreshold,
          lowMetrics,
          detail: `综合完成率 ${formatRatePercent(overallCompletionRate)}（阈值 ${formatRatePercent(cfg.lowCompletionThreshold)}）${
            metricDetails ? `；偏低项：${metricDetails}` : ''
          }`,
        });
      }
    }

    // 异常规则 C：数据突变异常（严格因果：仅使用当日之前的该店真实上报日作为基线！）
    const mutations = [];
    for (const d of calendarDays) {
      const curRec = inRangeByDate.get(d)?.get(store.id);
      if (!isEffectiveReportRecord(curRec)) continue;

      const priorDates = allReportedDatesAsc.filter((pd) => pd < d);
      if (priorDates.length < cfg.mutationMinHistoryDays) continue;
      const baselineDates = priorDates.slice(-cfg.mutationBaselineDays);

      for (const k of METRIC_KEYS) {
        const curVal = Math.max(0, Math.floor(Number(curRec.values?.[k]) || 0));
        const histSum = baselineDates.reduce((acc, pd) => {
          const hr = storeAllMap.get(pd);
          return acc + Math.max(0, Math.floor(Number(hr?.values?.[k]) || 0));
        }, 0);
        const baselineAvg = histSum / baselineDates.length;
        if (baselineAvg < cfg.mutationMinBaseAvg) continue;

        const absDiff = Math.abs(curVal - baselineAvg);
        const ratio = absDiff / baselineAvg;
        if (absDiff >= cfg.mutationMinAbsDiff && ratio >= cfg.mutationRatioThreshold) {
          const direction = curVal > baselineAvg ? 'spike' : 'drop';
          const evt = {
            id: `anom|mut|${store.id}|${k}|${d}`,
            type: 'data_spike_drop',
            typeLabel: direction === 'drop' ? '数据骤降' : '数据突增',
            direction,
            severity: direction === 'drop' ? 'high' : 'medium',
            store_id: store.id,
            store_name: store.name,
            short_name: store.short_name,
            supervisor,
            date: d,
            metric: k,
            value: curVal,
            baselineAvg: Number(baselineAvg.toFixed(2)),
            ratio: Number(ratio.toFixed(3)),
            threshold: cfg.mutationRatioThreshold,
            detail: `${d} ${METRIC_NAME_MAP[k]}=${curVal}，相对前 ${baselineDates.length} 个上报日均值 ${baselineAvg.toFixed(1)} ${
              direction === 'drop' ? '骤降' : '突增'
            } ${Math.round(ratio * 100)}%`,
          };
          mutations.push(evt);
          anomalies.push(evt);
        }
      }
    }
    if (mutations.length > 0) {
      storeAnomalyTypes.push('data_spike_drop');
    }

    const sumAll =
      totals.trial_flight + totals.revisit + totals.mystery_drill + totals.video_1min;

    storeStats.push({
      store_id: store.id,
      store_name: store.name,
      short_name: store.short_name,
      supervisor,
      denominatorDays,
      reportedDays,
      missedDays: Math.max(0, denominatorDays - reportedDays),
      reportRate,
      totals,
      sumAll,
      achievedDays,
      completionRates,
      targetAchievementRates,
      overallCompletionRate,
      currentConsecutiveMissedDays: streaks.currentConsecutiveMissedDays,
      maxConsecutiveMissedDays: streaks.maxConsecutiveMissedDays,
      anomalyTypes: storeAnomalyTypes,
      mutationCount: mutations.length,
      isAnomalous: storeAnomalyTypes.length > 0,
    });
  }

  // 3. 督导维度汇总（严格店日加权微平均）
  const supervisorBuckets = new Map();
  for (const st of storeStats) {
    if (!supervisorBuckets.has(st.supervisor)) {
      supervisorBuckets.set(st.supervisor, {
        supervisor: st.supervisor,
        storeCount: 0,
        reportedStoreDays: 0,
        totalStoreDays: 0,
        totals: { trial_flight: 0, revisit: 0, mystery_drill: 0, video_1min: 0 },
        achievedStoreDays: { trial_flight: 0, revisit: 0, mystery_drill: 0, video_1min: 0 },
        anomalyStoreCount: 0,
        maxConsecutiveMissedDays: 0,
      });
    }
    const b = supervisorBuckets.get(st.supervisor);
    b.storeCount += 1;
    b.reportedStoreDays += st.reportedDays;
    b.totalStoreDays += st.denominatorDays;
    for (const k of METRIC_KEYS) {
      b.totals[k] += st.totals[k];
      b.achievedStoreDays[k] += st.achievedDays[k];
    }
    if (st.isAnomalous) b.anomalyStoreCount += 1;
    if (st.currentConsecutiveMissedDays > b.maxConsecutiveMissedDays) {
      b.maxConsecutiveMissedDays = st.currentConsecutiveMissedDays;
    }
  }

  const supervisorSummary = Array.from(supervisorBuckets.values())
    .map((b) => {
      const reportRate = b.totalStoreDays > 0 ? b.reportedStoreDays / b.totalStoreDays : null;
      const completionRates = {};
      for (const k of METRIC_KEYS) {
        completionRates[k] =
          b.totalStoreDays > 0 && cfg.dailyTargets[k] > 0
            ? b.achievedStoreDays[k] / b.totalStoreDays
            : null;
      }
      const validComp = activeTargetMetrics
        .map((k) => completionRates[k])
        .filter((v) => v !== null);
      const overallCompletionRate =
        validComp.length > 0 ? validComp.reduce((a, c) => a + c, 0) / validComp.length : null;
      const sumAll =
        b.totals.trial_flight + b.totals.revisit + b.totals.mystery_drill + b.totals.video_1min;
      return {
        supervisor: b.supervisor,
        storeCount: b.storeCount,
        reportedStoreDays: b.reportedStoreDays,
        totalStoreDays: b.totalStoreDays,
        reportRate,
        totals: b.totals,
        sumAll,
        completionRates,
        overallCompletionRate,
        anomalyStoreCount: b.anomalyStoreCount,
        maxConsecutiveMissedDays: b.maxConsecutiveMissedDays,
      };
    })
    .sort(
      (a, b) =>
        (b.overallCompletionRate ?? -1) - (a.overallCompletionRate ?? -1) ||
        b.sumAll - a.sumAll
    );

  // 4. 全盘汇总
  const grandTotals = { trial_flight: 0, revisit: 0, mystery_drill: 0, video_1min: 0 };
  const grandAchieved = { trial_flight: 0, revisit: 0, mystery_drill: 0, video_1min: 0 };
  let grandReportedStoreDays = 0;
  const grandTotalStoreDays = activeStores.length * denominatorDays;

  for (const st of storeStats) {
    grandReportedStoreDays += st.reportedDays;
    for (const k of METRIC_KEYS) {
      grandTotals[k] += st.totals[k];
      grandAchieved[k] += st.achievedDays[k];
    }
  }

  const grandCompletionRates = {};
  for (const k of METRIC_KEYS) {
    grandCompletionRates[k] =
      grandTotalStoreDays > 0 && cfg.dailyTargets[k] > 0
        ? grandAchieved[k] / grandTotalStoreDays
        : null;
  }
  const validGrandComp = activeTargetMetrics
    .map((k) => grandCompletionRates[k])
    .filter((v) => v !== null);
  const grandOverallCompletionRate =
    validGrandComp.length > 0
      ? validGrandComp.reduce((a, b) => a + b, 0) / validGrandComp.length
      : null;

  // 异常排序：严重程度 high 在前，其次按类型与日期倒序
  const sevRank = { high: 0, medium: 1, low: 2 };
  anomalies.sort(
    (a, b) =>
      (sevRank[a.severity] ?? 9) - (sevRank[b.severity] ?? 9) ||
      b.date.localeCompare(a.date) ||
      a.store_id.localeCompare(b.store_id)
  );

  const rankingByCompletion = [...storeStats].sort(
    (a, b) =>
      (b.overallCompletionRate ?? -1) - (a.overallCompletionRate ?? -1) ||
      b.sumAll - a.sumAll
  );
  const rankingByTotal = [...storeStats].sort(
    (a, b) => b.sumAll - a.sumAll || (b.reportRate ?? -1) - (a.reportRate ?? -1)
  );
  const rankingByMissed = [...storeStats].sort(
    (a, b) =>
      b.currentConsecutiveMissedDays - a.currentConsecutiveMissedDays ||
      b.missedDays - a.missedDays ||
      a.sumAll - b.sumAll
  );

  const anomalousStoreCount = storeStats.filter((s) => s.isAnomalous).length;

  return {
    range: {
      startDate: safeStart,
      endDate: safeEnd,
      calendarDayCount: calendarDays.length,
      activeDayCount: activeDays.length,
      denominatorDays,
      denominatorMode: cfg.denominatorMode,
      activeDays,
    },
    config: cfg,
    summary: {
      storeCount: activeStores.length,
      anomalousStoreCount,
      anomalyEventCount: anomalies.length,
      grandReportedStoreDays,
      grandTotalStoreDays,
      reportRate: grandTotalStoreDays > 0 ? grandReportedStoreDays / grandTotalStoreDays : null,
      grandTotals,
      sumAll:
        grandTotals.trial_flight +
        grandTotals.revisit +
        grandTotals.mystery_drill +
        grandTotals.video_1min,
      completionRates: grandCompletionRates,
      overallCompletionRate: grandOverallCompletionRate,
    },
    dailySeries,
    supervisorSummary,
    storeStats,
    rankingByCompletion,
    rankingByTotal,
    rankingByMissed,
    anomalies,
  };
}

/**
 * 构建可写入 CloudBase PostgreSQL analysis_snapshots 表的分析快照对象
 */
export function buildAnalysisSnapshot(result, actor = 'local', nowIso = new Date().toISOString()) {
  const mode = result.config?.denominatorMode || 'active_days';
  const id = `${result.range.startDate}_${result.range.endDate}|${mode}|${nowIso.slice(0, 19)}`;
  return {
    id,
    range_start: result.range.startDate,
    range_end: result.range.endDate,
    denominator_mode: mode,
    thresholds: result.config,
    summary: result.summary,
    supervisor_stats: result.supervisorSummary,
    anomalies: result.anomalies,
    computed_at: nowIso,
    computed_by: actor,
  };
}
