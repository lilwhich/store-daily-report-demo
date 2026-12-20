/**
 * 分析层视图（src/ui/trends-view.js）
 * 数据中台第四层：基于日报台账的门店维度排行 + 督导维度汇总 + 异常清单 + 每日堆叠趋势
 * 支持：自定义日期范围筛选、考核阈值实时调整、保存分析快照（写入本地与云端同步队列）、导出分析报告 .xlsx
 */

import { METRIC_KEYS } from '../core/constants.js';
import { analyzeLedger, formatRatePercent } from '../core/analysis.js';
import { esc } from './helpers.js';

function renderThresholdConfigPanel(cfg) {
  return `
    <div style="background:var(--bg-subtle);border:1px solid var(--border-color);border-radius:var(--radius-md);padding:12px 14px;margin-bottom:14px;">
      <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px;margin-bottom:10px;">
        <strong style="font-size:13px;">分析口径与异常阈值配置（修改后即时重算，详见《规范.md》§9）</strong>
        <button type="button" class="btn btn-primary btn-sm" data-action="save-analysis-config">保存并重算口径</button>
      </div>
      <div class="form-grid" style="grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:10px;">
        <div class="form-field">
          <label for="an-denom-mode">分母天数口径</label>
          <select id="an-denom-mode" class="select">
            <option value="active_days" ${cfg.denominatorMode === 'active_days' ? 'selected' : ''}>有效基准日（推荐，排除空白日）</option>
            <option value="calendar_days" ${cfg.denominatorMode === 'calendar_days' ? 'selected' : ''}>全部日历日（严口径）</option>
          </select>
        </div>
        <div class="form-field">
          <label for="an-target-trial">试飞日目标（次）</label>
          <input type="number" min="0" step="1" id="an-target-trial" class="input" value="${cfg.dailyTargets.trial_flight}" />
        </div>
        <div class="form-field">
          <label for="an-target-revisit">回访日目标（次）</label>
          <input type="number" min="0" step="1" id="an-target-revisit" class="input" value="${cfg.dailyTargets.revisit}" />
        </div>
        <div class="form-field">
          <label for="an-target-drill">神访演练日目标（次）</label>
          <input type="number" min="0" step="1" id="an-target-drill" class="input" value="${cfg.dailyTargets.mystery_drill}" />
        </div>
        <div class="form-field">
          <label for="an-target-video">1min视频日目标（条）</label>
          <input type="number" min="0" step="1" id="an-target-video" class="input" value="${cfg.dailyTargets.video_1min}" />
        </div>
        <div class="form-field">
          <label for="an-missed-th">连续未报告警阈值（天）</label>
          <input type="number" min="1" max="30" step="1" id="an-missed-th" class="input" value="${cfg.consecutiveMissedThreshold}" />
        </div>
        <div class="form-field">
          <label for="an-lowcomp-th">完成率偏低阈值（%）</label>
          <input type="number" min="0" max="100" step="5" id="an-lowcomp-th" class="input" value="${Math.round(cfg.lowCompletionThreshold * 100)}" />
        </div>
        <div class="form-field">
          <label for="an-mut-th">突变偏离阈值（±%）</label>
          <input type="number" min="10" max="500" step="10" id="an-mut-th" class="input" value="${Math.round(cfg.mutationRatioThreshold * 100)}" />
        </div>
      </div>
    </div>
  `;
}

