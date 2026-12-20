/**
 * 云端多端同步与「人工修正优先」冲突裁决纯函数模块（src/core/sync.js）
 * 严格遵循零 DOM / 零网络 / 零宿主全局依赖纪律。
 */

import { METRIC_KEYS } from './constants.js';

/**
 * 校验同步会话鉴权状态（拒绝匿名访问，与 CloudBase PG RLS 策略对齐）
 * @param {{ uid?: string, token?: string, role?: string, anonymous?: boolean, expiresAt?: string }|null} session
 * @param {'read'|'write'|'delete'} [action='read']
 */
export function validateAuthSession(session, action = 'read', nowMs = Date.now()) {
  if (!session || session.anonymous === true || !session.uid) {
    return {
      ok: false,
      code: 'ANONYMOUS_DENIED',
      message: '未登录或匿名状态禁止访问云端台账（RLS 安全规则已拦截）',
    };
  }
  if (!session.token) {
    return {
      ok: false,
      code: 'TOKEN_MISSING',
      message: '缺少有效登录凭证，请重新登录腾讯云 CloudBase 会话',
    };
  }
  if (session.expiresAt) {
    const expMs = Date.parse(session.expiresAt);
    if (Number.isFinite(expMs) && expMs <= nowMs) {
      return {
        ok: false,
        code: 'TOKEN_EXPIRED',
        message: '登录会话已过期，请刷新登录凭证后重试同步',
      };
    }
  }
  const role = session.role || 'viewer';
  if (action === 'write' && role === 'viewer') {
    return {
      ok: false,
      code: 'FORBIDDEN_READ_ONLY',
      message: '当前账号为只读成员（viewer），仅督导/管理员可写入云端台账',
    };
  }
  if (action === 'delete' && role !== 'admin') {
    return {
      ok: false,
      code: 'FORBIDDEN_ADMIN_ONLY',
      message: '清空当日台账仅限管理员（admin）执行',
    };
  }
  return { ok: true, code: 'OK', message: '' };
}

/**
 * 服务端/同步前记录结构与非负整数校验
 */
export function validateDailyRecordPayload(record) {
  if (!record || typeof record !== 'object') {
    return { ok: false, message: '记录对象为空' };
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(record.record_date || ''))) {
    return { ok: false, message: `无效的 record_date: ${record.record_date}` };
  }
  if (!record.store_id || typeof record.store_id !== 'string') {
    return { ok: false, message: '缺少稳定 store_id' };
  }
  for (const k of METRIC_KEYS) {
    const v = Number(record.values?.[k]);
    if (!Number.isInteger(v) || v < 0) {
      return { ok: false, message: `指标 ${k} 必须为非负整数，收到: ${record.values?.[k]}` };
    }
  }
  return { ok: true, message: '' };
}

/**
 * 构造统一冲突审计日志（字段与 cloudbase/schema.sql 的 conflict_logs 表一致）
 */
export function buildConflictLogEntry({
  entityType = 'daily_record',
  entityId,
  recordDate = '',
  storeId = '',
  metric = '',
  localValue,
  remoteValue,
  resolvedValue,
  strategy,
  reason,
  localActor = 'local',
  remoteActor = 'remote',
  resolvedAt = new Date().toISOString(),
}) {
  const safeId = `cf|${entityId}|${metric || 'all'}|${resolvedAt}|${Math.random().toString(36).slice(2, 7)}`;
  return {
    id: safeId,
    entity_type: entityType,
    entity_id: entityId,
    record_date: recordDate,
    store_id: storeId,
    metric,
    local_value: localValue,
    remote_value: remoteValue,
    resolved_value: resolvedValue,
    resolution_strategy: strategy,
    reason,
    local_actor: localActor,
    remote_actor: remoteActor,
    resolved_at: resolvedAt,
  };
}

/**
 * 逐指标裁决双端 DailyRecord 冲突 —— 核心原则：「人工修正优先（manual_wins）」
 *
 * 裁决矩阵：
 *   1. 仅本地有 manual[k] -> 保留本地人工值（manual_wins_local）
 *   2. 仅远端有 manual[k] -> 保留远端人工值（manual_wins_remote）
 *   3. 双方都有 manual[k] 且值不同 -> 取 manual[k].at 较新者（同刻取远端），必记录冲突日志
 *   4. 双方都无 manual[k] -> reported=true 优先于自动补0；均为 reported 且值不同 -> 取 Math.max（不累加），记录冲突日志
 *
 * @returns {{ merged: object, conflicts: Array, changedFromRemote: boolean, changedFromLocal: boolean }}
 */
