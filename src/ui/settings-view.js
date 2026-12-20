/**
 * 系统设置视图：
 *   1. 目标在线表格 .xlsx 结构导入器与行名一键对齐（审计修复 #9、#10、#11、#14）
 *   2. 门店名单（稳定 store_id）与群昵称别名、已记住昵称（nick_map）管理
 *   3. 四项冻结指标的识别关键词自定义
 *   4. 开报时间、数据日期偏移、补 0 策略与可选 AI 接口配置
 */

import { esc } from './helpers.js';

function formatAliasesForInput(aliases = []) {
  return aliases
    .map((a) => {
      if (typeof a === 'string') return a;
      return `${a.strong ? '!' : ''}${a.text}`;
    })
    .join('、');
}

function renderSheetMapSection(state) {
  const sm = state.sheetMap;
  const insp = state.pendingInspection;

  return `
    <div class="card" id="settings-sheetmap-card">
      <div class="card-header">
        <div>
          <h2 class="card-title">1. 目标在线表格结构与映射（SheetMap 导入器）</h2>
          <p class="card-sub">从金山在线表格导出最新 .xlsx 上传，自动识别 4 张目标工作表、动态门店行序与跨年完整日期列（生成形如 AB2 的粘贴地址）。</p>
        </div>
        <div class="toolbar-right">
          ${
            !sm.provisional
              ? `<button type="button" class="btn btn-sm" data-action="reset-provisional-map">切换为 A.2 占位映射（回退）</button>`
              : `<button type="button" class="btn btn-sm btn-primary" data-action="restore-default-real-map">恢复默认真实映射</button>`
          }
        </div>
      </div>

      <div class="form-grid" style="margin-bottom:14px;">
        <div class="form-field">
          <label for="cfg-sheet-link">目标金山在线表格链接</label>
          <div style="display:flex;gap:8px;">
            <input type="url" id="cfg-sheet-link" class="input" style="flex:1;" value="${esc(state.config.sheet_link || '')}" />
            <button type="button" class="btn btn-sm" data-action="save-sheet-link">保存链接</button>
          </div>
        </div>
        <div class="form-field">
          <label>上传目标表 .xlsx 重新采集映射</label>
          <div style="display:flex;gap:8px;align-items:center;">
            <label class="btn btn-primary" style="cursor:pointer;">
              选择目标表 .xlsx 文件…
              <input type="file" id="target-xlsx-input" accept=".xlsx" style="display:none;" />
            </label>
            <span style="font-size:12px;color:var(--text-secondary);">纯本地解析，不上传任何外部服务器</span>
          </div>
        </div>
      </div>

      <div style="background:var(--bg-subtle);border:1px solid var(--border-color);border-radius:var(--radius-md);padding:12px 14px;">
        <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px;margin-bottom:8px;">
          <div>
            <strong>当前生效映射状态：</strong>
            ${
              sm.provisional
                ? `<span class="chip chip-danger">⚠️ 占位映射（spec 附录 A.2，未采集目标表，无日期列号）</span>`
                : `<span class="chip chip-success">✓ 正式映射（来源：${esc(sm.file_name)} · 采集日：${esc(sm.captured_at)}）</span>`
            }
          </div>
          <span style="font-size:12px;color:var(--text-secondary);">表头第 ${sm.header_row} 行 · 首条门店数据第 ${sm.first_data_row} 行</span>
        </div>
        <div class="table-wrap">
          <table class="data-table">
            <thead>
              <tr>
                <th>指标</th>
                <th>工作表名</th>
                <th>列位结构（分组 / 门店 / 目标 / 合计 / 完成度）</th>
                <th>门店行数</th>
                <th>每日数据列</th>
                <th>最大日期</th>
              </tr>
            </thead>
            <tbody>
              ${(sm.sheets || [])
                .map((s) => {
                  const cnt = Object.keys(s.date_cols || {}).length;
                  const mc = s.meta_cols;
                  const structText = mc
                    ? `分组:${mc.group_letter || '-'} · 门店:${mc.name_letter || '-'} · 目标:${mc.target_letter || '-'} · 合计:${mc.total_letter || '-'} · 完成度:${mc.completion_letter || '-'}`
                    : '-';
                  const dateRangeText = sm.provisional
                    ? '0（占位不编造列号）'
                    : mc?.first_date_letter && mc?.last_date_letter
                      ? `${mc.first_date_letter}~${mc.last_date_letter}（${cnt} 列）`
                      : `${cnt} 列`;
                  return `
                    <tr>
                      <td><span class="metric-pill ${s.metric}">${esc(s.metric)}</span></td>
                      <td style="font-weight:600;">${esc(s.sheet_name)}</td>
                      <td style="font-family:var(--font-mono);font-size:12px;">${esc(structText)}</td>
                      <td style="font-family:var(--font-mono);">${s.row_order?.length || 0} 行</td>
                      <td style="font-family:var(--font-mono);">${esc(dateRangeText)}</td>
                      <td style="font-family:var(--font-mono);">${esc(s.max_date || '-')}</td>
                    </tr>
                  `;
                })
                .join('')}
            </tbody>
          </table>
        </div>
      </div>

      ${
        insp
          ? `<div style="margin-top:16px;border:2px solid var(--primary);border-radius:var(--radius-lg);padding:16px;background:#f8fbff;">
              <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px;margin-bottom:10px;">
                <div>
                  <strong style="font-size:14px;color:var(--primary);">📋 新上传表格识别预览：${esc(insp.fileName)}</strong>
                  <div style="font-size:12px;color:var(--text-secondary);">请核对识别到的 4 张工作表、门店行数与日期范围，确认无误后点击下方「应用此正式映射」。</div>
                </div>
                <div style="display:flex;align-items:center;gap:8px;">
                  <label style="font-size:12px;font-weight:600;">起始年份校准：</label>
                  <input type="number" id="insp-base-year" class="num-input" style="width:82px;" placeholder="自动" value="${esc(state.inspectionBaseYear || '')}" />
                  <button type="button" class="btn btn-sm" data-action="re-inspect-workbook">重新推算</button>
                </div>
              </div>

              ${
                insp.missingMetrics.length > 0
                  ? `<div class="banner banner-danger" style="margin-bottom:10px;">
                      <span>未自动匹配到以下指标工作表：${insp.missingMetrics.map((m) => m.label).join('、')}（工作簿内共有表：${esc(insp.availableSheetNames.join('、'))}）</span>
                    </div>`
                  : ''
              }

              <div class="table-wrap" style="margin-bottom:12px;">
                <table class="data-table">
                  <thead>
                    <tr>
                      <th>指标</th>
                      <th>匹配工作表</th>
                      <th>首数据行</th>
                      <th>识别门店行数</th>
                      <th>日期列数</th>
                      <th>日期范围</th>
                    </tr>
                  </thead>
                  <tbody>
                    ${insp.matchedSheets
                      .map(
                        (ms) => `
                          <tr>
                            <td><span class="metric-pill ${ms.metric}">${esc(ms.metricLabel)}</span></td>
                            <td>
                              <select class="select" data-insp-sheet="${ms.metric}">
                                ${insp.availableSheetNames
                                  .map(
                                    (sn) =>
                                      `<option value="${esc(sn)}" ${sn === ms.sheet_name ? 'selected' : ''}>${esc(sn)}</option>`
                                  )
                                  .join('')}
                              </select>
                            </td>
                            <td style="font-family:var(--font-mono);">第 ${ms.first_data_row} 行</td>
                            <td style="font-family:var(--font-mono);font-weight:700;">${ms.row_order.length} 行</td>
                            <td style="font-family:var(--font-mono);">${ms.date_count} 列</td>
                            <td style="font-family:var(--font-mono);">${esc(ms.min_date || '-')} ~ ${esc(ms.max_date || '-')}</td>
                          </tr>
                        `
                      )
                      .join('')}
                  </tbody>
                </table>
              </div>

              ${
                insp.alignments.length > 0
                  ? `<div class="banner banner-warning" style="margin-bottom:12px;flex-direction:column;align-items:stretch;">
                      <div><strong>发现 ${insp.alignments.length} 个表格行名与当前系统门店全称不完全一致：</strong></div>
                      ${insp.alignments
                        .map(
                          (al) => `
                            <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;font-size:12.5px;padding-top:4px;">
                              <span>表格行名：<code>${esc(al.rowName)}</code> ${
                                al.suggestedStoreName
                                  ? `↔ 建议对应系统门店：<strong>${esc(al.suggestedShortName)}（${esc(al.suggestedStoreName)}）</strong>`
                                  : '（未找到相似门店，可在下方门店名单新增）'
                              }</span>
                              ${
                                al.suggestedStoreId
                                  ? `<button
                                      type="button"
                                      class="btn btn-sm btn-primary"
                                      data-action="align-store-name"
                                      data-store-id="${esc(al.suggestedStoreId)}"
                                      data-new-name="${esc(al.rowName)}"
                                    >一键将该店全称同步为表格行名</button>`
                                  : ''
                              }
                            </div>
                          `
                        )
                        .join('')}
                    </div>`
                  : `<div class="banner banner-success" style="margin-bottom:12px;">✓ 表格全部门店行名与系统门店全称 100% 精确对齐！</div>`
              }

              <div class="toolbar-row">
                <button type="button" class="btn btn-sm" data-action="cancel-inspection">取消预览</button>
                <button type="button" class="btn btn-primary" data-action="commit-inspection" ${!insp.ok ? 'disabled' : ''}>
                  确认应用此正式映射
                </button>
              </div>
            </div>`
          : ''
      }
    </div>
  `;
}

