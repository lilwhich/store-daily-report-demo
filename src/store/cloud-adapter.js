/**
 * 腾讯云 CloudBase 多端同步适配器抽象（src/store/cloud-adapter.js）
 * - MockCloudBackend：本地模拟 CloudBase PostgreSQL + RLS 鉴权 + 云函数冲突合并，用于未配置 envId 前的完整测试与多端演练
 * - CloudBaseHttpAdapter：真实腾讯云 CloudBase 适配器（动态读取本地 config/cloudbase.config.js，无任何写死 envId/密钥）
 * - SyncManager：协调本地 Repo（IndexedDB/Memory）与远端 CloudBackend 的离线队列、断点续传与「人工修正优先」双向同步
 */

import {
  enqueueSyncOp,
  resolveRecordConflict,
  validateAuthSession,
  validateDailyRecordPayload,
} from '../core/sync.js';
import { mergeSenderMappings } from '../core/sender-mapping.js';

function clone(obj) {
  return obj === undefined ? undefined : JSON.parse(JSON.stringify(obj));
}

function createDefaultKv() {
  if (typeof globalThis !== 'undefined' && globalThis.localStorage) {
    return globalThis.localStorage;
  }
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
  };
}

/**
 * 本地模拟腾讯云 CloudBase PG 服务端（严格模拟 RLS 匿名拒绝 + 离线状态 + 服务端人工优先冲突合并）
 */
export class MockCloudBackend {
  constructor(opts = {}) {
    this.mode = 'mock';
    this.online = opts.online !== false;
    this.storageKey = opts.storageKey || 'sdr_mock_cloud_pg_v1';
    this.kv = opts.kv || (opts.persist ? createDefaultKv() : null);

    this.records = new Map();
    this.stores = null;
    this.sheetMap = null;
    this.senderMappings = [];
    this.snapshots = new Map();
    this.conflictLogs = [];
    this.lastSyncAt = null;

    if (this.kv) this._loadFromKv();
  }

  _loadFromKv() {
    try {
      const raw = this.kv.getItem(this.storageKey);
      if (!raw) return;
      const data = JSON.parse(raw);
      for (const r of data.records || []) this.records.set(r.id, r);
      this.stores = data.stores || null;
      this.sheetMap = data.sheetMap || null;
      this.senderMappings = Array.isArray(data.senderMappings) ? data.senderMappings : [];
      for (const s of data.snapshots || []) this.snapshots.set(s.id, s);
      this.conflictLogs = data.conflictLogs || [];
      this.lastSyncAt = data.lastSyncAt || null;
    } catch {
      // ignore corrupted mock snapshot
    }
  }

  _persistToKv() {
    if (!this.kv) return;
    try {
      this.kv.setItem(
        this.storageKey,
        JSON.stringify({
          records: Array.from(this.records.values()),
          stores: this.stores,
          sheetMap: this.sheetMap,
          senderMappings: this.senderMappings,
          snapshots: Array.from(this.snapshots.values()),
          conflictLogs: this.conflictLogs.slice(0, 300),
          lastSyncAt: this.lastSyncAt,
        })
      );
    } catch {
      // ignore quota
    }
  }

  _assertAvailableAndAuth(session, action = 'read') {
    if (!this.online) {
      const err = new Error('当前处于离线状态，无法连接模拟云端，变更已暂存本地队列');
      err.code = 'OFFLINE';
      throw err;
    }
    const auth = validateAuthSession(session, action);
    if (!auth.ok) {
      const err = new Error(auth.message);
      err.code = auth.code;
      throw err;
    }
  }

  /**
   * 仅限测试或演练模式使用：模拟“另一台设备（如手机端）”直接写入云端记录
   */
  seedRemoteRecord(record, actor = 'mobile-peer') {
    const rec = clone({ ...record, updated_by: record.updated_by || actor });
    this.records.set(rec.id, rec);
    this._persistToKv();
  }

