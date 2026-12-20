/**
 * 发送者映射（微信名 → 门店）纯函数模块（src/core/sender-mapping.js）
 * 严格遵循零 DOM / 零网络 / 零宿主全局依赖纪律。
 *
 * 业务规则：
 *   - 初始为空数组 []，不预置任何猜测映射
 *   - 同一微信名（normKey 后）同一时间只能有一条 active=true 绑定；冲突明确报错要求先停用或改绑
 *   - 门店改绑（店长更换）：停用旧记录保留历史，新建生效记录，绝不改写历史台账
 *   - 所有新增 / 修改 / 改绑 / 停用 / 启用 / 删除 / 批量导入均产出统一审计日志（写入 conflict_logs）
 */

import { normKey, toHalfWidthAlphaNum } from './normalize.js';

/**
 * 发送者映射专用键：保留内部单空格（区分 "^" 与 "^ ^"、保留 "= )"），
 * 不转繁简、不 ASCII 化，确保繁体/生僻字/小型大写/Emoji 逐字精确比对。
 */
export function senderNormKey(str) {
  if (str == null) return '';
  return toHalfWidthAlphaNum(String(str))
    .toLowerCase()
    .replace(/（/g, '(')
    .replace(/）/g, ')')
    .replace(/\s+/g, ' ')
    .trim();
}

