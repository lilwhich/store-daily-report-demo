/**
 * 全景数据看板视图（src/ui/dashboard-view.js）
 * 一屏查看系统全部数据：
 *   1. 全局筛选栏（默认覆盖全部已有数据，支持近 7/14/30 天/自定义 + 督导/指标/状态/关键词）
 *   2. 核心 KPI 与系统资产健康度条（台账/门店/微信名绑定/回填打卡/审计日志/快照/映射有效期）
 *   3. 门店 × 日期全景矩阵（冻结首列，支持点击任意单元格查看原始记录详情）
 *   4. 双栏：四表回填打卡进度 + 督导分组汇总
 *   5. 全量底层数据浏览器（台账明细 / 门店与绑定 / 审计与冲突日志 / 异常清单 / 分析快照）
 */

import { DEFAULT_METRICS, METRIC_KEYS } from '../core/constants.js';
import { formatRatePercent } from '../core/analysis.js';
import { buildDashboardData } from '../core/dashboard.js';
import { esc } from './helpers.js';

const METRIC_META = Object.fromEntries(DEFAULT_METRICS.map((m) => [m.key, m]));
const METRIC_COLOR_VAR = {
  trial_flight: 'var(--c-trial)',
  revisit: 'var(--c-revisit)',
  mystery_drill: 'var(--c-drill)',
  video_1min: 'var(--c-video)',
};

function renderOverviewKpis(dash) {
  const ov = dash.overview;
  const sync = ov.syncSummary;
  const expiry = ov.sheetMapExpiry;
  const isFiltered = dash.range.allDatesCount > 0 && dash.range.allDatesCount !== dash.range.activeDayCount;

  const syncChip = !sync
    ? '<span class="chip">同步未初始化</span>'
    : !sync.authenticated
      ? `<span class="chip chip-danger">未登录（${sync.mode === 'mock' ? 'Mock' : 'CloudBase'}）</span>`
      : `<span class="chip chip-success">${esc(sync.displayName || sync.uid)} (${esc(sync.role)}) · ${sync.pendingCount > 0 ? `待同步 ${sync.pendingCount}` : '已同步'}</span>`;

  const mapChip = expiry.provisional
    ? '<span class="chip chip-danger">⚠ 占位映射</span>'
    : expiry.expired
      ? `<span class="chip chip-warning">⚠ 映射已过期 (${esc(expiry.minMaxDate || '-')})</span>`
      : `<span class="chip chip-success">正式映射至 ${esc(expiry.minMaxDate || '-')}</span>`;

  return `
    <div class="kpi-grid kpi-grid-6">
      <div class="kpi-card trial_flight">
        <div class="dash-kpi-label" style="color:var(--c-trial);">试飞总量</div>
        <div class="kpi-val" style="color:var(--c-trial);">${ov.rangeTotals.trial_flight}</div>
        <div class="dash-kpi-sub">达标率 ${formatRatePercent(ov.rangeCompletionRates.trial_flight)}${isFiltered ? ` · 累计 ${ov.allTimeTotals.trial_flight}` : ''}</div>
      </div>
      <div class="kpi-card revisit">
        <div class="dash-kpi-label" style="color:var(--c-revisit);">回访总量</div>
        <div class="kpi-val" style="color:var(--c-revisit);">${ov.rangeTotals.revisit}</div>
        <div class="dash-kpi-sub">达标率 ${formatRatePercent(ov.rangeCompletionRates.revisit)}${isFiltered ? ` · 累计 ${ov.allTimeTotals.revisit}` : ''}</div>
      </div>
      <div class="kpi-card mystery_drill">
        <div class="dash-kpi-label" style="color:var(--c-drill);">神访演练总量</div>
        <div class="kpi-val" style="color:var(--c-drill);">${ov.rangeTotals.mystery_drill}</div>
        <div class="dash-kpi-sub">达标率 ${formatRatePercent(ov.rangeCompletionRates.mystery_drill)}${isFiltered ? ` · 累计 ${ov.allTimeTotals.mystery_drill}` : ''}</div>
      </div>
      <div class="kpi-card video_1min">
        <div class="dash-kpi-label" style="color:var(--c-video);">1min视频总量</div>
        <div class="kpi-val" style="color:var(--c-video);">${ov.rangeTotals.video_1min}</div>
        <div class="dash-kpi-sub">达标率 ${formatRatePercent(ov.rangeCompletionRates.video_1min)}${isFiltered ? ` · 累计 ${ov.allTimeTotals.video_1min}` : ''}</div>
      </div>
      <div class="kpi-card" style="border-left-color:#16a34a;">
        <div class="dash-kpi-label" style="color:#15803d;">综合完成率 / 上报率</div>
        <div class="kpi-val" style="color:#15803d;">${formatRatePercent(ov.rangeOverallCompletionRate)}</div>
        <div class="dash-kpi-sub">上报 ${ov.grandReportedStoreDays}/${ov.grandTotalStoreDays} 店日 (${formatRatePercent(ov.rangeReportRate)})</div>
      </div>
      <div class="kpi-card" style="border-left-color:#dc2626;">
        <div class="dash-kpi-label" style="color:#b91c1c;">异常门店 / 告警事件</div>
        <div class="kpi-val" style="color:#b91c1c;">${ov.anomalousStoreCount}</div>
        <div class="dash-kpi-sub">告警 ${ov.anomalyEventCount} 条 · 累计 ${ov.allTimeRecordCount} 条记录</div>
      </div>
    </div>

    <div class="dash-meta-strip">
      <span class="chip chip-primary">📅 全库 ${dash.range.allDatesCount} 天数据（${ov.allTimeReportedRecords} 条真实上报）</span>
      <span class="chip">🏪 ${ov.activeStores}/${ov.totalStores} 家启用门店 · ${ov.supervisorGroupCount} 组督导</span>
      <span class="chip">👤 微信名绑定 ${ov.activeMappingCount} 生效 / ${ov.disabledMappingCount} 停用</span>
      <span class="chip ${ov.fillStaleCount > 0 ? 'chip-warning' : ''}">📋 回填打卡：${ov.fillDoneCount} 已填 / ${ov.fillStaleCount} 过期 / ${ov.fillPendingCount} 待填</span>
      <span class="chip">🛡 日志：${ov.syncConflictCount} 冲突 / ${ov.mappingAuditCount} 映射审计</span>
      <span class="chip">📸 分析快照 ${ov.snapshotCount} 份</span>
      ${mapChip}
      ${syncChip}
    </div>
  `;
}