  async pullRecords(session) {
    this._assertAvailableAndAuth(session, 'read');
    return clone(Array.from(this.records.values()));
  }

  async pushRecords(session, localRecords = [], opts = {}) {
    this._assertAvailableAndAuth(session, 'write');
    const nowIso = opts.nowIso || new Date().toISOString();
    const mergedResults = [];
    const newConflicts = [];

    for (const rec of localRecords) {
      const valid = validateDailyRecordPayload(rec);
      if (!valid.ok) {
        const err = new Error(`云端校验拒绝：${valid.message}`);
        err.code = 'VALIDATION_ERROR';
        throw err;
      }
      const id = rec.id || `${rec.record_date}|${rec.store_id}`;
      const existingRemote = this.records.get(id) || null;
      const resolution = resolveRecordConflict(
        { ...rec, id },
        existingRemote,
        {
          nowIso,
          localActor: session.uid,
          remoteActor: existingRemote?.updated_by || 'cloud',
        }
      );
      this.records.set(id, clone(resolution.merged));
      mergedResults.push(clone(resolution.merged));
      newConflicts.push(...resolution.conflicts);
    }

    if (newConflicts.length > 0) {
      const existingIds = new Set(this.conflictLogs.map((c) => c.id));
      for (const c of newConflicts) {
        if (!existingIds.has(c.id)) {
          this.conflictLogs.unshift(clone(c));
          existingIds.add(c.id);
        }
      }
    }
    this.lastSyncAt = nowIso;
    this._persistToKv();

    return {
      accepted: mergedResults.length,
      merged: mergedResults,
      conflicts: clone(newConflicts),
      serverTime: nowIso,
    };
  }

  async deleteDateRecords(session, dateStr) {
    this._assertAvailableAndAuth(session, 'delete');
    for (const [id, r] of this.records.entries()) {
      if (r.record_date === dateStr) this.records.delete(id);
    }
    this._persistToKv();
  }

  async pushStores(session, stores) {
    this._assertAvailableAndAuth(session, 'write');
    this.stores = clone(stores);
    this._persistToKv();
  }

  async pullStores(session) {
    this._assertAvailableAndAuth(session, 'read');
    return clone(this.stores);
  }

  async pushSheetMap(session, sheetMap) {
    this._assertAvailableAndAuth(session, 'write');
    this.sheetMap = clone(sheetMap);
    this._persistToKv();
  }

  async pullSheetMap(session) {
    this._assertAvailableAndAuth(session, 'read');
    return clone(this.sheetMap);
  }

  async pushAnalysisSnapshot(session, snapshot) {
    this._assertAvailableAndAuth(session, 'write');
    this.snapshots.set(snapshot.id, clone(snapshot));
    this._persistToKv();
  }

  async pullConflictLogs(session) {
    this._assertAvailableAndAuth(session, 'read');
    return clone(this.conflictLogs.slice(0, 200));
  }

  async pushConflictLogs(session, logs = []) {
    this._assertAvailableAndAuth(session, 'write');
    const existingIds = new Set(this.conflictLogs.map((c) => c.id));
    for (const c of logs || []) {
      if (c && c.id && !existingIds.has(c.id)) {
        this.conflictLogs.unshift(clone(c));
        existingIds.add(c.id);
      }
    }
    this._persistToKv();
  }

  async pushSenderMappings(session, senderMappings = []) {
    this._assertAvailableAndAuth(session, 'write');
    this.senderMappings = clone(Array.isArray(senderMappings) ? senderMappings : []);
    this._persistToKv();
  }

  async pullSenderMappings(session) {
    this._assertAvailableAndAuth(session, 'read');
    return clone(Array.isArray(this.senderMappings) ? this.senderMappings : []);
  }
}

/**
 * 真实腾讯云 CloudBase 适配器（切换真实环境时只需提供本地 config/cloudbase.config.js，业务代码零改动）
 */
