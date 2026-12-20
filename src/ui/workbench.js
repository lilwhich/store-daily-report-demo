/**
 * 今日工作台视图（四态流程状态机：粘贴解析 -> 核对消歧 -> 四表复制回填 -> 全部打卡完成）
 * 只调用 src/core 纯函数与 app 注入的事件回调，不含任何业务解析逻辑。
 */

import { METRIC_KEYS } from '../core/constants.js';
import { FLOW_STATES, canConfirmImport } from '../core/flow.js';
import { cnDateLabel } from '../core/date.js';
import { esc, renderSrcBadge } from './helpers.js';

function renderStepper(flowInfo) {
  const steps = [
    {
      key: FLOW_STATES.EMPTY,
      num: '1',
      label: '粘贴群聊记录',
      desc: '粘贴文本或导入文件',
      done: flowInfo.hasUnconfirmedParse || flowInfo.hasConfirmedRecords,
      disabled: false,
    },
    {
      key: FLOW_STATES.PARSED,
      num: '2',
      label: '核对与消歧',
      desc: '可改数、可溯源原文',
      done: flowInfo.hasConfirmedRecords && !flowInfo.hasUnconfirmedParse,
      disabled: !flowInfo.hasUnconfirmedParse && !flowInfo.hasConfirmedRecords,
    },
    {
      key: FLOW_STATES.CONFIRMED,
      num: '3',
      label: '四表复制回填',
      desc: flowInfo.fillLocked ? '🔒 确认入表后解锁' : '一键复制纯数值粘贴',
      done: flowInfo.allFourFilledAndFresh,
      disabled: flowInfo.fillLocked,
    },
    {
      key: FLOW_STATES.FILLED,
      num: '4',
      label: '打卡归档完成',
      desc: '四张表均已回填打卡',
      done: flowInfo.allFourFilledAndFresh,
      disabled: !flowInfo.allFourFilledAndFresh,
    },
  ];

  return `
    <div class="stepper" role="tablist" aria-label="工作台步骤">
      ${steps
        .map((s) => {
          const isActive =
            flowInfo.state === s.key ||
            (flowInfo.state === FLOW_STATES.FILLED && s.key === FLOW_STATES.CONFIRMED && false);
          const cls = [
            'step-item',
            isActive ? 'active' : '',
            !isActive && s.done ? 'done' : '',
            s.disabled ? 'disabled' : '',
          ]
            .filter(Boolean)
            .join(' ');
          return `
            <button type="button" class="${cls}" data-action="goto-step" data-step="${s.key}" ${s.disabled ? 'disabled' : ''}>
              <span class="step-num">${s.done && !isActive ? '✓' : s.num}</span>
              <div>
                <div class="step-label">${esc(s.label)}</div>
                <div class="step-desc">${esc(s.desc)}</div>
              </div>
            </button>
          `;
        })
        .join('')}
    </div>
  `;
}