function renderMatrixSection(dash) {
  const { dates, rows, colTotals, grandSum, metricFilter } = dash.matrix;
  const metricLabel =
    metricFilter === 'all' ? '四项合计' : METRIC_META[metricFilter]?.name || metricFilter;
  const isSingle = metricFilter !== 'all';

  if (dates.length === 0) {
    return `
      <div class="card">
        <div class="card-header">
          <h3 class="card-title">门店 × 日期全景矩阵</h3>
        </div>
        <div style="padding:24px;text-align:center;color:var(--text-secondary);background:var(--bg-subtle);border-radius:var(--radius-md);">
          当前没有日期范围数据。请先在「今日工作台」导入数据，或点击右上角登录后同步云端数据。
        </div>
      </div>
    `;
  }

  return `
    <div class="card">
      <div class="card-header">
        <div>
          <h3 class="card-title">门店 × 日期全景矩阵（当前显示：${esc(metricLabel)}）</h3>
          <p class="card-sub">
            共 ${rows.length} 家门店 × ${dates.length} 天；点击任意数值单元格查看该店当日四项明细、来源与聊天原文；点击日期表头直达当日台账。
            <span style="margin-left:8px;">
              <span class="dash-legend-dot" style="background:var(--success-bg);border-color:var(--success-border);"></span> 达标/已报
              <span class="dash-legend-dot" style="background:#fffbeb;border-color:#fcd34d;margin-left:6px;"></span> 人工锁
              <span class="dash-legend-dot" style="background:#f8fafc;border-color:var(--border-color);margin-left:6px;"></span> 未报补0
            </span>
          </p>
        </div>
        <div class="toolbar-right" style="gap:4px;">
          <button type="button" class="btn btn-sm ${metricFilter === 'all' ? 'btn-primary' : ''}" data-action="set-dashboard-metric" data-metric="all">合计</button>
          ${METRIC_KEYS.map(
            (k) => `<button type="button" class="btn btn-sm ${metricFilter === k ? 'btn-primary' : ''}" data-action="set-dashboard-metric" data-metric="${k}">${esc(METRIC_META[k].name)}</button>`
          ).join('')}
        </div>
      </div>

      ${
        rows.length === 0
          ? `<div style="padding:22px;text-align:center;color:var(--text-secondary);background:var(--bg-subtle);border-radius:var(--radius-md);">当前筛选条件下没有匹配门店。</div>`
          : `<div class="table-wrap" style="max-height:560px;overflow:auto;">
              <table class="data-table dashboard-matrix-table">
                <thead>
                  <tr>
                    <th class="matrix-sticky-col">门店 / 督导</th>
                    ${dates
                      .map(
                        (d) => `<th class="matrix-date-th">
                          <button type="button" class="matrix-date-btn" data-action="jump-to-ledger-date" data-date="${esc(d)}" title="跳转到 ${esc(d)} 当日台账">${esc(d.slice(5))}</button>
                        </th>`
                      )
                      .join('')}
                    <th style="text-align:center;">上报</th>
                    <th style="text-align:right;">合计</th>
                    <th style="text-align:right;">完成率</th>
                  </tr>
                </thead>
                <tbody>
                  ${rows
                    .map(
                      (r) => `
                        <tr>
                          <td class="matrix-sticky-col">
                            <div class="matrix-store-name">
                              ${esc(r.short_name)}
                              ${r.isAnomalous ? `<span class="chip chip-danger" style="font-size:10px;padding:0 5px;">异常</span>` : ''}
                            </div>
                            <div class="matrix-store-meta">${esc(r.supervisor)}${r.activeSenders.length ? ` · ${esc(r.activeSenders.join('/'))}` : ''}</div>
                          </td>
                          ${r.cells
                            .map((c) => {
                              if (!c.exists) {
                                return `<td class="matrix-td"><span class="matrix-cell-empty">—</span></td>`;
                              }
                              const cls = [
                                'matrix-cell-btn',
                                c.manual
                                  ? 'is-manual'
                                  : c.reported
                                    ? c.hitTarget
                                      ? 'is-hit'
                                      : 'is-reported'
                                    : 'is-zero',
                              ].join(' ');
                              const tip = `${r.short_name} · ${c.date}\n试飞 ${c.values.trial_flight} | 回访 ${c.values.revisit} | 神访 ${c.values.mystery_drill} | 1min ${c.values.video_1min}\n${c.reported ? '真实上报' : c.manual ? '人工补录' : '未报补0'}${c.reporter_nickname ? ` · 发送者 ${c.reporter_nickname}` : ''}`;
                              const valStyle =
                                isSingle && c.reported
                                  ? `color:${METRIC_COLOR_VAR[metricFilter]};`
                                  : '';
                              return `
                                <td class="matrix-td">
                                  <button
                                    type="button"
                                    class="${cls}"
                                    style="${valStyle}"
                                    data-action="view-dashboard-cell"
                                    data-date="${esc(c.date)}"
                                    data-store-id="${esc(c.store_id)}"
                                    title="${esc(tip)}"
                                  >${c.displayVal}${c.manual ? '<span class="matrix-lock-dot" title="人工锁"></span>' : ''}</button>
                                </td>
                              `;
                            })
                            .join('')}
                          <td class="matrix-summary-td" style="text-align:center;">${r.rangeReported}/${r.rangeDenom}</td>
                          <td class="matrix-summary-td" style="text-align:right;font-weight:700;">${r.rangeSum}</td>
                          <td class="matrix-summary-td" style="text-align:right;">${formatRatePercent(r.overallCompletionRate)}</td>
                        </tr>
                      `
                    )
                    .join('')}
                </tbody>
                <tfoot>
                  <tr class="matrix-foot-row">
                    <td class="matrix-sticky-col" style="font-weight:700;">每日合计（上报家数）</td>
                    ${colTotals
                      .map(
                        (ct) => `<td class="matrix-td" style="text-align:center;">
                          <div style="font-family:var(--font-mono);font-weight:700;">${ct.sum}</div>
                          <div style="font-size:10px;color:var(--text-muted);">${ct.reportedCount}家</div>
                        </td>`
                      )
                      .join('')}
                    <td class="matrix-summary-td" style="text-align:center;font-weight:700;">${rows.length}家</td>
                    <td class="matrix-summary-td" style="text-align:right;font-weight:800;">${grandSum}</td>
                    <td class="matrix-summary-td" style="text-align:right;">${formatRatePercent(dash.overview.rangeOverallCompletionRate)}</td>
                  </tr>
                </tfoot>
              </table>
            </div>`
      }
    </div>
  `;
}

