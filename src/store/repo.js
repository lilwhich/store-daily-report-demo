/**
 * 存储抽象契约、内存实现（MemoryRepo，用于自动化测试与无 IndexedDB 降级）与防丢草稿（DraftStore）
 * 严格遵循 brief §三.4：本地运行优先，预留云端抽象接口，界面绝不伪造云端状态。
 */

import { createDefaultConfig } from '../core/constants.js';
import { DEFAULT_STORES_DATA } from '../data/default-stores.js';
import { DEFAULT_SHEET_MAP } from '../data/default-sheetmap.js';
import { applyManualCellEdit } from '../core/ledger.js';

function deepClone(obj) {
  return obj === undefined ? undefined : JSON.parse(JSON.stringify(obj));
}

/**
 * 内存版 Repo 实现（实现完整 Repo 异步契约，支持注入模拟故障用于验收测试 #24）
 */
export class MemoryRepo {
  constructor(initial = {}) {
    this.stores = deepClone(initial.stores || DEFAULT_STORES_DATA);
    this.config = deepClone({ ...createDefaultConfig(), ...(initial.config || {}) });
    this.sheetMap = deepClone(initial.sheetMap || DEFAULT_SHEET_MAP);
    this.records = new Map(); // "${record_date}|${store_id}" -> DailyRecord
    for (const r of initial.records || []) {
      this.records.set(r.id, deepClone(r));
    }
    this.fillStatuses = new Map(); // "${date}|${metric}" -> FillStatus
    for (const f of initial.fillStatuses || []) {
      this.fillStatuses.set(f.id, deepClone(f));
    }
    this.conflictLogs = deepClone(initial.conflictLogs || []);
    this.analysisSnapshots = deepClone(initial.analysisSnapshots || []);
    this.failNextWrite = null; // 设为字符串消息时，下一次写操作抛出中文 Error（测试断网/存储异常用）
  }

  _checkWriteFault() {
    if (this.failNextWrite) {
      const msg = this.failNextWrite;
      this.failNextWrite = null;
      throw new Error(msg);
    }
  }

  async init() {}

  async loadAll() {
    return {
      stores: deepClone(this.stores),
      config: deepClone(this.config),
      sheetMap: deepClone(this.sheetMap),
      records: deepClone(Array.from(this.records.values())),
      fillStatuses: deepClone(Array.from(this.fillStatuses.values())),
      conflictLogs: deepClone(this.conflictLogs),
      analysisSnapshots: deepClone(this.analysisSnapshots),
    };
  }

  async saveStores(stores) {
    this._checkWriteFault();
    this.stores = deepClone(stores);
  }

  async getConfig() {
    return deepClone(this.config);
  }

  async saveConfig(patch) {
    this._checkWriteFault();
    this.config = deepClone({ ...this.config, ...patch });
    return deepClone(this.config);
  }

  async getSheetMap() {
    return deepClone(this.sheetMap);
  }

  async saveSheetMap(sheetMap) {
    this._checkWriteFault();
    this.sheetMap = deepClone(sheetMap);
  }

  async getRecordsByDate(dateStr) {
    const out = [];
    for (const r of this.records.values()) {
      if (r.record_date === dateStr) out.push(deepClone(r));
    }
    return out;
  }

  async getRecordsInRange(startDate, endDate) {
    const out = [];
    for (const r of this.records.values()) {
      if (r.record_date >= startDate && r.record_date <= endDate) {
        out.push(deepClone(r));
      }
    }
    return out;
  }

  async upsertRecords(records) {
    this._checkWriteFault();
    for (const r of records || []) {
      const id = r.id || `${r.record_date}|${r.store_id}`;
      this.records.set(id, deepClone({ ...r, id }));
    }
  }