function renderEmptyStage(state) {
  const draftText = state.draft?.rawInput || '';
  const llmReady = Boolean(state.config.use_llm && state.config.llm?.base_url && state.config.llm?.model);
  const hasExistingRecords = state.recordsForDate.length > 0;

  return `
    <div class="card">
      <div class="card-header">
        <div>
          <h2 class="card-title">粘贴微信群聊天记录（数据归属日：${esc(state.dataDate)} · ${esc(cnDateLabel(state.dataDate))}）</h2>
          <p class="card-sub">支持同行时间、微信三行导出、分行汇报、跨零点补报、中文口语数字。同店多次汇报自动取各项最大值。</p>
        </div>
        <div class="toolbar-right">
          ${
            hasExistingRecords
              ? `<button type="button" class="btn btn-sm" data-action="cancel-reimport">返回已入表的回填面板 →</button>`
              : ''
          }
          <button type="button" class="btn btn-sm" data-action="fill-sample">填入示例消息</button>
          <button type="button" class="btn btn-sm" data-action="fill-sample-edge">填入歧义/口语示例</button>
          <label class="btn btn-sm" style="cursor:pointer;">
            上传 txt / xlsx / 截图
            <input type="file" id="chat-file-input" accept=".txt,.csv,.log,.xlsx,.xls,image/*" style="display:none;" />
          </label>
        </div>
      </div>

      <textarea
        id="chat-raw-input"
        class="chat-textarea"
        placeholder="在此粘贴微信群聊天记录…&#10;示例：&#10;旗舰MALL 22:03&#10;试飞 8 回访 30 神访演练 2 1min视频 3&#10;&#10;快捷键：Ctrl + Enter 直接开始解析"
      >${esc(draftText)}</textarea>

      <div class="toolbar-row">
        <div class="toolbar-left">
          <label style="display:inline-flex;align-items:center;gap:6px;font-size:13px;color:var(--text-secondary);cursor:pointer;">
            <input type="checkbox" id="rule-only-toggle" ${state.ruleOnly || !llmReady ? 'checked' : ''} ${!llmReady ? 'disabled' : ''} />
            <span>仅用确定性规则引擎解析${!llmReady ? '（当前未配置外部 AI 接口，默认纯规则离线运行）' : '（关闭则启用 AI + 规则逐指标复核）'}</span>
          </label>
        </div>
        <div class="toolbar-right">
          <button type="button" class="btn" data-action="clear-input" ${!draftText ? 'disabled' : ''}>清空文本</button>
          <button type="button" class="btn btn-primary btn-lg" data-action="run-parse">开始解析 (Ctrl+Enter)</button>
        </div>
      </div>
    </div>
  `;
}

function renderPendingSection(parsedResult, stores) {
  const pending = parsedResult.pending || [];
  if (pending.length === 0) return '';

  const activeStores = stores.filter((s) => s.active !== false);

  return `
    <div class="pending-box">
      <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px;">
        <div>
          <strong style="color:#92400e;font-size:14px;">⚠️ 待人工确认清单（共 ${pending.length} 条）</strong>
          <div style="font-size:12px;color:#b45309;margin-top:2px;">为杜绝静默猜错门店或模糊数字，请逐条指定目标门店或确认具体数值（也可点击忽略）。全部处理完毕后即可入表。</div>
        </div>
      </div>

      ${pending
        .map((p) => {
          let reasonBadge = `<span class="chip chip-danger">未绑定发送者 / 未匹配门店</span>`;
          if (p.reason === 'conflict') {
            reasonBadge = `<span class="chip chip-danger">映射与正文店名冲突（${esc(p.matchedBy)}）</span>`;
          } else if (p.reason === 'ambiguous') {
            reasonBadge = `<span class="chip chip-warning">多店名称歧义（命中词：${esc(p.matchedBy)}）</span>`;
          } else if (p.reason === 'fuzzy') {
            reasonBadge = `<span class="chip chip-warning">含口语模糊数值（需确认准确整数）</span>`;
          }

          const nickDisplay = p.nickname ? esc(p.nickname) : '未知发送者';
          const candSet = new Set((p.candidates || []).map((c) => c.id));
          const orderedOptions = [
            ...activeStores.filter((s) => candSet.has(s.id)),
            ...activeStores.filter((s) => !candSet.has(s.id)),
          ];

          const storeSelectHtml =
            p.reason === 'fuzzy' && p.matchedStoreId
              ? `<input type="hidden" data-pending-store="${esc(p.id)}" value="${esc(p.matchedStoreId)}" />
                 <span class="chip chip-primary">门店：${esc(activeStores.find((s) => s.id === p.matchedStoreId)?.short_name || p.matchedStoreId)}</span>`
              : `<select class="select" data-pending-store="${esc(p.id)}" aria-label="选择归属门店">
                  <option value="">-- 请选择归属门店 --</option>
                  ${orderedOptions
                    .map(
                      (s) =>
                        `<option value="${esc(s.id)}" ${candSet.has(s.id) && p.candidates.length === 1 ? 'selected' : ''}>${
                          candSet.has(s.id) ? '★ 候选：' : ''
                        }${esc(s.short_name)}（${esc(s.name)}）</option>`
                    )
                    .join('')}
                </select>`;

          const quickCandBtns =
            (p.reason === 'ambiguous' || p.reason === 'conflict') && (p.candidates || []).length > 0
              ? `<div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;">
                  <span style="font-size:12px;color:var(--text-secondary);">快捷消歧：</span>
                  ${p.candidates
                    .map(
                      (c) =>
                        `<button type="button" class="btn btn-sm" data-action="quick-resolve-pending" data-pending-id="${esc(p.id)}" data-store-id="${esc(c.id)}">归入「${esc(c.short_name)}」</button>`
                    )
                    .join('')}
                </div>`
              : '';

          const rememberCheckbox =
            p.nickname && p.reason === 'unmatched'
              ? `<label style="display:inline-flex;align-items:center;gap:4px;font-size:12px;color:var(--text-secondary);cursor:pointer;">
                  <input type="checkbox" data-pending-remember="${esc(p.id)}" checked />
                  绑定发送者「${esc(p.nickname)}」到所选门店并同步上云
                </label>`
              : '';

          const metricInputs = `
            <div style="display:flex;gap:10px;flex-wrap:wrap;align-items:center;">
              ${[
                ['trial_flight', '试飞'],
                ['revisit', '回访'],
                ['mystery_drill', '神访演练'],
                ['video_1min', '1min视频'],
              ]
                .map(([k, label]) => {
                  const isFuzzy = (p.fuzzyMetrics || []).some((f) => f.metric === k);
                  return `<label style="display:inline-flex;align-items:center;gap:4px;font-size:12px;">
                    <span class="metric-pill ${k}">${label}</span>
                    <input
                      type="number"
                      min="0"
                      step="1"
                      class="num-input ${isFuzzy ? 'is-manual' : ''}"
                      data-pending-val="${esc(p.id)}::${k}"
                      value="${Number(p.values[k]) || 0}"
                    />
                  </label>`;
                })
                .join('')}
            </div>
          `;

          return `
            <div class="pending-item" data-pending-card="${esc(p.id)}">
              <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
                <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                  ${reasonBadge}
                  <span style="font-size:13px;font-weight:600;">发送者：${nickDisplay}</span>
                  ${p.time ? `<span style="font-size:12px;color:var(--text-muted);">${esc(p.time)}</span>` : ''}
                </div>
                <button type="button" class="btn btn-sm btn-danger" data-action="dismiss-pending" data-pending-id="${esc(p.id)}">忽略此条</button>
              </div>
              <div class="pending-raw">${esc(p.raw)}</div>
              ${metricInputs}
              ${quickCandBtns}
              <div class="pending-controls">
                ${storeSelectHtml}
                ${rememberCheckbox}
                <button type="button" class="btn btn-sm btn-primary" data-action="confirm-pending" data-pending-id="${esc(p.id)}">确认并归入核对表</button>
              </div>
            </div>
          `;
        })
        .join('')}
    </div>
  `;
}