function renderAnomalyPanel(analysis) {
  const anomalies = analysis.anomalies || [];
  if (anomalies.length === 0) {
    return `
      <div style="padding:26px;text-align:center;color:#166534;background:var(--success-bg);border:1px solid var(--success-border);border-radius:var(--radius-md);">
        ${
          analysis.range.denominatorDays === 0
            ? '当前日期区间暂无已录入的有效台账数据，请先在「今日工作台」导入并确认入表。'
            : '✓ 当前口径与阈值下，区间内未检出异常门店。'
        }
      </div>
    `;
  }

  return `
    <div class="table-wrap">
      <table class="data-table">
        <thead>
          <tr>
            <th>级别</th>
            <th>异常类型</th>
            <th>门店</th>
            <th>督导</th>
            <th>日期</th>
            <th>诊断证据</th>
            <th>操作</th>
          </tr>
        </thead>
        <tbody>
          ${anomalies
            .map((a) => {
              const sevChip =
                a.severity === 'high'
                  ? '<span class="chip chip-danger" style="padding:1px 7px;font-size:11px;">严重</span>'
                  : '<span class="chip chip-warning" style="padding:1px 7px;font-size:11px;">警告</span>';
              const typeCls =
                a.type === 'consecutive_missed'
                  ? 'chip-danger'
                  : a.type === 'low_completion'
                    ? 'chip-warning'
                    : 'chip-primary';
              return `
                <tr>
                  <td>${sevChip}</td>
                  <td><span class="chip ${typeCls}" style="padding:1px 7px;font-size:11px;">${esc(a.typeLabel)}</span></td>
                  <td style="font-weight:600;white-space:nowrap;">${esc(a.short_name)}</td>
                  <td style="white-space:nowrap;">${esc(a.supervisor)}</td>
                  <td style="font-family:var(--font-mono);white-space:nowrap;">${esc(a.date)}</td>
                  <td style="min-width:220px;">${esc(a.detail)}</td>
                  <td>
                    <button type="button" class="btn btn-sm" data-action="jump-to-ledger-date" data-date="${esc(a.date)}">核查台账</button>
                  </td>
                </tr>
              `;
            })
            .join('')}
        </tbody>
      </table>
    </div>
  `;
}

function renderSupervisorPanel(analysis) {
  const list = analysis.supervisorSummary || [];
  if (list.length === 0) {
    return `<div style="padding:20px;text-align:center;color:var(--text-secondary);">暂无启用门店</div>`;
  }

  return `
    <div style="font-size:12px;color:var(--text-secondary);margin-bottom:8px;">
      督导分组完全由「系统设置 → 门店名单」中的「督导/分组」字段驱动（空值归入“未分配督导”）。组完成率按店日加权精确汇总。
    </div>
    <div class="table-wrap">
      <table class="data-table">
        <thead>
          <tr>
            <th>督导 / 分组</th>
            <th>门店数</th>
            <th>上报率</th>
            <th>综合完成率</th>
            <th class="th-trial">试飞 (量/率)</th>
            <th class="th-revisit">回访 (量/率)</th>
            <th class="th-drill">神访 (量/率)</th>
            <th class="th-video">1min (量/率)</th>
            <th>异常门店</th>
            <th>最长连续未报</th>
          </tr>
        </thead>
        <tbody>
          ${list
            .map(
              (g) => `
                <tr>
                  <td style="font-weight:700;white-space:nowrap;">${esc(g.supervisor)}</td>
                  <td style="font-family:var(--font-mono);">${g.storeCount}</td>
                  <td style="font-family:var(--font-mono);font-weight:600;">${formatRatePercent(g.reportRate)}</td>
                  <td style="font-family:var(--font-mono);font-weight:700;">${formatRatePercent(g.overallCompletionRate)}</td>
                  ${METRIC_KEYS.map(
                    (k) => `<td style="font-family:var(--font-mono);white-space:nowrap;">${g.totals[k]} <span style="color:var(--text-muted);font-size:11px;">(${formatRatePercent(g.completionRates[k])})</span></td>`
                  ).join('')}
                  <td>
                    ${
                      g.anomalyStoreCount > 0
                        ? `<span class="chip chip-danger" style="padding:1px 7px;font-size:11px;">${g.anomalyStoreCount} 家</span>`
                        : '<span class="chip chip-success" style="padding:1px 7px;font-size:11px;">正常</span>'
                    }
                  </td>
                  <td style="font-family:var(--font-mono);">${g.maxConsecutiveMissedDays} 天</td>
                </tr>
              `
            )
            .join('')}
        </tbody>
      </table>
    </div>
  `;
}