export function resolveRecordConflict(localRec, remoteRec, opts = {}) {
  const nowIso = opts.nowIso || new Date().toISOString();
  const localActor = opts.localActor || localRec?.updated_by || 'local';
  const remoteActor = opts.remoteActor || remoteRec?.updated_by || 'remote';

  if (!remoteRec) {
    return {
      merged: { ...localRec },
      conflicts: [],
      changedFromRemote: true,
      changedFromLocal: false,
    };
  }
  if (!localRec) {
    return {
      merged: { ...remoteRec },
      conflicts: [],
      changedFromRemote: false,
      changedFromLocal: true,
    };
  }

  const values = {};
  const src = {};
  const manual = {};
  const trace = { ...(remoteRec.trace || {}), ...(localRec.trace || {}) };
  const conflicts = [];
  let changedFromRemote = false;
  let changedFromLocal = false;

  for (const k of METRIC_KEYS) {
    const lVal = Math.max(0, Math.floor(Number(localRec.values?.[k]) || 0));
    const rVal = Math.max(0, Math.floor(Number(remoteRec.values?.[k]) || 0));
    const lMan = localRec.manual?.[k] || null;
    const rMan = remoteRec.manual?.[k] || null;

    let winVal;
    let winSrc;
    let winMan = null;

    if (lMan && !rMan) {
      winVal = Math.max(0, Math.floor(Number(lMan.value ?? lVal) || 0));
      winSrc = 'manual';
      winMan = lMan;
      if (winVal !== rVal) {
        conflicts.push(
          buildConflictLogEntry({
            entityId: localRec.id || remoteRec.id,
            recordDate: localRec.record_date || remoteRec.record_date,
            storeId: localRec.store_id || remoteRec.store_id,
            metric: k,
            localValue: winVal,
            remoteValue: rVal,
            resolvedValue: winVal,
            strategy: 'manual_wins_local',
            reason: `人工修正优先：保留本地人工值 ${winVal}，拦截远端非人工值 ${rVal}`,
            localActor,
            remoteActor,
            resolvedAt: nowIso,
          })
        );
      }
    } else if (!lMan && rMan) {
      winVal = Math.max(0, Math.floor(Number(rMan.value ?? rVal) || 0));
      winSrc = 'manual';
      winMan = rMan;
      if (winVal !== lVal) {
        conflicts.push(
          buildConflictLogEntry({
            entityId: localRec.id || remoteRec.id,
            recordDate: localRec.record_date || remoteRec.record_date,
            storeId: localRec.store_id || remoteRec.store_id,
            metric: k,
            localValue: lVal,
            remoteValue: winVal,
            resolvedValue: winVal,
            strategy: 'manual_wins_remote',
            reason: `人工修正优先：采纳远端人工值 ${winVal}，覆盖本地非人工值 ${lVal}`,
            localActor,
            remoteActor,
            resolvedAt: nowIso,
          })
        );
      }
    } else if (lMan && rMan) {
      const lmVal = Math.max(0, Math.floor(Number(lMan.value ?? lVal) || 0));
      const rmVal = Math.max(0, Math.floor(Number(rMan.value ?? rVal) || 0));
      const lAt = Date.parse(lMan.at || '') || 0;
      const rAt = Date.parse(rMan.at || '') || 0;

      if (lmVal === rmVal) {
        winVal = lmVal;
        winSrc = 'manual';
        winMan = lAt >= rAt ? lMan : rMan;
      } else if (lAt > rAt) {
        winVal = lmVal;
        winSrc = 'manual';
        winMan = lMan;
        conflicts.push(
          buildConflictLogEntry({
            entityId: localRec.id || remoteRec.id,
            recordDate: localRec.record_date || remoteRec.record_date,
            storeId: localRec.store_id || remoteRec.store_id,
            metric: k,
            localValue: lmVal,
            remoteValue: rmVal,
            resolvedValue: lmVal,
            strategy: 'manual_latest_local',
            reason: `双端均为人工修正：本地时间较新（${lMan.at} > ${rMan.at}），保留本地值 ${lmVal}`,
            localActor,
            remoteActor,
            resolvedAt: nowIso,
          })
        );
      } else {
        winVal = rmVal;
        winSrc = 'manual';
        winMan = rMan;
        conflicts.push(
          buildConflictLogEntry({
            entityId: localRec.id || remoteRec.id,
            recordDate: localRec.record_date || remoteRec.record_date,
            storeId: localRec.store_id || remoteRec.store_id,
            metric: k,
            localValue: lmVal,
            remoteValue: rmVal,
            resolvedValue: rmVal,
            strategy: 'manual_latest_remote',
            reason: `双端均为人工修正：以远端服务端较新/同刻版本为准（${rMan.at}），保留远端值 ${rmVal}`,
            localActor,
            remoteActor,
            resolvedAt: nowIso,
          })
        );
      }
    } else {
      // 双端均为非人工值（规则/AI/补0）
      const lRep = Boolean(localRec.reported);
      const rRep = Boolean(remoteRec.reported);
      if (lRep && !rRep) {
        winVal = lVal;
        winSrc = localRec.src?.[k] || 'rule';
      } else if (!lRep && rRep) {
        winVal = rVal;
        winSrc = remoteRec.src?.[k] || 'rule';
      } else {
        // 均为上报或均为补0：严格按冻结规则取最大值（绝不累加）
        winVal = Math.max(lVal, rVal);
        if (lVal >= rVal) {
          winSrc =
            localRec.src?.[k] && localRec.src[k] !== 'zero'
              ? localRec.src[k]
              : remoteRec.src?.[k] || 'zero';
        } else {
          winSrc =
            remoteRec.src?.[k] && remoteRec.src[k] !== 'zero'
              ? remoteRec.src[k]
              : localRec.src?.[k] || 'zero';
        }
        if (lVal !== rVal) {
          conflicts.push(
            buildConflictLogEntry({
              entityId: localRec.id || remoteRec.id,
              recordDate: localRec.record_date || remoteRec.record_date,
              storeId: localRec.store_id || remoteRec.store_id,
              metric: k,
              localValue: lVal,
              remoteValue: rVal,
              resolvedValue: winVal,
              strategy: 'max_wins',
              reason: `双端均为非人工自动解析：按业务规则取最大值 ${winVal}（本地 ${lVal} vs 远端 ${rVal}，不累加）`,
              localActor,
              remoteActor,
              resolvedAt: nowIso,
            })
          );
        }
      }
    }

    values[k] = winVal;
    src[k] = winSrc;
    if (winMan) manual[k] = winMan;
    if (winVal !== rVal || Boolean(winMan) !== Boolean(rMan)) changedFromRemote = true;
    if (winVal !== lVal || Boolean(winMan) !== Boolean(lMan)) changedFromLocal = true;
  }

  // 合并原文追溯（去重拼接）
  const rawParts = [];
  for (const raw of [remoteRec.raw_text, localRec.raw_text]) {
    if (!raw) continue;
    for (const seg of String(raw).split(/\s*｜\s*/)) {
      const clean = seg.trim();
      if (clean && !rawParts.includes(clean)) rawParts.push(clean);
    }
  }

  const nextVersion =
    Math.max(Number(localRec.version) || 1, Number(remoteRec.version) || 1) +
    (changedFromRemote || changedFromLocal ? 1 : 0);

  const mergedReported = Boolean(localRec.reported || remoteRec.reported);
  if (mergedReported !== Boolean(remoteRec.reported)) changedFromRemote = true;
  if (mergedReported !== Boolean(localRec.reported)) changedFromLocal = true;

  const merged = {
    ...(remoteRec.updated_at >= localRec.updated_at ? remoteRec : localRec),
    id: localRec.id || remoteRec.id,
    record_date: localRec.record_date || remoteRec.record_date,
    store_id: localRec.store_id || remoteRec.store_id,
    store_name_snapshot: localRec.store_name_snapshot || remoteRec.store_name_snapshot,
    short_name_snapshot: localRec.short_name_snapshot || remoteRec.short_name_snapshot,
    reported: mergedReported,
    values,
    src,
    manual,
    trace,
    raw_text: rawParts.join(' ｜ '),
    reporter_nickname: localRec.reporter_nickname || remoteRec.reporter_nickname || '',
    note: localRec.note || remoteRec.note || '',
    version: nextVersion,
    updated_at: nowIso,
    updated_by: changedFromRemote ? localActor : remoteActor,
  };

  return { merged, conflicts, changedFromRemote, changedFromLocal };
}

/**
 * 离线同步队列入队与同实体去重合并（保留人工修正标记，防止重复积压）
 * @param {Array} queue
 * @param {{ entityType: string, entityId: string, op: 'upsert'|'delete_date', payload?: any, queuedAt?: string }} newOp
 */
export function enqueueSyncOp(queue = [], newOp) {
  const key = `${newOp.entityType}::${newOp.entityId}`;
  const filtered = (queue || []).filter((item) => `${item.entityType}::${item.entityId}` !== key);
  filtered.push({
    ...newOp,
    queuedAt: newOp.queuedAt || new Date().toISOString(),
  });
  return filtered;
}