function renderParsedStage(state) {
  const parsed = state.draft?.parsedResult;
  if (!parsed) return renderEmptyStage(state);

  const stats = parsed.stats || {};
  const check = canConfirmImport(parsed);
  const expandedRaws = state.expandedRawStoreIds || new Set();

  return `
    <div class="card">
      <div class="card-header">
        <div>
          <h2 class="card-title">解析结果核对表（数据日期：${esc(state.dataDate)}）</h2>
          <p class="card-sub">直接修改单元格数值将标记为「人工」修正；点击每行右侧「溯源原文」可对照原始微信消息。同店多条已按最大值合并。</p>
        </div>
        <div class="toolbar-right">
          <button type="button" class="btn btn-sm" data-action="back-to-edit-raw">← 返回修改聊天原文</button>
          <button type="button" class="btn btn-sm btn-danger" data-action="discard-draft">放弃本次草稿</button>
        </div>
      </div>

      <div class="stat-chips">
        <span class="chip chip-primary">已识别门店 ${stats.matchedStores || 0} 家</span>
        <span class="chip ${stats.pendingCount > 0 ? 'chip-danger' : 'chip-success'}">待确认 ${stats.pendingCount || 0} 条</span>
        ${stats.autoCorrected > 0 ? `<span class="chip chip-warning">规则复核自动修正 AI ${stats.autoCorrected} 项</span>` : ''}
        <span class="chip">缺项自动补0 ${stats.zeroFilledMetrics || 0} 格</span>
        ${
          stats.discardedCount > 0
            ? `<button type="button" class="chip" style="cursor:pointer;" data-action="toggle-discarded">已过滤闲聊/纯时间 ${stats.discardedCount} 条 ${state.showDiscarded ? '▲' : '▼'}</button>`
            : `<span class="chip">过滤闲聊 0 条</span>`
        }
        ${
          (state.draft?.editedCount || 0) > 0
            ? `<span class="chip chip-warning">人工核对已改 ${state.draft.editedCount} 处</span>`
            : ''
        }
      </div>

      ${
        state.showDiscarded && parsed.discarded?.length > 0
          ? `<div style="background:var(--bg-subtle);border:1px solid var(--border-color);border-radius:var(--radius-md);padding:10px 14px;margin-bottom:14px;font-size:12px;">
              <div style="font-weight:600;margin-bottom:6px;color:var(--text-secondary);">已自动过滤的非数据消息（不入表）：</div>
              ${parsed.discarded
                .map(
                  (d) =>
                    `<div style="font-family:var(--font-mono);color:var(--text-secondary);padding:3px 0;border-bottom:1px dashed var(--border-color);">${esc(d.raw)} <span style="color:var(--text-muted);">(${esc(d.reason)})</span></div>`
                )
                .join('')}
            </div>`
          : ''
      }

      ${renderPendingSection(parsed, state.stores)}

      ${
        parsed.rows.length === 0
          ? `<div style="padding:28px;text-align:center;color:var(--text-secondary);background:var(--bg-subtle);border-radius:var(--radius-md);">
              当前暂无已确定归属门店的汇报行，请先处理上方待确认清单或返回检查粘贴内容。
            </div>`
          : `<div class="table-wrap">
              <table class="data-table">
                <thead>
                  <tr>
                    <th>门店</th>
                    <th>群昵称</th>
                    <th class="th-trial">试飞</th>
                    <th class="th-revisit">回访</th>
                    <th class="th-drill">神访演练</th>
                    <th class="th-video">1min视频</th>
                    <th>四项合计</th>
                    <th>原文溯源</th>
                  </tr>
                </thead>
                <tbody>
                  ${parsed.rows
                    .map((row) => {
                      const sum =
                        (Number(row.values.trial_flight) || 0) +
                        (Number(row.values.revisit) || 0) +
                        (Number(row.values.mystery_drill) || 0) +
                        (Number(row.values.video_1min) || 0);
                      const isExpanded = expandedRaws.has(row.store_id);
                      return `
                        <tr>
                          <td>
                            <div style="font-weight:600;">${esc(row.short_name)}</div>
                            <div style="font-size:11px;color:var(--text-muted);">${esc(row.store_name)}</div>
                          </td>
                          <td>
                            ${row.nickname ? esc(row.nickname) : '<span style="color:var(--text-muted);">未知</span>'}
                            ${row.report_count > 1 ? `<span class="chip chip-primary" style="padding:1px 6px;font-size:10px;">${row.report_count}条取最大</span>` : ''}
                          </td>
                          ${METRIC_KEYS.map((k) => {
                            const val = Number(row.values[k]) || 0;
                            const sKey = row.src?.[k] || 'zero';
                            const traceTip = row.trace?.[k] ? `溯源原文：${row.trace[k]}` : '未提及自动补0';
                            const inputCls = [
                              'num-input',
                              sKey === 'zero' ? 'is-zero-fill' : '',
                              sKey === 'manual' ? 'is-manual' : '',
                            ]
                              .filter(Boolean)
                              .join(' ');
                            return `
                              <td title="${esc(traceTip)}">
                                <div class="cell-edit-wrap">
                                  <input
                                    type="number"
                                    min="0"
                                    step="1"
                                    class="${inputCls}"
                                    data-action="edit-draft-cell"
                                    data-store-id="${esc(row.store_id)}"
                                    data-metric="${k}"
                                    value="${val}"
                                  />
                                  ${renderSrcBadge(sKey)}
                                </div>
                              </td>
                            `;
                          }).join('')}
                          <td style="font-family:var(--font-mono);font-weight:700;">${sum}</td>
                          <td>
                            <button type="button" class="btn btn-sm" data-action="toggle-row-raw" data-store-id="${esc(row.store_id)}">
                              ${isExpanded ? '收起原文 ▲' : '查看原文 ▼'}
                            </button>
                          </td>
                        </tr>
                        ${
                          isExpanded
                            ? `<tr class="raw-snippet-row">
                                <td colspan="8"><strong>原始消息记录：</strong>\n${esc(row.raw)}</td>
                              </tr>`
                            : ''
                        }
                      `;
                    })
                    .join('')}
                </tbody>
              </table>
            </div>`
      }

      <div class="toolbar-row" style="margin-top:16px;">
        <div style="font-size:12.5px;color:${check.ok ? 'var(--text-secondary)' : 'var(--danger)'};font-weight:${check.ok ? '400' : '600'};">
          ${
            check.ok
              ? `确认入表后，其余未上报的启用门店将按设置自动补 0 建行（标记为“未上报补0”），同时解锁四表一键复制回填面板。`
              : `⚠️ ${esc(check.reason)}`
          }
        </div>
        <div class="toolbar-right">
          <button
            type="button"
            class="btn btn-primary btn-lg"
            data-action="confirm-import"
            ${!check.ok ? 'disabled' : ''}
          >
            确认入表并进入回填 →
          </button>
        </div>
      </div>
    </div>
  `;
}