function renderStoreRankingPanel(analysis, state) {
  const supervisorFilter = state.analysisSupervisorFilter || '__all__';
  const sortBy = state.analysisSortBy || 'completion';
  const supervisors = Array.from(new Set(analysis.storeStats.map((s) => s.supervisor)));

  let rows =
    sortBy === 'total'
      ? analysis.rankingByTotal
      : sortBy === 'missed'
        ? analysis.rankingByMissed
        : analysis.rankingByCompletion;

  if (supervisorFilter !== '__all__') {
    rows = rows.filter((r) => r.supervisor === supervisorFilter);
  }

  return `
    <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:10px;margin-bottom:10px;">
      <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
        <label style="font-size:12px;font-weight:600;">按督导筛选：</label>
        <select class="select" id="an-sup-filter" data-action="change-analysis-sup-filter">
          <option value="__all__">全部督导（${analysis.storeStats.length} 家）</option>
          ${supervisors
            .map(
              (sup) =>
                `<option value="${esc(sup)}" ${supervisorFilter === sup ? 'selected' : ''}>${esc(sup)}</option>`
            )
            .join('')}
        </select>
      </div>
      <div style="display:flex;gap:6px;flex-wrap:wrap;">
        <button type="button" class="btn btn-sm ${sortBy === 'completion' ? 'btn-primary' : ''}" data-action="set-analysis-sort" data-sort="completion">按综合完成率</button>
        <button type="button" class="btn btn-sm ${sortBy === 'total' ? 'btn-primary' : ''}" data-action="set-analysis-sort" data-sort="total">按四项总量</button>
        <button type="button" class="btn btn-sm ${sortBy === 'missed' ? 'btn-primary' : ''}" data-action="set-analysis-sort" data-sort="missed">按连续未报</button>
      </div>
    </div>

    <div class="table-wrap">
      <table class="data-table">
        <thead>
          <tr>
            <th>#</th>
            <th>门店</th>
            <th>督导</th>
            <th>上报率</th>
            <th>综合完成率</th>
            <th class="th-trial">试飞 (量/率)</th>
            <th class="th-revisit">回访 (量/率)</th>
            <th class="th-drill">神访 (量/率)</th>
            <th class="th-video">1min (量/率)</th>
            <th>连续未报 (当前/最长)</th>
            <th>状态</th>
          </tr>
        </thead>
        <tbody>
          ${rows
            .map(
              (s, i) => `
                <tr>
                  <td style="font-family:var(--font-mono);font-weight:700;">#${i + 1}</td>
                  <td style="font-weight:600;white-space:nowrap;">${esc(s.short_name)}</td>
                  <td style="white-space:nowrap;">${esc(s.supervisor)}</td>
                  <td style="font-family:var(--font-mono);">${formatRatePercent(s.reportRate)}</td>
                  <td style="font-family:var(--font-mono);font-weight:700;">${formatRatePercent(s.overallCompletionRate)}</td>
                  ${METRIC_KEYS.map(
                    (k) => `<td style="font-family:var(--font-mono);white-space:nowrap;">${s.totals[k]} <span style="color:var(--text-muted);font-size:11px;">(${formatRatePercent(s.completionRates[k])})</span></td>`
                  ).join('')}
                  <td style="font-family:var(--font-mono);white-space:nowrap;">
                    ${s.currentConsecutiveMissedDays} / ${s.maxConsecutiveMissedDays} 天
                  </td>
                  <td style="white-space:nowrap;">
                    ${
                      s.isAnomalous
                        ? `<span class="chip chip-danger" style="padding:1px 7px;font-size:11px;">异常 (${s.anomalyTypes.length})</span>`
                        : '<span class="chip chip-success" style="padding:1px 7px;font-size:11px;">正常</span>'
                    }
                  </td>
                </tr>
              `
            )
            .join('')}
        </tbody>
      </table>
    </div>
  `;
}