function renderStoresSection(state) {
  const storeById = new Map(state.stores.map((s) => [s.id, s]));
  const nickEntries = Object.entries(state.config.nick_map || {});

  return `
    <div class="card">
      <div class="card-header">
        <div>
          <h2 class="card-title">2. 门店名单与群昵称映射（共 ${state.stores.length} 家，稳定 ID 关联）</h2>
          <p class="card-sub">修改「门店全称」以对齐在线表格行首（历史台账按 ID 关联绝不断链）；别名以顿号或逗号分隔，前缀加 <code>!</code> 表示明确归属豁免子串歧义（如 <code>!旗舰MALL</code>）。</p>
        </div>
        <div class="toolbar-right">
          <button type="button" class="btn btn-sm" data-action="add-store-row">+ 新增门店</button>
          <button type="button" class="btn btn-primary btn-sm" data-action="save-stores-table">保存门店修改</button>
        </div>
      </div>

      <div class="table-wrap" style="max-height:460px;overflow-y:auto;">
        <table class="data-table">
          <thead>
            <tr>
              <th>ID</th>
              <th>启用</th>
              <th>督导 / 分组</th>
              <th>门店全称（须与在线表格行首完全一致）</th>
              <th>显示简称</th>
              <th>群昵称 / 识别别名（顿号或逗号分隔）</th>
            </tr>
          </thead>
          <tbody>
            ${state.stores
              .map(
                (s) => `
                  <tr data-store-edit-row="${esc(s.id)}">
                    <td style="font-family:var(--font-mono);color:var(--text-muted);font-size:12px;">${esc(s.id)}</td>
                    <td><input type="checkbox" data-field="active" ${s.active !== false ? 'checked' : ''} /></td>
                    <td><input type="text" class="input" style="width:110px;" placeholder="未分配" data-field="supervisor" value="${esc(s.supervisor || '')}" /></td>
                    <td><input type="text" class="input" style="width:100%;min-width:240px;" data-field="name" value="${esc(s.name)}" /></td>
                    <td><input type="text" class="input" style="width:120px;" data-field="short_name" value="${esc(s.short_name)}" /></td>
                    <td><input type="text" class="input" style="width:100%;min-width:220px;" data-field="aliases" value="${esc(formatAliasesForInput(s.aliases))}" /></td>
                  </tr>
                `
              )
              .join('')}
          </tbody>
        </table>
      </div>

      <div style="margin-top:14px;padding-top:12px;border-top:1px solid var(--border-color);">
        <div style="font-size:13px;font-weight:700;margin-bottom:8px;">已记住的群昵称映射（核对时勾选“永久记住”自动写入，共 ${nickEntries.length} 条）</div>
        ${
          nickEntries.length === 0
            ? `<div style="font-size:12px;color:var(--text-muted);">暂无额外记住的群昵称。在工作台处理未知昵称时勾选“永久记住”即可自动沉淀在此。</div>`
            : `<div style="display:flex;gap:8px;flex-wrap:wrap;">
                ${nickEntries
                  .map(([nk, sid]) => {
                    const st = storeById.get(sid);
                    return `
                      <span class="chip chip-primary">
                        <span>「${esc(nk)}」 → ${esc(st?.short_name || sid)}</span>
                        <button
                          type="button"
                          style="border:none;background:transparent;color:var(--danger);cursor:pointer;font-weight:700;padding:0 2px;"
                          title="删除此昵称记忆"
                          data-action="remove-nick-map"
                          data-nick-key="${esc(nk)}"
                        >✕</button>
                      </span>
                    `;
                  })
                  .join('')}
              </div>`
        }
      </div>
    </div>
  `;
}