function renderBatchFillDrawer(state) {
  if (!state.showBatchFill) return '';
  const batchList = state.batchFillResult || [];

  return `
    <div class="card" style="border-color:#93c5fd;background:#f8fbff;">
      <div class="card-header">
        <div>
          <h3 class="card-title">多天批量回填（按物理连续列段自动拆分，安全跳过周汇总列）</h3>
          <p class="card-sub">在线表格每周含有非日期的汇总/达成率列；系统已自动把不连续日期拆成独立矩形段，逐段按给定起始单元格粘贴即可，绝不覆盖周汇总公式。</p>
        </div>
        <button type="button" class="btn btn-sm" data-action="toggle-batch-fill">关闭批量面板 ✕</button>
      </div>

      <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:14px;">
        <label style="font-size:13px;font-weight:600;">起始日期：</label>
        <input type="date" id="batch-start-date" class="date-input" value="${esc(state.batchStartDate)}" />
        <label style="font-size:13px;font-weight:600;">截止日期：</label>
        <input type="date" id="batch-end-date" class="date-input" value="${esc(state.batchEndDate)}" />
        <button type="button" class="btn btn-primary btn-sm" data-action="compute-batch-fill">生成连续列段</button>
      </div>

      ${batchList
        .map((sheetBatch) => {
          if (sheetBatch.provisional) {
            return `<div class="banner banner-warning" style="margin-bottom:8px;">
              <span><strong>${esc(sheetBatch.sheetName)}：</strong>${esc(sheetBatch.warning)}</span>
              <button type="button" class="btn btn-sm" data-action="goto-settings-map">去导入目标表 xlsx</button>
            </div>`;
          }
          return `
            <div style="background:var(--bg-surface);border:1px solid var(--border-color);border-radius:var(--radius-md);padding:12px 14px;margin-bottom:10px;">
              <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px;margin-bottom:8px;">
                <div>
                  <span class="metric-pill ${sheetBatch.metric}">${esc(sheetBatch.metricName)}</span>
                  <strong style="margin-left:6px;">工作表「${esc(sheetBatch.sheetName)}」</strong>
                  <span style="font-size:12px;color:var(--text-secondary);margin-left:8px;">共拆分为 ${sheetBatch.segments.length} 个连续粘贴段（${sheetBatch.rowCount} 行）</span>
                </div>
                ${sheetBatch.warning ? `<span style="font-size:12px;color:var(--danger);">${esc(sheetBatch.warning)}</span>` : ''}
              </div>
              ${
                sheetBatch.segments.length === 0
                  ? `<div style="font-size:12px;color:var(--danger);">所选日期区间在该工作表中没有任何已映射的日期列。</div>`
                  : `<div style="display:flex;flex-direction:column;gap:8px;">
                      ${sheetBatch.segments
                        .map(
                          (seg) => `
                            <div class="cell-target-box">
                              <div>
                                <strong>第 ${seg.segmentIndex} 段：</strong>
                                选中起始单元格 <span class="cell-addr-badge" style="font-size:14px;">${esc(seg.startCell)}</span>
                                <span style="font-size:12px;color:var(--text-secondary);margin-left:6px;">
                                  覆盖列 ${esc(seg.startLetter)}~${esc(seg.endLetter)}（${esc(seg.startLabel)} 至 ${esc(seg.endLabel)}，共 ${seg.colCount} 列 × ${seg.rowCount} 行）
                                </span>
                              </div>
                              <button
                                type="button"
                                class="btn btn-sm btn-primary"
                                data-action="copy-batch-seg"
                                data-metric="${sheetBatch.metric}"
                                data-seg-idx="${seg.segmentIndex - 1}"
                              >
                                复制第 ${seg.segmentIndex} 段纯数值 (${seg.rowCount}×${seg.colCount})
                              </button>
                            </div>
                          `
                        )
                        .join('')}
                    </div>`
              }
            </div>
          `;
        })
        .join('')}
    </div>
  `;
}

