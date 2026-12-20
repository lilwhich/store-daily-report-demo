/**
 * IndexedDB 持久化存储实现（浏览器默认存储引擎）
 * 对象仓库：
 *   - meta: 存放 'stores' / 'config' / 'sheetMap'
 *   - daily_records: 主键 id = "${record_date}|${store_id}"，索引 by_date = "record_date"
 *   - fill_status: 主键 id = "${date}|${metric}"，索引 by_date = "date"
 */

import { createDefaultConfig } from '../core/constants.js';
import { DEFAULT_STORES_DATA } from '../data/default-stores.js';
import { DEFAULT_SHEET_MAP } from '../data/default-sheetmap.js';
import { applyManualCellEdit } from '../core/ledger.js';

const DB_NAME = 'store_daily_report_v1';
const DB_VERSION = 2;

function reqToPromise(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('本地数据库读写失败'));
  });
}

function txDone(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('本地数据库事务提交失败'));
    tx.onabort = () => reject(tx.error || new Error('本地数据库事务被中止'));
  });
}

export class IndexedDbRepo {
  constructor() {
    this.db = null;
  }

  async init() {
    if (this.db) return;
    if (typeof indexedDB === 'undefined') {
      throw new Error('当前运行环境不支持 IndexedDB');
    }

    this.db = await new Promise((resolve, reject) => {
      const openReq = indexedDB.open(DB_NAME, DB_VERSION);
      openReq.onupgradeneeded = () => {
        const db = openReq.result;
        if (!db.objectStoreNames.contains('meta')) {
          db.createObjectStore('meta', { keyPath: 'key' });
        }
        if (!db.objectStoreNames.contains('daily_records')) {
          const rs = db.createObjectStore('daily_records', { keyPath: 'id' });
          rs.createIndex('by_date', 'record_date', { unique: false });
        }
        if (!db.objectStoreNames.contains('fill_status')) {
          const fs = db.createObjectStore('fill_status', { keyPath: 'id' });
          fs.createIndex('by_date', 'date', { unique: false });
        }
        // Round 2：新增冲突审计日志与分析快照存储
        if (!db.objectStoreNames.contains('conflict_logs')) {
          const cl = db.createObjectStore('conflict_logs', { keyPath: 'id' });
          cl.createIndex('by_resolved_at', 'resolved_at', { unique: false });
        }
        if (!db.objectStoreNames.contains('analysis_snapshots')) {
          const as = db.createObjectStore('analysis_snapshots', { keyPath: 'id' });
          as.createIndex('by_computed_at', 'computed_at', { unique: false });
        }
      };
      openReq.onsuccess = () => resolve(openReq.result);
      openReq.onerror = () => reject(openReq.error || new Error('无法打开本地 IndexedDB 数据库'));
    });

    // 确保初始化种子数据，并将 Round 1/2 遗留的占位映射一次性幂等升级为真实目标表默认映射
    const tx = this.db.transaction(['meta'], 'readwrite');
    const meta = tx.objectStore('meta');
    const [existingStores, existingConfig, existingMap, migratedVer] = await Promise.all([
      reqToPromise(meta.get('stores')),
      reqToPromise(meta.get('config')),
      reqToPromise(meta.get('sheetMap')),
      reqToPromise(meta.get('default_map_version')),
    ]);

    const targetVer = DEFAULT_SHEET_MAP.map_version || 'real-default';
    const defaultStoreById = new Map(DEFAULT_STORES_DATA.map((s) => [s.id, s]));

    if (!existingStores) {
      meta.put({ key: 'stores', value: JSON.parse(JSON.stringify(DEFAULT_STORES_DATA)) });
    } else if (
      existingMap?.value?.provisional === true &&
      migratedVer?.value !== targetVer &&
      Array.isArray(existingStores.value)
    ) {
      // 保留用户自定义的别名/新增门店/启用状态，仅补齐默认督导分组并同步真实表全称
      const mergedStores = existingStores.value.map((s) => {
        const def = defaultStoreById.get(s.id);
        if (!def) return s;
        const nextName =
          s.name === '示例俱乐部' && def.name !== '示例俱乐部' ? def.name : s.name;
        const nextSup = String(s.supervisor || '').trim() ? s.supervisor : def.supervisor;
        const aliases = Array.isArray(s.aliases) ? [...s.aliases] : [...def.aliases];
        if (!aliases.some((a) => (a.text || a) === nextName)) {
          aliases.unshift({ text: nextName, strong: true });
        }
        return { ...s, name: nextName, supervisor: nextSup, aliases };
      });
      meta.put({ key: 'stores', value: mergedStores });
    }

    if (!existingConfig) {
      meta.put({ key: 'config', value: createDefaultConfig() });
    }

    if (!existingMap) {
      meta.put({ key: 'sheetMap', value: JSON.parse(JSON.stringify(DEFAULT_SHEET_MAP)) });
      meta.put({ key: 'default_map_version', value: targetVer });
    } else if (existingMap.value?.provisional === true && migratedVer?.value !== targetVer) {
      meta.put({ key: 'sheetMap', value: JSON.parse(JSON.stringify(DEFAULT_SHEET_MAP)) });
      meta.put({ key: 'default_map_version', value: targetVer });
    }
    await txDone(tx);
  }

