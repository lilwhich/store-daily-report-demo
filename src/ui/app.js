/**
 * 应用顶层状态协调器与事件控制器
 * 遵循架构红线：所有解析、合并、回填分段、表格映射识别一律调用 src/core/* 纯函数。
 */

import {
  DEFAULT_ANALYSIS_CONFIG,
  DEFAULT_METRICS,
  METRIC_KEYS,
  SAMPLE_CHAT_TEXT,
  createProvisionalSheetMap,
  parseAliasEntry,
} from '../core/constants.js';
import { addDays, cnDateLabel, defaultDataDate, reportWindowInfo } from '../core/date.js';
import { parseChat, recomputeParseStats, resolvePendingItem } from '../core/parser.js';
import {
  buildActiveSenderNickMap,
  addSenderMapping,
  updateSenderMapping,
  rebindSenderMapping,
  setSenderMappingActive,
  deleteSenderMapping,
  batchImportSenderMappings,
} from '../core/sender-mapping.js';
import {
  buildSystemPrompt,
  buildUserPrompt,
  checkVisionSupport,
  mergeAiWithRules,
  normalizeAiResult,
} from '../core/ai.js';
import { computeCoverage, planImport } from '../core/ledger.js';
import {
  analyzeLedger,
  buildAnalysisSnapshot,
  formatRatePercent,
  normalizeAnalysisConfig,
} from '../core/analysis.js';
import { buildBatchFillSegments, buildSingleDayFill } from '../core/fill.js';
import { readWorkbookXlsx, workbookToPlainText, writeWorkbookXlsx } from '../core/xlsx.js';
import {
  buildSheetMapFromInspection,
  checkSheetMapExpiry,
  inspectTargetWorkbook,
} from '../core/sheetmap.js';
import { FLOW_STATES, deriveFlowState, getDraftEditProtection } from '../core/flow.js';
import { DraftStore, MemoryRepo } from '../store/repo.js';
import { IndexedDbRepo } from '../store/idb-repo.js';
import { DEFAULT_SHEET_MAP } from '../data/default-sheetmap.js';
import {
  CloudBaseHttpAdapter,
  MockCloudBackend,
  SyncManager,
  loadLocalCloudBaseConfig,
} from '../store/cloud-adapter.js';

import { copyTextToClipboard, downloadBytes, esc } from './helpers.js';
import {
  buildDashboardData,
  buildDashboardRecordsCsv,
  buildDashboardWorkbookSheets,
  collectAllDates,
} from '../core/dashboard.js';
import { renderWorkbenchView } from './workbench.js';
import { renderDashboardView } from './dashboard-view.js';
import { renderLedgerView } from './ledger-view.js';
import { renderTrendsView } from './trends-view.js';
import { renderSettingsView } from './settings-view.js';
import { buildDemoSeedData } from '../data/demo-seed.js';

const EDGE_SAMPLE_CHAT = `中心城 22:08
试飞 6 回访 21 神访演练 1 1min视频 2

青溪街 22:12
试飞八个 回访二十五次 神访演练 2 1分钟3

创谷科技城 22:19
试飞十几 回访 32 神访 1 1min视频 2`;

const state = {
  repo: null,
  syncManager: null,
  mockBackend: null,
  realAdapter: null,
  cloudCfg: null,
  syncSummary: null,
  draftStore: new DraftStore(),
  storageFallbackWarning: '',
  lastError: null, // { message, retryFn }

  activeTab: 'workbench', // 'workbench' | 'dashboard' | 'ledger' | 'trends' | 'settings'
  ledgerSubTab: 'daily',
  dashboardRangeMode: 'all', // 'all' | '7' | '14' | '30' | 'custom'
  dashboardStartDate: '',
  dashboardEndDate: '',
  dashboardSupervisorFilter: '__all__',
  dashboardMetricFilter: 'all',
  dashboardStatusFilter: 'all',
  dashboardKeyword: '',
  dashboardOnlyReported: false,
  dashboardDetailTab: 'records', // 'records' | 'stores' | 'logs' | 'anomalies' | 'snapshots'
  dashboardLogType: 'all', // 'all' | 'sync_conflict' | 'mapping'
  dashboardShowAllRecords: false,
  trendWindowDays: 7,
  analysisStartDate: '',
  analysisEndDate: '',
  analysisSubTab: 'anomalies', // 'anomalies' | 'supervisors' | 'stores'
  analysisSortBy: 'completion', // 'completion' | 'total' | 'missed'
  analysisSupervisorFilter: '__all__',
  showAnalysisConfig: false,
  mappingCardView: 'by-store', // 'by-store' | 'by-sender'
  editStoreAttrId: '',
  bindStoreId: '',
  selectedMappingChipId: '',
  rebindMappingId: '',
  editMappingId: '',
  lastBatchImportReport: null,

  stores: [],
  config: null,
  sheetMap: null,
  allRecords: [],
  allFillStatuses: [],
  conflictLogs: [],
  analysisSnapshots: [],

  dataDate: '',
  isManualDate: false,
  forceStep: null,
  ruleOnly: true,

  draft: null,
  recordsForDate: [],
  fillStatusesForDate: [],
  fillCards: [],

  showDiscarded: false,
  expandedRawStoreIds: new Set(),
  expandedFillMetrics: new Set(),
  expandedLedgerStoreIds: new Set(),
  justCopiedMetric: null,

  showBatchFill: false,
  batchStartDate: '',
  batchEndDate: '',
  batchFillResult: [],

  historyStart: '',
  historyEnd: '',
  historyKeyword: '',
  historyOnlyReported: false,

  lastUploadedWorkbook: null,
  lastUploadedFileName: '',
  inspectionBaseYear: '',
  pendingInspection: null,

  modal: null, // { title, bodyHtml, confirmText, danger, onConfirm }
  toast: null, // { text, isError }
};

let toastTimer = null;

function showToast(text, isError = false) {
  state.toast = { text, isError };
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    state.toast = null;
    renderApp();
  }, 3800);
  renderApp();
}

function setErrorBanner(message, retryFn = null) {
  state.lastError = { message, retryFn };
  renderApp();
}

function clearErrorBanner() {
  state.lastError = null;
}

function syncDerivedForCurrentDate() {
  const d = state.dataDate;
  state.draft = state.draftStore.loadDraft(d) || {
    date: d,
    rawInput: '',
    parsedResult: null,
    editedCount: 0,
  };
  state.recordsForDate = state.allRecords.filter((r) => r.record_date === d);
  state.fillStatusesForDate = state.allFillStatuses.filter((f) => f.date === d);
  state.fillCards = buildSingleDayFill(
    d,
    state.sheetMap,
    state.recordsForDate,
    state.stores,
    state.fillStatusesForDate
  );
  if (!state.batchEndDate) state.batchEndDate = d;
  if (!state.batchStartDate) state.batchStartDate = addDays(d, -5);
  if (!state.historyEnd) state.historyEnd = d;
  if (!state.historyStart) state.historyStart = addDays(d, -14);
  if (!state.analysisEndDate) state.analysisEndDate = d;
  if (!state.analysisStartDate) state.analysisStartDate = addDays(d, -(state.trendWindowDays - 1));
  if (state.syncManager) state.syncSummary = state.syncManager.getSummary();
}

async function reloadFromRepo() {
  const data = await state.repo.loadAll();
  state.stores = data.stores;
  state.config = {
    ...data.config,
    analysis: normalizeAnalysisConfig(data.config?.analysis || DEFAULT_ANALYSIS_CONFIG),
  };
  state.sheetMap = data.sheetMap;
  state.allRecords = data.records;
  state.allFillStatuses = data.fillStatuses;
  state.conflictLogs = data.conflictLogs || [];
  state.analysisSnapshots = data.analysisSnapshots || [];
  syncDerivedForCurrentDate();
}

async function triggerAutoSyncIfPossible() {
  if (!state.syncManager) return;
  state.syncSummary = state.syncManager.getSummary();
  if (state.syncSummary.online && state.syncSummary.authenticated) {
    await state.syncManager.syncNow();
    await reloadFromRepo();
  }
}

function setGlobalDate(nextDate, manual = true) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(nextDate || ''))) return;
  state.dataDate = nextDate;
  const autoDate = defaultDataDate(
    new Date(),
    state.config.report_start,
    state.config.date_offset_days
  );
  state.isManualDate = manual && nextDate !== autoDate;
  state.forceStep = null;
  state.historyEnd = nextDate;
  state.batchEndDate = nextDate;
  state.batchStartDate = addDays(nextDate, -5);
  syncDerivedForCurrentDate();
  if (state.showBatchFill) {
    state.batchFillResult = buildBatchFillSegments(
      state.batchStartDate,
      state.batchEndDate,
      state.sheetMap,
      state.allRecords,
      state.stores
    );
  }
  renderApp();
}

async function callOpenAiCompatibleChat({ text, imageDataUrl = null }) {
  const llm = state.config.llm || {};
  const url = `${String(llm.base_url || '').replace(/\/+$/, '')}/chat/completions`;
  const sys = buildSystemPrompt(state.config.metrics);
  const userText = buildUserPrompt(text || '请识别图片中的门店汇报数据', state.config.metrics, state.stores);

  const userContent = imageDataUrl
    ? [
        { type: 'text', text: userText },
        { type: 'image_url', image_url: { url: imageDataUrl } },
      ]
    : userText;

  const headers = { 'Content-Type': 'application/json' };
  if (llm.api_key) headers.Authorization = `Bearer ${llm.api_key}`;

  const resp = await fetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      model: llm.model,
      temperature: 0,
      messages: [
        { role: 'system', content: sys },
        { role: 'user', content: userContent },
      ],
    }),
  });

  if (!resp.ok) {
    throw new Error(`AI 接口请求失败 (HTTP ${resp.status})，请检查设置中的 URL / Key，或勾选“仅用规则引擎”继续解析`);
  }
  const json = await resp.json();
  const content = json?.choices?.[0]?.message?.content || '';
  return normalizeAiResult(content);
}

async function executeParseText(rawText) {
  const cleanRaw = String(rawText ?? '');
  if (!cleanRaw.trim()) {
    showToast('请先粘贴微信群聊天记录或点击「填入示例消息」', true);
    return;
  }

  clearErrorBanner();
  state.draft = {
    date: state.dataDate,
    rawInput: cleanRaw,
    parsedResult: null,
    editedCount: 0,
  };
  state.draftStore.saveDraft(state.dataDate, state.draft);

  const llmConfigured = Boolean(
    state.config.use_llm && state.config.llm?.base_url && state.config.llm?.model
  );
  const useAi = llmConfigured && !state.ruleOnly;
  const effectiveNickMap = buildActiveSenderNickMap(
    state.config.sender_mappings || [],
    state.config.nick_map || {}
  );

  let parsedResult;
  if (useAi) {
    try {
      const aiRows = await callOpenAiCompatibleChat({ text: cleanRaw });
      parsedResult = mergeAiWithRules(cleanRaw, aiRows, {
        stores: state.stores,
        metrics: state.config.metrics,
        nickMap: effectiveNickMap,
        senderMappings: state.config.sender_mappings || [],
        zeroFillMetric: state.config.zero_fill_metric,
        dataDate: state.dataDate,
      });
    } catch (err) {
      // AI 失败时不丢数据，明确报错并提示可切换纯规则重试
      setErrorBanner(`${err.message}（已自动回退使用本地确定性规则引擎完成解析）`);
      parsedResult = parseChat(cleanRaw, {
        stores: state.stores,
        metrics: state.config.metrics,
        nickMap: effectiveNickMap,
        senderMappings: state.config.sender_mappings || [],
        zeroFillMetric: state.config.zero_fill_metric,
        dataDate: state.dataDate,
      });
    }
  } else {
    parsedResult = parseChat(cleanRaw, {
      stores: state.stores,
      metrics: state.config.metrics,
      nickMap: effectiveNickMap,
      senderMappings: state.config.sender_mappings || [],
      zeroFillMetric: state.config.zero_fill_metric,
      dataDate: state.dataDate,
    });
  }

  if (parsedResult.rows.length === 0 && parsedResult.pending.length === 0) {
    showToast(
      `未识别到任何有效的「指标+数字」汇报（共过滤 ${parsedResult.discarded.length} 条闲聊/时间行）。请检查文本或指标关键词配置。`,
      true
    );
    renderApp();
    return;
  }

  state.draft = {
    date: state.dataDate,
    rawInput: cleanRaw,
    parsedResult,
    editedCount: 0,
  };
  state.draftStore.saveDraft(state.dataDate, state.draft);
  state.forceStep = null;
  renderApp();
}