export class CloudBaseHttpAdapter {
  constructor(cloudConfig = {}) {
    this.mode = 'cloudbase';
    this.envId = String(cloudConfig.envId || '').trim();
    this.region = String(cloudConfig.region || 'ap-shanghai').trim();
    this.functionName = String(cloudConfig.syncFunctionName || 'sync-records').trim();
    this.endpoint = String(cloudConfig.endpoint || '').trim();
  }

  isConfigured() {
    return Boolean(this.envId && this.endpoint);
  }

  _assertReady(session, action = 'read') {
    if (!this.isConfigured()) {
      const err = new Error(
        '尚未配置腾讯云 CloudBase envId 与 HTTP 访问地址，请参照 config/cloudbase.config.example.js 创建本地配置文件'
      );
      err.code = 'NOT_CONFIGURED';
      throw err;
    }
    const auth = validateAuthSession(session, action);
    if (!auth.ok) {
      const err = new Error(auth.message);
      err.code = auth.code;
      throw err;
    }
  }

  _buildUrl() {
    const base = this.endpoint.replace(/\/+$/, '');
    const suffix = `/${this.functionName}`;
    return base.endsWith(suffix) ? base : `${base}${suffix}`;
  }

  async _invoke(action, payload, session) {
    const resp = await fetch(this._buildUrl(), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${session.token}`,
        'X-CloudBase-Env': this.envId,
      },
      body: JSON.stringify({ action, envId: this.envId, payload }),
    });
    const text = await resp.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }
    if (!resp.ok) {
      const err = new Error(json?.message || `CloudBase 云函数调用失败 (HTTP ${resp.status})`);
      err.code = json?.code || `HTTP_${resp.status}`;
      err.statusCode = resp.status;
      throw err;
    }
    return json || {};
  }

  async signInWithPassword({ username, password }) {
    if (!this.envId) {
      const err = new Error('尚未配置 CloudBase envId');
      err.code = 'NOT_CONFIGURED';
      throw err;
    }
    const authUrl = `https://${this.envId}.api.tcloudbasegateway.com/auth/v1/signin`;
    const resp = await fetch(authUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: String(username || '').trim(), password: String(password || '') }),
    });
    const json = await resp.json().catch(() => ({}));
    if (!resp.ok || !json?.access_token) {
      const err = new Error(json?.error_description || json?.message || `登录失败 (HTTP ${resp.status})`);
      err.code = json?.code || 'AUTH_FAILED';
      throw err;
    }
    const token = json.access_token;
    const expiresAt = json.expires_in
      ? new Date(Date.now() + Number(json.expires_in) * 1000).toISOString()
      : null;
    // 向云函数查询 user_memberships 获取权威角色与 orgId
    const who = await this._invoke('whoami', {}, { token });
    if (!who?.ok || !who?.user?.uid) {
      const err = new Error(who?.message || '无法获取组织成员权限');
      err.code = who?.code || 'FORBIDDEN_NOT_MEMBER';
      throw err;
    }
    return {
      uid: who.user.uid,
      orgId: who.user.orgId,
      role: who.user.role,
      displayName: who.user.displayName,
      token,
      expiresAt,
      anonymous: false,
    };
  }

  async whoami(session) {
    this._assertReady(session, 'read');
    return this._invoke('whoami', {}, session);
  }

  async pullRecords(session) {
    this._assertReady(session, 'read');
    const res = await this._invoke('pullRecords', {}, session);
    return res.records || [];
  }

  async pushRecords(session, localRecords = []) {
    this._assertReady(session, 'write');
    return this._invoke('pushRecords', { records: localRecords }, session);
  }

  async deleteDateRecords(session, dateStr) {
    this._assertReady(session, 'delete');
    await this._invoke('deleteDateRecords', { dateStr }, session);
  }

  async pushStores(session, stores) {
    this._assertReady(session, 'write');
    await this._invoke('pushStores', { stores }, session);
  }

  async pullStores(session) {
    this._assertReady(session, 'read');
    const res = await this._invoke('pullStores', {}, session);
    return res.stores || null;
  }

  async pushSheetMap(session, sheetMap) {
    this._assertReady(session, 'write');
    await this._invoke('pushSheetMap', { sheetMap }, session);
  }

  async pullSheetMap(session) {
    this._assertReady(session, 'read');
    const res = await this._invoke('pullSheetMap', {}, session);
    return res.sheetMap || null;
  }

  async pushAnalysisSnapshot(session, snapshot) {
    this._assertReady(session, 'write');
    await this._invoke('pushAnalysisSnapshot', { snapshot }, session);
  }

  async pullConflictLogs(session) {
    this._assertReady(session, 'read');
    const res = await this._invoke('pullConflictLogs', {}, session);
    return res.conflictLogs || [];
  }

  async pushConflictLogs(session, logs = []) {
    this._assertReady(session, 'write');
    await this._invoke('pushConflictLogs', { logs }, session);
  }

  async pushSenderMappings(session, senderMappings = []) {
    this._assertReady(session, 'write');
    await this._invoke('pushSenderMappings', { senderMappings }, session);
  }

  async pullSenderMappings(session) {
    this._assertReady(session, 'read');
    const res = await this._invoke('pullSenderMappings', {}, session);
    return Array.isArray(res.senderMappings) ? res.senderMappings : [];
  }
}