export function renderTrendsView(state) {
  const startDate = state.analysisStartDate || state.dataDate;
  const endDate = state.analysisEndDate || state.dataDate;
  const analysis = analyzeLedger({
    records: state.allRecords,
    stores: state.stores,
    startDate,
    endDate,
    config: state.config?.analysis,
  });

  const maxDaySum = Math.max(1, ...analysis.dailySeries.map((d) => d.sumAll));
  const subTab = state.analysisSubTab || 'anomalies';
  const denomLabel =
    analysis.range.denominatorMode === 'calendar_days' ? '全部日历日' : '有效基准日';
  const snapshotCount = (state.analysisSnapshots || []).length;

  return `
    <div class="card">
      <div class="card-header">
        <div>
          <h2 class="card-title">分析层 · 督导复盘与异常监控</h2>
          <p class="card-sub">
            区间 ${esc(analysis.range.startDate)} ~ ${esc(analysis.range.endDate)} ·
            共 ${analysis.range.calendarDayCount} 个日历日 / 有效基准日 ${analysis.range.activeDayCount} 天（当前分母：<strong>${denomLabel} ${analysis.range.denominatorDays} 天</strong>）
          </p>
        </div>
        <div class="toolbar-right">
          <button type="button" class="btn btn-sm" data-action="toggle-analysis-config">
            ${state.showAnalysisConfig ? '收起口径配置 ▲' : '口径与阈值配置 ⚙'}
          </button>
          <button type="button" class="btn btn-sm" data-action="save-analysis-snapshot">
            保存分析快照 (${snapshotCount})
          </button>
          <button type="button" class="btn btn-primary btn-sm" data-action="export-analysis-xlsx">
            导出分析报告 .xlsx
          </button>
        </div>
      </div>

      <div class="analysis-filter-bar">
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
          <input type="date" id="an-start-date" class="date-input" value="${esc(startDate)}" aria-label="分析起始日期" />
          <span style="color:var(--text-muted);">至</span>
          <input type="date" id="an-end-date" class="date-input" value="${esc(endDate)}" aria-label="分析截止日期" />
          <button type="button" class="btn btn-sm btn-primary" data-action="apply-analysis-range">应用筛选</button>
        </div>
        <div style="display:flex;gap:6px;flex-wrap:wrap;">
          <button type="button" class="btn btn-sm ${state.trendWindowDays === 7 ? 'btn-primary' : ''}" data-action="set-trend-days" data-days="7">近 7 天</button>
          <button type="button" class="btn btn-sm ${state.trendWindowDays === 14 ? 'btn-primary' : ''}" data-action="set-trend-days" data-days="14">近 14 天</button>
          <button type="button" class="btn btn-sm ${state.trendWindowDays === 30 ? 'btn-primary' : ''}" data-action="set-trend-days" data-days="30">近 30 天</button>
        </div>
      </div>

      ${state.showAnalysisConfig ? renderThresholdConfigPanel(analysis.config) : ''}

      <div class="kpi-grid kpi-grid-6">
        <div class="kpi-card trial_flight">
          <div style="font-size:12px;font-weight:600;color:var(--c-trial);">试飞总量 / 完成率</div>
          <div class="kpi-val" style="color:var(--c-trial);">${analysis.summary.grandTotals.trial_flight}</div>
          <div style="font-size:11.5px;color:var(--text-secondary);">达标率 ${formatRatePercent(analysis.summary.completionRates.trial_flight)}</div>
        </div>
        <div class="kpi-card revisit">
          <div style="font-size:12px;font-weight:600;color:var(--c-revisit);">回访总量 / 完成率</div>
          <div class="kpi-val" style="color:var(--c-revisit);">${analysis.summary.grandTotals.revisit}</div>
          <div style="font-size:11.5px;color:var(--text-secondary);">达标率 ${formatRatePercent(analysis.summary.completionRates.revisit)}</div>
        </div>
        <div class="kpi-card mystery_drill">
          <div style="font-size:12px;font-weight:600;color:var(--c-drill);">神访演练 / 完成率</div>
          <div class="kpi-val" style="color:var(--c-drill);">${analysis.summary.grandTotals.mystery_drill}</div>
          <div style="font-size:11.5px;color:var(--text-secondary);">达标率 ${formatRatePercent(analysis.summary.completionRates.mystery_drill)}</div>
        </div>
        <div class="kpi-card video_1min">
          <div style="font-size:12px;font-weight:600;color:var(--c-video);">1min视频 / 完成率</div>
          <div class="kpi-val" style="color:var(--c-video);">${analysis.summary.grandTotals.video_1min}</div>
          <div style="font-size:11.5px;color:var(--text-secondary);">达标率 ${formatRatePercent(analysis.summary.completionRates.video_1min)}</div>
        </div>
        <div class="kpi-card" style="border-left-color:#16a34a;">
          <div style="font-size:12px;font-weight:600;color:#15803d;">综合完成率 / 上报率</div>
          <div class="kpi-val" style="color:#15803d;">${formatRatePercent(analysis.summary.overallCompletionRate)}</div>
          <div style="font-size:11.5px;color:var(--text-secondary);">上报率 ${formatRatePercent(analysis.summary.reportRate)}</div>
        </div>
        <div class="kpi-card" style="border-left-color:#dc2626;">
          <div style="font-size:12px;font-weight:600;color:#b91c1c;">异常门店 / 事件数</div>
          <div class="kpi-val" style="color:#b91c1c;">${analysis.summary.anomalousStoreCount}</div>
          <div style="font-size:11.5px;color:var(--text-secondary);">共 ${analysis.summary.anomalyEventCount} 条告警</div>
        </div>
      </div>

      <div style="margin-bottom:8px;font-size:12.5px;font-weight:600;color:var(--text-secondary);">每日四项指标堆叠柱状趋势（悬停查看当日分项明细）</div>
      <div class="trend-bars">
        ${analysis.dailySeries
          .map((d) => {
            const totalH = Math.round((d.sumAll / maxDaySum) * 140);
            const hTrial = d.sumAll ? Math.round((d.totals.trial_flight / d.sumAll) * totalH) : 0;
            const hRev = d.sumAll ? Math.round((d.totals.revisit / d.sumAll) * totalH) : 0;
            const hDrill = d.sumAll ? Math.round((d.totals.mystery_drill / d.sumAll) * totalH) : 0;
            const hVid = Math.max(0, totalH - hTrial - hRev - hDrill);
            const tip = `${d.date}（上报 ${d.reportedCount}/${d.totalStores} 家）\n试飞: ${d.totals.trial_flight} | 回访: ${d.totals.revisit} | 神访演练: ${d.totals.mystery_drill} | 1min视频: ${d.totals.video_1min}`;
            return `
              <div class="trend-col" title="${esc(tip)}">
                <div style="font-size:10px;font-family:var(--font-mono);color:var(--text-muted);">${d.sumAll || ''}</div>
                <div class="trend-stack" style="height:${Math.max(4, totalH)}px;">
                  <div style="height:${hTrial}px;background:var(--c-trial);"></div>
                  <div style="height:${hRev}px;background:var(--c-revisit);"></div>
                  <div style="height:${hDrill}px;background:var(--c-drill);"></div>
                  <div style="height:${hVid}px;background:var(--c-video);"></div>
                </div>
                <div class="trend-date">${esc(d.date.slice(5))}</div>
              </div>
            `;
          })
          .join('')}
      </div>
    </div>

    <div class="card">
      <div class="card-header" style="margin-bottom:12px;">
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          <button type="button" class="btn btn-sm ${subTab === 'anomalies' ? 'btn-primary' : ''}" data-action="set-analysis-subtab" data-subtab="anomalies">
            异常清单 (${analysis.anomalies.length})
          </button>
          <button type="button" class="btn btn-sm ${subTab === 'supervisors' ? 'btn-primary' : ''}" data-action="set-analysis-subtab" data-subtab="supervisors">
            督导维度汇总 (${analysis.supervisorSummary.length})
          </button>
          <button type="button" class="btn btn-sm ${subTab === 'stores' ? 'btn-primary' : ''}" data-action="set-analysis-subtab" data-subtab="stores">
            门店维度排行 (${analysis.storeStats.length})
          </button>
        </div>
      </div>

      ${
        subTab === 'supervisors'
          ? renderSupervisorPanel(analysis)
          : subTab === 'stores'
            ? renderStoreRankingPanel(analysis, state)
            : renderAnomalyPanel(analysis)
      }
    </div>
  `;
}