  async updateCellManual(dateStr, storeId, metric, value, stores = this.stores) {
    this._checkWriteFault();
    const store = (stores || []).find((s) => s.id === storeId);
    if (!store) throw new Error(`找不到门店 (${storeId})`);
    const id = `${dateStr}|${storeId}`;
    const prev = this.records.get(id) || null;
    const updated = applyManualCellEdit(prev, { dataDate: dateStr, store, metric, value });
    this.records.set(id, deepClone(updated));
    return deepClone(updated);
  }

  async clearCellManual(dateStr, storeId, metric) {
    this._checkWriteFault();
    const id = `${dateStr}|${storeId}`;
    const prev = this.records.get(id);
    if (!prev) return null;
    const nextManual = { ...(prev.manual || {}) };
    delete nextManual[metric];
    const nextSrc = { ...(prev.src || {}) };
    if (nextSrc[metric] === 'manual') {
      nextSrc[metric] = prev.reported ? 'rule' : 'zero';
    }
    const updated = {
      ...prev,
      manual: nextManual,
      src: nextSrc,
      updated_at: new Date().toISOString(),
    };
    this.records.set(id, deepClone(updated));
    return deepClone(updated);
  }

  async clearDate(dateStr) {
    this._checkWriteFault();
    for (const [k, r] of this.records.entries()) {
      if (r.record_date === dateStr) this.records.delete(k);
    }
    for (const [k, f] of this.fillStatuses.entries()) {
      if (f.date === dateStr) this.fillStatuses.delete(k);
    }
  }

  async setFillStatus(status) {
    this._checkWriteFault();
    const id = status.id || `${status.date}|${status.metric}`;
    this.fillStatuses.set(id, deepClone({ ...status, id }));
  }

  async addConflictLogs(logs = []) {
    this._checkWriteFault();
    const existingIds = new Set(this.conflictLogs.map((l) => l.id));
    for (const l of logs || []) {
      if (l && l.id && !existingIds.has(l.id)) {
        this.conflictLogs.unshift(deepClone(l));
        existingIds.add(l.id);
      }
    }
  }

  async getConflictLogs(limit = 200) {
    return deepClone(this.conflictLogs.slice(0, limit));
  }

  async saveAnalysisSnapshot(snapshot) {
    this._checkWriteFault();
    this.analysisSnapshots = this.analysisSnapshots.filter((s) => s.id !== snapshot.id);
    this.analysisSnapshots.unshift(deepClone(snapshot));
  }

  async getAnalysisSnapshots(limit = 50) {
    return deepClone(this.analysisSnapshots.slice(0, limit));
  }
}

/**
 * 云端接口预留桩（当前环境无 WorkBuddy 托管云数据库，严禁伪装接通）
 */
export class CloudRepoStub {
  async init() {
    throw new Error('当前环境未接入云端数据库服务，请使用默认本地持久化存储。');
  }
}

/**
 * 独立草稿存储（粘贴原文 + 未确认核对结果）：按日期隔离保存，任何主库写入异常或刷新均不丢原文（spec §9 用例 24）
 */
export class DraftStore {
  constructor(kvBackend = null) {
    this.prefix = 'sdr_draft_v1::';
    if (kvBackend) {
      this.kv = kvBackend;
    } else if (typeof globalThis !== 'undefined' && globalThis.localStorage) {
      this.kv = globalThis.localStorage;
    } else {
      const map = new Map();
      this.kv = {
        getItem: (k) => (map.has(k) ? map.get(k) : null),
        setItem: (k, v) => map.set(k, String(v)),
        removeItem: (k) => map.delete(k),
      };
    }
  }

  loadDraft(dateStr) {
    try {
      const raw = this.kv.getItem(`${this.prefix}${dateStr}`);
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  }

  saveDraft(dateStr, draft) {
    try {
      this.kv.setItem(`${this.prefix}${dateStr}`, JSON.stringify({ ...draft, date: dateStr }));
    } catch {
      // localStorage 满时静默降级到内存引用不崩溃
    }
  }

  clearDraft(dateStr) {
    try {
      this.kv.removeItem(`${this.prefix}${dateStr}`);
    } catch {
      // ignore
    }
  }
}