/**
 * 尝试动态加载本地 CloudBase 配置（未创建文件时静默回退到 Mock 模式，绝不报错阻塞启动）
 */
export async function loadLocalCloudBaseConfig() {
  // 公开演示版默认运行在浏览器本地 Mock 模式（避免静态站请求不存在的私有配置文件触发 404）
  return null;
}

/**
 * 离线优先双向同步管理器（SyncManager）
 * 保证：本地写入永远即时成功 -> 入队离线暂存 -> 在线时拉取远端、按「人工修正优先」裁决并记录冲突日志 -> 回写双端
 */
export class SyncManager {
  constructor({ localRepo, backend, kv = null, queueKey = 'sdr_sync_queue_v1' }) {
    this.localRepo = localRepo;
    this.backend = backend;
    this.kv = kv || createDefaultKv();
    this.queueKey = queueKey;

    this.session = null;
    this.status = 'idle'; // 'idle' | 'syncing' | 'offline' | 'auth_required' | 'error'
    this.lastSyncedAt = null;
    this.lastError = '';
  }

  setBackend(nextBackend) {
    this.backend = nextBackend;
  }

  setSession(session) {
    this.session = session;
  }

  getQueue() {
    try {
      const raw = this.kv.getItem(this.queueKey);
      return raw ? JSON.parse(raw) : [];
    } catch {
      return [];
    }
  }

  _saveQueue(queue) {
    try {
      this.kv.setItem(this.queueKey, JSON.stringify(queue));
    } catch {
      // ignore storage quota
    }
  }

  getPendingCount() {
    return this.getQueue().length;
  }

  getSummary() {
    return {
      mode: this.backend?.mode || 'mock',
      online: this.backend?.mode === 'mock' ? Boolean(this.backend.online) : true,
      authenticated: validateAuthSession(this.session, 'read').ok,
      role: this.session?.role || 'anonymous',
      uid: this.session?.uid || '',
      displayName: this.session?.displayName || this.session?.uid || '',
      status: this.status,
      pendingCount: this.getPendingCount(),
      lastSyncedAt: this.lastSyncedAt,
      lastError: this.lastError,
    };
  }

  enqueueRecordUpserts(records = []) {
    let queue = this.getQueue();
    for (const r of records || []) {
      const id = r.id || `${r.record_date}|${r.store_id}`;
      queue = enqueueSyncOp(queue, {
        entityType: 'daily_record',
        entityId: id,
        op: 'upsert',
        payload: clone({ ...r, id }),
      });
    }
    this._saveQueue(queue);
    return queue.length;
  }