function renderDualSummarySection(dash) {
  const fillRows = dash.fillOverviewRows || [];
  const supRows = dash.analysis.supervisorSummary || [];

  return `
    <div class="dash-dual-grid">
      <div class="card" style="margin-bottom:0;">
        <div class="card-header">
          <div>
            <h3 class="card-title">四表回填打卡进度（${fillRows.length} 天）</h3>
            <p class="card-sub">点击日期直达当日工作台执行复制回填或打卡。</p>
          </div>
        </div>
        ${
          fillRows.length === 0
            ? `<div style="padding:18px;text-align:center;color:var(--text-secondary);background:var(--bg-subtle);border-radius:var(--radius-md);">区间内暂无回填记录。</div>`
            : `<div class="table-wrap" style="max-height:280px;overflow:auto;">
                <table class="data-table">
                  <thead>
                    <tr>
                      <th>日期</th>
                      <th class="th-trial">试飞</th>
                      <th class="th-revisit">回访</th>
                      <th class="th-drill">神访演练</th>
                      <th class="th-video">1min</th>
                      <th>进度</th>
                    </tr>
                  </thead>
                  <tbody>
                    ${fillRows
                      .map(
                        (fr) => `
                          <tr>
                            <td style="white-space:nowrap;">
                              <button type="button" class="btn btn-sm" style="font-family:var(--font-mono);" data-action="jump-to-workbench-date" data-date="${esc(fr.date)}">${esc(fr.date)}</button>
                            </td>
                            ${METRIC_KEYS.map((k) => {
                              const cell = fr.byMetric[k];
                              const cls =
                                cell.status === 'filled'
                                  ? 'chip-success'
                                  : cell.status === 'stale'
                                    ? 'chip-warning'
                                    : '';
                              const text =
                                cell.status === 'filled'
                                  ? '已填'
                                  : cell.status === 'stale'
                                    ? '过期'
                                    : '待填';
                              return `<td><span class="chip ${cls}" style="font-size:11px;padding:1px 6px;white-space:nowrap;" title="${esc(cell.colLetter ? `列 ${cell.colLetter}` : cell.colStatus)}">${text}</span></td>`;
                            }).join('')}
                            <td style="font-family:var(--font-mono);font-weight:700;white-space:nowrap;">${fr.doneCount}/4</td>
                          </tr>
                        `
                      )
                      .join('')}
                  </tbody>
                </table>
              </div>`
        }
      </div>

      <div class="card" style="margin-bottom:0;">
        <div class="card-header">
          <div>
            <h3 class="card-title">督导分组汇总（${supRows.length} 组）</h3>
            <p class="card-sub">按「督导/分组」店日加权汇总区间表现。</p>
          </div>
        </div>
        ${
          supRows.length === 0
            ? `<div style="padding:18px;text-align:center;color:var(--text-secondary);background:var(--bg-subtle);border-radius:var(--radius-md);">暂无启用门店。</div>`
            : `<div class="table-wrap" style="max-height:280px;overflow:auto;">
                <table class="data-table">
                  <thead>
                    <tr>
                      <th>督导/分组</th>
                      <th>店数</th>
                      <th>上报率</th>
                      <th>完成率</th>
                      <th class="th-trial">试飞</th>
                      <th class="th-revisit">回访</th>
                      <th class="th-drill">神访</th>
                      <th class="th-video">1min</th>
                      <th>异常</th>
                    </tr>
                  </thead>
                  <tbody>
                    ${supRows
                      .map(
                        (g) => `
                          <tr>
                            <td style="font-weight:700;white-space:nowrap;">${esc(g.supervisor)}</td>
                            <td style="font-family:var(--font-mono);">${g.storeCount}</td>
                            <td style="font-family:var(--font-mono);">${formatRatePercent(g.reportRate)}</td>
                            <td style="font-family:var(--font-mono);font-weight:700;">${formatRatePercent(g.overallCompletionRate)}</td>
                            <td style="font-family:var(--font-mono);">${g.totals.trial_flight}</td>
                            <td style="font-family:var(--font-mono);">${g.totals.revisit}</td>
                            <td style="font-family:var(--font-mono);">${g.totals.mystery_drill}</td>
                            <td style="font-family:var(--font-mono);">${g.totals.video_1min}</td>
                            <td style="white-space:nowrap;">
                              ${
                                g.anomalyStoreCount > 0
                                  ? `<span class="chip chip-danger" style="font-size:11px;padding:1px 6px;">${g.anomalyStoreCount}家</span>`
                                  : '<span class="chip chip-success" style="font-size:11px;padding:1px 6px;">正常</span>'
                              }
                            </td>
                          </tr>
                        `
                      )
                      .join('')}
                  </tbody>
                </table>
              </div>`
        }
      </div>
    </div>
  `;
}