async function commitImportWithPlan(forceOverwriteManualKeys = new Set()) {
  const parsed = state.draft?.parsedResult;
  if (!parsed) return;

  const plan = planImport(
    state.recordsForDate,
    parsed.rows,
    state.dataDate,
    state.stores,
    state.config,
    forceOverwriteManualKeys
  );

  try {
    await state.repo.upsertRecords(plan.nextRecords);
    if (state.syncManager) {
      state.syncManager.enqueueRecordUpserts(plan.nextRecords);
    }
    state.draftStore.clearDraft(state.dataDate);
    state.forceStep = null;
    clearErrorBanner();
    await reloadFromRepo();
    await triggerAutoSyncIfPossible();
    showToast(
      `✓ 已成功入表保存（${state.dataDate} 共 ${plan.nextRecords.length} 家门店记录${
        plan.protectedCount > 0 ? `，已保护 ${plan.protectedCount} 处历史人工修正值` : ''
      }）`
    );
  } catch (err) {
    setErrorBanner(`写入台账失败：${err.message}（您粘贴的原文与核对修改已安全保留在草稿中，可点击重试）`, () =>
      commitImportWithPlan(forceOverwriteManualKeys)
    );
  }
}

function handleConfirmImportClick() {
  const parsed = state.draft?.parsedResult;
  if (!parsed) return;

  const previewPlan = planImport(
    state.recordsForDate,
    parsed.rows,
    state.dataDate,
    state.stores,
    state.config
  );

  const manualConflicts = previewPlan.diffs.filter((d) => d.action === 'kept_manual');
  if (manualConflicts.length === 0) {
    commitImportWithPlan(new Set());
    return;
  }

  const metricNameMap = Object.fromEntries(
    (state.config.metrics || DEFAULT_METRICS).map((m) => [m.key, m.name])
  );

  state.modal = {
    title: `发现 ${manualConflicts.length} 处人工修正保护项`,
    bodyHtml: `
      <p style="font-size:13px;color:var(--text-secondary);margin-top:0;">
        该日期台账中已有您之前手动修改过的数值。系统<strong>默认保留人工修正值</strong>以免被重复导入冲掉；若某项确实需要改用本次新解析值，请勾选对应项：
      </p>
      <div style="display:flex;flex-direction:column;gap:8px;margin:12px 0;">
        ${manualConflicts
          .map(
            (c) => `
              <label style="display:flex;align-items:center;justify-content:space-between;gap:10px;padding:8px 10px;border:1px solid var(--border-color);border-radius:var(--radius-sm);cursor:pointer;font-size:13px;">
                <span>
                  <strong>${esc(c.short_name)}</strong> · ${esc(metricNameMap[c.metric] || c.metric)}：
                  当前人工值 <strong style="color:var(--warning);">${c.manualValue}</strong> vs 本次解析值 <strong>${c.incomingValue}</strong>
                </span>
                <span style="display:inline-flex;align-items:center;gap:4px;font-size:12px;color:var(--danger);">
                  <input type="checkbox" data-force-overwrite="${esc(c.store_id)}|${esc(c.metric)}" />
                  改用新解析值覆盖
                </span>
              </label>
            `
          )
          .join('')}
      </div>
    `,
    confirmText: '确认并保存入表',
    onConfirm: (modalEl) => {
      const checked = modalEl.querySelectorAll('input[data-force-overwrite]:checked');
      const forceSet = new Set(Array.from(checked).map((el) => el.getAttribute('data-force-overwrite')));
      state.modal = null;
      commitImportWithPlan(forceSet);
    },
  };
  renderApp();
}

function renderTopbarAndBanners(flowInfo) {
  const win = reportWindowInfo(
    new Date(),
    state.config.report_start,
    state.config.date_offset_days
  );
  const cov = computeCoverage(state.recordsForDate, state.stores);
  const pct = Math.round(cov.ratio * 100);
  const expiry = checkSheetMapExpiry(state.sheetMap, state.dataDate);

  return `
    <header class="topbar">
      <div class="date-control-group">
        <span class="date-label">数据归属日</span>
        <button type="button" class="btn btn-sm" data-action="shift-date" data-delta="-1" title="切换到前一天">◀ 前一天</button>
        <input type="date" id="global-date-picker" class="date-input" value="${esc(state.dataDate)}" aria-label="全局数据日期" />
        <button type="button" class="btn btn-sm" data-action="shift-date" data-delta="1" title="切换到后一天">后一天 ▶</button>
        <span class="chip chip-primary">${esc(cnDateLabel(state.dataDate))}</span>
        ${
          state.isManualDate
            ? `<button type="button" class="btn btn-sm" data-action="reset-auto-date">恢复本轮默认 (${esc(win.dataDate)})</button>`
            : ''
        }
      </div>

      <div class="round-meta">
        <span class="basis-pill" title="固定按 Asia/Shanghai 北京时间推算开报轮次">🕒 ${esc(win.basisText)}</span>
        <button type="button" class="coverage-pill" data-action="show-unreported-modal" title="点击查看未上报门店名单">
          <span>已上报 ${cov.reportedCount} / ${cov.totalActive} 家</span>
          <span class="coverage-bar-track"><span class="coverage-bar-fill" style="width:${pct}%;"></span></span>
        </button>
        ${(() => {
          const ss = state.syncSummary;
          if (!ss) return '';
          let cls = 'sync-ok';
          let label = ss.mode === 'mock' ? '本地演示同步' : 'CloudBase 已同步';
          if (!ss.authenticated) {
            cls = 'sync-auth';
            label = ss.mode === 'mock' ? '本地未登录 (Mock)' : 'CloudBase 未登录 · 点此登录';
          } else if (ss.mode === 'cloudbase') {
            const who = `${ss.displayName || ss.uid} (${ss.role})`;
            if (!ss.online || ss.status === 'offline') {
              cls = 'sync-offline';
              label = `${who} · 离线 ${ss.pendingCount}`;
            } else if (ss.pendingCount > 0) {
              cls = 'sync-pending';
              label = `${who} · 待同步 ${ss.pendingCount}`;
            } else {
              label = `${who} · 已同步`;
            }
          } else if (!ss.online || ss.status === 'offline') {
            cls = 'sync-offline';
            label = `离线暂存 ${ss.pendingCount} 项`;
          } else if (ss.pendingCount > 0) {
            cls = 'sync-pending';
            label = `待同步 ${ss.pendingCount} 项`;
          } else {
            label = 'Mock 已同步';
          }
          const pillTitle =
            !ss.authenticated && ss.mode === 'cloudbase'
              ? '点击跳转到设置页登录腾讯云 CloudBase 账号'
              : '点击查看同步状态、离线队列与冲突审计日志';
          return `<button type="button" class="sync-pill ${cls}" data-action="goto-settings-cloud" title="${pillTitle}">${esc(label)}</button>`;
        })()}
      </div>
    </header>

    <div class="banners">
      <div class="banner banner-info" style="font-size:12.5px;">
        <span><strong>🧪 公开脱敏演示版：</strong>全部门店、督导姓名、微信昵称与台账数据均为虚构示例；运行于浏览器本地 Mock 模式，可放心体验完整「解析 → 复核 → 回填 → 看板 → 台账 → 分析」链路。</span>
      </div>
      ${
        state.syncSummary?.mode === 'cloudbase' &&
        !state.syncSummary?.authenticated &&
        state.activeTab !== 'settings'
          ? `<div class="banner banner-info">
              <span><strong>🔐 云端未登录：</strong>当前仍可离线解析与本地暂存，登录后即可与 CloudBase PostgreSQL 双向同步。</span>
              <button type="button" class="btn btn-primary btn-sm" data-action="goto-settings-cloud">前往登录</button>
            </div>`
          : ''
      }
      ${
        state.lastError
          ? `<div class="banner banner-danger">
              <span><strong>❌ 操作提示：</strong>${esc(state.lastError.message)}</span>
              <div style="display:flex;gap:8px;">
                ${state.lastError.retryFn ? `<button type="button" class="btn btn-sm btn-primary" data-action="retry-last-error">重试</button>` : ''}
                <button type="button" class="btn btn-sm" data-action="dismiss-error">关闭</button>
              </div>
            </div>`
          : ''
      }
      ${
        state.storageFallbackWarning
          ? `<div class="banner banner-warning"><span>⚠️ ${esc(state.storageFallbackWarning)}</span></div>`
          : ''
      }
      ${
        expiry.provisional
          ? `<div class="banner banner-warning">
              <span><strong>⚠️ 占位映射，未采集目标表：</strong>${esc(expiry.message)}</span>
              <button type="button" class="btn btn-sm btn-primary" data-action="goto-settings-map">上传目标表 xlsx</button>
            </div>`
          : expiry.expired
            ? `<div class="banner banner-warning">
                <span><strong>⚠️ 表格日期映射已过期：</strong>${esc(expiry.message)}</span>
                <button type="button" class="btn btn-sm btn-primary" data-action="goto-settings-map">更新目标表 xlsx</button>
              </div>`
            : ''
      }
    </div>
  `;
}

function renderModal() {
  if (!state.modal) return '';
  return `
    <div class="modal-backdrop" data-action="backdrop-close">
      <div class="modal-card" role="dialog" aria-modal="true">
        <h3 style="margin:0 0 10px;font-size:16px;">${esc(state.modal.title)}</h3>
        <div class="modal-body">${state.modal.bodyHtml}</div>
        <div style="display:flex;justify-content:flex-end;gap:10px;margin-top:16px;">
          <button type="button" class="btn" data-action="modal-cancel">取消</button>
          ${
            state.modal.confirmText
              ? `<button type="button" class="btn ${state.modal.danger ? 'btn-danger' : 'btn-primary'}" data-action="modal-confirm">${esc(state.modal.confirmText)}</button>`
              : ''
          }
        </div>
      </div>
    </div>
  `;
}