function renderMetricsAndRulesSection(state) {
  const cfg = state.config;
  return `
    <div class="fill-grid">
      <div class="card">
        <div class="card-header">
          <div>
            <h2 class="card-title">4. 四项业务指标与识别关键词</h2>
            <p class="card-sub">指标 key 与专属配色固定；可按群内习惯增删识别别名（注意 1min/1分钟 中的 1 受保护不当数值）。</p>
          </div>
          <div class="toolbar-right">
            <button type="button" class="btn btn-sm" data-action="reset-default-metrics">恢复默认词表</button>
            <button type="button" class="btn btn-primary btn-sm" data-action="save-metrics-config">保存关键词</button>
          </div>
        </div>

        <div style="display:flex;flex-direction:column;gap:12px;">
          ${(cfg.metrics || [])
            .map(
              (m) => `
                <div class="form-field">
                  <label>
                    <span class="metric-pill ${m.key}">${esc(m.name)}</span>
                    <code style="font-size:11px;color:var(--text-muted);margin-left:6px;">${esc(m.key)} · ${esc(m.color)}</code>
                  </label>
                  <input
                    type="text"
                    class="input"
                    data-metric-aliases="${esc(m.key)}"
                    value="${esc((m.aliases || []).join('、'))}"
                  />
                </div>
              `
            )
            .join('')}
        </div>
      </div>

      <div class="card">
        <div class="card-header">
          <div>
            <h2 class="card-title">5. 轮次规则与可选 AI 接口</h2>
            <p class="card-sub">所有日期轮次固定按北京时间（Asia/Shanghai）推算；AI 结果逐指标经本地规则引擎强制复核。</p>
          </div>
          <button type="button" class="btn btn-primary btn-sm" data-action="save-general-config">保存规则配置</button>
        </div>

        <div class="form-grid" style="margin-bottom:12px;">
          <div class="form-field">
            <label for="cfg-report-start">每日开报时间（北京时间）</label>
            <input type="time" id="cfg-report-start" class="input" value="${esc(cfg.report_start || '22:00')}" />
          </div>
          <div class="form-field">
            <label for="cfg-date-offset">数据归属偏移天数（-7 ~ 0，默认 0 = 开报当日）</label>
            <input type="number" id="cfg-date-offset" min="-7" max="0" step="1" class="input" value="${Number(cfg.date_offset_days) || 0}" />
          </div>
        </div>

        <div style="display:flex;flex-direction:column;gap:8px;margin-bottom:14px;font-size:13px;">
          <label style="display:inline-flex;align-items:center;gap:6px;cursor:pointer;">
            <input type="checkbox" id="cfg-zero-metric" ${cfg.zero_fill_metric !== false ? 'checked' : ''} />
            单条汇报中未提到的指标自动填 0
          </label>
          <label style="display:inline-flex;align-items:center;gap:6px;cursor:pointer;">
            <input type="checkbox" id="cfg-zero-store" ${cfg.zero_fill_store !== false ? 'checked' : ''} />
            未上报门店入表时自动按 0 建行（标记为“未报补0”，保证回填列行数完整）
          </label>
        </div>

        <div style="border-top:1px solid var(--border-color);padding-top:12px;">
          <label style="display:inline-flex;align-items:center;gap:6px;font-weight:600;cursor:pointer;margin-bottom:10px;">
            <input type="checkbox" id="cfg-use-llm" ${cfg.use_llm ? 'checked' : ''} />
            启用外部 OpenAI 兼容大模型辅助解析（可选，未配置时纯规则引擎完整可用）
          </label>
          <div class="form-grid">
            <div class="form-field">
              <label for="cfg-llm-url">API Base URL（如 https://api.openai.com/v1）</label>
              <input type="url" id="cfg-llm-url" class="input" placeholder="留空则仅使用本地规则引擎" value="${esc(cfg.llm?.base_url || '')}" />
            </div>
            <div class="form-field">
              <label for="cfg-llm-model">模型名称（如 gpt-4o-mini）</label>
              <input type="text" id="cfg-llm-model" class="input" placeholder="模型 ID" value="${esc(cfg.llm?.model || '')}" />
            </div>
            <div class="form-field">
              <label for="cfg-llm-key">API Key（仅保存在当前浏览器本地）</label>
              <input type="password" id="cfg-llm-key" class="input" placeholder="sk-..." value="${esc(cfg.llm?.api_key || '')}" />
            </div>
            <div class="form-field" style="justify-content:flex-end;">
              <label style="display:inline-flex;align-items:center;gap:6px;cursor:pointer;height:34px;">
                <input type="checkbox" id="cfg-llm-vision" ${cfg.llm?.vision ? 'checked' : ''} />
                该模型支持图片视觉（允许直接上传聊天截图）
              </label>
            </div>
          </div>
        </div>
      </div>
    </div>
  `;
}

