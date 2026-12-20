/**
 * 腾讯云 CloudBase 云函数：sync-records
 * 职责：
 *   1. 强鉴权拦截（严格拒绝匿名/无 Bearer Token 调用，绝不信任客户端自报 uid 头）
 *   2. 透传调用方 JWT 访问 CloudBase PostgreSQL PostgREST 网关（由 PG 17.11 自身验签并强制执行 RLS，零密钥、零 service_role 绕过）
 *   3. 指标非负整数校验、「人工修正优先」逐指标冲突裁决、conflict_logs 追加留痕
 */

'use strict';

const METRIC_KEYS = ['trial_flight', 'revisit', 'mystery_drill', 'video_1min'];

function jsonResp(statusCode, bodyObj) {
  // CloudBase HTTP 网关（tcbgw）已统一注入 CORS 响应头（安全域名白名单），
  // 云函数不再重复设置 Access-Control-Allow-Origin，避免浏览器因双值逗号拼接拒绝响应。
  return {
    statusCode,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
    },
    body: JSON.stringify(bodyObj),
  };
}

function validateRecord(rec) {
  if (!rec || typeof rec !== 'object') return '记录为空';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(rec.record_date || ''))) {
    return `无效日期: ${rec.record_date}`;
  }
  if (!rec.store_id) return '缺少 store_id';
  for (const k of METRIC_KEYS) {
    const v = Number(rec.values?.[k]);
    if (!Number.isInteger(v) || v < 0) return `指标 ${k} 非法: ${rec.values?.[k]}`;
  }
  return null;
}