function renderRecordsDetailTab(dash, state) {
  const showAll = Boolean(state.dashboardShowAllRecords);
  const total = dash.filteredRecords.length;
  const rows = showAll ? dash.filteredRecords : dash.filteredRecords.slice(0, 500);

  return `
    <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px;margin-bottom:10px;">
      <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
        <label style="display:inline-flex;align-items:center;gap:5px;font-size:12.5px;cursor:pointer;">
          <input type="checkbox" id="dash-only-reported" ${state.dashboardOnlyReported ? 'checked' : ''} />
          仅看真实上报 / 人工补录
        </label>
        <span style="font-size:12px;color:var(--text-secondary);">共匹配 <strong>${total}</strong> 条明细${!showAll && total > 500 ? '（当前展示前 500 条）' : ''}</span>
      </div>
      <div style="display:flex;gap:6px;flex-wrap:wrap;">
        ${
          total > 500
            ? `<button type="button" class="btn btn-sm" data-action="toggle-dashboard-show-all">${showAll ? '收起至 500 条' : `展开全部 ${total} 条`}</button>`
            : ''
        }
        <button type="button" class="btn btn-sm" data-action="export-dashboard-csv" ${total === 0 ? 'disabled' : ''}>导出明细 CSV</button>
      </div>
    </div>
    ${
      total === 0
        ? `<div style="padding:20px;text-align:center;color:var(--text-secondary);background:var(--bg-subtle);border-radius:var(--radius-md);">当前筛选条件下暂无台账明细。</div>`
        : `<div class="table-wrap" style="max-height:460px;overflow:auto;">
            <table class="data-table">
              <thead>
                <tr>
                  <th>日期</th>
                  <th>门店</th>
                  <th>督导</th>
                  <th>状态</th>
                  <th class="th-trial">试飞</th>
                  <th class="th-revisit">回访</th>
                  <th class="th-drill">神访</th>
                  <th class="th-video">1min</th>
                  <th>合计</th>
                  <th>微信名</th>
                  <th>人工锁</th>
                  <th>原始消息摘要</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                ${rows
                  .map(
                    (r) => `
                      <tr class="${!r.effectiveReported ? 'row-unreported' : ''}">
                        <td style="font-family:var(--font-mono);white-space:nowrap;">${esc(r.record_date)}</td>
                        <td style="font-weight:600;white-space:nowrap;">${esc(r.short_name)}</td>
                        <td style="white-space:nowrap;">${esc(r.supervisor)}</td>
                        <td style="white-space:nowrap;">
                          ${
                            r.reported
                              ? '<span class="chip chip-success" style="font-size:11px;padding:1px 6px;">上报</span>'
                              : r.manualKeys.length
                                ? '<span class="chip chip-warning" style="font-size:11px;padding:1px 6px;">人工</span>'
                                : '<span class="chip" style="font-size:11px;padding:1px 6px;">补0</span>'
                          }
                        </td>
                        <td style="font-family:var(--font-mono);">${r.values.trial_flight}</td>
                        <td style="font-family:var(--font-mono);">${r.values.revisit}</td>
                        <td style="font-family:var(--font-mono);">${r.values.mystery_drill}</td>
                        <td style="font-family:var(--font-mono);">${r.values.video_1min}</td>
                        <td style="font-family:var(--font-mono);font-weight:700;">${r.sumAll}</td>
                        <td style="white-space:nowrap;">${esc(r.reporter_nickname || '-')}</td>
                        <td style="white-space:nowrap;">${r.manualKeys.length ? `<span class="src-tag src-manual">${esc(r.manualKeys.length)}项</span>` : '-'}</td>
                        <td style="max-width:220px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${esc(r.raw_text || '')}">${esc(r.raw_text || '-')}</td>
                        <td style="white-space:nowrap;">
                          <button type="button" class="btn btn-sm" data-action="view-dashboard-cell" data-date="${esc(r.record_date)}" data-store-id="${esc(r.store_id)}">详情</button>
                        </td>
                      </tr>
                    `
                  )
                  .join('')}
              </tbody>
            </table>
          </div>`
    }
  `;
}

