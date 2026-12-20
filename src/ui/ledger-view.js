/**
 * 数据台账视图（按日矩阵直接编辑 + 真实上报/补0浅色区分 + 人工保护锁管理 + 历史范围筛选导出）
 */

import { METRIC_KEYS } from '../core/constants.js';
import { cnDateLabel } from '../core/date.js';
import { esc, renderSrcBadge } from './helpers.js';

function renderDailyMatrix(state) {
  const activeStores = state.stores.filter((s) => s.active !== false);
  const recByStore = new Map((state.recordsForDate || []).map((r) => [r.store_id, r]));
  const expanded = state.expandedLedgerStoreIds || new Set();

  const totals = { trial_flight: 0, revisit: 0, mystery_drill: 0, video_1min: 0 };
  let reportedRows = 0;

  for (const s of activeStores) {
    const r = recByStore.get(s.id);
    if (r) {
      if (r.reported || (r.manual && Object.keys(r.manual).length > 0)) reportedRows += 1;
      for (const k of METRIC_KEYS) totals[k] += Number(r.values?.[k]) || 0;
    }
  }

  return `
    <div class="card">
      <div class="card-header">
        <div>
          <h2 class="card-title">当日数据台账（${esc(state.dataDate)} · ${esc(cnDateLabel(state.dataDate))}）</h2>
          <p class="card-sub">
            共 ${activeStores.length} 家启用门店，真实上报/人工录入 <strong>${reportedRows}</strong> 家，未报自动补0 <strong>${activeStores.length - reportedRows}</strong> 家（浅色斜体显示）。直接改数将自动加「人工」保护锁，重复导入群聊不会冲掉人工值。
          </p>
        </div>
        <div class="toolbar-right">
          <button type="button" class="btn btn-sm" data-action="copy-ledger-tsv">复制当日台账表格</button>
          <button type="button" class="btn btn-sm" data-action="export-day-ledger-xlsx">导出当日台账 .xlsx</button>
          <button
            type="button"
            class="btn btn-sm btn-danger"
            data-action="clear-day-records"
            ${state.recordsForDate.length === 0 ? 'disabled' : ''}
          >
            清空当日数据
          </button>
        </div>
      </div>

      <div class="table-wrap">
        <table class="data-table">
          <thead>
            <tr>
              <th>#</th>
              <th>门店</th>
              <th>上报状态</th>
              <th class="th-trial">试飞</th>
              <th class="th-revisit">回访</th>
              <th class="th-drill">神访演练</th>
              <th class="th-video">1min视频</th>
              <th>合计</th>
              <th>群昵称</th>
              <th>原文</th>
            </tr>
          </thead>
          <tbody>
            ${activeStores
              .map((store, idx) => {
                const rec = recByStore.get(store.id);
                const isReported = Boolean(rec?.reported);
                const hasManual = Boolean(rec?.manual && Object.keys(rec.manual).length > 0);
                const vals = rec?.values || {
                  trial_flight: 0,
                  revisit: 0,
                  mystery_drill: 0,
                  video_1min: 0,
                };
                const sum =
                  (Number(vals.trial_flight) || 0) +
                  (Number(vals.revisit) || 0) +
                  (Number(vals.mystery_drill) || 0) +
                  (Number(vals.video_1min) || 0);
                const isOpen = expanded.has(store.id);

                return `
                  <tr class="${!isReported && !hasManual ? 'row-unreported' : ''}">
                    <td style="font-family:var(--font-mono);color:var(--text-muted);">${idx + 1}</td>
                    <td>
                      <div style="font-weight:600;color:var(--text-main);">${esc(store.short_name)}</div>
                      <div style="font-size:11px;color:var(--text-muted);">${esc(store.name)}</div>
                    </td>
                    <td>
                      ${
                        isReported
                          ? '<span class="chip chip-success" style="padding:1px 8px;font-size:11px;">真实上报</span>'
                          : hasManual
                            ? '<span class="chip chip-warning" style="padding:1px 8px;font-size:11px;">人工补录</span>'
                            : '<span class="chip" style="padding:1px 8px;font-size:11px;">未报补0</span>'
                      }
                    </td>
                    ${METRIC_KEYS.map((k) => {
                      const v = Number(vals[k]) || 0;
                      const src = rec?.src?.[k] || 'zero';
                      const locked = Boolean(rec?.manual?.[k]);
                      const cls = [
                        'num-input',
                        src === 'zero' && !isReported ? 'is-zero-fill' : '',
                        locked ? 'is-manual' : '',
                      ]
                        .filter(Boolean)
                        .join(' ');
                      return `
                        <td>
                          <div class="cell-edit-wrap">
                            <input
                              type="number"
                              min="0"
                              step="1"
                              class="${cls}"
                              data-action="edit-ledger-cell"
                              data-store-id="${esc(store.id)}"
                              data-metric="${k}"
                              value="${v}"
                            />
                            ${renderSrcBadge(src)}
                            ${
                              locked
                                ? `<button
                                    type="button"
                                    class="btn btn-sm"
                                    style="height:20px;padding:0 5px;font-size:10px;"
                                    title="解除人工修正保护锁（允许下次导入覆盖）"
                                    data-action="unlock-manual-cell"
                                    data-store-id="${esc(store.id)}"
                                    data-metric="${k}"
                                  >解锁</button>`
                                : ''
                            }
                          </div>
                        </td>
                      `;
                    }).join('')}
                    <td style="font-family:var(--font-mono);font-weight:700;">${sum}</td>
                    <td>${rec?.reporter_nickname ? esc(rec.reporter_nickname) : '<span style="color:var(--text-muted);">-</span>'}</td>
                    <td>
                      ${
                        rec?.raw_text
                          ? `<button type="button" class="btn btn-sm" data-action="toggle-ledger-raw" data-store-id="${esc(store.id)}">${isOpen ? '收起' : '原文'}</button>`
                          : '<span style="color:var(--text-muted);font-size:12px;">无</span>'
                      }
                    </td>
                  </tr>
                  ${
                    isOpen && rec?.raw_text
                      ? `<tr class="raw-snippet-row"><td colspan="10">${esc(rec.raw_text)}</td></tr>`
                      : ''
                  }
                `;
              })
              .join('')}
          </tbody>
          <tfoot>
            <tr style="background:var(--bg-subtle);font-weight:700;">
              <td colspan="3">当日全门店合计</td>
              <td style="font-family:var(--font-mono);color:var(--c-trial);">${totals.trial_flight}</td>
              <td style="font-family:var(--font-mono);color:var(--c-revisit);">${totals.revisit}</td>
              <td style="font-family:var(--font-mono);color:var(--c-drill);">${totals.mystery_drill}</td>
              <td style="font-family:var(--font-mono);color:var(--c-video);">${totals.video_1min}</td>
              <td style="font-family:var(--font-mono);">${totals.trial_flight + totals.revisit + totals.mystery_drill + totals.video_1min}</td>
              <td colspan="2"></td>
            </tr>
          </tfoot>
        </table>
      </div>
    </div>
  `;
}