export function renderApp() {
  const root = document.getElementById('app');
  if (!root || !state.config) return;

  const flowInfo = deriveFlowState({
    draft: state.draft,
    recordsForDate: state.recordsForDate,
    fillCards: state.fillCards,
    forceStep: state.forceStep,
  });

  let pageHtml = '';
  if (state.activeTab === 'workbench') {
    pageHtml = renderWorkbenchView(state, flowInfo);
  } else if (state.activeTab === 'dashboard') {
    pageHtml = renderDashboardView(state);
  } else if (state.activeTab === 'ledger') {
    pageHtml = renderLedgerView(state);
  } else if (state.activeTab === 'trends') {
    pageHtml = renderTrendsView(state);
  } else if (state.activeTab === 'settings') {
    pageHtml = renderSettingsView(state);
  }

  const filledCount = state.fillCards.filter((c) => c.filled).length;
  const allDatesCount = collectAllDates(state.allRecords, state.allFillStatuses).length;

  root.innerHTML = `
    <div class="layout">
      <aside class="sidebar">
        <div class="brand">
          <div class="brand-title"><span class="brand-dot"></span>门店数据日报</div>
          <div class="brand-sub">督导巡店 · 群聊解析与回填台账</div>
        </div>

        <nav class="nav-list" aria-label="主导航">
          <button type="button" class="nav-btn ${state.activeTab === 'workbench' ? 'active' : ''}" data-action="goto-tab" data-tab="workbench">
            <span>今日工作台</span>
            <span class="nav-badge">${filledCount}/4 表</span>
          </button>
          <button type="button" class="nav-btn ${state.activeTab === 'dashboard' ? 'active' : ''}" data-action="goto-tab" data-tab="dashboard">
            <span>数据看板</span>
            <span class="nav-badge">${allDatesCount} 天</span>
          </button>
          <button type="button" class="nav-btn ${state.activeTab === 'ledger' ? 'active' : ''}" data-action="goto-tab" data-tab="ledger">
            <span>数据台账</span>
            <span class="nav-badge">${state.recordsForDate.filter((r) => r.reported).length} 家</span>
          </button>
          <button type="button" class="nav-btn ${state.activeTab === 'trends' ? 'active' : ''}" data-action="goto-tab" data-tab="trends">
            <span>分析与复盘</span>
          </button>
          <button type="button" class="nav-btn ${state.activeTab === 'settings' ? 'active' : ''}" data-action="goto-tab" data-tab="settings">
            <span>系统设置</span>
            ${state.sheetMap.provisional ? '<span class="nav-badge" style="background:#fef2f2;color:#dc2626;">占位</span>' : ''}
          </button>
        </nav>

        <div class="sidebar-legend">
          <div class="legend-title">四项业务指标配色</div>
          <div class="legend-grid">
            <div class="legend-item"><span class="metric-dot" style="background:var(--c-trial);"></span>试飞</div>
            <div class="legend-item"><span class="metric-dot" style="background:var(--c-revisit);"></span>回访</div>
            <div class="legend-item"><span class="metric-dot" style="background:var(--c-drill);"></span>神访演练</div>
            <div class="legend-item"><span class="metric-dot" style="background:var(--c-video);"></span>1min视频</div>
          </div>
        </div>
      </aside>

      <div class="main-col">
        ${renderTopbarAndBanners(flowInfo)}
        <main class="page-body">
          ${pageHtml}
        </main>
      </div>
    </div>

    <nav class="mobile-tabbar" aria-label="移动端导航">
      <button type="button" class="mobile-tab-btn ${state.activeTab === 'workbench' ? 'active' : ''}" data-action="goto-tab" data-tab="workbench">工作台</button>
      <button type="button" class="mobile-tab-btn ${state.activeTab === 'dashboard' ? 'active' : ''}" data-action="goto-tab" data-tab="dashboard">看板</button>
      <button type="button" class="mobile-tab-btn ${state.activeTab === 'ledger' ? 'active' : ''}" data-action="goto-tab" data-tab="ledger">台账</button>
      <button type="button" class="mobile-tab-btn ${state.activeTab === 'trends' ? 'active' : ''}" data-action="goto-tab" data-tab="trends">分析</button>
      <button type="button" class="mobile-tab-btn ${state.activeTab === 'settings' ? 'active' : ''}" data-action="goto-tab" data-tab="settings">设置</button>
    </nav>

    ${renderModal()}
    ${
      state.toast
        ? `<div class="toast ${state.toast.isError ? 'toast-error' : ''}" role="status">${esc(state.toast.text)}</div>`
        : ''
    }
  `;
}

// 导出四表回填工作簿 .xlsx
function handleDownloadFillWorkbook() {
  const sheets = state.fillCards.map((card) => ({
    name: card.sheetName,
    rows: [
      ['门店全称', card.headerLabel],
      ...card.previewRows.map((pr) => [pr.rowName, pr.value]),
    ],
  }));
  const bytes = writeWorkbookXlsx(sheets);
  downloadBytes(bytes, `门店日报回填表_${state.dataDate}.xlsx`);
  showToast(`✓ 已生成四表回填文件：门店日报回填表_${state.dataDate}.xlsx`);
}

// 导出通用台账明细 .xlsx
function exportRecordsToXlsx(records, filename) {
  const storeById = new Map(state.stores.map((s) => [s.id, s]));
  const header = [
    '日期',
    '门店全称',
    '显示简称',
    '试飞',
    '回访',
    '神访演练',
    '1min视频',
    '四项合计',
    '上报状态',
    '数值来源',
    '群昵称',
    '原始消息',
  ];
  const rows = [header];
  const sorted = [...records].sort(
    (a, b) => a.record_date.localeCompare(b.record_date) || a.store_id.localeCompare(b.store_id)
  );
  for (const r of sorted) {
    const st = storeById.get(r.store_id);
    const v = r.values || {};
    const sum = (v.trial_flight || 0) + (v.revisit || 0) + (v.mystery_drill || 0) + (v.video_1min || 0);
    const srcSummary = METRIC_KEYS.map((k) => r.src?.[k] || 'zero').join('/');
    rows.push([
      r.record_date,
      st?.name || r.store_name_snapshot || '',
      st?.short_name || r.short_name_snapshot || '',
      v.trial_flight || 0,
      v.revisit || 0,
      v.mystery_drill || 0,
      v.video_1min || 0,
      sum,
      r.reported ? '真实上报' : '未报补0',
      srcSummary,
      r.reporter_nickname || '',
      r.raw_text || '',
    ]);
  }
  const bytes = writeWorkbookXlsx([{ name: '门店数据台账', rows }]);
  downloadBytes(bytes, filename);
  showToast(`✓ 已导出 Excel 台账：${filename}`);
}

async function handleChatFileUpload(file) {
  if (!file) return;
  clearErrorBanner();
  const lower = file.name.toLowerCase();

  // 1. 聊天截图上传 -> 先校验视觉大模型配置（spec §9 用例 20）
  if (file.type.startsWith('image/') || /\.(png|jpe?g|webp|gif|bmp)$/.test(lower)) {
    const check = checkVisionSupport(state.config.llm);
    if (!check.ok) {
      setErrorBanner(check.message);
      showToast('模型未开启图片识别，请改用文字粘贴', true);
      return;
    }
    try {
      const dataUrl = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => reject(new Error('读取图片文件失败'));
        reader.readAsDataURL(file);
      });
      const aiRows = await callOpenAiCompatibleChat({ text: '', imageDataUrl: dataUrl });
      const merged = mergeAiWithRules('', aiRows, {
        stores: state.stores,
        metrics: state.config.metrics,
        nickMap: buildActiveSenderNickMap(
          state.config.sender_mappings || [],
          state.config.nick_map || {}
        ),
        senderMappings: state.config.sender_mappings || [],
        zeroFillMetric: state.config.zero_fill_metric,
        dataDate: state.dataDate,
        isImage: true,
      });
      state.draft = {
        date: state.dataDate,
        rawInput: `[图片截图导入：${file.name}]`,
        parsedResult: merged,
        editedCount: 0,
      };
      state.draftStore.saveDraft(state.dataDate, state.draft);
      renderApp();
    } catch (err) {
      setErrorBanner(`截图识别失败：${err.message}。建议直接复制微信群文字粘贴解析。`);
    }
    return;
  }

  // 2. 旧版 .xls 明确提示另存为 .xlsx
  if (lower.endsWith('.xls')) {
    setErrorBanner('旧版二进制 .xls 格式不支持直接读取，请在 WPS / Excel 中「另存为 .xlsx」后上传，或直接全选复制表格文字粘贴到输入框。');
    return;
  }

  // 3. .xlsx 聊天记录转文本解析
  if (lower.endsWith('.xlsx')) {
    try {
      const buf = await file.arrayBuffer();
      const wb = await readWorkbookXlsx(buf);
      const text = workbookToPlainText(wb);
      await executeParseText(text);
    } catch (err) {
      setErrorBanner(`读取 xlsx 文件失败：${err.message}`);
    }
    return;
  }

  // 4. .txt / .csv / .log 纯文本文件
  try {
    const text = await file.text();
    await executeParseText(text);
  } catch (err) {
    setErrorBanner(`读取文本文件失败：${err.message}`);
  }
}

async function handleTargetXlsxUpload(file) {
  if (!file) return;
  clearErrorBanner();
  try {
    const buf = await file.arrayBuffer();
    const wb = await readWorkbookXlsx(buf);
    state.lastUploadedWorkbook = wb;
    state.lastUploadedFileName = file.name;
    state.inspectionBaseYear = '';
    state.pendingInspection = inspectTargetWorkbook(wb, {
      today: state.dataDate,
      stores: state.stores,
      fileName: file.name,
    });
    renderApp();
    showToast(`已读取「${file.name}」，请核对下方映射预览并点击确认应用`);
  } catch (err) {
    setErrorBanner(`解析目标表 xlsx 失败：${err.message}。请确认文件是从金山在线表格导出的标准 .xlsx 格式。`);
  }
}