function renderStoreDirectoryTab(dash) {
  const list = dash.storeDirectory;
  if (list.length === 0) {
    return `<div style="padding:20px;text-align:center;color:var(--text-secondary);background:var(--bg-subtle);border-radius:var(--radius-md);">当前筛选条件下暂无门店。</div>`;
  }
  return `
    <div class="table-wrap" style="max-height:460px;overflow:auto;">
      <table class="data-table">
        <thead>
          <tr>
            <th>ID</th>
            <th>启用</th>
            <th>门店 / 全称</th>
            <th>督导分组</th>
            <th>生效微信名</th>
            <th>停用历史</th>
            <th>正文别名</th>
            <th>累计上报天</th>
            <th>累计总量</th>
            <th>最近上报日</th>
          </tr>
        </thead>
        <tbody>
          ${list
            .map(
              (s) => `
                <tr style="${s.active ? '' : 'opacity:0.6;'}">
                  <td style="font-family:var(--font-mono);color:var(--text-muted);font-size:12px;">${esc(s.id)}</td>
                  <td style="white-space:nowrap;">${s.active ? '<span class="chip chip-success" style="font-size:11px;padding:1px 6px;">启用</span>' : '<span class="chip" style="font-size:11px;padding:1px 6px;">停用</span>'}</td>
                  <td style="min-width:190px;">
                    <div style="font-weight:600;">${esc(s.short_name)}</div>
                    <div style="font-size:11px;color:var(--text-muted);">${esc(s.name)}</div>
                  </td>
                  <td style="white-space:nowrap;">${esc(s.supervisor)}</td>
                  <td style="min-width:130px;">${s.activeSenders.length ? s.activeSenders.map((n) => `<span class="chip chip-success" style="font-size:11px;padding:1px 6px;margin:1px;">${esc(n)}</span>`).join('') : '<span style="color:var(--text-muted);font-size:12px;">未绑定</span>'}</td>
                  <td style="font-size:11.5px;color:var(--text-muted);">${s.disabledSenders.length ? esc(s.disabledSenders.join(' / ')) : '-'}</td>
                  <td style="max-width:220px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:11.5px;" title="${esc(s.aliases.join('、'))}">${esc(s.aliases.join('、') || '-')}</td>
                  <td style="font-family:var(--font-mono);text-align:right;">${s.allTimeReportedDays} 天</td>
                  <td style="font-family:var(--font-mono);font-weight:700;text-align:right;">${s.allTimeSumAll}</td>
                  <td style="font-family:var(--font-mono);white-space:nowrap;">${esc(s.lastReportedDate || '-')}</td>
                </tr>
              `
            )
            .join('')}
        </tbody>
      </table>
    </div>
  `;
}