function renderHistorySearch(state) {
  const storeById = new Map(state.stores.map((s) => [s.id, s]));
  const kw = (state.historyKeyword || '').trim().toLowerCase();
  const onlyReported = Boolean(state.historyOnlyReported);

  const filtered = (state.allRecords || [])
    .filter((r) => {
      if (state.historyStart && r.record_date < state.historyStart) return false;
      if (state.historyEnd && r.record_date > state.historyEnd) return false;
      if (onlyReported && !r.reported && !(r.manual && Object.keys(r.manual).length > 0)) return false;
      if (kw) {
        const st = storeById.get(r.store_id);
        const hay = `${st?.name || r.store_name_snapshot || ''} ${st?.short_name || r.short_name_snapshot || ''} ${r.reporter_nickname || ''}`.toLowerCase();
        if (!hay.includes(kw)) return false;
      }
      return true;
    })
    .sort((a, b) => b.record_date.localeCompare(a.record_date) || a.store_id.localeCompare(b.store_id));

  return `
    <div class="card">
      <div class="card-header">
        <div>
          <h2 class="card-title">历史台账筛选与 Excel 导出</h2>
          <p class="card-sub">按日期范围与门店检索所有历史保存明细；记录按稳定 store_id 关联，门店改名后历史记录自动同步最新名称。</p>
        </div>
        <button type="button" class="btn btn-primary btn-sm" data-action="export-history-xlsx" ${filtered.length === 0 ? 'disabled' : ''}>
          导出筛选结果 .xlsx（${filtered.length} 条）
        </button>
      </div>

      <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:14px;">
        <label style="font-size:12px;font-weight:600;">起：</label>
        <input type="date" id="hist-start" class="date-input" value="${esc(state.historyStart)}" />
        <label style="font-size:12px;font-weight:600;">止：</label>
        <input type="date" id="hist-end" class="date-input" value="${esc(state.historyEnd)}" />
        <input
          type="text"
          id="hist-kw"
          class="input"
          placeholder="搜索门店名 / 简称 / 昵称…"
          value="${esc(state.historyKeyword || '')}"
        />
        <label style="display:inline-flex;align-items:center;gap:5px;font-size:12.5px;cursor:pointer;">
          <input type="checkbox" id="hist-only-reported" ${onlyReported ? 'checked' : ''} />
          仅显示真实上报/人工补录
        </label>
        <button type="button" class="btn btn-sm" data-action="apply-history-filter">查询筛选</button>
      </div>

      ${
        filtered.length === 0
          ? `<div style="padding:24px;text-align:center;color:var(--text-secondary);background:var(--bg-subtle);border-radius:var(--radius-md);">所选筛选条件下暂无台账记录。</div>`
          : `<div class="table-wrap" style="max-height:420px;overflow-y:auto;">
              <table class="data-table">
                <thead>
                  <tr>
                    <th>日期</th>
                    <th>门店简称</th>
                    <th>状态</th>
                    <th class="th-trial">试飞</th>
                    <th class="th-revisit">回访</th>
                    <th class="th-drill">神访演练</th>
                    <th class="th-video">1min视频</th>
                    <th>合计</th>
                    <th>群昵称</th>
                    <th>原始消息摘要</th>
                  </tr>
                </thead>
                <tbody>
                  ${filtered
                    .slice(0, 300)
                    .map((r) => {
                      const st = storeById.get(r.store_id);
                      const sum =
                        (r.values.trial_flight || 0) +
                        (r.values.revisit || 0) +
                        (r.values.mystery_drill || 0) +
                        (r.values.video_1min || 0);
                      return `
                        <tr class="${!r.reported ? 'row-unreported' : ''}">
                          <td style="font-family:var(--font-mono);white-space:nowrap;">
                            <button type="button" class="btn btn-sm" style="font-family:var(--font-mono);" data-action="jump-to-date" data-date="${esc(r.record_date)}">${esc(r.record_date)}</button>
                          </td>
                          <td style="font-weight:600;">${esc(st?.short_name || r.short_name_snapshot)}</td>
                          <td>${r.reported ? '<span class="src-tag src-rule">上报</span>' : '<span class="src-tag src-zero">补0</span>'}</td>
                          <td style="font-family:var(--font-mono);">${r.values.trial_flight}</td>
                          <td style="font-family:var(--font-mono);">${r.values.revisit}</td>
                          <td style="font-family:var(--font-mono);">${r.values.mystery_drill}</td>
                          <td style="font-family:var(--font-mono);">${r.values.video_1min}</td>
                          <td style="font-family:var(--font-mono);font-weight:700;">${sum}</td>
                          <td>${esc(r.reporter_nickname || '-')}</td>
                          <td style="max-width:260px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${esc(r.raw_text)}">${esc(r.raw_text || '-')}</td>
                        </tr>
                      `;
                    })
                    .join('')}
                </tbody>
              </table>
            </div>`
      }
    </div>
  `;
}

export function renderLedgerView(state) {
  const mode = state.ledgerSubTab || 'daily';
  return `
    <div style="display:flex;gap:8px;margin-bottom:14px;">
      <button type="button" class="btn ${mode === 'daily' ? 'btn-primary' : ''}" data-action="set-ledger-subtab" data-subtab="daily">
        按日矩阵（${esc(state.dataDate)}）
      </button>
      <button type="button" class="btn ${mode === 'history' ? 'btn-primary' : ''}" data-action="set-ledger-subtab" data-subtab="history">
        历史明细检索与导出
      </button>
    </div>
    ${mode === 'daily' ? renderDailyMatrix(state) : renderHistorySearch(state)}
  `;
}