function renderConfirmedAndFillStage(state, flowInfo) {
  const cards = state.fillCards || [];
  const expandedPreviews = state.expandedFillMetrics || new Set();
  const anyUnmatchedRows = cards.some((c) => c.unmatchedRowNames?.length > 0);

  return `
    <div class="card">
      <div class="card-header">
        <div>
          <h2 class="card-title">
            ${flowInfo.allFourFilledAndFresh ? '🎉 本轮四张工作表已全部回填打卡完成' : '四张目标工作表一键复制回填'}
            <span style="font-size:13px;font-weight:500;color:var(--text-secondary);">（数据日期：${esc(state.dataDate)} · ${esc(cnDateLabel(state.dataDate))}）</span>
          </h2>
          <p class="card-sub">操作路径：点击卡片「一键复制本列纯数值」→ 打开金山在线表格对应工作表 → 单击提示的起始单元格（首家门店格）→ 按 Ctrl+V 粘贴 → 点击「打卡：已回填」。</p>
        </div>
        <div class="toolbar-right">
          ${
            state.config.sheet_link
              ? `<a class="btn btn-sm" href="${esc(state.config.sheet_link)}" target="_blank" rel="noopener noreferrer">打开金山在线表格 ↗</a>`
              : ''
          }
          <button type="button" class="btn btn-sm" data-action="download-fill-xlsx">下载四表回填 .xlsx</button>
          <button type="button" class="btn btn-sm" data-action="toggle-batch-fill">批量回填（多天）</button>
          <button type="button" class="btn btn-sm" data-action="reopen-paste">+ 追加 / 重新粘贴群聊</button>
          <button type="button" class="btn btn-sm" data-action="goto-tab" data-tab="ledger">去台账查看/微调 →</button>
        </div>
      </div>

      ${
        anyUnmatchedRows
          ? `<div class="banner banner-warning" style="margin-bottom:14px;">
              <div>
                <strong>发现表格行名与门店名单全称不一致：</strong>
                <span>例如表格行「${esc(cards[0].unmatchedRowNames[0])}」在当前门店全称中未找到，该行回填暂按 0 输出。</span>
              </div>
              <button type="button" class="btn btn-sm btn-primary" data-action="auto-align-placeholder-club">去设置对齐门店全称</button>
            </div>`
          : ''
      }

      ${renderBatchFillDrawer(state)}

      <div class="fill-grid">
        ${cards
          .map((card) => {
            const isPreviewOpen = expandedPreviews.has(card.metric);
            let statusChip = `<span class="chip">待回填</span>`;
            if (card.filled) {
              statusChip = `<span class="chip chip-success">✓ 已回填打卡</span>`;
            } else if (card.stale) {
              statusChip = `<span class="chip chip-danger">⚠️ 台账数值已变更，请重新复制粘贴</span>`;
            }

            let locationHtml = '';
            if (card.colStatus === 'ready') {
              locationHtml = `
                <div class="cell-target-box">
                  <div>
                    <div style="font-size:12px;color:var(--text-secondary);">目标起始单元格（列头：<strong>${esc(card.headerLabel)}</strong>）</div>
                    <div style="margin-top:4px;display:flex;align-items:center;gap:8px;">
                      <span class="cell-addr-badge">${esc(card.startCell)}</span>
                      <span style="font-size:12px;color:var(--text-secondary);">粘贴范围 ${esc(card.startCell)}:${esc(card.endCell)}（共 ${card.rowCount} 行纯数字）</span>
                    </div>
                  </div>
                </div>
              `;
            } else if (card.colStatus === 'provisional') {
              locationHtml = `
                <div class="banner banner-warning" style="font-size:12px;">
                  <div>
                    <strong>⚠️ 占位映射（无列号）：</strong>当前按 spec 附录 A.2 行序排列（共 ${card.rowCount} 行），未采集真实目标表，不显示任何编造列号。请上传目标表 xlsx 后获取准确起始单元格。
                  </div>
                </div>
              `;
            } else {
              locationHtml = `
                <div class="banner banner-danger" style="font-size:12px;">
                  <div><strong>❌ 缺少日期列：</strong>${esc(card.warning)}</div>
                </div>
              `;
            }

            const nonZeroCount = card.values.filter((v) => v > 0).length;
            const totalVal = card.values.reduce((a, b) => a + b, 0);

            return `
              <div class="fill-card ${card.metric}">
                <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
                  <div>
                    <span class="metric-pill ${card.metric}">${esc(card.metricName)}</span>
                    <strong style="font-size:14px;margin-left:6px;">表：${esc(card.sheetName)}</strong>
                  </div>
                  ${statusChip}
                </div>

                ${locationHtml}

                <div style="display:flex;align-items:center;justify-content:space-between;font-size:12px;color:var(--text-secondary);">
                  <span>共 <strong>${card.rowCount}</strong> 行 · 非零门店 <strong>${nonZeroCount}</strong> 家 · 本列合计 <strong>${totalVal}</strong></span>
                  <button type="button" class="btn btn-sm" data-action="toggle-fill-preview" data-metric="${card.metric}">
                    ${isPreviewOpen ? '收起行序预览 ▲' : `展开 ${card.rowCount} 行预览 ▼`}
                  </button>
                </div>

                ${
                  isPreviewOpen
                    ? `<div class="preview-list">
                        ${card.previewRows
                          .map(
                            (pr) => `
                              <div class="preview-row ${pr.reported ? '' : 'unreported'}">
                                <span style="font-family:var(--font-mono);color:var(--text-muted);">#${pr.rowNumber}</span>
                                <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${esc(pr.rowName)}">
                                  ${!pr.storeMatched ? '<strong style="color:var(--danger);">[未对齐] </strong>' : ''}${esc(pr.rowName)}
                                </span>
                                <span class="preview-val">${pr.value}</span>
                              </div>
                            `
                          )
                          .join('')}
                      </div>`
                    : ''
                }

                <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:auto;">
                  <button
                    type="button"
                    class="btn btn-primary"
                    style="flex:1;"
                    data-action="copy-single-fill"
                    data-metric="${card.metric}"
                    ${card.colStatus === 'missing_date' ? 'disabled title="目标表缺少该日期列，已禁止按列复制以免粘错列"' : ''}
                  >
                    ${state.justCopiedMetric === card.metric ? `✓ 已复制 ${card.rowCount} 行纯数值` : `一键复制本列纯数值 (${card.rowCount}行)`}
                  </button>
                  <button
                    type="button"
                    class="btn ${card.filled ? 'btn-success' : ''}"
                    data-action="toggle-fill-check"
                    data-metric="${card.metric}"
                  >
                    ${card.filled ? '✓ 已打卡（点击撤销）' : '打卡：标记已回填'}
                  </button>
                </div>
              </div>
            `;
          })
          .join('')}
      </div>
    </div>
  `;
}

export function renderWorkbenchView(state, flowInfo) {
  let stageHtml = '';
  if (flowInfo.state === FLOW_STATES.EMPTY) {
    stageHtml = renderEmptyStage(state);
  } else if (flowInfo.state === FLOW_STATES.PARSED) {
    stageHtml = renderParsedStage(state);
  } else {
    stageHtml = renderConfirmedAndFillStage(state, flowInfo);
  }

  return `
    ${renderStepper(flowInfo)}
    ${stageHtml}
  `;
}