function renderAuditLogsTab(dash, state) {
  const lt = state.dashboardLogType || 'all';
  const logs = dash.filteredLogs;
  return `
    <div style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:10px;">
      <button type="button" class="btn btn-sm ${lt === 'all' ? 'btn-primary' : ''}" data-action="set-dashboard-log-type" data-log-type="all">全部 (${dash.overview.totalLogCount})</button>
      <button type="button" class="btn btn-sm ${lt === 'sync_conflict' ? 'btn-primary' : ''}" data-action="set-dashboard-log-type" data-log-type="sync_conflict">同步冲突 (${dash.overview.syncConflictCount})</button>
      <button type="button" class="btn btn-sm ${lt === 'mapping' ? 'btn-primary' : ''}" data-action="set-dashboard-log-type" data-log-type="mapping">映射审计 (${dash.overview.mappingAuditCount})</button>
    </div>
    ${
      logs.length === 0
        ? `<div style="padding:20px;text-align:center;color:var(--text-secondary);background:var(--bg-subtle);border-radius:var(--radius-md);">暂无匹配的审计或冲突日志。</div>`
        : `<div class="table-wrap" style="max-height:420px;overflow:auto;">
            <table class="data-table">
              <thead>
                <tr>
                  <th>时间</th>
                  <th>分类</th>
                  <th>日期 / 对象</th>
                  <th>指标</th>
                  <th>本地 / 远端 / 裁决</th>
                  <th>策略</th>
                  <th>原因说明</th>
                </tr>
              </thead>
              <tbody>
                ${logs
                  .slice(0, 300)
                  .map(
                    (l) => `
                      <tr>
                        <td style="font-family:var(--font-mono);font-size:11.5px;white-space:nowrap;">${esc(String(l.resolved_at || '').slice(0, 19).replace('T', ' '))}</td>
                        <td style="white-space:nowrap;">
                          ${
                            l._category === 'mapping'
                              ? '<span class="chip chip-primary" style="font-size:11px;padding:1px 6px;">映射审计</span>'
                              : '<span class="chip chip-warning" style="font-size:11px;padding:1px 6px;">同步冲突</span>'
                          }
                        </td>
                        <td style="font-family:var(--font-mono);font-size:12px;white-space:nowrap;">${esc(l.record_date || '-')} / ${esc(l.store_id || '-')}</td>
                        <td style="white-space:nowrap;">${l.metric ? `<span class="metric-pill ${esc(l.metric)}">${esc(l.metric)}</span>` : '-'}</td>
                        <td style="font-family:var(--font-mono);font-size:12px;white-space:nowrap;">${esc(l.local_value ?? '-')} → ${esc(l.remote_value ?? '-')} → <strong>${esc(l.resolved_value ?? '-')}</strong></td>
                        <td style="white-space:nowrap;"><span class="chip" style="font-size:11px;padding:1px 6px;">${esc(l.resolution_strategy || '-')}</span></td>
                        <td style="min-width:220px;font-size:12px;">${esc(l.reason || '-')}</td>
                      </tr>
                    `
                  )
                  .join('')}
              </tbody>
            </table>
          </div>`
    }
  `;
}

function renderAnomaliesTab(dash) {
  const anomalies = dash.analysis.anomalies || [];
  if (anomalies.length === 0) {
    return `<div style="padding:20px;text-align:center;color:#166534;background:var(--success-bg);border:1px solid var(--success-border);border-radius:var(--radius-md);">✓ 当前区间与阈值下未检出异常门店。</div>`;
  }
  return `
    <div class="table-wrap" style="max-height:420px;overflow:auto;">
      <table class="data-table">
        <thead>
          <tr>
            <th>级别</th>
            <th>类型</th>
            <th>门店</th>
            <th>督导</th>
            <th>日期</th>
            <th>诊断说明</th>
            <th>操作</th>
          </tr>
        </thead>
        <tbody>
          ${anomalies
            .map(
              (a) => `
                <tr>
                  <td>${a.severity === 'high' ? '<span class="chip chip-danger" style="font-size:11px;padding:1px 6px;">严重</span>' : '<span class="chip chip-warning" style="font-size:11px;padding:1px 6px;">警告</span>'}</td>
                  <td style="white-space:nowrap;"><span class="chip" style="font-size:11px;padding:1px 6px;">${esc(a.typeLabel)}</span></td>
                  <td style="font-weight:600;white-space:nowrap;">${esc(a.short_name)}</td>
                  <td style="white-space:nowrap;">${esc(a.supervisor)}</td>
                  <td style="font-family:var(--font-mono);white-space:nowrap;">${esc(a.date)}</td>
                  <td style="min-width:220px;">${esc(a.detail)}</td>
                  <td><button type="button" class="btn btn-sm" data-action="jump-to-ledger-date" data-date="${esc(a.date)}">核查台账</button></td>
                </tr>
              `
            )
            .join('')}
        </tbody>
      </table>
    </div>
  `;
}