function genId(prefix = 'sm') {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

export function buildMappingAuditLog({
  action,
  mapping,
  reason = '',
  actor = 'local',
  resolvedAt = new Date().toISOString(),
}) {
  return {
    id: `sm_log|${mapping?.id || 'batch'}|${action}|${resolvedAt}|${Math.random().toString(36).slice(2, 7)}`,
    entity_type: 'sender_mapping',
    entity_id: mapping?.id || 'sender_mappings',
    record_date: String(resolvedAt).slice(0, 10),
    store_id: mapping?.store_id || '',
    metric: mapping?.sender || '',
    local_value: null,
    remote_value: null,
    resolved_value: null,
    resolution_strategy: `mapping_${action}`,
    reason,
    local_actor: actor,
    remote_actor: 'config',
    resolved_at: resolvedAt,
  };
}

/**
 * 将生效中的 sender_mappings（优先）与旧 nick_map 合并为供解析引擎使用的 { [sender_key]: store_id }
 */
export function buildActiveSenderNickMap(senderMappings = [], legacyNickMap = {}) {
  const out = {};
  for (const [k, sid] of Object.entries(legacyNickMap || {})) {
    const nk = senderNormKey(k);
    if (nk && sid) out[nk] = sid;
  }
  for (const m of senderMappings || []) {
    if (!m || m.active === false) continue;
    const nk = senderNormKey(m.sender_key || m.sender);
    if (nk && m.store_id) out[nk] = m.store_id;
  }
  return out;
}

function storeLabel(stores, storeId) {
  const st = (stores || []).find((s) => s.id === storeId);
  return st ? `${st.short_name}（${st.name}）` : storeId;
}

/**
 * 校验某微信名在当前生效列表中是否允许绑定（同一时间只能绑定一家门店）
 */
export function validateActiveBinding(mappings = [], sender, storeId, stores = [], { excludeId = null } = {}) {
  const cleanSender = String(sender || '').trim();
  const senderKey = senderNormKey(cleanSender);
  if (!senderKey) {
    return { ok: false, code: 'EMPTY_SENDER', message: '微信名不能为空' };
  }
  const store = (stores || []).find((s) => s.id === storeId && s.active !== false);
  if (!store) {
    return { ok: false, code: 'INVALID_STORE', message: '请选择有效的启用门店' };
  }
  const conflict = (mappings || []).find(
    (m) => m && m.active !== false && m.id !== excludeId && senderNormKey(m.sender_key || m.sender) === senderKey
  );
  if (conflict) {
    return {
      ok: false,
      code: 'SENDER_CONFLICT',
      conflict,
      message: `微信名「${cleanSender}」当前已绑定门店「${storeLabel(stores, conflict.store_id)}」，请先停用旧绑定或使用「改绑」`,
    };
  }
  return { ok: true, sender: cleanSender, senderKey, store };
}

/**
 * 新增生效绑定
 */
export function addSenderMapping(mappings = [], { sender, storeId, note = '', actor = 'local', nowIso = new Date().toISOString() }, stores = []) {
  const check = validateActiveBinding(mappings, sender, storeId, stores);
  if (!check.ok) {
    const err = new Error(check.message);
    err.code = check.code;
    err.conflict = check.conflict || null;
    throw err;
  }
  const mapping = {
    id: genId('sm'),
    sender: check.sender,
    sender_key: check.senderKey,
    store_id: check.store.id,
    active: true,
    note: String(note || '').trim(),
    created_at: nowIso,
    updated_at: nowIso,
    updated_by: actor,
  };
  const next = [mapping, ...(mappings || [])];
  const auditLog = buildMappingAuditLog({
    action: 'add',
    mapping,
    reason: `新增映射：「${mapping.sender}」→「${storeLabel(stores, mapping.store_id)}」${mapping.note ? `（${mapping.note}）` : ''}`,
    actor,
    resolvedAt: nowIso,
  });
  return { mappings: next, mapping, auditLog };
}

/**
 * 修改映射字段（如修正微信名拼写或备注；若需更换店长/门店请用 rebindSenderMapping）
 */
export function updateSenderMapping(
  mappings = [],
  id,
  { sender, storeId, note, actor = 'local', nowIso = new Date().toISOString() },
  stores = []
) {
  const prev = (mappings || []).find((m) => m.id === id);
  if (!prev) throw new Error('未找到指定的映射记录');
  const nextSender = sender !== undefined ? String(sender).trim() : prev.sender;
  const nextStoreId = storeId !== undefined ? storeId : prev.store_id;
  if (prev.active !== false) {
    const check = validateActiveBinding(mappings, nextSender, nextStoreId, stores, { excludeId: id });
    if (!check.ok) {
      const err = new Error(check.message);
      err.code = check.code;
      err.conflict = check.conflict || null;
      throw err;
    }
  }
  const updated = {
    ...prev,
    sender: nextSender,
    sender_key: senderNormKey(nextSender),
    store_id: nextStoreId,
    note: note !== undefined ? String(note).trim() : prev.note || '',
    updated_at: nowIso,
    updated_by: actor,
  };
  const next = (mappings || []).map((m) => (m.id === id ? updated : m));
  const auditLog = buildMappingAuditLog({
    action: 'update',
    mapping: updated,
    reason: `修改映射：「${prev.sender}」→「${storeLabel(stores, prev.store_id)}」变更为「${updated.sender}」→「${storeLabel(stores, updated.store_id)}」`,
    actor,
    resolvedAt: nowIso,
  });
  return { mappings: next, mapping: updated, auditLog };
}

/**
 * 门店改绑（店长更换/改名）：停用旧映射保留历史，新建生效映射，历史台账绝不改写
 */
export function rebindSenderMapping(
  mappings = [],
  id,
  { newSender, newStoreId, note = '', actor = 'local', nowIso = new Date().toISOString() },
  stores = []
) {
  const prev = (mappings || []).find((m) => m.id === id);
  if (!prev) throw new Error('未找到要改绑的映射记录');

  const finalSender = newSender !== undefined && String(newSender).trim() ? String(newSender).trim() : prev.sender;
  const finalStoreId = newStoreId || prev.store_id;

  // 先在内存中停用旧记录，再校验新绑定不与其他生效记录冲突
  const disabledOld = {
    ...prev,
    active: false,
    note: prev.note ? `${prev.note}（已改绑停用）` : '已改绑停用',
    updated_at: nowIso,
    updated_by: actor,
  };
  const withOldDisabled = (mappings || []).map((m) => (m.id === id ? disabledOld : m));
  const check = validateActiveBinding(withOldDisabled, finalSender, finalStoreId, stores);
  if (!check.ok) {
    const err = new Error(check.message);
    err.code = check.code;
    err.conflict = check.conflict || null;
    throw err;
  }

  const createdNew = {
    id: genId('sm'),
    sender: check.sender,
    sender_key: check.senderKey,
    store_id: check.store.id,
    active: true,
    note: String(note || '').trim() || `由「${prev.sender}」改绑`,
    created_at: nowIso,
    updated_at: nowIso,
    updated_by: actor,
  };
  const next = [createdNew, ...withOldDisabled];
  const auditLogs = [
    buildMappingAuditLog({
      action: 'rebind',
      mapping: createdNew,
      reason: `改绑门店/微信名：停用旧「${prev.sender}」→「${storeLabel(stores, prev.store_id)}」，启用新「${createdNew.sender}」→「${storeLabel(stores, createdNew.store_id)}」（历史台账不变）`,
      actor,
      resolvedAt: nowIso,
    }),
  ];
  return { mappings: next, disabledOld, createdNew, auditLogs };
}

/**
 * 停用或重新启用映射
 */
export function setSenderMappingActive(
  mappings = [],
  id,
  nextActive,
  { actor = 'local', nowIso = new Date().toISOString() } = {},
  stores = []
) {
  const prev = (mappings || []).find((m) => m.id === id);
  if (!prev) throw new Error('未找到指定的映射记录');

  if (nextActive) {
    const check = validateActiveBinding(mappings, prev.sender, prev.store_id, stores, { excludeId: id });
    if (!check.ok) {
      const err = new Error(check.message);
      err.code = check.code;
      err.conflict = check.conflict || null;
      throw err;
    }
  }
  const updated = {
    ...prev,
    active: Boolean(nextActive),
    updated_at: nowIso,
    updated_by: actor,
  };
  const next = (mappings || []).map((m) => (m.id === id ? updated : m));
  const auditLog = buildMappingAuditLog({
    action: nextActive ? 'enable' : 'disable',
    mapping: updated,
    reason: `${nextActive ? '启用' : '停用'}映射：「${updated.sender}」→「${storeLabel(stores, updated.store_id)}」`,
    actor,
    resolvedAt: nowIso,
  });
  return { mappings: next, mapping: updated, auditLog };
}

/**
 * 删除单条映射记录
 */
export function deleteSenderMapping(mappings = [], id, { actor = 'local', nowIso = new Date().toISOString() } = {}, stores = []) {
  const prev = (mappings || []).find((m) => m.id === id);
  if (!prev) return { mappings: mappings || [], removed: null, auditLog: null };
  const next = (mappings || []).filter((m) => m.id !== id);
  const auditLog = buildMappingAuditLog({
    action: 'delete',
    mapping: prev,
    reason: `删除映射：「${prev.sender}」→「${storeLabel(stores, prev.store_id)}」`,
    actor,
    resolvedAt: nowIso,
  });
  return { mappings: next, removed: prev, auditLog };
}

function resolveStoreByText(storeText, stores = []) {
  const key = normKey(storeText);
  if (!key) return { status: 'missing', store: null };
  const active = (stores || []).filter((s) => s && s.active !== false);

  const byId = active.find((s) => normKey(s.id) === key);
  if (byId) return { status: 'ok', store: byId };

  const exact = active.filter(
    (s) => normKey(s.name) === key || normKey(s.short_name) === key
  );
  if (exact.length === 1) return { status: 'ok', store: exact[0] };
  if (exact.length > 1) return { status: 'ambiguous', store: null };

  const byAlias = active.filter((s) =>
    (s.aliases || []).some((a) => {
      const txt = typeof a === 'string' ? a : a?.text || '';
      return normKey(txt.replace(/^!/, '')) === key;
    })
  );
  if (byAlias.length === 1) return { status: 'ok', store: byAlias[0] };
  if (byAlias.length > 1) return { status: 'ambiguous', store: null };

  return { status: 'not_found', store: null };
}

/**
 * 批量导入「微信名 门店」两列文本（支持 Tab、空格、逗号、中文逗号分隔）
 * 逐行校验，合法行入表，失败行逐条返回原因
 */
export function batchImportSenderMappings(
  existingMappings = [],
  rawText = '',
  stores = [],
  { actor = 'local', nowIso = new Date().toISOString() } = {}
) {
  const lines = String(rawText || '').replace(/\r\n?/g, '\n').split('\n');
  let working = [...(existingMappings || [])];
  const added = [];
  const failed = [];
  const auditLogs = [];

  for (let i = 0; i < lines.length; i += 1) {
    const raw = lines[i].trim();
    const lineNo = i + 1;
    if (!raw) continue;

    // 跳过常见表头行
    if (i === 0 && /^(微信名|发送者|昵称)\s*[,\t，\s]/.test(raw)) continue;

    let sender = '';
    let storeText = '';
    if (raw.includes('\t')) {
      const parts = raw.split('\t').map((p) => p.trim()).filter(Boolean);
      sender = parts[0] || '';
      storeText = parts[1] || '';
    } else if (/[,，]/.test(raw)) {
      const parts = raw.split(/[,，]/).map((p) => p.trim()).filter(Boolean);
      sender = parts[0] || '';
      storeText = parts[1] || '';
    } else {
      const m = /^(\S+)\s+(.+)$/.exec(raw);
      if (m) {
        sender = m[1].trim();
        storeText = m[2].trim();
      }
    }

    if (!sender || !storeText) {
      failed.push({ lineNo, raw, reason: '格式错误：请按「微信名 门店」两列填写（空格/Tab/逗号分隔）' });
      continue;
    }

    const stRes = resolveStoreByText(storeText, stores);
    if (stRes.status !== 'ok') {
      const reason =
        stRes.status === 'ambiguous'
          ? `门店「${storeText}」匹配到多家门店，请填写门店简称或全称`
          : `未找到启用的门店「${storeText}」`;
      failed.push({ lineNo, raw, reason });
      continue;
    }

    const check = validateActiveBinding(working, sender, stRes.store.id, stores);
    if (!check.ok) {
      failed.push({ lineNo, raw, reason: check.message });
      continue;
    }

    const res = addSenderMapping(
      working,
      { sender: check.sender, storeId: stRes.store.id, note: '批量导入', actor, nowIso },
      stores
    );
    working = res.mappings;
    added.push(res.mapping);
    auditLogs.push(res.auditLog);
  }

  return {
    mappings: working,
    addedCount: added.length,
    added,
    failed,
    auditLogs,
  };
}

/**
 * 双端合并 sender_mappings（按 id 取较新 updated_at；保证同一 sender_key 最多只有一条 active=true）
 */
export function mergeSenderMappings(localMappings = [], remoteMappings = []) {
  const byId = new Map();
  for (const m of [...(remoteMappings || []), ...(localMappings || [])]) {
    if (!m || !m.id) continue;
    const prev = byId.get(m.id);
    if (!prev) {
      byId.set(m.id, { ...m });
    } else {
      const pTs = Date.parse(prev.updated_at || '') || 0;
      const mTs = Date.parse(m.updated_at || '') || 0;
      if (mTs >= pTs) byId.set(m.id, { ...m });
    }
  }

  const all = Array.from(byId.values()).sort((a, b) => {
    const dt = (Date.parse(b.updated_at || '') || 0) - (Date.parse(a.updated_at || '') || 0);
    return dt !== 0 ? dt : String(a.id).localeCompare(String(b.id));
  });

  // 同 sender_key 若出现多条 active=true，仅保留 updated_at 最新一条为生效，其余标停用保留历史
  const seenActiveKey = new Set();
  for (const m of all) {
    if (m.active === false) continue;
    const nk = senderNormKey(m.sender_key || m.sender);
    if (!nk) continue;
    if (seenActiveKey.has(nk)) {
      m.active = false;
    } else {
      seenActiveKey.add(nk);
    }
  }
  return all;
}