  async loadAll() {
    await this.init();
    const tx = this.db.transaction(
      ['meta', 'daily_records', 'fill_status', 'conflict_logs', 'analysis_snapshots'],
      'readonly'
    );
    const meta = tx.objectStore('meta');
    const [storesEntry, configEntry, mapEntry, records, fillStatuses, conflictLogs, analysisSnapshots] =
      await Promise.all([
        reqToPromise(meta.get('stores')),
        reqToPromise(meta.get('config')),
        reqToPromise(meta.get('sheetMap')),
        reqToPromise(tx.objectStore('daily_records').getAll()),
        reqToPromise(tx.objectStore('fill_status').getAll()),
        reqToPromise(tx.objectStore('conflict_logs').getAll()),
        reqToPromise(tx.objectStore('analysis_snapshots').getAll()),
      ]);

    const sortedLogs = (conflictLogs || []).sort((a, b) =>
      String(b.resolved_at || '').localeCompare(String(a.resolved_at || ''))
    );
    const sortedSnapshots = (analysisSnapshots || []).sort((a, b) =>
      String(b.computed_at || '').localeCompare(String(a.computed_at || ''))
    );

    return {
      stores: storesEntry?.value || JSON.parse(JSON.stringify(DEFAULT_STORES_DATA)),
      config: { ...createDefaultConfig(), ...(configEntry?.value || {}) },
      sheetMap: mapEntry?.value || JSON.parse(JSON.stringify(DEFAULT_SHEET_MAP)),
      records: records || [],
      fillStatuses: fillStatuses || [],
      conflictLogs: sortedLogs,
      analysisSnapshots: sortedSnapshots,
    };
  }

  async saveStores(stores) {
    await this.init();
    const tx = this.db.transaction(['meta'], 'readwrite');
    tx.objectStore('meta').put({ key: 'stores', value: stores });
    await txDone(tx);
  }

  async getConfig() {
    await this.init();
    const tx = this.db.transaction(['meta'], 'readonly');
    const entry = await reqToPromise(tx.objectStore('meta').get('config'));
    return { ...createDefaultConfig(), ...(entry?.value || {}) };
  }

  async saveConfig(patch) {
    const current = await this.getConfig();
    const next = { ...current, ...patch };
    const tx = this.db.transaction(['meta'], 'readwrite');
    tx.objectStore('meta').put({ key: 'config', value: next });
    await txDone(tx);
    return next;
  }

  async getSheetMap() {
    await this.init();
    const tx = this.db.transaction(['meta'], 'readonly');
    const entry = await reqToPromise(tx.objectStore('meta').get('sheetMap'));
    return entry?.value || JSON.parse(JSON.stringify(DEFAULT_SHEET_MAP));
  }

  async saveSheetMap(sheetMap) {
    await this.init();
    const tx = this.db.transaction(['meta'], 'readwrite');
    tx.objectStore('meta').put({ key: 'sheetMap', value: sheetMap });
    await txDone(tx);
  }