function renderCloudSyncSection(state) {
  const syncSummary = state.syncSummary || {
    mode: 'mock',
    online: true,
    authenticated: false,
    role: 'anonymous',
    pendingCount: 0,
    lastSyncedAt: null,
    lastError: '',
  };
  const logs = state.conflictLogs || [];
  const isMock = syncSummary.mode === 'mock';
  const hasRealCfg = Boolean(state.cloudCfg?.envId && state.cloudCfg?.endpoint);

  return `
    <div class="card" id="settings-cloud-card">
      <div class="card-header">
        <div>
          <h2 class="card-title">6. 云端多端同步与冲突日志（腾讯云 CloudBase PostgreSQL）</h2>
          <p class="card-sub">
            架构：本地 IndexedDB 优先写入 → 离线暂存队列 → 恢复在线双向同步；冲突裁决遵循<strong>「人工修正优先」</strong>并留痕审计日志。匿名访问严格拒绝（RLS 策略）。
          </p>
        </div>
        <div class="toolbar-right">
          ${
            isMock
              ? `<span class="chip chip-warning">当前：本地 Mock 模拟云端${hasRealCfg ? '（已手动回滚）' : '（未连接真实 CloudBase 环境）'}</span>`
              : `<span class="chip chip-success">当前：CloudBase 真实环境 (${esc(state.cloudCfg?.envId || '')})</span>`
          }
        </div>
      </div>

      <div class="banner banner-info" style="margin-bottom:14px;">
        <span>
          ${
            isMock
              ? hasRealCfg
                ? `当前已切回本地 Mock 回滚模式（本地全链照常可用）。可随时点击下方按钮切回真实 CloudBase 环境 <code>${esc(state.cloudCfg.envId)}</code>。`
                : '尚未检测到本地 <code>config/cloudbase.config.js</code>。请在腾讯云 CloudBase 控制台创建免费体验环境（PG 模式）后，按根目录《CloudBase部署说明.md》填入环境 ID 即可切换真实多端同步，无需修改业务代码。'
              : `已连接真实 CloudBase 环境 <code>${esc(state.cloudCfg?.envId || '')}</code>（函数端点：<code>${esc(state.cloudCfg?.endpoint || '')}</code>）。匿名调用与越权操作由 PostgreSQL RLS 强制拦截。`
          }
        </span>
      </div>

      <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:14px;">
        <span class="chip">网络状态：${syncSummary.online ? '在线' : '离线（暂存模式）'}</span>
        <span class="chip">身份状态：${syncSummary.authenticated ? `已登录 (${esc(syncSummary.displayName || syncSummary.uid)} / ${esc(syncSummary.role)})` : '未登录 / 匿名（禁止读写）'}</span>
        <span class="chip ${syncSummary.pendingCount > 0 ? 'chip-primary' : 'chip-success'}">待同步队列：${syncSummary.pendingCount} 项</span>
        <span class="chip">上次同步：${syncSummary.lastSyncedAt ? esc(syncSummary.lastSyncedAt.slice(0, 19).replace('T', ' ')) : '尚未同步'}</span>
      </div>

      ${
        syncSummary.lastError
          ? `<div class="banner banner-danger" style="margin-bottom:12px;"><span>最近同步提示：${esc(syncSummary.lastError)}</span></div>`
          : ''
      }

      ${
        !isMock && !syncSummary.authenticated
          ? `
            <div class="cloud-login-box" style="display:flex;gap:8px;flex-wrap:wrap;align-items:flex-end;margin-bottom:14px;padding:12px;border:1px solid var(--border-color);border-radius:var(--radius-md);background:var(--bg-subtle);">
              <label style="display:flex;flex-direction:column;gap:4px;font-size:12px;min-width:160px;flex:1;">
                <span>CloudBase 用户名</span>
                <input type="text" class="input" id="cb-login-username" placeholder="输入已授权账号" autocomplete="username" />
              </label>
              <label style="display:flex;flex-direction:column;gap:4px;font-size:12px;min-width:160px;flex:1;">
                <span>密码</span>
                <input type="password" class="input" id="cb-login-password" placeholder="仅用于交换短期 JWT" autocomplete="current-password" />
              </label>
              <button type="button" class="btn btn-primary btn-sm" data-action="cloudbase-login">登录 CloudBase</button>
            </div>
          `
          : ''
      }

      <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:16px;">
        <button type="button" class="btn btn-primary btn-sm" data-action="sync-now">立即双向同步</button>
        ${
          !isMock && syncSummary.authenticated
            ? `<button type="button" class="btn btn-sm" data-action="cloudbase-logout">退出登录</button>`
            : ''
        }
        ${
          !isMock
            ? `<button type="button" class="btn btn-sm" data-action="switch-to-mock">切回本地 Mock 模式（回滚）</button>`
            : ''
        }
        ${
          isMock && hasRealCfg
            ? `<button type="button" class="btn btn-sm" data-action="switch-to-cloudbase">切回 CloudBase 真实环境</button>`
            : ''
        }
        ${
          isMock
            ? `
              <button type="button" class="btn btn-sm" data-action="toggle-mock-online">
                ${syncSummary.online ? '模拟断网（测试离线暂存）' : '恢复在线（准备补传同步）'}
              </button>
              <button type="button" class="btn btn-sm" data-action="toggle-mock-auth">
                ${syncSummary.authenticated ? '切换为匿名（测试 RLS 拦截）' : '使用本地演示账号登录'}
              </button>
              <button type="button" class="btn btn-sm" data-action="simulate-remote-conflict">
                模拟手机端冲突改数（演示人工优先）
              </button>
            `
            : ''
        }
      </div>

      <div style="font-size:13px;font-weight:700;margin-bottom:8px;">同步冲突审计日志（共 ${logs.length} 条）</div>
      ${
        logs.length === 0
          ? `<div style="padding:16px;text-align:center;font-size:12.5px;color:var(--text-secondary);background:var(--bg-subtle);border-radius:var(--radius-md);">暂无同步冲突记录。</div>`
          : `<div class="table-wrap" style="max-height:280px;overflow-y:auto;">
              <table class="data-table">
                <thead>
                  <tr>
                    <th>时间</th>
                    <th>日期 / 门店</th>
                    <th>指标</th>
                    <th>本地值</th>
                    <th>远端值</th>
                    <th>裁决结果</th>
                    <th>策略</th>
                    <th>原因说明</th>
                  </tr>
                </thead>
                <tbody>
                  ${logs
                    .slice(0, 50)
                    .map(
                      (l) => `
                        <tr>
                          <td style="font-family:var(--font-mono);font-size:11.5px;white-space:nowrap;">${esc(String(l.resolved_at || '').slice(0, 19).replace('T', ' '))}</td>
                          <td style="font-family:var(--font-mono);font-size:12px;white-space:nowrap;">${esc(l.record_date)} / ${esc(l.store_id)}</td>
                          <td><span class="metric-pill ${esc(l.metric)}">${esc(l.metric)}</span></td>
                          <td style="font-family:var(--font-mono);">${esc(l.local_value)}</td>
                          <td style="font-family:var(--font-mono);">${esc(l.remote_value)}</td>
                          <td style="font-family:var(--font-mono);font-weight:700;">${esc(l.resolved_value)}</td>
                          <td><span class="chip chip-primary" style="font-size:11px;padding:1px 6px;">${esc(l.resolution_strategy)}</span></td>
                          <td style="min-width:200px;font-size:12px;">${esc(l.reason)}</td>
                        </tr>
                      `
                    )
                    .join('')}
                </tbody>
              </table>
            </div>`
      }
    </div>
  `;
}

