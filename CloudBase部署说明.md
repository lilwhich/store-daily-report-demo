# CloudBase部署说明.md —— 腾讯云 CloudBase 部署、安全规则与回滚手册

> 本文档对应巡店日报工具 **Round 2（分析层 + 云端多端）**，后端严格采用 **腾讯云 CloudBase**（PostgreSQL PG 模式 + 云函数 + 静态托管 PWA），不引入其他付费云服务。
> 安全红线：**环境 ID、数据库密码与密钥严禁写进代码或提交进 Git 仓库**（已通过 `.gitignore` 屏蔽）。

---

## 一、环境创建步骤（腾讯云控制台）

1. 登录 [腾讯云 CloudBase 控制台](https://console.cloud.tencent.com/tcb)，点击 **「新建环境」**。
2. 计费方式选择 **「免费体验环境」**（或按需升级个人版），地域推荐 **`ap-shanghai`（上海）**，环境名如 `store-daily-report`。
3. 环境就绪后，记录生成的 **环境 ID（`envId`，形如 `cloud1-xxxxxxxxxx`）**（仅留在本地配置，不写入仓库）。
4. 在控制台左侧依次开启三项能力：
   - **数据库 → PostgreSQL（PG 模式）**：开通并记录内网/公网连接串（仅填到云函数环境变量 `PG_CONNECTION_STRING` 中）；
   - **身份认证**：关闭 **「匿名登录」**，开启实际使用的团队登录方式（推荐微信/手机号/自定义邮箱账号）；
   - **静态网站托管**：开通默认域名（自带 HTTPS，满足 PWA 安装与 Service Worker 要求）。

---

## 二、数据库表结构与 RLS 安全规则初始化

1. 打开 CloudBase 控制台 **PostgreSQL → SQL 编辑器**（或使用 `psql` 连接）。
2. 全文执行本仓库 **`cloudbase/schema.sql`**，一次性创建 8 张核心表与索引：

| 表名 | 用途 | 关键约束 |
|---|---|---|
| `user_memberships` | 团队成员与角色（`admin` / `supervisor` / `viewer`） | 主键 `user_id`，用于 RLS 租户与角色隔离 |
| `stores` | 门店主数据与督导分组（`supervisor`） | 稳定主键 `id`，完全数据驱动，改名不断链 |
| `daily_records` | 每日台账记录（四指标 + `src` + `manual` 锁 + 原文溯源） | `UNIQUE(org_id, record_date, store_id)`；四指标 `CHECK >= 0` |
| `fill_status` | 四张在线表格回填打卡状态与 `values_hash` | 主键 `${date}\|${metric}` |
| `sheet_maps` | 目标表映射（占位/正式 `.xlsx` 采集结果） | `provisional` 标记 + `sheets` JSONB |
| `app_config` | 轮次开报时间、关键词、昵称记忆、分析阈值 | 主键 `(org_id, key)` |
| `analysis_snapshots` | 分析层沉淀快照（区间/分母口径/汇总/督导统计/异常） | 支撑周/月复盘回溯 |
| `conflict_logs` | 多端同步冲突审计日志 | 记录双端值、裁决结果、策略与原因 |

3. **行级安全（RLS）验证清单**（`schema.sql` 已自动开启）：
   - 所有 8 张表已执行 `ALTER TABLE ... ENABLE ROW LEVEL SECURITY` 与 `REVOKE ALL ... FROM PUBLIC`；
   - **匿名请求**（`current_app_uid() IS NULL`）→ 所有表读写策略求值为 `FALSE`，严格拦截；
   - **`viewer` 角色**：仅允许 `SELECT` 本 `org_id` 数据，禁止写入/删除；
   - **`supervisor` 角色**：允许读写 `stores / daily_records / fill_status / sheet_maps / app_config / analysis_snapshots / conflict_logs`，禁止删除整日台账；
   - **`admin` 角色**：拥有完整管理与清空当日权限。
4. 初始化第一位管理员成员（替换 `<AUTH_UID>` 为你在 CloudBase 身份认证看到的真实 UID）：

```sql
INSERT INTO user_memberships (user_id, org_id, role, display_name, active)
VALUES ('<AUTH_UID>', 'default-org', 'admin', '督导管理员', TRUE)
ON CONFLICT (user_id) DO NOTHING;
```

---

## 三、云端同步策略与冲突裁决

1. **客户端本地优先**：所有写入（入表、人工改数、门店修改、映射切换、分析快照）即时落盘浏览器 `IndexedDB`，同时写入 `localStorage` 离线队列（按实体去重），断网不影响督导录入、回填与分析。
2. **恢复在线双向同步**：调用 `SyncManager.syncNow()` → 经 `sync-records` 云函数执行鉴权、非负整数校验与原子合并 → 写回双端并记录冲突日志。
3. **「人工修正优先」逐指标裁决矩阵**：
   - 仅本地有 `manual[m]` → 保留本地人工值（`manual_wins_local`）；
   - 仅远端有 `manual[m]` → 采纳远端人工值（`manual_wins_remote`）；
   - 双端均有 `manual[m]` 且值不同 → 取 `manual[m].at` 时间戳较新一方（同刻取远端），**必写 `conflict_logs`**；
   - 双端均无 `manual[m]` → `reported=true` 优先于自动补 `0`；双端均为真实上报且值不同 → 按冻结业务规则取 `Math.max`（`max_wins`，绝不累加），**必写 `conflict_logs`**。

---

## 四、本地配置、云函数部署与静态托管 PWA 发布

### 4.1 准备本地私密配置（不入库）
```powershell
Copy-Item config/cloudbase.config.example.js config/cloudbase.config.js
Copy-Item cloudbase/cloudbaserc.example.json cloudbase/cloudbaserc.json
```
编辑上述两个本地文件（均已被 `.gitignore` 忽略），填入你的真实 `envId`、`endpoint`（云函数 HTTP 触发器域名）与 `orgId`。

> 提示：确认 `git status` **不会**列出 `config/cloudbase.config.js` 和 `cloudbase/cloudbaserc.json`。

### 4.2 部署云函数 `sync-records`
1. 在 `cloudbase/functions/sync-records/` 目录安装 PostgreSQL 驱动（联调时按需安装）：
   ```powershell
   npm --prefix cloudbase/functions/sync-records install pg
   ```
2. 按 `cloudbase/functions/sync-records/index.js` 中的步骤 4 注释，挂载 `pg.Pool` 并在事务开头执行 `SELECT set_config('app.current_uid', $1, true)` 激活 RLS。
3. 使用 CloudBase CLI 登录并部署云函数：
   ```powershell
   npm install -g @cloudbase/cli
   tcb login
   tcb fn deploy sync-records -c cloudbase/cloudbaserc.json
   ```
4. 在控制台为云函数配置 **环境变量**：`PG_CONNECTION_STRING`（PostgreSQL 连接串）与 `DEFAULT_ORG_ID`（如 `default-org`）。
5. 为 `sync-records` 开启 **HTTP 访问服务**，关闭匿名访问或确保网关透传登录 JWT。

### 4.3 发布静态托管 PWA
```powershell
# 上传静态站点（cloudbaserc.json 的 ignore 已排除 .git、tests、cloudbase、本地密钥配置）
tcb hosting deploy . -c cloudbase/cloudbaserc.json
```
部署完成后，手机与 PC 打开静态托管 HTTPS 地址即可：
- 浏览器地址栏 / 菜单支持 **「安装到桌面 / 添加到主屏幕」**（PWA `manifest.webmanifest`）；
- `sw.js` 自动缓存应用壳，断网时仍可直接打开并查看本地台账与分析报表（**绝不缓存** `config/cloudbase.config.js`）。

---

## 五、回滚步骤

### 5.1 前端静态托管回滚
1. 在 CloudBase 控制台 **静态网站托管 → 文件管理 / 发布版本** 切回上一版本目录；
2. 若因 Service Worker 缓存旧资源导致问题，可将 `sw.js` 中的 `CACHE_NAME` 递增版本号（如 `v2 → v3`）并重新部署，客户端下次打开会自动清理旧缓存并接管。

### 5.2 云函数回滚
1. 在控制台 **云函数 → `sync-records` → 版本管理** 选择上一稳定版本并将默认流量（`$LATEST` /  alias）切回该版本；
2. 如需紧急止损，可暂时删除 `config/cloudbase.config.js` 或回退前端到 Mock/本地模式，本地 `IndexedDB` 台账数据不受任何影响。

### 5.3 数据库变更回滚
1. 每次变更前在控制台 **PostgreSQL → 备份与恢复** 创建手动快照；
2. 若需回滚本次 Round 2 新增表（不影响 Round 1 基础表数据），按需导出 `conflict_logs` / `analysis_snapshots` 备份后执行：
   ```sql
   DROP TABLE IF EXISTS conflict_logs, analysis_snapshots;
   ```
   如需完全重建，直接从控制台恢复到发布前快照即可。

---

## 六、联调前核对清单

- [ ] 用户已在腾讯云控制台创建免费体验环境（开启 PG 模式 + 静态托管 + 登录鉴权）
- [ ] 已执行 `cloudbase/schema.sql`，匿名查询 `daily_records` 确认被 RLS 拒绝
- [ ] 本地已创建 `config/cloudbase.config.js` 且 `git status` 未追踪该文件
- [ ] `sync-records` 已配置 `PG_CONNECTION_STRING` 并返回 `200`（匿名调用返回 `401`）
- [ ] 上传真实目标表 `.xlsx` 切换正式 `sheetmap`，验证多端同步同一份映射