function mergeManualPriority(localRec, remoteRec, actor, nowIso) {
  if (!remoteRec) {
    return {
      merged: { ...localRec, updated_by: actor, updated_at: nowIso },
      conflicts: [],
    };
  }

  const values = {};
  const src = {};
  const manual = {};
  const trace = { ...(remoteRec.trace || {}), ...(localRec.trace || {}) };
  const conflicts = [];
  const entityId = localRec.id || remoteRec.id || `${localRec.record_date}|${localRec.store_id}`;
  const recordDate = localRec.record_date || remoteRec.record_date || '';
  const storeId = localRec.store_id || remoteRec.store_id || '';
  const remoteActor = remoteRec.updated_by || 'cloud';

  const pushConflict = (metric, localValue, remoteValue, resolvedValue, strategy, reason) => {
    conflicts.push({
      id: `cf|${entityId}|${metric}|${nowIso}|${Math.random().toString(36).slice(2, 7)}`,
      entity_type: 'daily_record',
      entity_id: entityId,
      record_date: recordDate,
      store_id: storeId,
      metric,
      local_value: localValue,
      remote_value: remoteValue,
      resolved_value: resolvedValue,
      resolution_strategy: strategy,
      reason,
      local_actor: actor,
      remote_actor: remoteActor,
      resolved_at: nowIso,
    });
  };

  for (const k of METRIC_KEYS) {
    const lVal = Math.max(0, Math.floor(Number(localRec.values?.[k]) || 0));
    const rVal = Math.max(0, Math.floor(Number(remoteRec.values?.[k]) || 0));
    const lMan = localRec.manual?.[k] || null;
    const rMan = remoteRec.manual?.[k] || null;

    if (lMan && !rMan) {
      values[k] = Math.max(0, Math.floor(Number(lMan.value ?? lVal) || 0));
      src[k] = 'manual';
      manual[k] = lMan;
      if (values[k] !== rVal) {
        pushConflict(
          k,
          values[k],
          rVal,
          values[k],
          'manual_wins_local',
          `人工修正优先：保留新上传人工值 ${values[k]}，覆盖云端非人工值 ${rVal}`
        );
      }
    } else if (!lMan && rMan) {
      values[k] = Math.max(0, Math.floor(Number(rMan.value ?? rVal) || 0));
      src[k] = 'manual';
      manual[k] = rMan;
      if (values[k] !== lVal) {
        pushConflict(
          k,
          lVal,
          values[k],
          values[k],
          'manual_wins_remote',
          `人工修正优先：保留云端已有人工值 ${values[k]}，拦截新上传非人工值 ${lVal}`
        );
      }
    } else if (lMan && rMan) {
      const lmVal = Math.max(0, Math.floor(Number(lMan.value ?? lVal) || 0));
      const rmVal = Math.max(0, Math.floor(Number(rMan.value ?? rVal) || 0));
      const lAt = Date.parse(lMan.at || '') || 0;
      const rAt = Date.parse(rMan.at || '') || 0;
      const pickLocal = lAt > rAt;
      values[k] = pickLocal ? lmVal : rmVal;
      src[k] = 'manual';
      manual[k] = pickLocal ? lMan : rMan;
      if (lmVal !== rmVal) {
        pushConflict(
          k,
          lmVal,
          rmVal,
          values[k],
          pickLocal ? 'manual_latest_local' : 'manual_latest_remote',
          `双端均为人工修正，按较新时间戳裁决（${pickLocal ? lMan.at : rMan.at}）`
        );
      }
    } else {
      const lRep = Boolean(localRec.reported);
      const rRep = Boolean(remoteRec.reported);
      if (lRep && !rRep) {
        values[k] = lVal;
        src[k] = localRec.src?.[k] || 'rule';
      } else if (!lRep && rRep) {
        values[k] = rVal;
        src[k] = remoteRec.src?.[k] || 'rule';
      } else {
        const maxVal = Math.max(lVal, rVal);
        values[k] = maxVal;
        src[k] = lVal >= rVal ? localRec.src?.[k] || 'rule' : remoteRec.src?.[k] || 'rule';
        if (lVal !== rVal) {
          pushConflict(
            k,
            lVal,
            rVal,
            maxVal,
            'max_wins',
            `双端非人工自动解析，取最大值 ${maxVal}（不累加）`
          );
        }
      }
    }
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

  return {
    merged: {
      ...remoteRec,
      ...localRec,
      id: entityId,
      record_date: recordDate,
      store_id: storeId,
      values,
      src,
      manual,
      trace,
      raw_text: rawParts.join(' ｜ '),
      reported: Boolean(localRec.reported || remoteRec.reported),
      version: Math.max(Number(localRec.version) || 1, Number(remoteRec.version) || 1) + 1,
      updated_by: actor,
      updated_at: nowIso,
    },
    conflicts,
  };
}

function rowToRecord(row) {
  return {
    id: row.id,
    org_id: row.org_id,
    record_date: row.record_date,
    store_id: row.store_id,
    store_name_snapshot: row.store_name_snapshot || row.store_id,
    short_name_snapshot: row.short_name_snapshot || row.store_id,
    reported: Boolean(row.reported),
    values: {
      trial_flight: Number(row.trial_flight) || 0,
      revisit: Number(row.revisit) || 0,
      mystery_drill: Number(row.mystery_drill) || 0,
      video_1min: Number(row.video_1min) || 0,
    },
    src: row.src || {},
    manual: row.manual || {},
    trace: row.trace || {},
    reporter_nickname: row.reporter_nickname || '',
    raw_text: row.raw_text || '',
    note: row.note || '',
    version: Number(row.version) || 1,
    updated_at: row.updated_at || new Date().toISOString(),
    updated_by: row.updated_by || '',
  };
}

function recordToRow(rec, orgId, actor, nowIso) {
  const id = rec.id || `${rec.record_date}|${rec.store_id}`;
  return {
    id,
    org_id: orgId,
    record_date: rec.record_date,
    store_id: rec.store_id,
    store_name_snapshot: rec.store_name_snapshot || rec.store_id,
    short_name_snapshot: rec.short_name_snapshot || rec.store_id,
    reported: Boolean(rec.reported),
    trial_flight: Math.max(0, Math.floor(Number(rec.values?.trial_flight) || 0)),
    revisit: Math.max(0, Math.floor(Number(rec.values?.revisit) || 0)),
    mystery_drill: Math.max(0, Math.floor(Number(rec.values?.mystery_drill) || 0)),
    video_1min: Math.max(0, Math.floor(Number(rec.values?.video_1min) || 0)),
    src: rec.src || {},
    manual: rec.manual || {},
    trace: rec.trace || {},
    reporter_nickname: rec.reporter_nickname || '',
    raw_text: rec.raw_text || '',
    note: rec.note || '',
    version: Number(rec.version) || 1,
    updated_at: nowIso,
    updated_by: actor,
  };
}

function parseBearerToken(headers = {}) {
  const authHeader = headers.authorization || headers.Authorization || '';
  const m = String(authHeader).match(/^Bearer\s+(.+)$/i);
  return m ? m[1].trim() : '';
}

function createPgRestClient(envId, bearerToken) {
  const base = `https://${envId}.api.tcloudbasegateway.com/v1/rdb/rest`;
  return async function pgFetch(path, opts = {}) {
    const resp = await fetch(`${base}${path}`, {
      method: opts.method || 'GET',
      headers: {
        Authorization: `Bearer ${bearerToken}`,
        'Content-Type': 'application/json',
        ...(opts.prefer ? { Prefer: opts.prefer } : {}),
      },
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    });
    const text = await resp.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = { raw: text };
    }
    if (!resp.ok) {
      const err = new Error(json?.message || json?.error_description || `PostgREST HTTP ${resp.status}`);
      err.statusCode = resp.status;
      err.pgCode = json?.code || '';
      throw err;
    }
    return json;
  };
}