function renderSenderMappingsSection(state) {
  const storeById = new Map(state.stores.map((s) => [s.id, s]));
  const activeStores = state.stores.filter((s) => s.active !== false);
  const mappings = state.config.sender_mappings || [];
  const activeCount = mappings.filter((m) => m.active !== false).length;
  const rebindId = state.rebindMappingId || '';
  const editId = state.editMappingId || '';
  const batchReport = state.lastBatchImportReport || null;
  const storeOptionsHtml = (selectedId = '') =>
    activeStores
      .map(
        (s) =>
          `<option value="${esc(s.id)}" ${s.id === selectedId ? 'selected' : ''}>${esc(s.short_name)}（${esc(s.name)}）</option>`
      )
      .join('');

  return `
    <div class="card" id="settings-sender-mapping-card">
      <div class="card-header">
        <div>
          <h2 class="card-title">3. 发送者映射（微信名 → 门店，共 ${mappings.length} 条 / 生效 ${activeCount} 条）</h2>
          <p class="card-sub">
            群聊消息不报门店名时，按发送者微信名归属门店；<strong>同一微信名同一时间仅允许绑定一家门店</strong>。店长更换请使用「改绑」（停用旧映射保留历史，不改写已入表台账）；所有变更写入审计日志并随同步上云。
          </p>
        </div>
      </div>

      <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:flex-end;margin-bottom:14px;padding:12px;border:1px solid var(--border-color);border-radius:var(--radius-md);background:var(--bg-subtle);">
        <label style="display:flex;flex-direction:column;gap:4px;font-size:12px;min-width:150px;flex:1;">
          <span>微信名（发送者）</span>
          <input type="text" class="input" id="sm-add-sender" placeholder="如：店长小王" />
        </label>
        <label style="display:flex;flex-direction:column;gap:4px;font-size:12px;min-width:200px;flex:1.4;">
          <span>归属门店</span>
          <select class="select" id="sm-add-store">
            <option value="">-- 请选择门店 --</option>
            ${storeOptionsHtml()}
          </select>
        </label>
        <label style="display:flex;flex-direction:column;gap:4px;font-size:12px;min-width:140px;flex:1;">
          <span>备注（可选）</span>
          <input type="text" class="input" id="sm-add-note" placeholder="如：新任店长" />
        </label>
        <button type="button" class="btn btn-primary btn-sm" data-action="add-sender-mapping">+ 新增绑定</button>
      </div>

      ${
        mappings.length === 0
          ? `<div style="padding:18px;text-align:center;font-size:13px;color:var(--text-secondary);background:var(--bg-subtle);border-radius:var(--radius-md);margin-bottom:14px;">当前无预置映射。请在此新增绑定、批量导入，或在工作台处理未绑定发送者时勾选「绑定发送者」自动沉淀。</div>`
          : `<div class="table-wrap" style="max-height:360px;overflow-y:auto;margin-bottom:14px;">
              <table class="data-table">
                <thead>
                  <tr>
                    <th>微信名</th>
                    <th>归属门店</th>
                    <th>状态</th>
                    <th>备注</th>
                    <th>最近更新时间</th>
                    <th>操作</th>
                  </tr>
                </thead>
                <tbody>
                  ${mappings
                    .map((m) => {
                      const st = storeById.get(m.store_id);
                      const isActive = m.active !== false;
                      const storeText = st ? `${st.short_name}（${st.name}）` : m.store_id;
                      if (editId === m.id) {
                        return `
                          <tr>
                            <td><input type="text" class="input" id="sm-edit-sender" style="width:130px;" value="${esc(m.sender)}" /></td>
                            <td>
                              <select class="select" id="sm-edit-store" style="min-width:180px;">
                                ${storeOptionsHtml(m.store_id)}
                              </select>
                            </td>
                            <td><span class="chip ${isActive ? 'chip-success' : ''}">${isActive ? '生效' : '停用'}</span></td>
                            <td><input type="text" class="input" id="sm-edit-note" style="width:130px;" value="${esc(m.note || '')}" /></td>
                            <td style="font-family:var(--font-mono);font-size:11.5px;white-space:nowrap;">${esc(String(m.updated_at || '').slice(0, 19).replace('T', ' '))}</td>
                            <td style="white-space:nowrap;">
                              <button type="button" class="btn btn-primary btn-sm" data-action="commit-edit-mapping" data-mapping-id="${esc(m.id)}">保存</button>
                              <button type="button" class="btn btn-sm" data-action="cancel-edit-mapping">取消</button>
                            </td>
                          </tr>
                        `;
                      }
                      const mainRow = `
                        <tr style="${isActive ? '' : 'opacity:0.65;'}">
                          <td><strong>${esc(m.sender)}</strong></td>
                          <td>${esc(storeText)}</td>
                          <td><span class="chip ${isActive ? 'chip-success' : ''}" style="font-size:11px;padding:1px 7px;">${isActive ? '生效' : '停用'}</span></td>
                          <td style="font-size:12px;color:var(--text-secondary);">${esc(m.note || '-')}</td>
                          <td style="font-family:var(--font-mono);font-size:11.5px;white-space:nowrap;">${esc(String(m.updated_at || '').slice(0, 19).replace('T', ' '))}</td>
                          <td style="white-space:nowrap;">
                            <div style="display:flex;gap:4px;flex-wrap:wrap;">
                              ${
                                isActive
                                  ? `<button type="button" class="btn btn-sm" data-action="open-rebind-mapping" data-mapping-id="${esc(m.id)}">改绑</button>`
                                  : ''
                              }
                              <button type="button" class="btn btn-sm" data-action="toggle-sender-mapping" data-mapping-id="${esc(m.id)}" data-next-active="${isActive ? 'false' : 'true'}">${isActive ? '停用' : '启用'}</button>
                              <button type="button" class="btn btn-sm" data-action="open-edit-mapping" data-mapping-id="${esc(m.id)}">修改</button>
                              <button type="button" class="btn btn-sm" data-action="delete-sender-mapping" data-mapping-id="${esc(m.id)}">删除</button>
                            </div>
                          </td>
                        </tr>
                      `;
                      if (rebindId !== m.id) return mainRow;
                      return `${mainRow}
                        <tr style="background:#fffbeb;">
                          <td colspan="6">
                            <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:flex-end;padding:6px 2px;">
                              <span style="font-size:12px;font-weight:600;color:#92400e;">改绑「${esc(m.sender)}」（旧记录停用保留，历史台账不变）：</span>
                              <label style="display:flex;flex-direction:column;gap:2px;font-size:11.5px;">
                                <span>新微信名</span>
                                <input type="text" class="input" id="sm-rebind-sender" style="width:140px;" value="${esc(m.sender)}" />
                              </label>
                              <label style="display:flex;flex-direction:column;gap:2px;font-size:11.5px;">
                                <span>新门店</span>
                                <select class="select" id="sm-rebind-store" style="min-width:190px;">
                                  ${storeOptionsHtml(m.store_id)}
                                </select>
                              </label>
                              <label style="display:flex;flex-direction:column;gap:2px;font-size:11.5px;">
                                <span>改绑原因</span>
                                <input type="text" class="input" id="sm-rebind-note" style="width:150px;" placeholder="如：店长更换" />
                              </label>
                              <button type="button" class="btn btn-primary btn-sm" data-action="commit-rebind-mapping" data-mapping-id="${esc(m.id)}">确认改绑</button>
                              <button type="button" class="btn btn-sm" data-action="cancel-rebind-mapping">取消</button>
                            </div>
                          </td>
                        </tr>
                      `;
                    })
                    .join('')}
                </tbody>
              </table>
            </div>`
      }

      <div style="padding-top:12px;border-top:1px solid var(--border-color);">
        <div style="font-size:13px;font-weight:700;margin-bottom:6px;">批量导入（「微信名 门店」两列文本，支持空格 / Tab / 逗号分隔）</div>
        <textarea id="sm-batch-input" class="input" style="width:100%;min-height:84px;font-family:var(--font-mono);font-size:12px;margin-bottom:8px;" placeholder="示例：&#10;店长甲 青溪街&#10;店长乙	东城中心城"></textarea>
        <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
          <button type="button" class="btn btn-primary btn-sm" data-action="batch-import-mappings">执行批量导入</button>
          <span style="font-size:12px;color:var(--text-secondary);">将逐行校验门店存在性与同名唯一性，并报告失败行明细。</span>
        </div>
        ${
          batchReport
            ? `<div class="banner ${batchReport.failed.length > 0 ? 'banner-warning' : 'banner-success'}" style="margin-top:10px;display:block;">
                <div><strong>批量导入结果：</strong>成功导入 <strong>${batchReport.addedCount}</strong> 条，失败 <strong>${batchReport.failed.length}</strong> 行。</div>
                ${
                  batchReport.failed.length > 0
                    ? `<ul style="margin:6px 0 0 18px;font-size:12px;">
                        ${batchReport.failed
                          .map(
                            (f) => `<li>第 ${f.lineNo} 行「<code>${esc(f.raw)}</code>」：${esc(f.reason)}</li>`
                          )
                          .join('')}
                      </ul>`
                    : ''
                }
              </div>`
            : ''
        }
      </div>
    </div>
  `;
}

export function renderSettingsView(state) {
  return `
    ${renderSheetMapSection(state)}
    ${renderStoresSection(state)}
    ${renderSenderMappingsSection(state)}
    ${renderMetricsAndRulesSection(state)}
    ${renderCloudSyncSection(state)}
  `;
}