function bindGlobalEvents() {
  const root = document.getElementById('app');

  // 1. 粘贴框实时保存草稿原文 + Ctrl+Enter 快捷键解析
  root.addEventListener('input', (e) => {
    const target = e.target;
    if (target.id === 'chat-raw-input') {
      state.draft = {
        ...(state.draft || { date: state.dataDate, parsedResult: null, editedCount: 0 }),
        rawInput: target.value,
      };
      state.draftStore.saveDraft(state.dataDate, state.draft);
    }
  });

  root.addEventListener('keydown', (e) => {
    if (e.target.id === 'chat-raw-input' && (e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      e.preventDefault();
      executeParseText(e.target.value);
    }
    if (e.target.id === 'dash-keyword' && e.key === 'Enter') {
      e.preventDefault();
      state.dashboardKeyword = e.target.value || '';
      const s = document.getElementById('dash-start-date')?.value;
      const en = document.getElementById('dash-end-date')?.value;
      if (s && en) {
        state.dashboardRangeMode = 'custom';
        state.dashboardStartDate = s;
        state.dashboardEndDate = en;
      }
      renderApp();
    }
  });

  // 2. change 事件（日期选择器、文件上传、核对表与台账单元格改数）
  root.addEventListener('change', async (e) => {
    const t = e.target;

    if (t.id === 'global-date-picker' && t.value) {
      setGlobalDate(t.value, true);
      return;
    }

    if (t.id === 'dash-sup-filter') {
      state.dashboardSupervisorFilter = t.value || '__all__';
      renderApp();
      return;
    }

    if (t.id === 'dash-status-filter') {
      state.dashboardStatusFilter = t.value || 'all';
      renderApp();
      return;
    }

    if (t.id === 'dash-only-reported') {
      state.dashboardOnlyReported = Boolean(t.checked);
      renderApp();
      return;
    }

    if (t.id === 'rule-only-toggle') {
      state.ruleOnly = t.checked;
      return;
    }

    if (t.id === 'chat-file-input' && t.files?.[0]) {
      await handleChatFileUpload(t.files[0]);
      t.value = '';
      return;
    }

    if (t.id === 'target-xlsx-input' && t.files?.[0]) {
      await handleTargetXlsxUpload(t.files[0]);
      t.value = '';
      return;
    }

    if (t.hasAttribute('data-insp-sheet') && state.lastUploadedWorkbook) {
      const overrides = {};
      root.querySelectorAll('select[data-insp-sheet]').forEach((sel) => {
        overrides[sel.getAttribute('data-insp-sheet')] = sel.value;
      });
      const baseYearVal = Number(document.getElementById('insp-base-year')?.value);
      state.pendingInspection = inspectTargetWorkbook(state.lastUploadedWorkbook, {
        today: state.dataDate,
        stores: state.stores,
        fileName: state.lastUploadedFileName,
        sheetOverrides: overrides,
        baseYear: Number.isFinite(baseYearVal) && baseYearVal > 2000 ? baseYearVal : undefined,
      });
      renderApp();
      return;
    }

    const action = t.getAttribute('data-action');

    // 工作台核对表单元格人工改数
    if (action === 'edit-draft-cell' && state.draft?.parsedResult) {
      const storeId = t.getAttribute('data-store-id');
      const metric = t.getAttribute('data-metric');
      const nextVal = Math.max(0, Math.floor(Number(t.value) || 0));
      const row = state.draft.parsedResult.rows.find((r) => r.store_id === storeId);
      if (row && row.values[metric] !== nextVal) {
        row.values[metric] = nextVal;
        row.src[metric] = 'manual';
        row.edited = { ...(row.edited || {}), [metric]: true };
        state.draft.parsedResult.stats = recomputeParseStats(state.draft.parsedResult);
        state.draft.editedCount = (Number(state.draft.editedCount) || 0) + 1;
        state.draftStore.saveDraft(state.dataDate, state.draft);
        renderApp();
      }
      return;
    }

    // 台账页面单元格直接人工改数（立即持久化 + 打人工锁 + 使已有打卡失效提示重粘）
    if (action === 'edit-ledger-cell') {
      const storeId = t.getAttribute('data-store-id');
      const metric = t.getAttribute('data-metric');
      const nextVal = Math.max(0, Math.floor(Number(t.value) || 0));
      try {
        const updated = await state.repo.updateCellManual(state.dataDate, storeId, metric, nextVal, state.stores);
        if (state.syncManager && updated) {
          state.syncManager.enqueueRecordUpserts([updated]);
        }
        await reloadFromRepo();
        showToast('✓ 已保存人工修正并锁定（同步冲突时人工修正优先）');
      } catch (err) {
        setErrorBanner(`台账改数保存失败：${err.message}`);
      }
      return;
    }

    if (action === 'change-analysis-sup-filter') {
      state.analysisSupervisorFilter = t.value || '__all__';
      renderApp();
    }
  });

  // 3. click 事件统一委托
  root.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-action]');
    if (!btn) return;
    const action = btn.getAttribute('data-action');

    if (action === 'backdrop-close' && e.target === btn) {
      state.modal = null;
      renderApp();
      return;
    }
    if (action === 'modal-cancel') {
      state.modal = null;
      renderApp();
      return;
    }
    if (action === 'modal-confirm' && state.modal?.onConfirm) {
      const modalCard = root.querySelector('.modal-card');
      state.modal.onConfirm(modalCard);
      return;
    }

    if (action === 'dismiss-error') {
      clearErrorBanner();
      renderApp();
      return;
    }
    if (action === 'retry-last-error' && state.lastError?.retryFn) {
      const fn = state.lastError.retryFn;
      clearErrorBanner();
      fn();
      return;
    }

    if (action === 'goto-tab') {
      state.activeTab = btn.getAttribute('data-tab') || 'workbench';
      renderApp();
      return;
    }

    if (action === 'goto-settings-map' || action === 'auto-align-placeholder-club') {
      state.activeTab = 'settings';
      renderApp();
      document.getElementById('settings-sheetmap-card')?.scrollIntoView({ behavior: 'smooth' });
      return;
    }

    if (action === 'goto-settings-cloud') {
      state.activeTab = 'settings';
      renderApp();
      const card = document.getElementById('settings-cloud-card');
      card?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      const userInput = document.getElementById('cb-login-username');
      if (userInput) setTimeout(() => userInput.focus(), 120);
      return;
    }

    if (action === 'jump-to-ledger-date') {
      const targetDate = btn.getAttribute('data-date');
      if (targetDate) setGlobalDate(targetDate, true);
      state.activeTab = 'ledger';
      state.ledgerSubTab = 'daily';
      renderApp();
      return;
    }

    if (action === 'jump-to-workbench-date') {
      const targetDate = btn.getAttribute('data-date');
      if (targetDate) setGlobalDate(targetDate, true);
      state.activeTab = 'workbench';
      renderApp();
      return;
    }

    // 全景数据看板交互
    if (action === 'set-dashboard-range') {
      state.dashboardRangeMode = btn.getAttribute('data-range') || 'all';
      renderApp();
      return;
    }

    if (action === 'apply-dashboard-filters') {
      const s = document.getElementById('dash-start-date')?.value || '';
      const en = document.getElementById('dash-end-date')?.value || '';
      const sup = document.getElementById('dash-sup-filter')?.value || '__all__';
      const st = document.getElementById('dash-status-filter')?.value || 'all';
      const kw = document.getElementById('dash-keyword')?.value || '';
      if (s && en) {
        state.dashboardRangeMode = 'custom';
        state.dashboardStartDate = s;
        state.dashboardEndDate = en;
      }
      state.dashboardSupervisorFilter = sup;
      state.dashboardStatusFilter = st;
      state.dashboardKeyword = kw;
      renderApp();
      return;
    }

    if (action === 'reset-dashboard-filters') {
      state.dashboardRangeMode = 'all';
      state.dashboardStartDate = '';
      state.dashboardEndDate = '';
      state.dashboardSupervisorFilter = '__all__';
      state.dashboardMetricFilter = 'all';
      state.dashboardStatusFilter = 'all';
      state.dashboardKeyword = '';
      state.dashboardOnlyReported = false;
      state.dashboardLogType = 'all';
      renderApp();
      return;
    }

    if (action === 'set-dashboard-metric') {
      state.dashboardMetricFilter = btn.getAttribute('data-metric') || 'all';
      renderApp();
      return;
    }

    if (action === 'set-dashboard-detail-tab') {
      state.dashboardDetailTab = btn.getAttribute('data-detail-tab') || 'records';
      renderApp();
      return;
    }

    if (action === 'set-dashboard-log-type') {
      state.dashboardLogType = btn.getAttribute('data-log-type') || 'all';
      renderApp();
      return;
    }

    if (action === 'toggle-dashboard-show-all') {
      state.dashboardShowAllRecords = !state.dashboardShowAllRecords;
      renderApp();
      return;
    }

    if (action === 'dashboard-sync-now' && state.syncManager) {
      const res = await state.syncManager.syncNow();
      await reloadFromRepo();
      showToast(res.message, !res.ok);
      return;
    }

    if (action === 'view-dashboard-cell') {
      const d = btn.getAttribute('data-date') || '';
      const sid = btn.getAttribute('data-store-id') || '';
      const rec = state.allRecords.find((r) => r.record_date === d && r.store_id === sid);
      const st = state.stores.find((s) => s.id === sid);
      if (!rec) return;
      const metricNameMap = Object.fromEntries(
        (state.config.metrics || DEFAULT_METRICS).map((m) => [m.key, m.name])
      );
      const srcLabelMap = { rule: '规则', ai: 'AI+复核', manual: '人工锁', zero: '补0' };
      const sum = METRIC_KEYS.reduce((a, k) => a + (Number(rec.values?.[k]) || 0), 0);
      const statusBadge = rec.reported
        ? '<span class="chip chip-success" style="font-size:11px;padding:1px 7px;">真实上报</span>'
        : rec.manual && Object.keys(rec.manual).length
          ? '<span class="chip chip-warning" style="font-size:11px;padding:1px 7px;">人工补录</span>'
          : '<span class="chip" style="font-size:11px;padding:1px 7px;">未报补0</span>';
      state.modal = {
        title: `${st?.short_name || sid} · ${d}`,
        bodyHtml: `
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:10px;font-size:12.5px;color:var(--text-secondary);">
            ${statusBadge}
            <span>${esc(st?.supervisor || '未分配督导')}</span>
            <span>· 微信名：<strong>${esc(rec.reporter_nickname || '无')}</strong></span>
            <span>· 合计：<strong>${sum}</strong></span>
          </div>
          <div style="display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px;margin-bottom:12px;">
            ${METRIC_KEYS.map((k) => {
              const v = Number(rec.values?.[k]) || 0;
              const src = rec.src?.[k] || 'zero';
              const locked = Boolean(rec.manual?.[k]);
              return `
                <div style="padding:10px;border:1px solid var(--border-color);border-radius:var(--radius-sm);background:${locked ? '#fffbeb' : 'var(--bg-subtle)'};">
                  <div style="display:flex;justify-content:space-between;align-items:center;font-size:12px;">
                    <span class="metric-pill ${k}">${esc(metricNameMap[k] || k)}</span>
                    <span class="src-tag src-${esc(locked ? 'manual' : src)}">${esc(locked ? '人工锁' : srcLabelMap[src] || src)}</span>
                  </div>
                  <div style="font-family:var(--font-mono);font-size:20px;font-weight:800;margin-top:6px;">${v}</div>
                </div>
              `;
            }).join('')}
          </div>
          <div style="font-size:12px;font-weight:600;color:var(--text-secondary);margin-bottom:4px;">原始群聊文本</div>
          <div class="pending-raw">${esc(rec.raw_text || '（无原始文本，可能为未报自动补0或手动录入）')}</div>
          <div style="font-size:11px;color:var(--text-muted);margin-top:8px;">
            门店全称：${esc(st?.name || rec.store_name_snapshot || sid)} · 更新时间：${esc(String(rec.updated_at || '-').slice(0, 19).replace('T', ' '))}
          </div>
        `,
        confirmText: '前往该日台账编辑',
        onConfirm: () => {
          state.modal = null;
          setGlobalDate(d, true);
          state.activeTab = 'ledger';
          state.ledgerSubTab = 'daily';
          renderApp();
        },
      };
      renderApp();
      return;
    }

    if (action === 'export-dashboard-csv') {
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
      const csv = buildDashboardRecordsCsv(dash.filteredRecords);
      const bytes = new TextEncoder().encode(csv);
      downloadBytes(bytes, `门店数据看板明细_${dash.range.startDate}_${dash.range.endDate}.csv`);
      showToast(`✓ 已导出 ${dash.filteredRecords.length} 条明细 CSV`);
      return;
    }

    if (action === 'export-dashboard-xlsx') {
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
      const sheets = buildDashboardWorkbookSheets(dash);
      const bytes = writeWorkbookXlsx(sheets);
      downloadBytes(bytes, `门店全量数据看板_${dash.range.startDate}_${dash.range.endDate}.xlsx`);
      showToast(`✓ 已导出全量 6 表报告：门店全量数据看板_${dash.range.startDate}_${dash.range.endDate}.xlsx`);
      return;
    }

    if (action === 'shift-date') {
      const delta = Number(btn.getAttribute('data-delta')) || 0;
      setGlobalDate(addDays(state.dataDate, delta), true);
      return;
    }

    if (action === 'reset-auto-date') {
      const autoDate = defaultDataDate(
        new Date(),
        state.config.report_start,
        state.config.date_offset_days
      );
      setGlobalDate(autoDate, false);
      return;
    }

    if (action === 'jump-to-date') {
      setGlobalDate(btn.getAttribute('data-date'), true);
      state.ledgerSubTab = 'daily';
      renderApp();
      return;
    }

    if (action === 'show-unreported-modal') {
      const cov = computeCoverage(state.recordsForDate, state.stores);
      state.modal = {
        title: `${state.dataDate} 上报覆盖率：${cov.reportedCount} / ${cov.totalActive} 家`,
        bodyHtml:
          cov.unreportedStores.length === 0
            ? `<div class="banner banner-success">🎉 今日全部 ${cov.totalActive} 家启用门店均已上报！</div>`
            : `<div style="font-size:13px;color:var(--text-secondary);margin-bottom:8px;">以下 <strong>${cov.unreportedStores.length}</strong> 家门店当前尚未上报（入表后按配置填 0）：</div>
               <div style="display:flex;flex-wrap:wrap;gap:6px;">
                 ${cov.unreportedStores.map((s) => `<span class="chip">${esc(s.short_name)}</span>`).join('')}
               </div>`,
        confirmText: '',
      };
      renderApp();
      return;
    }

    // 工作台步骤切换
    if (action === 'goto-step') {
      const step = btn.getAttribute('data-step');
      if (step === FLOW_STATES.EMPTY && state.draft?.parsedResult) {
        const prot = getDraftEditProtection(state.draft);
        if (prot.needsConfirm) {
          state.modal = {
            title: '返回修改原文将重置当前核对表',
            bodyHtml: `<p>${esc(prot.message)}</p>`,
            confirmText: '确定返回并重置核对修改',
            danger: true,
            onConfirm: () => {
              state.modal = null;
              state.draft.parsedResult = null;
              state.draft.editedCount = 0;
              state.draftStore.saveDraft(state.dataDate, state.draft);
              state.forceStep = FLOW_STATES.EMPTY;
              renderApp();
            },
          };
          renderApp();
          return;
        }
        state.draft.parsedResult = null;
        state.draft.editedCount = 0;
        state.draftStore.saveDraft(state.dataDate, state.draft);
      }
      state.forceStep = step === FLOW_STATES.EMPTY ? FLOW_STATES.EMPTY : null;
      renderApp();
      return;
    }

    if (action === 'fill-sample' || action === 'fill-sample-edge') {
      const sample = action === 'fill-sample' ? SAMPLE_CHAT_TEXT : EDGE_SAMPLE_CHAT;
      state.draft = {
        date: state.dataDate,
        rawInput: sample,
        parsedResult: null,
        editedCount: 0,
      };
      state.draftStore.saveDraft(state.dataDate, state.draft);
      renderApp();
      return;
    }

    if (action === 'clear-input') {
      state.draft = { date: state.dataDate, rawInput: '', parsedResult: null, editedCount: 0 };
      state.draftStore.clearDraft(state.dataDate);
      renderApp();
      return;
    }

    if (action === 'run-parse') {
      const ta = document.getElementById('chat-raw-input');
      await executeParseText(ta ? ta.value : state.draft?.rawInput || '');
      return;
    }

    if (action === 'reopen-paste') {
      state.forceStep = FLOW_STATES.EMPTY;
      renderApp();
      return;
    }

    if (action === 'cancel-reimport') {
      state.forceStep = null;
      renderApp();
      return;
    }

    if (action === 'back-to-edit-raw' || action === 'discard-draft') {
      const prot = getDraftEditProtection(state.draft);
      const doReset = () => {
        if (action === 'discard-draft') {
          state.draftStore.clearDraft(state.dataDate);
          state.draft = { date: state.dataDate, rawInput: '', parsedResult: null, editedCount: 0 };
          state.forceStep = null;
        } else {
          state.draft.parsedResult = null;
          state.draft.editedCount = 0;
          state.draftStore.saveDraft(state.dataDate, state.draft);
          state.forceStep = FLOW_STATES.EMPTY;
        }
        renderApp();
      };
      if (prot.needsConfirm) {
        state.modal = {
          title: '确认丢弃核对修改？',
          bodyHtml: `<p>${esc(prot.message)}</p>`,
          confirmText: '丢弃修改并继续',
          danger: true,
          onConfirm: () => {
            state.modal = null;
            doReset();
          },
        };
        renderApp();
      } else {
        doReset();
      }
      return;
    }

    if (action === 'toggle-discarded') {
      state.showDiscarded = !state.showDiscarded;
      renderApp();
      return;
    }

    if (action === 'toggle-row-raw') {
      const sid = btn.getAttribute('data-store-id');
      if (state.expandedRawStoreIds.has(sid)) state.expandedRawStoreIds.delete(sid);
      else state.expandedRawStoreIds.add(sid);
      renderApp();
      return;
    }

    // 待确认清单处理：快捷消歧 / 确认归属 / 忽略此条
    if (
      (action === 'confirm-pending' || action === 'quick-resolve-pending' || action === 'dismiss-pending') &&
      state.draft?.parsedResult
    ) {
      const pid = btn.getAttribute('data-pending-id');
      try {
        if (action === 'dismiss-pending') {
          const { result } = resolvePendingItem(
            state.draft.parsedResult,
            pid,
            { action: 'dismiss' },
            state.stores
          );
          state.draft.parsedResult = result;
          state.draftStore.saveDraft(state.dataDate, state.draft);
          renderApp();
          return;
        }

        const chosenStoreId =
          action === 'quick-resolve-pending'
            ? btn.getAttribute('data-store-id')
            : root.querySelector(`[data-pending-store="${pid}"]`)?.value;
        const rememberEl = root.querySelector(`input[data-pending-remember="${pid}"]`);
        const vals = {};
        for (const k of METRIC_KEYS) {
          const inp = root.querySelector(`input[data-pending-val="${pid}::${k}"]`);
          if (inp) vals[k] = Math.max(0, Math.floor(Number(inp.value) || 0));
        }

        const { result, rememberedNick } = resolvePendingItem(
          state.draft.parsedResult,
          pid,
          {
            action: 'resolve',
            storeId: chosenStoreId,
            values: vals,
            rememberNick: Boolean(rememberEl?.checked),
          },
          state.stores
        );

        if (rememberedNick) {
          const actor = state.syncSummary?.uid || 'local';
          const nowIso = new Date().toISOString();
          const curMappings = state.config.sender_mappings || [];
          try {
            const added = addSenderMapping(
              curMappings,
              {
                sender: rememberedNick.rawNick || rememberedNick.key,
                storeId: rememberedNick.storeId,
                note: '待确认绑定沉淀',
                actor,
                nowIso,
              },
              state.stores
            );
            state.config = await state.repo.saveConfig({
              sender_mappings: added.mappings,
            });
            if (typeof state.repo.addConflictLogs === 'function') {
              await state.repo.addConflictLogs([added.auditLog]);
              state.conflictLogs = [added.auditLog, ...(state.conflictLogs || [])];
            }
            if (state.syncManager) {
              state.syncManager.enqueueMeta('sender_mappings', 'all', added.mappings);
              state.syncManager.enqueueMeta('audit_log', added.auditLog.id, added.auditLog);
              await triggerAutoSyncIfPossible();
            }
            showToast(`✓ 已绑定「${rememberedNick.rawNick}」并加入同步队列`);
          } catch (mapErr) {
            showToast(`该发送者已存在映射：${mapErr.message}`, true);
          }
        }

        state.draft.parsedResult = result;
        state.draft.editedCount = (Number(state.draft.editedCount) || 0) + 1;
        state.draftStore.saveDraft(state.dataDate, state.draft);
        renderApp();
      } catch (err) {
        showToast(err.message, true);
      }
      return;
    }

    if (action === 'confirm-import') {
      handleConfirmImportClick();
      return;
    }

    // 回填面板操作
    if (action === 'toggle-fill-preview') {
      const m = btn.getAttribute('data-metric');
      if (state.expandedFillMetrics.has(m)) state.expandedFillMetrics.delete(m);
      else state.expandedFillMetrics.add(m);
      renderApp();
      return;
    }

    if (action === 'copy-single-fill') {
      const m = btn.getAttribute('data-metric');
      const card = state.fillCards.find((c) => c.metric === m);
      if (!card) return;

      const doCopy = async () => {
        try {
          await copyTextToClipboard(card.tsv);
          state.justCopiedMetric = m;
          showToast(
            card.startCell
              ? `✓ 已复制「${card.sheetName}」${card.rowCount} 行纯数值，请去表格选中 ${card.startCell} 按 Ctrl+V`
              : `✓ 已复制「${card.sheetName}」${card.rowCount} 行纯数值（占位行序，粘贴前请核对表格行顺序）`
          );
          setTimeout(() => {
            if (state.justCopiedMetric === m) {
              state.justCopiedMetric = null;
              renderApp();
            }
          }, 2500);
        } catch (err) {
          setErrorBanner(err.message);
        }
      };

      if (card.colStatus === 'provisional') {
        state.modal = {
          title: '占位行序复制确认',
          bodyHtml: `<p style="font-size:13px;color:var(--text-secondary);">当前尚未上传目标表 .xlsx，系统将按 <strong>spec 附录 A.2 占位行序（${card.rowCount} 行纯数字）</strong>复制到剪贴板，且无列字母提示。请务必在金山表格核对门店行顺序一致后再粘贴！</p>`,
          confirmText: '我已知晓，复制纯数值',
          onConfirm: () => {
            state.modal = null;
            doCopy();
          },
        };
        renderApp();
      } else {
        await doCopy();
      }
      return;
    }

    if (action === 'toggle-fill-check') {
      const m = btn.getAttribute('data-metric');
      const card = state.fillCards.find((c) => c.metric === m);
      if (!card) return;
      const nextFilled = !card.filled;
      try {
        await state.repo.setFillStatus({
          id: `${state.dataDate}|${m}`,
          date: state.dataDate,
          metric: m,
          filled: nextFilled,
          filled_at: nextFilled ? new Date().toISOString() : '',
          values_hash: nextFilled ? card.hash : '',
        });
        await reloadFromRepo();
        showToast(nextFilled ? `✓ 已打卡「${card.sheetName}」已回填` : `已撤销「${card.sheetName}」回填标记`);
      } catch (err) {
        setErrorBanner(`保存回填打卡状态失败：${err.message}`);
      }
      return;
    }

    if (action === 'download-fill-xlsx') {
      handleDownloadFillWorkbook();
      return;
    }

    if (action === 'toggle-batch-fill') {
      state.showBatchFill = !state.showBatchFill;
      if (state.showBatchFill) {
        state.batchFillResult = buildBatchFillSegments(
          state.batchStartDate,
          state.batchEndDate,
          state.sheetMap,
          state.allRecords,
          state.stores
        );
      }
      renderApp();
      return;
    }

    if (action === 'compute-batch-fill') {
      const s = document.getElementById('batch-start-date')?.value || state.batchStartDate;
      const eDate = document.getElementById('batch-end-date')?.value || state.batchEndDate;
      if (s > eDate) {
        showToast('起始日期不能晚于截止日期', true);
        return;
      }
      state.batchStartDate = s;
      state.batchEndDate = eDate;
      state.batchFillResult = buildBatchFillSegments(
        s,
        eDate,
        state.sheetMap,
        state.allRecords,
        state.stores
      );
      renderApp();
      return;
    }

    if (action === 'copy-batch-seg') {
      const m = btn.getAttribute('data-metric');
      const segIdx = Number(btn.getAttribute('data-seg-idx')) || 0;
      const sheetBatch = state.batchFillResult.find((b) => b.metric === m);
      const seg = sheetBatch?.segments?.[segIdx];
      if (!seg) return;
      try {
        await copyTextToClipboard(seg.tsv);
        showToast(
          `✓ 已复制「${sheetBatch.sheetName}」第 ${seg.segmentIndex} 段（${seg.rowCount}行×${seg.colCount}列），请选中 ${seg.startCell} 粘贴`
        );
      } catch (err) {
        setErrorBanner(err.message);
      }
      return;
    }

    // 台账视图操作
    if (action === 'set-ledger-subtab') {
      state.ledgerSubTab = btn.getAttribute('data-subtab') || 'daily';
      renderApp();
      return;
    }

    if (action === 'toggle-ledger-raw') {
      const sid = btn.getAttribute('data-store-id');
      if (state.expandedLedgerStoreIds.has(sid)) state.expandedLedgerStoreIds.delete(sid);
      else state.expandedLedgerStoreIds.add(sid);
      renderApp();
      return;
    }

    if (action === 'unlock-manual-cell') {
      const sid = btn.getAttribute('data-store-id');
      const m = btn.getAttribute('data-metric');
      await state.repo.clearCellManual(state.dataDate, sid, m);
      await reloadFromRepo();
      showToast('已解除该单元格的人工保护锁');
      return;
    }

    if (action === 'copy-ledger-tsv') {
      const recByStore = new Map(state.recordsForDate.map((r) => [r.store_id, r]));
      const lines = [['门店全称', '简称', '试飞', '回访', '神访演练', '1min视频', '上报状态'].join('\t')];
      for (const s of state.stores.filter((st) => st.active !== false)) {
        const r = recByStore.get(s.id);
        const v = r?.values || { trial_flight: 0, revisit: 0, mystery_drill: 0, video_1min: 0 };
        lines.push(
          [
            s.name,
            s.short_name,
            v.trial_flight,
            v.revisit,
            v.mystery_drill,
            v.video_1min,
            r?.reported ? '真实上报' : '未报补0',
          ].join('\t')
        );
      }
      await copyTextToClipboard(lines.join('\n'));
      showToast('✓ 已复制当日完整台账表格到剪贴板');
      return;
    }

    if (action === 'export-day-ledger-xlsx') {
      exportRecordsToXlsx(state.recordsForDate, `门店台账_${state.dataDate}.xlsx`);
      return;
    }

    if (action === 'clear-day-records') {
      state.modal = {
        title: `确认清空 ${state.dataDate} 当日台账数据？`,
        bodyHtml: `<p style="color:var(--text-secondary);">清空后，${esc(state.dataDate)} 当日的全部已入表记录与回填打卡状态将被移除（不可撤销）。</p>`,
        confirmText: '确认清空当日',
        danger: true,
        onConfirm: async () => {
          state.modal = null;
          await state.repo.clearDate(state.dataDate);
          await reloadFromRepo();
          showToast(`已清空 ${state.dataDate} 当日台账数据`);
        },
      };
      renderApp();
      return;
    }

    if (action === 'apply-history-filter') {
      state.historyStart = document.getElementById('hist-start')?.value || '';
      state.historyEnd = document.getElementById('hist-end')?.value || '';
      state.historyKeyword = document.getElementById('hist-kw')?.value || '';
      state.historyOnlyReported = Boolean(document.getElementById('hist-only-reported')?.checked);
      renderApp();
      return;
    }

    if (action === 'export-history-xlsx') {
      const storeById = new Map(state.stores.map((s) => [s.id, s]));
      const kw = (state.historyKeyword || '').trim().toLowerCase();
      const filtered = state.allRecords.filter((r) => {
        if (state.historyStart && r.record_date < state.historyStart) return false;
        if (state.historyEnd && r.record_date > state.historyEnd) return false;
        if (state.historyOnlyReported && !r.reported && !(r.manual && Object.keys(r.manual).length > 0))
          return false;
        if (kw) {
          const st = storeById.get(r.store_id);
          const hay = `${st?.name || ''} ${st?.short_name || ''} ${r.reporter_nickname || ''}`.toLowerCase();
          if (!hay.includes(kw)) return false;
        }
        return true;
      });
      exportRecordsToXlsx(filtered, `门店历史台账_${state.historyStart || 'all'}_${state.historyEnd || 'all'}.xlsx`);
      return;
    }

    // 分析层操作
    if (action === 'set-trend-days') {
      const days = Number(btn.getAttribute('data-days')) || 7;
      state.trendWindowDays = days;
      state.analysisEndDate = state.dataDate;
      state.analysisStartDate = addDays(state.dataDate, -(days - 1));
      renderApp();
      return;
    }

    if (action === 'apply-analysis-range') {
      const s = document.getElementById('an-start-date')?.value || state.analysisStartDate;
      const eDate = document.getElementById('an-end-date')?.value || state.analysisEndDate;
      if (s > eDate) {
        showToast('分析起始日期不能晚于截止日期', true);
        return;
      }
      state.analysisStartDate = s;
      state.analysisEndDate = eDate;
      state.trendWindowDays = 0;
      renderApp();
      return;
    }

    if (action === 'set-analysis-subtab') {
      state.analysisSubTab = btn.getAttribute('data-subtab') || 'anomalies';
      renderApp();
      return;
    }

    if (action === 'set-analysis-sort') {
      state.analysisSortBy = btn.getAttribute('data-sort') || 'completion';
      renderApp();
      return;
    }

    if (action === 'toggle-analysis-config') {
      state.showAnalysisConfig = !state.showAnalysisConfig;
      renderApp();
      return;
    }

    if (action === 'save-analysis-config') {
      const nextAnalysis = normalizeAnalysisConfig({
        denominatorMode: document.getElementById('an-denom-mode')?.value,
        dailyTargets: {
          trial_flight: Number(document.getElementById('an-target-trial')?.value),
          revisit: Number(document.getElementById('an-target-revisit')?.value),
          mystery_drill: Number(document.getElementById('an-target-drill')?.value),
          video_1min: Number(document.getElementById('an-target-video')?.value),
        },
        consecutiveMissedThreshold: Number(document.getElementById('an-missed-th')?.value),
        lowCompletionThreshold: (Number(document.getElementById('an-lowcomp-th')?.value) || 0) / 100,
        mutationRatioThreshold: (Number(document.getElementById('an-mut-th')?.value) || 50) / 100,
      });
      state.config = await state.repo.saveConfig({ analysis: nextAnalysis });
      renderApp();
      showToast('✓ 已保存分析口径与阈值并完成重算');
      return;
    }

    if (action === 'save-analysis-snapshot') {
      const res = analyzeLedger({
        records: state.allRecords,
        stores: state.stores,
        startDate: state.analysisStartDate || state.dataDate,
        endDate: state.analysisEndDate || state.dataDate,
        config: state.config?.analysis,
      });
      const snapshot = buildAnalysisSnapshot(res, state.syncSummary?.uid || 'local');
      await state.repo.saveAnalysisSnapshot(snapshot);
      if (state.syncManager) {
        state.syncManager.enqueueMeta('analysis_snapshot', snapshot.id, snapshot);
      }
      await reloadFromRepo();
      showToast(`✓ 已保存分析快照（共 ${state.analysisSnapshots.length} 份），已加入同步队列`);
      return;
    }

    if (action === 'export-analysis-xlsx') {
      const res = analyzeLedger({
        records: state.allRecords,
        stores: state.stores,
        startDate: state.analysisStartDate || state.dataDate,
        endDate: state.analysisEndDate || state.dataDate,
        config: state.config?.analysis,
      });
      const sheets = [
        {
          name: '异常清单',
          rows: [
            ['级别', '异常类型', '门店', '督导', '日期', '诊断证据'],
            ...res.anomalies.map((a) => [
              a.severity === 'high' ? '严重' : '警告',
              a.typeLabel,
              a.short_name,
              a.supervisor,
              a.date,
              a.detail,
            ]),
          ],
        },
        {
          name: '督导维度汇总',
          rows: [
            ['督导', '门店数', '上报率', '综合完成率', '试飞', '回访', '神访演练', '1min视频', '异常门店数', '最长连续未报'],
            ...res.supervisorSummary.map((g) => [
              g.supervisor,
              g.storeCount,
              formatRatePercent(g.reportRate),
              formatRatePercent(g.overallCompletionRate),
              g.totals.trial_flight,
              g.totals.revisit,
              g.totals.mystery_drill,
              g.totals.video_1min,
              g.anomalyStoreCount,
              g.maxConsecutiveMissedDays,
            ]),
          ],
        },
        {
          name: '门店维度排行',
          rows: [
            ['门店', '督导', '上报率', '综合完成率', '试飞', '回访', '神访演练', '1min视频', '当前连续未报', '最长连续未报', '状态'],
            ...res.rankingByCompletion.map((s) => [
              s.short_name,
              s.supervisor,
              formatRatePercent(s.reportRate),
              formatRatePercent(s.overallCompletionRate),
              s.totals.trial_flight,
              s.totals.revisit,
              s.totals.mystery_drill,
              s.totals.video_1min,
              s.currentConsecutiveMissedDays,
              s.maxConsecutiveMissedDays,
              s.isAnomalous ? '异常' : '正常',
            ]),
          ],
        },
      ];
      const bytes = writeWorkbookXlsx(sheets);
      downloadBytes(bytes, `门店分析报告_${res.range.startDate}_${res.range.endDate}.xlsx`);
      showToast(`✓ 已导出分析报告：门店分析报告_${res.range.startDate}_${res.range.endDate}.xlsx`);
      return;
    }

    // 设置页操作
    if (action === 'save-sheet-link') {
      const link = document.getElementById('cfg-sheet-link')?.value?.trim() || '';
      state.config = await state.repo.saveConfig({ sheet_link: link });
      showToast('✓ 已保存在线表格链接');
      return;
    }

    if (action === 're-inspect-workbook' && state.lastUploadedWorkbook) {
      const rawYear = document.getElementById('insp-base-year')?.value?.trim() || '';
      state.inspectionBaseYear = rawYear;
      const overrides = {};
      root.querySelectorAll('select[data-insp-sheet]').forEach((sel) => {
        overrides[sel.getAttribute('data-insp-sheet')] = sel.value;
      });
      const yNum = Number(rawYear);
      state.pendingInspection = inspectTargetWorkbook(state.lastUploadedWorkbook, {
        today: state.dataDate,
        stores: state.stores,
        fileName: state.lastUploadedFileName,
        sheetOverrides: overrides,
        baseYear: rawYear && Number.isFinite(yNum) ? yNum : undefined,
      });
      renderApp();
      return;
    }

    if (action === 'align-store-name') {
      const sid = btn.getAttribute('data-store-id');
      const newName = btn.getAttribute('data-new-name');
      const nextStores = state.stores.map((s) => (s.id === sid ? { ...s, name: newName } : s));
      await state.repo.saveStores(nextStores);
      await reloadFromRepo();
      if (state.lastUploadedWorkbook) {
        state.pendingInspection = inspectTargetWorkbook(state.lastUploadedWorkbook, {
          today: state.dataDate,
          stores: state.stores,
          fileName: state.lastUploadedFileName,
        });
      }
      showToast(`✓ 已将门店全称同步为「${newName}」（历史记录按 ID 自动保留）`);
      return;
    }

    if (action === 'cancel-inspection') {
      state.pendingInspection = null;
      state.lastUploadedWorkbook = null;
      renderApp();
      return;
    }

    if (action === 'commit-inspection' && state.pendingInspection) {
      try {
        const formalMap = buildSheetMapFromInspection(state.pendingInspection);
        await state.repo.saveSheetMap(formalMap);
        if (state.syncManager) {
          state.syncManager.enqueueMeta('sheet_map', 'active', formalMap);
        }
        state.pendingInspection = null;
        state.lastUploadedWorkbook = null;
        await reloadFromRepo();
        showToast('✓ 已正式启用新采集的目标表格映射！回填卡片现已展示准确单元格地址');
      } catch (err) {
        setErrorBanner(err.message);
      }
      return;
    }

    if (action === 'reset-provisional-map') {
      await state.repo.saveSheetMap(createProvisionalSheetMap());
      await reloadFromRepo();
      showToast('已切换为 spec 附录 A.2 占位映射（回退模式）');
      return;
    }

    if (action === 'restore-default-real-map') {
      const nextMap = JSON.parse(JSON.stringify(DEFAULT_SHEET_MAP));
      await state.repo.saveSheetMap(nextMap);
      if (state.syncManager) {
        state.syncManager.enqueueMeta('sheet_map', 'active', nextMap);
      }
      await reloadFromRepo();
      showToast('✓ 已恢复项目默认真实目标表映射');
      return;
    }

    if (action === 'add-store-row') {
      const newId = `s_${Date.now().toString(36)}`;
      state.stores = [
        ...state.stores,
        {
          id: newId,
          name: '新门店全称',
          short_name: '新门店',
          supervisor: '',
          aliases: [{ text: '新门店', strong: true }],
          sort_order: state.stores.length + 1,
          active: true,
        },
      ];
      state.mappingCardView = 'by-store';
      state.editStoreAttrId = newId;
      state.bindStoreId = '';
      state.selectedMappingChipId = '';
      renderApp();
      setTimeout(() => document.getElementById(`sa-name-${newId}`)?.focus?.(), 0);
      return;
    }

    if (action === 'switch-mapping-view') {
      const nextView = btn.getAttribute('data-view') === 'by-sender' ? 'by-sender' : 'by-store';
      state.mappingCardView = nextView;
      state.bindStoreId = '';
      state.editStoreAttrId = '';
      state.selectedMappingChipId = '';
      state.rebindMappingId = '';
      state.editMappingId = '';
      renderApp();
      return;
    }

    if (action === 'open-batch-import-view') {
      state.mappingCardView = 'by-sender';
      renderApp();
      setTimeout(() => {
        const el = document.getElementById('sm-batch-input');
        el?.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
        el?.focus?.();
      }, 0);
      return;
    }

    if (action === 'toggle-store-attr-edit') {
      const sid = btn.getAttribute('data-store-id') || '';
      state.editStoreAttrId = state.editStoreAttrId === sid ? '' : sid;
      state.bindStoreId = '';
      state.selectedMappingChipId = '';
      state.rebindMappingId = '';
      state.editMappingId = '';
      renderApp();
      return;
    }

    if (action === 'close-store-attr-edit') {
      state.editStoreAttrId = '';
      renderApp();
      return;
    }

    if (action === 'save-single-store') {
      const sid = btn.getAttribute('data-store-id') || '';
      const active = document.getElementById(`sa-active-${sid}`)?.checked ?? true;
      const supervisor = document.getElementById(`sa-supervisor-${sid}`)?.value?.trim() || '';
      const name = document.getElementById(`sa-name-${sid}`)?.value?.trim() || '';
      const short_name = document.getElementById(`sa-short-${sid}`)?.value?.trim() || name;
      const aliasStr = document.getElementById(`sa-aliases-${sid}`)?.value || '';
      if (!name) {
        showToast('门店全称不能为空', true);
        return;
      }
      const aliases = aliasStr
        .split(/[、,，;；]+/)
        .map((s) => s.trim())
        .filter(Boolean)
        .map((a) => parseAliasEntry(a, short_name, name));
      const nextStores = state.stores.map((s, idx) =>
        s.id === sid
          ? { ...s, name, short_name, supervisor, aliases, active, sort_order: s.sort_order ?? idx + 1 }
          : s
      );
      await state.repo.saveStores(nextStores);
      if (state.syncManager) {
        state.syncManager.enqueueMeta('stores', 'all', nextStores);
        await triggerAutoSyncIfPossible();
      }
      state.editStoreAttrId = '';
      await reloadFromRepo();
      showToast(`✓ 已保存门店「${short_name}」属性与别名`);
      return;
    }

    if (action === 'open-store-bind') {
      const sid = btn.getAttribute('data-store-id') || '';
      state.bindStoreId = state.bindStoreId === sid ? '' : sid;
      state.editStoreAttrId = '';
      state.selectedMappingChipId = '';
      state.rebindMappingId = '';
      state.editMappingId = '';
      renderApp();
      if (state.bindStoreId) {
        setTimeout(() => document.getElementById('sm-inline-sender')?.focus?.(), 0);
      }
      return;
    }

    if (action === 'cancel-store-bind') {
      state.bindStoreId = '';
      renderApp();
      return;
    }

    if (action === 'commit-store-bind') {
      const storeId = btn.getAttribute('data-store-id') || '';
      const sender = document.getElementById('sm-inline-sender')?.value?.trim() || '';
      const note = document.getElementById('sm-inline-note')?.value?.trim() || '';
      const actor = state.syncSummary?.uid || 'local';
      try {
        const res = addSenderMapping(
          state.config.sender_mappings || [],
          { sender, storeId, note, actor },
          state.stores
        );
        state.config = await state.repo.saveConfig({ sender_mappings: res.mappings });
        if (typeof state.repo.addConflictLogs === 'function') {
          await state.repo.addConflictLogs([res.auditLog]);
          state.conflictLogs = [res.auditLog, ...(state.conflictLogs || [])];
        }
        if (state.syncManager) {
          state.syncManager.enqueueMeta('sender_mappings', 'all', res.mappings);
          state.syncManager.enqueueMeta('audit_log', res.auditLog.id, res.auditLog);
          await triggerAutoSyncIfPossible();
        }
        state.bindStoreId = '';
        renderApp();
        showToast(`✓ 已绑定「${sender}」并加入同步队列`);
      } catch (err) {
        showToast(err.message, true);
      }
      return;
    }

    if (action === 'select-mapping-chip') {
      const mid = btn.getAttribute('data-mapping-id') || '';
      state.selectedMappingChipId = state.selectedMappingChipId === mid ? '' : mid;
      state.bindStoreId = '';
      state.editStoreAttrId = '';
      state.rebindMappingId = '';
      state.editMappingId = '';
      renderApp();
      return;
    }

    if (action === 'save-stores-table') {
      const trs = root.querySelectorAll('tr[data-store-edit-row]');
      const nextStores = [];
      trs.forEach((tr, idx) => {
        const id = tr.getAttribute('data-store-edit-row');
        const active = tr.querySelector('input[data-field="active"]')?.checked ?? true;
        const supervisor = tr.querySelector('input[data-field="supervisor"]')?.value?.trim() || '';
        const name = tr.querySelector('input[data-field="name"]')?.value?.trim() || '';
        const short_name = tr.querySelector('input[data-field="short_name"]')?.value?.trim() || name;
        const aliasStr = tr.querySelector('input[data-field="aliases"]')?.value || '';
        const aliases = aliasStr
          .split(/[、,，;；]+/)
          .map((s) => s.trim())
          .filter(Boolean)
          .map((a) => parseAliasEntry(a, short_name, name));
        if (name) {
          nextStores.push({ id, name, short_name, supervisor, aliases, sort_order: idx + 1, active });
        }
      });
      await state.repo.saveStores(nextStores);
      if (state.syncManager) {
        state.syncManager.enqueueMeta('stores', 'all', nextStores);
      }
      await reloadFromRepo();
      showToast(`✓ 已保存 ${nextStores.length} 家门店名单、督导分组与别名设置`);
      return;
    }

    if (action === 'remove-nick-map') {
      const nk = btn.getAttribute('data-nick-key');
      const nextMap = { ...(state.config.nick_map || {}) };
      delete nextMap[nk];
      state.config = await state.repo.saveConfig({ nick_map: nextMap });
      renderApp();
      showToast(`已移除记住的群昵称「${nk}」`);
      return;
    }

    if (action === 'reset-default-metrics') {
      const resetMetrics = DEFAULT_METRICS.map((m) => ({
        key: m.key,
        name: m.name,
        color: m.color,
        aliases: [...m.aliases],
      }));
      state.config = await state.repo.saveConfig({ metrics: resetMetrics });
      renderApp();
      showToast('已恢复默认四项指标识别关键词');
      return;
    }

    if (action === 'save-metrics-config') {
      const nextMetrics = (state.config.metrics || DEFAULT_METRICS).map((m) => {
        const inp = root.querySelector(`input[data-metric-aliases="${m.key}"]`);
        const list = (inp?.value || '')
          .split(/[、,，;；]+/)
          .map((s) => s.trim())
          .filter(Boolean);
        return { ...m, aliases: list.length > 0 ? list : [...m.aliases] };
      });
      state.config = await state.repo.saveConfig({ metrics: nextMetrics });
      renderApp();
      showToast('✓ 已保存指标识别关键词配置');
      return;
    }

    if (action === 'save-general-config') {
      const report_start = document.getElementById('cfg-report-start')?.value || '22:00';
      const offsetRaw = Number(document.getElementById('cfg-date-offset')?.value) || 0;
      const date_offset_days = Math.min(0, Math.max(-7, Math.floor(offsetRaw)));
      const zero_fill_metric = Boolean(document.getElementById('cfg-zero-metric')?.checked);
      const zero_fill_store = Boolean(document.getElementById('cfg-zero-store')?.checked);
      const use_llm = Boolean(document.getElementById('cfg-use-llm')?.checked);
      const llm = {
        base_url: document.getElementById('cfg-llm-url')?.value?.trim() || '',
        model: document.getElementById('cfg-llm-model')?.value?.trim() || '',
        api_key: document.getElementById('cfg-llm-key')?.value?.trim() || '',
        vision: Boolean(document.getElementById('cfg-llm-vision')?.checked),
      };
      state.config = await state.repo.saveConfig({
        report_start,
        date_offset_days,
        zero_fill_metric,
        zero_fill_store,
        use_llm,
        llm,
      });
      state.ruleOnly = !(use_llm && llm.base_url && llm.model);
      if (!state.isManualDate) {
        state.dataDate = defaultDataDate(new Date(), report_start, date_offset_days);
      }
      await reloadFromRepo();
      showToast('✓ 已保存轮次规则与 AI 接口设置');
      return;
    }

    // 发送者映射（微信名 -> 门店）配置管理
    if (action === 'add-sender-mapping') {
      const sender = document.getElementById('sm-add-sender')?.value?.trim() || '';
      const storeId = document.getElementById('sm-add-store')?.value || '';
      const note = document.getElementById('sm-add-note')?.value?.trim() || '';
      try {
        const actor = state.syncSummary?.uid || 'local';
        const res = addSenderMapping(
          state.config.sender_mappings || [],
          { sender, storeId, note, actor, nowIso: new Date().toISOString() },
          state.stores
        );
        state.config = await state.repo.saveConfig({ sender_mappings: res.mappings });
        if (typeof state.repo.addConflictLogs === 'function') {
          await state.repo.addConflictLogs([res.auditLog]);
        }
        if (state.syncManager) {
          state.syncManager.enqueueMeta('sender_mappings', 'all', res.mappings);
          state.syncManager.enqueueMeta('audit_log', res.auditLog.id, res.auditLog);
          await triggerAutoSyncIfPossible();
        }
        await reloadFromRepo();
        showToast(`✓ 已新增发送者映射：「${res.mapping.sender}」`);
      } catch (err) {
        showToast(err.message, true);
      }
      return;
    }

    if (action === 'toggle-sender-mapping') {
      const mid = btn.getAttribute('data-mapping-id');
      const nextActive = btn.getAttribute('data-next-active') === 'true';
      try {
        const actor = state.syncSummary?.uid || 'local';
        const res = setSenderMappingActive(
          state.config.sender_mappings || [],
          mid,
          nextActive,
          { actor, nowIso: new Date().toISOString() },
          state.stores
        );
        state.config = await state.repo.saveConfig({ sender_mappings: res.mappings });
        if (typeof state.repo.addConflictLogs === 'function') {
          await state.repo.addConflictLogs([res.auditLog]);
        }
        if (state.syncManager) {
          state.syncManager.enqueueMeta('sender_mappings', 'all', res.mappings);
          state.syncManager.enqueueMeta('audit_log', res.auditLog.id, res.auditLog);
          await triggerAutoSyncIfPossible();
        }
        if (!nextActive && state.selectedMappingChipId === mid) state.selectedMappingChipId = '';
        await reloadFromRepo();
        showToast(`✓ 已${nextActive ? '启用' : '停用'}映射：「${res.mapping.sender}」`);
      } catch (err) {
        showToast(err.message, true);
      }
      return;
    }

    if (action === 'open-rebind-mapping') {
      state.rebindMappingId = btn.getAttribute('data-mapping-id') || '';
      state.editMappingId = '';
      renderApp();
      return;
    }

    if (action === 'cancel-rebind-mapping') {
      state.rebindMappingId = '';
      renderApp();
      return;
    }

    if (action === 'commit-rebind-mapping') {
      const mid = btn.getAttribute('data-mapping-id');
      const newSender = document.getElementById('sm-rebind-sender')?.value?.trim() || '';
      const newStoreId = document.getElementById('sm-rebind-store')?.value || '';
      const note = document.getElementById('sm-rebind-note')?.value?.trim() || '';
      try {
        const actor = state.syncSummary?.uid || 'local';
        const res = rebindSenderMapping(
          state.config.sender_mappings || [],
          mid,
          { newSender, newStoreId, note, actor, nowIso: new Date().toISOString() },
          state.stores
        );
        state.config = await state.repo.saveConfig({ sender_mappings: res.mappings });
        if (typeof state.repo.addConflictLogs === 'function') {
          await state.repo.addConflictLogs(res.auditLogs);
        }
        if (state.syncManager) {
          state.syncManager.enqueueMeta('sender_mappings', 'all', res.mappings);
          for (const l of res.auditLogs) state.syncManager.enqueueMeta('audit_log', l.id, l);
          await triggerAutoSyncIfPossible();
        }
        state.rebindMappingId = '';
        state.selectedMappingChipId = '';
        await reloadFromRepo();
        showToast(`✓ 已改绑并停用旧映射（历史已入表台账未改写）`);
      } catch (err) {
        showToast(err.message, true);
      }
      return;
    }

    if (action === 'open-edit-mapping') {
      state.editMappingId = btn.getAttribute('data-mapping-id') || '';
      state.rebindMappingId = '';
      renderApp();
      return;
    }

    if (action === 'cancel-edit-mapping') {
      state.editMappingId = '';
      renderApp();
      return;
    }

    if (action === 'commit-edit-mapping') {
      const mid = btn.getAttribute('data-mapping-id');
      const sender = document.getElementById('sm-edit-sender')?.value?.trim() || '';
      const storeId = document.getElementById('sm-edit-store')?.value || '';
      const note = document.getElementById('sm-edit-note')?.value?.trim() || '';
      try {
        const actor = state.syncSummary?.uid || 'local';
        const res = updateSenderMapping(
          state.config.sender_mappings || [],
          mid,
          { sender, storeId, note, actor, nowIso: new Date().toISOString() },
          state.stores
        );
        state.config = await state.repo.saveConfig({ sender_mappings: res.mappings });
        if (typeof state.repo.addConflictLogs === 'function') {
          await state.repo.addConflictLogs([res.auditLog]);
        }
        if (state.syncManager) {
          state.syncManager.enqueueMeta('sender_mappings', 'all', res.mappings);
          state.syncManager.enqueueMeta('audit_log', res.auditLog.id, res.auditLog);
          await triggerAutoSyncIfPossible();
        }
        state.editMappingId = '';
        state.selectedMappingChipId = '';
        await reloadFromRepo();
        showToast(`✓ 已保存映射修改`);
      } catch (err) {
        showToast(err.message, true);
      }
      return;
    }

    if (action === 'delete-sender-mapping') {
      const mid = btn.getAttribute('data-mapping-id');
      const actor = state.syncSummary?.uid || 'local';
      const res = deleteSenderMapping(
        state.config.sender_mappings || [],
        mid,
        { actor, nowIso: new Date().toISOString() },
        state.stores
      );
      if (res.removed) {
        state.config = await state.repo.saveConfig({ sender_mappings: res.mappings });
        if (typeof state.repo.addConflictLogs === 'function' && res.auditLog) {
          await state.repo.addConflictLogs([res.auditLog]);
        }
        if (state.syncManager) {
          state.syncManager.enqueueMeta('sender_mappings', 'all', res.mappings);
          if (res.auditLog) state.syncManager.enqueueMeta('audit_log', res.auditLog.id, res.auditLog);
          await triggerAutoSyncIfPossible();
        }
        if (state.selectedMappingChipId === mid) state.selectedMappingChipId = '';
        await reloadFromRepo();
        showToast(`已删除映射：「${res.removed.sender}」`);
      }
      return;
    }

    if (action === 'batch-import-mappings') {
      const rawText = document.getElementById('sm-batch-input')?.value || '';
      const actor = state.syncSummary?.uid || 'local';
      const res = batchImportSenderMappings(
        state.config.sender_mappings || [],
        rawText,
        state.stores,
        { actor, nowIso: new Date().toISOString() }
      );
      state.lastBatchImportReport = { addedCount: res.addedCount, failed: res.failed };
      if (res.addedCount > 0) {
        state.config = await state.repo.saveConfig({ sender_mappings: res.mappings });
        if (typeof state.repo.addConflictLogs === 'function') {
          await state.repo.addConflictLogs(res.auditLogs);
        }
        if (state.syncManager) {
          state.syncManager.enqueueMeta('sender_mappings', 'all', res.mappings);
          for (const l of res.auditLogs) state.syncManager.enqueueMeta('audit_log', l.id, l);
          await triggerAutoSyncIfPossible();
        }
        await reloadFromRepo();
      } else {
        renderApp();
      }
      showToast(
        `批量导入完成：成功 ${res.addedCount} 条，失败 ${res.failed.length} 行`,
        res.failed.length > 0 && res.addedCount === 0
      );
      return;
    }

    // 云端多端同步操作（Mock / CloudBase）
    if (action === 'cloudbase-login' && state.realAdapter && state.syncManager) {
      const username = document.getElementById('cb-login-username')?.value?.trim() || '';
      const password = document.getElementById('cb-login-password')?.value || '';
      if (!username || !password) {
        showToast('请输入用户名与密码', true);
        return;
      }
      try {
        const session = await state.realAdapter.signInWithPassword({ username, password });
        state.syncManager.setSession(session);
        try {
          localStorage.setItem('sdr_cloudbase_session_v1', JSON.stringify(session));
        } catch {
          // ignore
        }
        state.syncSummary = state.syncManager.getSummary();
        renderApp();
        try {
          const syncRes = await state.syncManager.syncNow();
          await reloadFromRepo();
          renderApp();
          showToast(
            syncRes.ok
              ? `✓ 已登录：${session.displayName}（${session.role}）· 已拉取云端数据`
              : `✓ 已登录：${session.displayName}（${session.role}），同步提示：${syncRes.message}`,
            !syncRes.ok
          );
        } catch (syncErr) {
          showToast(`✓ 已登录：${session.displayName}（${session.role}），自动同步失败：${syncErr.message}`, true);
        }
      } catch (err) {
        showToast(`登录失败：${err.message}`, true);
      }
      return;
    }

    if (action === 'cloudbase-logout' && state.syncManager) {
      state.syncManager.setSession(null);
      try {
        localStorage.removeItem('sdr_cloudbase_session_v1');
      } catch {
        // ignore
      }
      state.syncSummary = state.syncManager.getSummary();
      renderApp();
      showToast('已退出 CloudBase 登录（当前为未登录状态，RLS 拒绝读写）');
      return;
    }

    if (action === 'switch-to-mock' && state.syncManager) {
      if (!state.mockBackend) state.mockBackend = new MockCloudBackend({ persist: true, online: true });
      state.syncManager.setBackend(state.mockBackend);
      state.syncManager.setSession({
        uid: 'demo-supervisor-pc',
        token: 'mock-local-token',
        role: 'admin',
        anonymous: false,
      });
      try {
        localStorage.setItem('sdr_cloud_mode_override', 'mock');
      } catch {
        // ignore
      }
      state.syncSummary = state.syncManager.getSummary();
      renderApp();
      showToast('已切回本地 Mock 演示模式（回滚路径生效，本地全链可用）');
      return;
    }

    if (action === 'switch-to-cloudbase' && state.realAdapter && state.syncManager) {
      state.syncManager.setBackend(state.realAdapter);
      let savedSession = null;
      try {
        const raw = localStorage.getItem('sdr_cloudbase_session_v1');
        if (raw) savedSession = JSON.parse(raw);
      } catch {
        savedSession = null;
      }
      state.syncManager.setSession(savedSession);
      try {
        localStorage.removeItem('sdr_cloud_mode_override');
      } catch {
        // ignore
      }
      state.syncSummary = state.syncManager.getSummary();
      renderApp();
      showToast('已切回腾讯云 CloudBase 真实环境模式');
      return;
    }

    if (action === 'sync-now' && state.syncManager) {
      const res = await state.syncManager.syncNow();
      await reloadFromRepo();
      showToast(res.message, !res.ok);
      return;
    }

    if (action === 'toggle-mock-online' && state.mockBackend) {
      state.mockBackend.online = !state.mockBackend.online;
      state.syncSummary = state.syncManager.getSummary();
      renderApp();
      showToast(
        state.mockBackend.online
          ? '已恢复模拟在线状态，可点击「立即双向同步」补传队列'
          : '已切换为离线模式，后续录入与修改将暂存本地队列'
      );
      return;
    }

    if (action === 'toggle-mock-auth' && state.syncManager) {
      if (state.syncSummary?.authenticated) {
        state.syncManager.setSession(null);
        showToast('已切换为匿名状态（点击同步将验证 RLS 拒绝访问）');
      } else {
        state.syncManager.setSession({
          uid: 'demo-supervisor-pc',
          token: 'mock-local-token',
          role: 'admin',
          anonymous: false,
        });
        showToast('已使用本地演示管理员会话登录（仅用于 Mock 模拟）');
      }
      state.syncSummary = state.syncManager.getSummary();
      renderApp();
      return;
    }

    if (action === 'simulate-remote-conflict' && state.mockBackend) {
      const targetRec = state.recordsForDate.find((r) => r.reported) || state.recordsForDate[0];
      if (!targetRec) {
        showToast('请先在今日工作台确认入表至少 1 天数据，再模拟冲突', true);
        return;
      }
      const remoteCopy = JSON.parse(JSON.stringify(targetRec));
      remoteCopy.values.trial_flight = (Number(remoteCopy.values.trial_flight) || 0) + 5;
      remoteCopy.manual = {}; // 模拟远端来自自动解析（非人工），应让位于本地人工值！
      remoteCopy.src.trial_flight = 'rule';
      remoteCopy.updated_at = new Date().toISOString();
      state.mockBackend.seedRemoteRecord(remoteCopy, 'mobile-peer');
      const syncRes = await state.syncManager.syncNow();
      await reloadFromRepo();
      showToast(syncRes.message, !syncRes.ok);
    }
  });
}