  async getRecordsByDate(dateStr) {
    await this.init();
    const tx = this.db.transaction(['daily_records'], 'readonly');
    const idx = tx.objectStore('daily_records').index('by_date');
    return (await reqToPromise(idx.getAll(IDBKeyRange.only(dateStr)))) || [];
  }

  async getRecordsInRange(startDate, endDate) {
    await this.init();
    const tx = this.db.transaction(['daily_records'], 'readonly');
    const idx = tx.objectStore('daily_records').index('by_date');
    return (await reqToPromise(idx.getAll(IDBKeyRange.bound(startDate, endDate)))) || [];
  }

  async upsertRecords(records) {
    await this.init();
    const tx = this.db.transaction(['daily_records'], 'readwrite');
    const os = tx.objectStore('daily_records');
    for (const r of records || []) {
      const id = r.id || `${r.record_date}|${r.store_id}`;
      os.put({ ...r, id });
    }
    await txDone(tx);
  }

  async updateCellManual(dateStr, storeId, metric, value, stores = []) {
    await this.init();
    const store = (stores || []).find((s) => s.id === storeId);
    if (!store) throw new Error(`找不到门店 (${storeId})`);
    const id = `${dateStr}|${storeId}`;
    const tx = this.db.transaction(['daily_records'], 'readwrite');
    const os = tx.objectStore('daily_records');
    const prev = await reqToPromise(os.get(id));
    const updated = applyManualCellEdit(prev, { dataDate: dateStr, store, metric, value });
    os.put(updated);
    await txDone(tx);
    return updated;
  }

  async clearCellManual(dateStr, storeId, metric) {
    await this.init();
    const id = `${dateStr}|${storeId}`;
    const tx = this.db.transaction(['daily_records'], 'readwrite');
    const os = tx.objectStore('daily_records');
    const prev = await reqToPromise(os.get(id));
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
    os.put(updated);
    await txDone(tx);
    return updated;
  }

  async clearDate(dateStr) {
    await this.init();
    const tx = this.db.transaction(['daily_records', 'fill_status'], 'readwrite');
    const recStore = tx.objectStore('daily_records');
    const fillStore = tx.objectStore('fill_status');

    const recs = await reqToPromise(recStore.index('by_date').getAllKeys(IDBKeyRange.only(dateStr)));
    for (const k of recs) recStore.delete(k);

    const fills = await reqToPromise(fillStore.index('by_date').getAllKeys(IDBKeyRange.only(dateStr)));
    for (const k of fills) fillStore.delete(k);

    await txDone(tx);
  }

  async setFillStatus(status) {
    await this.init();
    const id = status.id || `${status.date}|${status.metric}`;
    const tx = this.db.transaction(['fill_status'], 'readwrite');
    tx.objectStore('fill_status').put({ ...status, id });
    await txDone(tx);
  }

  async addConflictLogs(logs = []) {
    if (!logs || logs.length === 0) return;
    await this.init();
    const tx = this.db.transaction(['conflict_logs'], 'readwrite');
    const os = tx.objectStore('conflict_logs');
    for (const l of logs) {
      if (l && l.id) os.put(l);
    }
    await txDone(tx);
  }

  async getConflictLogs(limit = 200) {
    await this.init();
    const tx = this.db.transaction(['conflict_logs'], 'readonly');
    const all = (await reqToPromise(tx.objectStore('conflict_logs').getAll())) || [];
    return all
      .sort((a, b) => String(b.resolved_at || '').localeCompare(String(a.resolved_at || '')))
      .slice(0, limit);
  }

  async saveAnalysisSnapshot(snapshot) {
    await this.init();
    const tx = this.db.transaction(['analysis_snapshots'], 'readwrite');
    tx.objectStore('analysis_snapshots').put(snapshot);
    await txDone(tx);
  }

  async getAnalysisSnapshots(limit = 50) {
    await this.init();
    const tx = this.db.transaction(['analysis_snapshots'], 'readonly');
    const all = (await reqToPromise(tx.objectStore('analysis_snapshots').getAll())) || [];
    return all
      .sort((a, b) => String(b.computed_at || '').localeCompare(String(a.computed_at || '')))
      .slice(0, limit);
  }
}