function renderSnapshotsTab(dash) {
  const snaps = dash.snapshots;
  if (snaps.length === 0) {
    return `<div style="padding:20px;text-align:center;color:var(--text-secondary);background:var(--bg-subtle);border-radius:var(--radius-md);">暂无分析快照。可在「分析与复盘」页点击「保存分析快照」沉淀阶段性结果。</div>`;
  }
  return `
    <div class="table-wrap" style="max-height:420px;overflow:auto;">
      <table class="data-table">
        <thead>
          <tr>
            <th>保存时间</th>
            <th>分析区间</th>
            <th>分母口径</th>
            <th>试飞 / 回访 / 神访 / 1min</th>
            <th>综合完成率</th>
            <th>异常事件</th>
            <th>操作人</th>
          </tr>
        </thead>
        <tbody>
          ${snaps
            .map((sn) => {
              const gt = sn.summary?.grandTotals || {};
              return `
                <tr>
                  <td style="font-family:var(--font-mono);font-size:11.5px;white-space:nowrap;">${esc(String(sn.computed_at || '').slice(0, 19).replace('T', ' '))}</td>
                  <td style="font-family:var(--font-mono);white-space:nowrap;">${esc(sn.range_start)} ~ ${esc(sn.range_end)}</td>
                  <td style="white-space:nowrap;">${sn.denominator_mode === 'calendar_days' ? '全部日历日' : '有效基准日'}</td>
                  <td style="font-family:var(--font-mono);white-space:nowrap;">${gt.trial_flight ?? 0} / ${gt.revisit ?? 0} / ${gt.mystery_drill ?? 0} / ${gt.video_1min ?? 0}</td>
                  <td style="font-family:var(--font-mono);font-weight:700;">${formatRatePercent(sn.summary?.overallCompletionRate)}</td>
                  <td style="font-family:var(--font-mono);">${sn.summary?.anomalyEventCount ?? (sn.anomalies?.length || 0)}</td>
                  <td style="white-space:nowrap;">${esc(sn.computed_by || '-')}</td>
                </tr>
              `;
            })
            .join('')}
        </tbody>
      </table>
    </div>
  `;
}