async function registerServiceWorker() {
  if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
    try {
      const reg = await navigator.serviceWorker.register('./sw.js', {
        scope: './',
        updateViaCache: 'none',
      });
      reg.update?.().catch(() => {});
    } catch {
      // 非 HTTPS 本地非 localhost 或受限环境忽略 SW 注册失败
    }
  }
}

async function bootstrap() {
  try {
    const idb = new IndexedDbRepo();
    await idb.init();
    state.repo = idb;
  } catch (err) {
    state.repo = new MemoryRepo();
    state.storageFallbackWarning = `当前浏览器禁用了 IndexedDB（${err.message}），已降级为当前会话内存存储，刷新页面数据将清空。`;
  }

  // Round 2：加载可选本地 CloudBase 配置；未配置或手动回滚时使用诚实的本地 Mock 后端
  const cloudCfg = await loadLocalCloudBaseConfig();
  state.cloudCfg = cloudCfg;
  const modeOverride = (() => {
    try {
      return localStorage.getItem('sdr_cloud_mode_override') || '';
    } catch {
      return '';
    }
  })();

  if (cloudCfg && modeOverride !== 'mock') {
    state.realAdapter = new CloudBaseHttpAdapter(cloudCfg);
    state.syncManager = new SyncManager({ localRepo: state.repo, backend: state.realAdapter });
    try {
      const rawSession = localStorage.getItem('sdr_cloudbase_session_v1');
      if (rawSession) {
        const parsed = JSON.parse(rawSession);
        if (parsed?.token && parsed?.uid) state.syncManager.setSession(parsed);
      }
    } catch {
      // ignore corrupted cached session
    }
  } else {
    if (cloudCfg) state.realAdapter = new CloudBaseHttpAdapter(cloudCfg);
    state.mockBackend = new MockCloudBackend({ persist: true, online: true });
    state.syncManager = new SyncManager({ localRepo: state.repo, backend: state.mockBackend });
    state.syncManager.setSession({
      uid: 'demo-supervisor-pc',
      token: 'mock-local-token',
      role: 'admin',
      anonymous: false,
    });
  }

  let initData = await state.repo.loadAll();
  if (!initData.records || initData.records.length === 0) {
    const autoDate = defaultDataDate(
      new Date(),
      initData.config?.report_start || '22:00',
      initData.config?.date_offset_days || 0
    );
    const seed = buildDemoSeedData(autoDate);
    await state.repo.upsertRecords(seed.records);
    await state.repo.saveConfig({ sender_mappings: seed.senderMappings });
    if (typeof state.repo.addConflictLogs === 'function') {
      await state.repo.addConflictLogs(seed.conflictLogs);
    }
    initData = await state.repo.loadAll();
  }
  state.stores = initData.stores;
  state.config = {
    ...initData.config,
    analysis: normalizeAnalysisConfig(initData.config?.analysis || DEFAULT_ANALYSIS_CONFIG),
  };
  state.sheetMap = initData.sheetMap;
  state.allRecords = initData.records;
  state.allFillStatuses = initData.fillStatuses;
  state.conflictLogs = initData.conflictLogs || [];
  state.analysisSnapshots = initData.analysisSnapshots || [];

  state.ruleOnly = !(
    state.config.use_llm &&
    state.config.llm?.base_url &&
    state.config.llm?.model
  );
  state.dataDate = defaultDataDate(
    new Date(),
    state.config.report_start,
    state.config.date_offset_days
  );
  syncDerivedForCurrentDate();
  bindGlobalEvents();
  renderApp();
  registerServiceWorker();
  if (state.syncSummary?.mode === 'cloudbase' && state.syncSummary?.authenticated) {
    triggerAutoSyncIfPossible()
      .then(() => renderApp())
      .catch(() => {});
  }
}

bootstrap();