  enqueueDeleteDate(dateStr) {
    const queue = enqueueSyncOp(this.getQueue(), {
      entityType: 'daily_date',
      entityId: dateStr,
      op: 'delete_date',
      payload: { dateStr },
    });
    this._saveQueue(queue);
    return queue.length;
  }

  enqueueMeta(entityType, entityId, payload) {
    const queue = enqueueSyncOp(this.getQueue(), {
      entityType,
      entityId,
      op: 'upsert',
      payload: clone(payload),
    });
    this._saveQueue(queue);
    return queue.length;
  }

  /**
   * 执行一次完整双向同步：
   *   1) 检查登录态（拒绝匿名）
   *   2) 检查网络/后端在线状态（离线保留队列不丢）
   *   3) 推送队列变更（服务端按「人工修正优先」裁决并返回冲突日志）
   *   4) 拉取远端最新记录并与本地未同步状态合并回写本地 Repo
   *   5) 写入双端冲突审计日志并清空已成功同步的队列项
   */
  async syncNow(opts = {}) {
    const nowIso = opts.nowIso || new Date().toISOString();
    const authCheck = validateAuthSession(this.session, 'read');
    if (!authCheck.ok) {
      this.status = 'auth_required';
      this.lastError = authCheck.message;
      return { ok: false, code: authCheck.code, message: authCheck.message, conflicts: [] };
    }

    this.status = 'syncing';
    this.lastError = '';

    try {
      const queue = this.getQueue();
      const recordOps = queue.filter((q) => q.entityType === 'daily_record' && q.op === 'upsert');
      const deleteOps = queue.filter((q) => q.entityType === 'daily_date' && q.op === 'delete_date');
      const storeOps = queue.filter((q) => q.entityType === 'stores');
      const mapOps = queue.filter((q) => q.entityType === 'sheet_map');
      const mappingOps = queue.filter((q) => q.entityType === 'sender_mappings');
      const auditOps = queue.filter((q) => q.entityType === 'audit_log');
      const snapOps = queue.filter((q) => q.entityType === 'analysis_snapshot');

      const allConflicts = [];
      let pushedCount = 0;

      // 先执行删除日期操作（需 admin）
      for (const delOp of deleteOps) {
        await this.backend.deleteDateRecords(this.session, delOp.payload.dateStr);
        pushedCount += 1;
      }

      // 先同步门店主数据（满足 PostgreSQL daily_records.store_id -> stores.id 外键约束）
      if (storeOps.length > 0 && validateAuthSession(this.session, 'write').ok) {
        await this.backend.pushStores(this.session, storeOps[storeOps.length - 1].payload);
        pushedCount += 1;
      }

      // 推送待同步台账记录（逐指标人工修正优先）
      if (recordOps.length > 0 && validateAuthSession(this.session, 'write').ok) {
        const pushRes = await this.backend.pushRecords(
          this.session,
          recordOps.map((q) => q.payload),
          { nowIso }
        );
        pushedCount += pushRes.accepted || 0;
        if (pushRes.merged?.length) {
          await this.localRepo.upsertRecords(pushRes.merged);
        }
        allConflicts.push(...(pushRes.conflicts || []));
      }
      if (mapOps.length > 0 && validateAuthSession(this.session, 'write').ok) {
        await this.backend.pushSheetMap(this.session, mapOps[mapOps.length - 1].payload);
        pushedCount += 1;
      }
      for (const snap of snapOps) {
        if (validateAuthSession(this.session, 'write').ok) {
          await this.backend.pushAnalysisSnapshot(this.session, snap.payload);
          pushedCount += 1;
        }
      }

      // 拉取远端全部最新记录并合并到本地（防止手机端新改数未同步到 PC）
      const remoteRecords = await this.backend.pullRecords(this.session);
      const localAll = await this.localRepo.loadAll();
      const localById = new Map((localAll.records || []).map((r) => [r.id, r]));
      const toUpsertLocal = [];

      for (const rem of remoteRecords || []) {
        const loc = localById.get(rem.id) || null;
        if (!loc) {
          toUpsertLocal.push(rem);
        } else {
          const res = resolveRecordConflict(loc, rem, {
            nowIso,
            localActor: this.session.uid,
            remoteActor: rem.updated_by || 'cloud',
          });
          if (res.changedFromLocal) {
            toUpsertLocal.push(res.merged);
          }
          allConflicts.push(...res.conflicts);
        }
      }

      if (toUpsertLocal.length > 0) {
        await this.localRepo.upsertRecords(toUpsertLocal);
      }

      if (typeof this.backend.pullSenderMappings === 'function') {
        try {
          const remoteMappings = await this.backend.pullSenderMappings(this.session);
          const localCfg = typeof this.localRepo.getConfig === 'function' ? await this.localRepo.getConfig() : {};
          const localMappings =
            mappingOps.length > 0
              ? mappingOps[mappingOps.length - 1].payload
              : localCfg?.sender_mappings || [];
          const mergedMappings = mergeSenderMappings(localMappings, remoteMappings || []);
          const localJson = JSON.stringify(localCfg?.sender_mappings || []);
          const remoteJson = JSON.stringify(remoteMappings || []);
          const mergedJson = JSON.stringify(mergedMappings);
          if (mergedJson !== localJson && typeof this.localRepo.saveConfig === 'function') {
            await this.localRepo.saveConfig({ sender_mappings: mergedMappings });
          }
          if (
            (mappingOps.length > 0 || mergedJson !== remoteJson) &&
            validateAuthSession(this.session, 'write').ok &&
            typeof this.backend.pushSenderMappings === 'function'
          ) {
            await this.backend.pushSenderMappings(this.session, mergedMappings);
            pushedCount += 1;
          }
        } catch {
          // non-fatal: keep local sender_mappings intact
        }
      }

      if (auditOps.length > 0 && validateAuthSession(this.session, 'write').ok && typeof this.backend.pushConflictLogs === 'function') {
        await this.backend.pushConflictLogs(
          this.session,
          auditOps.map((q) => q.payload)
        );
        pushedCount += auditOps.length;
      }

      if (allConflicts.length > 0 && typeof this.localRepo.addConflictLogs === 'function') {
        await this.localRepo.addConflictLogs(allConflicts);
      }
      if (typeof this.backend.pullConflictLogs === 'function' && typeof this.localRepo.addConflictLogs === 'function') {
        try {
          const remoteLogs = await this.backend.pullConflictLogs(this.session);
          if (remoteLogs?.length) await this.localRepo.addConflictLogs(remoteLogs);
        } catch {
          // non-fatal: keep local conflict logs
        }
      }

      // 若是只读成员，仅清空拉取视图不丢弃写队列；否则清空已同步成功的队列
      if (validateAuthSession(this.session, 'write').ok) {
        this._saveQueue([]);
      }

      this.status = 'idle';
      this.lastSyncedAt = nowIso;
      return {
        ok: true,
        code: 'OK',
        pushedCount,
        pulledCount: toUpsertLocal.length,
        conflicts: allConflicts,
        message:
          allConflicts.length > 0
            ? `同步完成：上传 ${pushedCount} 项、拉取合并 ${toUpsertLocal.length} 项，按「人工修正优先」自动裁决 ${allConflicts.length} 处冲突（已写入冲突日志）`
            : `同步完成：上传 ${pushedCount} 项、拉取更新 ${toUpsertLocal.length} 项`,
      };
    } catch (err) {
      if (err.code === 'OFFLINE') {
        this.status = 'offline';
      } else if (err.code === 'ANONYMOUS_DENIED' || err.code === 'TOKEN_EXPIRED' || err.code === 'TOKEN_MISSING') {
        this.status = 'auth_required';
      } else {
        this.status = 'error';
      }
      this.lastError = err.message || '同步失败';
      return {
        ok: false,
        code: err.code || 'SYNC_ERROR',
        message: this.lastError,
        conflicts: [],
      };
    }
  }
}