export function renderDashboardView(state) {
  const dash = buildDashboardData({
    records: state.allRecords,
    stores: state.stores,
    fillStatuses: state.allFillStatuses,
    senderMappings: state.config?.sender_mappings || [],
    conflictLogs: state.conflictLogs || [],
    analysisSnapshots: state.analysisSnapshots || [],
    sheetMap: state.sheetMap,
    syncSummary: state.syncSummary,
    analysisConfig: state.config?.analysis,
    rangeMode: state.dashboardRangeMode || 'all',
    startDate: state.dashboardStartDate || '',
    endDate: state.dashboardEndDate || '',
    fallbackDate: state.dataDate,
    supervisorFilter: state.dashboardSupervisorFilter || '__all__',
    metricFilter: state.dashboardMetricFilter || 'all',
    statusFilter: state.dashboardStatusFilter || 'all',
    keyword: state.dashboardKeyword || '',
    onlyReported: Boolean(state.dashboardOnlyReported),
    logTypeFilter: state.dashboardLogType || 'all',
  });

  const detailTab = state.dashboardDetailTab || 'records';

  return `
    <div class="card">
      <div class="card-header">
        <div>
          <h2 class="card-title">数据看板 · 全量数据一屏总览</h2>
          <p class="card-sub">
            当前区间：${esc(dash.range.startDate)} ~ ${esc(dash.range.endDate)}（${dash.range.calendarDayCount} 个日历日 / 有效基准日 ${dash.range.activeDayCount} 天）· 汇总台账、矩阵、回填、督导、绑定、异常、审计日志与快照。
          </p>
        </div>
        <div class="toolbar-right">
          ${
            state.syncSummary?.mode === 'cloudbase' && state.syncSummary?.authenticated
              ? `<button type="button" class="btn btn-sm" data-action="dashboard-sync-now">刷新云端数据</button>`
              : ''
          }
          <button type="button" class="btn btn-sm" data-action="export-dashboard-csv" ${dash.filteredRecords.length === 0 ? 'disabled' : ''}>导出明细 CSV</button>
          <button type="button" class="btn btn-primary btn-sm" data-action="export-dashboard-xlsx">导出全量报告 .xlsx</button>
        </div>
      </div>

      <div class="analysis-filter-bar">
        <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;">
          <button type="button" class="btn btn-sm ${dash.range.rangeMode === 'all' ? 'btn-primary' : ''}" data-action="set-dashboard-range" data-range="all">全部数据</button>
          <button type="button" class="btn btn-sm ${dash.range.rangeMode === '7' ? 'btn-primary' : ''}" data-action="set-dashboard-range" data-range="7">近 7 天</button>
          <button type="button" class="btn btn-sm ${dash.range.rangeMode === '14' ? 'btn-primary' : ''}" data-action="set-dashboard-range" data-range="14">近 14 天</button>
          <button type="button" class="btn btn-sm ${dash.range.rangeMode === '30' ? 'btn-primary' : ''}" data-action="set-dashboard-range" data-range="30">近 30 天</button>
          <input type="date" id="dash-start-date" class="date-input" value="${esc(dash.range.startDate)}" aria-label="看板起始日期" />
          <span style="color:var(--text-muted);">至</span>
          <input type="date" id="dash-end-date" class="date-input" value="${esc(dash.range.endDate)}" aria-label="看板截止日期" />
          <button type="button" class="btn btn-sm" data-action="apply-dashboard-filters">应用</button>
        </div>
        <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;">
          <select id="dash-sup-filter" class="select" aria-label="督导筛选">
            <option value="__all__">全部督导（${dash.overview.totalStores} 家）</option>
            ${dash.supervisors
              .map(
                (sup) => `<option value="${esc(sup)}" ${dash.filters.supervisorFilter === sup ? 'selected' : ''}>${esc(sup)}</option>`
              )
              .join('')}
          </select>
          <select id="dash-status-filter" class="select" aria-label="状态筛选">
            <option value="all" ${dash.filters.statusFilter === 'all' ? 'selected' : ''}>全部状态</option>
            <option value="anomalous" ${dash.filters.statusFilter === 'anomalous' ? 'selected' : ''}>仅异常门店</option>
            <option value="missed" ${dash.filters.statusFilter === 'missed' ? 'selected' : ''}>有缺报记录</option>
          </select>
          <input
            type="text"
            id="dash-keyword"
            class="input"
            style="width:170px;"
            placeholder="搜门店 / 微信名 / 原文…"
            value="${esc(dash.filters.keyword)}"
          />
          <button type="button" class="btn btn-sm btn-primary" data-action="apply-dashboard-filters">筛选</button>
          ${
            dash.filters.supervisorFilter !== '__all__' ||
            dash.filters.statusFilter !== 'all' ||
            dash.filters.keyword
              ? `<button type="button" class="btn btn-sm" data-action="reset-dashboard-filters">重置</button>`
              : ''
          }
        </div>
      </div>

      ${renderOverviewKpis(dash)}
    </div>

    ${renderMatrixSection(dash)}

    <div style="margin-bottom:16px;">
      ${renderDualSummarySection(dash)}
    </div>

    <div class="card">
      <div class="card-header" style="margin-bottom:12px;">
        <div style="display:flex;gap:6px;flex-wrap:wrap;">
          <button type="button" class="btn btn-sm ${detailTab === 'records' ? 'btn-primary' : ''}" data-action="set-dashboard-detail-tab" data-detail-tab="records">全部台账明细 (${dash.filteredRecords.length})</button>
          <button type="button" class="btn btn-sm ${detailTab === 'stores' ? 'btn-primary' : ''}" data-action="set-dashboard-detail-tab" data-detail-tab="stores">门店与绑定 (${dash.storeDirectory.length})</button>
          <button type="button" class="btn btn-sm ${detailTab === 'logs' ? 'btn-primary' : ''}" data-action="set-dashboard-detail-tab" data-detail-tab="logs">审计与冲突日志 (${dash.filteredLogs.length})</button>
          <button type="button" class="btn btn-sm ${detailTab === 'anomalies' ? 'btn-primary' : ''}" data-action="set-dashboard-detail-tab" data-detail-tab="anomalies">异常清单 (${dash.analysis.anomalies.length})</button>
          <button type="button" class="btn btn-sm ${detailTab === 'snapshots' ? 'btn-primary' : ''}" data-action="set-dashboard-detail-tab" data-detail-tab="snapshots">分析快照 (${dash.snapshots.length})</button>
        </div>
      </div>

      ${
        detailTab === 'stores'
          ? renderStoreDirectoryTab(dash)
          : detailTab === 'logs'
            ? renderAuditLogsTab(dash, state)
            : detailTab === 'anomalies'
              ? renderAnomaliesTab(dash)
              : detailTab === 'snapshots'
                ? renderSnapshotsTab(dash)
                : renderRecordsDetailTab(dash, state)
      }
    </div>
  `;
}