function encodeInList(ids) {
  return ids.map((id) => `"${String(id).replace(/"/g, '\\"')}"`).join(',');
}

exports.main = async (event = {}, context = {}) => {
  const headers = event.headers || {};
  const method = String(event.httpMethod || event.requestContext?.http?.method || 'POST').toUpperCase();

  // CORS 预检
  if (method === 'OPTIONS') {
    return jsonResp(204, {}, headers);
  }

  // 1. 强鉴权拦截：匿名或缺少 Bearer Token 一律返回 401（绝不信任客户端自报 x-cloudbase-uid）
  if (Boolean(context.auth?.isAnonymous)) {
    return jsonResp(
      401,
      {
        ok: false,
        code: 'ANONYMOUS_DENIED',
        message: '匿名请求已被拒绝，请先登录后访问云端台账',
      },
      headers
    );
  }

  const bearerToken = parseBearerToken(headers);
  if (!bearerToken) {
    return jsonResp(
      401,
      {
        ok: false,
        code: 'ANONYMOUS_DENIED',
        message: '缺少有效登录凭证（Bearer Token），匿名请求已被拒绝',
      },
      headers
    );
  }

  let body = {};
  try {
    body = typeof event.body === 'string' ? JSON.parse(event.body || '{}') : event || {};
  } catch {
    return jsonResp(400, { ok: false, code: 'INVALID_JSON', message: '请求体 JSON 格式非法' }, headers);
  }

  const envId = String(process.env.ENV_ID || process.env.TCB_ENV_ID || body.envId || '').trim();
  if (!envId) {
    return jsonResp(
      503,
      { ok: false, code: 'ENV_NOT_CONFIGURED', message: '云函数缺少 ENV_ID 配置' },
      headers
    );
  }

  const { action, payload = {} } = body;
  const nowIso = new Date().toISOString();

  try {
    // 2. 向 CloudBase Auth v3 核验登录态（拒绝匿名/伪造/过期 Token）
    const authResp = await fetch(`https://${envId}.api.tcloudbasegateway.com/auth/v1/user/me`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${bearerToken}` },
    });
    const authJson = await authResp.json().catch(() => ({}));
    const rawUid = authJson?.sub || authJson?.id || authJson?.uid || authJson?.user?.id || '';
    if (!authResp.ok || !rawUid) {
      return jsonResp(
        401,
        {
          ok: false,
          code: 'TOKEN_INVALID',
          message: authJson?.error_description || authJson?.message || '登录凭证无效或已过期，请重新登录',
        },
        headers
      );
    }
    const isAnonUser =
      authJson.is_anonymous === true ||
      authJson.user_type === 'anonymous' ||
      authJson.app_metadata?.provider === 'anonymous';
    if (isAnonUser) {
      return jsonResp(
        401,
        {
          ok: false,
          code: 'ANONYMOUS_DENIED',
          message: '匿名身份禁止读写云端台账（RLS 安全规则已拦截）',
        },
        headers
      );
    }

    const uid = String(rawUid);
    const pgFetch = createPgRestClient(envId, bearerToken);

    // 3. 查询当前登录用户的组织成员与角色（走 PG RLS，只允许看自己的行）
    const memberships = await pgFetch(
      `/user_memberships?user_id=eq.${encodeURIComponent(uid)}&active=eq.true&select=user_id,org_id,role,display_name,active`
    );
    const membership = Array.isArray(memberships) ? memberships[0] : null;
    if (!membership) {
      return jsonResp(
        403,
        {
          ok: false,
          code: 'FORBIDDEN_NOT_MEMBER',
          message: `账号 (${uid}) 尚未加入任何有效组织（user_memberships），请联系管理员授权`,
        },
        headers
      );
    }

    const orgId = membership.org_id || process.env.DEFAULT_ORG_ID || 'default-org';
    const role = membership.role || 'viewer';

    if (action === 'whoami') {
      return jsonResp(
        200,
        {
          ok: true,
          user: {
            uid,
            orgId,
            role,
            displayName: membership.display_name || authJson.username || uid,
          },
          serverTime: nowIso,
        },
        headers
      );
    }

    if (action === 'pullRecords') {
      const rows = await pgFetch(
        `/daily_records?org_id=eq.${encodeURIComponent(orgId)}&order=record_date.desc,store_id.asc&limit=5000`
      );
      return jsonResp(
        200,
        { ok: true, records: (rows || []).map(rowToRecord), serverTime: nowIso },
        headers
      );
    }

    if (action === 'pushRecords') {
      if (role === 'viewer') {
        return jsonResp(
          403,
          { ok: false, code: 'FORBIDDEN_READ_ONLY', message: '只读成员（viewer）禁止写入台账' },
          headers
        );
      }
      const records = Array.isArray(payload.records) ? payload.records : [];
      for (const rec of records) {
        const err = validateRecord(rec);
        if (err) {
          return jsonResp(400, { ok: false, code: 'VALIDATION_ERROR', message: err }, headers);
        }
      }
      if (records.length === 0) {
        return jsonResp(
          200,
          { ok: true, accepted: 0, merged: [], conflicts: [], serverTime: nowIso },
          headers
        );
      }

      // 分批拉取已有远端记录（避免 URL 过长）
      const ids = records.map((r) => r.id || `${r.record_date}|${r.store_id}`);
      const remoteById = new Map();
      for (let i = 0; i < ids.length; i += 40) {
        const chunk = ids.slice(i, i + 40);
        const existing = await pgFetch(
          `/daily_records?org_id=eq.${encodeURIComponent(orgId)}&id=in.(${encodeURIComponent(encodeInList(chunk))})`
        );
        for (const row of existing || []) {
          remoteById.set(row.id, rowToRecord(row));
        }
      }

      const mergedRecords = [];
      const rowsToUpsert = [];
      const allConflicts = [];

      for (const rec of records) {
        const id = rec.id || `${rec.record_date}|${rec.store_id}`;
        const remoteRec = remoteById.get(id) || null;
        const { merged, conflicts } = mergeManualPriority({ ...rec, id }, remoteRec, uid, nowIso);
        mergedRecords.push(merged);
        rowsToUpsert.push(recordToRow(merged, orgId, uid, nowIso));
        allConflicts.push(...conflicts);
      }

      const savedRows = await pgFetch('/daily_records?on_conflict=id', {
        method: 'POST',
        prefer: 'resolution=merge-duplicates,return=representation',
        body: rowsToUpsert,
      });

      if (allConflicts.length > 0) {
        await pgFetch('/conflict_logs', {
          method: 'POST',
          prefer: 'return=minimal',
          body: allConflicts.map((c) => ({ ...c, org_id: orgId })),
        });
      }

      return jsonResp(
        200,
        {
          ok: true,
          accepted: savedRows?.length ?? mergedRecords.length,
          merged: (savedRows || []).map(rowToRecord),
          conflicts: allConflicts,
          serverTime: nowIso,
        },
        headers
      );
    }

    if (action === 'deleteDateRecords') {
      if (role !== 'admin') {
        return jsonResp(
          403,
          { ok: false, code: 'FORBIDDEN_ADMIN_ONLY', message: '清空当日台账仅限管理员（admin）执行' },
          headers
        );
      }
      const dateStr = String(payload.dateStr || '');
      if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
        return jsonResp(400, { ok: false, code: 'VALIDATION_ERROR', message: `无效日期: ${dateStr}` }, headers);
      }
      await pgFetch(
        `/daily_records?org_id=eq.${encodeURIComponent(orgId)}&record_date=eq.${encodeURIComponent(dateStr)}`,
        { method: 'DELETE' }
      );
      return jsonResp(200, { ok: true, deletedDate: dateStr, serverTime: nowIso }, headers);
    }

    if (action === 'pushStores') {
      if (role === 'viewer') {
        return jsonResp(403, { ok: false, code: 'FORBIDDEN_READ_ONLY', message: '只读成员禁止修改门店' }, headers);
      }
      const stores = Array.isArray(payload.stores) ? payload.stores : [];
      if (stores.length > 0) {
        const rows = stores.map((s, idx) => ({
          id: s.id,
          org_id: orgId,
          name: s.name,
          short_name: s.short_name || s.name,
          supervisor: s.supervisor || '',
          aliases: s.aliases || [],
          sort_order: Number(s.sort_order ?? idx + 1),
          active: s.active !== false,
          version: Number(s.version) || 1,
          updated_at: nowIso,
          updated_by: uid,
        }));
        await pgFetch('/stores?on_conflict=id', {
          method: 'POST',
          prefer: 'resolution=merge-duplicates,return=minimal',
          body: rows,
        });
      }
      return jsonResp(200, { ok: true, count: stores.length, serverTime: nowIso }, headers);
    }

    if (action === 'pullStores') {
      const rows = await pgFetch(
        `/stores?org_id=eq.${encodeURIComponent(orgId)}&order=sort_order.asc`
      );
      return jsonResp(
        200,
        { ok: true, stores: rows && rows.length ? rows : null, serverTime: nowIso },
        headers
      );
    }

    if (action === 'pushSheetMap') {
      if (role === 'viewer') {
        return jsonResp(403, { ok: false, code: 'FORBIDDEN_READ_ONLY', message: '只读成员禁止修改映射' }, headers);
      }
      const sm = payload.sheetMap;
      if (!sm || typeof sm !== 'object') {
        return jsonResp(400, { ok: false, code: 'VALIDATION_ERROR', message: 'sheetMap 不能为空' }, headers);
      }
      await pgFetch('/sheet_maps?on_conflict=id', {
        method: 'POST',
        prefer: 'resolution=merge-duplicates,return=minimal',
        body: [
          {
            id: 'active',
            org_id: orgId,
            provisional: Boolean(sm.provisional),
            source: sm.source || 'xlsx',
            file_name: sm.file_name || '',
            captured_at: sm.captured_at || nowIso,
            header_row: Number(sm.header_row) || 1,
            first_data_row: Number(sm.first_data_row) || 2,
            sheets: sm.sheets || [],
            is_active: true,
            updated_at: nowIso,
            updated_by: uid,
          },
        ],
      });
      return jsonResp(200, { ok: true, serverTime: nowIso }, headers);
    }

    if (action === 'pullSheetMap') {
      const rows = await pgFetch(
        `/sheet_maps?org_id=eq.${encodeURIComponent(orgId)}&id=eq.active&limit=1`
      );
      return jsonResp(
        200,
        { ok: true, sheetMap: rows && rows[0] ? rows[0] : null, serverTime: nowIso },
        headers
      );
    }

    if (action === 'pushAnalysisSnapshot') {
      if (role === 'viewer') {
        return jsonResp(403, { ok: false, code: 'FORBIDDEN_READ_ONLY', message: '只读成员禁止保存快照' }, headers);
      }
      const snap = payload.snapshot;
      if (!snap || !snap.id) {
        return jsonResp(400, { ok: false, code: 'VALIDATION_ERROR', message: 'snapshot 缺少 id' }, headers);
      }
      await pgFetch('/analysis_snapshots?on_conflict=id', {
        method: 'POST',
        prefer: 'resolution=merge-duplicates,return=minimal',
        body: [
          {
            id: snap.id,
            org_id: orgId,
            range_start: snap.range_start,
            range_end: snap.range_end,
            denominator_mode: snap.denominator_mode || 'active_days',
            thresholds: snap.thresholds || {},
            summary: snap.summary || {},
            supervisor_stats: snap.supervisor_stats || [],
            anomalies: snap.anomalies || [],
            computed_at: snap.computed_at || nowIso,
            computed_by: uid,
          },
        ],
      });
      return jsonResp(200, { ok: true, serverTime: nowIso }, headers);
    }

    if (action === 'pullConflictLogs') {
      const rows = await pgFetch(
        `/conflict_logs?org_id=eq.${encodeURIComponent(orgId)}&order=resolved_at.desc&limit=200`
      );
      return jsonResp(200, { ok: true, conflictLogs: rows || [], serverTime: nowIso }, headers);
    }

    if (action === 'pushConflictLogs') {
      if (role === 'viewer') {
        return jsonResp(
          403,
          { ok: false, code: 'FORBIDDEN_READ_ONLY', message: '只读成员禁止写入审计日志' },
          headers
        );
      }
      const logs = Array.isArray(payload.logs) ? payload.logs : [];
      if (logs.length > 0) {
        await pgFetch('/conflict_logs?on_conflict=id', {
          method: 'POST',
          prefer: 'resolution=ignore-duplicates,return=minimal',
          body: logs.map((l) => ({ ...l, org_id: orgId })),
        });
      }
      return jsonResp(200, { ok: true, count: logs.length, serverTime: nowIso }, headers);
    }

    if (action === 'pushSenderMappings') {
      if (role === 'viewer') {
        return jsonResp(
          403,
          { ok: false, code: 'FORBIDDEN_READ_ONLY', message: '只读成员禁止修改发送者映射' },
          headers
        );
      }
      const senderMappings = Array.isArray(payload.senderMappings) ? payload.senderMappings : [];
      await pgFetch('/app_config?on_conflict=org_id,key', {
        method: 'POST',
        prefer: 'resolution=merge-duplicates,return=minimal',
        body: [
          {
            org_id: orgId,
            key: 'sender_mappings',
            value: senderMappings,
            updated_at: nowIso,
            updated_by: uid,
          },
        ],
      });
      return jsonResp(200, { ok: true, count: senderMappings.length, serverTime: nowIso }, headers);
    }

    if (action === 'pullSenderMappings') {
      const rows = await pgFetch(
        `/app_config?org_id=eq.${encodeURIComponent(orgId)}&key=eq.sender_mappings&limit=1`
      );
      const val = rows && rows[0] ? rows[0].value : [];
      return jsonResp(
        200,
        { ok: true, senderMappings: Array.isArray(val) ? val : [], serverTime: nowIso },
        headers
      );
    }

    return jsonResp(
      400,
      { ok: false, code: 'UNKNOWN_ACTION', message: `不支持的 action: ${String(action || '')}` },
      headers
    );
  } catch (err) {
    const status = err.statusCode && err.statusCode >= 400 && err.statusCode < 600 ? err.statusCode : 500;
    return jsonResp(
      status,
      {
        ok: false,
        code: err.pgCode || `HTTP_${status}`,
        message: err.message || '服务端同步失败',
      },
      headers
    );
  }
};

// 导出纯校验与合并函数便于单测复核
exports._validateRecord = validateRecord;
exports._mergeManualPriority = mergeManualPriority;
exports._rowToRecord = rowToRecord;
exports._recordToRow = recordToRow;
