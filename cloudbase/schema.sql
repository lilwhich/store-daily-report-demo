-- =============================================================================
-- 门店数据日报 Round 2 —— 腾讯云 CloudBase PostgreSQL (PG 模式) 表结构与 RLS 安全规则
-- 安全原则：所有表默认开启行级安全（RLS），严禁匿名（anon）读写；
--           仅允许已登录且在 user_memberships 中归属同 org_id 的成员按角色访问。
-- =============================================================================

-- 1. 团队成员与角色权限表（支撑 RLS 隔离）
CREATE TABLE IF NOT EXISTS user_memberships (
  user_id      TEXT PRIMARY KEY,              -- CloudBase Auth UID
  org_id       TEXT NOT NULL,                 -- 团队/大区隔离键
  role         TEXT NOT NULL CHECK (role IN ('admin', 'supervisor', 'viewer')),
  display_name TEXT NOT NULL DEFAULT '',
  active       BOOLEAN NOT NULL DEFAULT TRUE,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_memberships_org_user ON user_memberships (org_id, user_id) WHERE active = TRUE;

-- 2. 门店主数据表（数据驱动，不写死名单；id 稳定主键改名不断链）
CREATE TABLE IF NOT EXISTS stores (
  id          TEXT PRIMARY KEY,
  org_id      TEXT NOT NULL,
  name        TEXT NOT NULL,
  short_name  TEXT NOT NULL,
  supervisor  TEXT NOT NULL DEFAULT '',       -- 督导/分组名称（分析层督导维度汇总键）
  aliases     JSONB NOT NULL DEFAULT '[]'::jsonb,
  sort_order  INTEGER NOT NULL DEFAULT 0,
  active      BOOLEAN NOT NULL DEFAULT TRUE,
  version     INTEGER NOT NULL DEFAULT 1,
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_by  TEXT NOT NULL DEFAULT ''
);

CREATE INDEX IF NOT EXISTS idx_stores_org ON stores (org_id, active, sort_order);

-- 3. 每日台账记录表（唯一约束：(record_date, store_id)）
CREATE TABLE IF NOT EXISTS daily_records (
  id                   TEXT PRIMARY KEY,      -- "${record_date}|${store_id}"
  org_id               TEXT NOT NULL,
  record_date          DATE NOT NULL,
  store_id             TEXT NOT NULL REFERENCES stores(id) ON UPDATE CASCADE,
  store_name_snapshot  TEXT NOT NULL,
  short_name_snapshot  TEXT NOT NULL,
  reported             BOOLEAN NOT NULL DEFAULT FALSE,
  trial_flight         INTEGER NOT NULL DEFAULT 0 CHECK (trial_flight >= 0),
  revisit              INTEGER NOT NULL DEFAULT 0 CHECK (revisit >= 0),
  mystery_drill        INTEGER NOT NULL DEFAULT 0 CHECK (mystery_drill >= 0),
  video_1min           INTEGER NOT NULL DEFAULT 0 CHECK (video_1min >= 0),
  src                  JSONB NOT NULL DEFAULT '{}'::jsonb,    -- 逐指标来源 rule|ai|zero|manual
  manual               JSONB NOT NULL DEFAULT '{}'::jsonb,    -- 人工修正锁 {metric: {value, at}}
  trace                JSONB NOT NULL DEFAULT '{}'::jsonb,    -- 原文溯源片段
  reporter_nickname    TEXT NOT NULL DEFAULT '',
  raw_text             TEXT NOT NULL DEFAULT '',
  note                 TEXT NOT NULL DEFAULT '',
  version              INTEGER NOT NULL DEFAULT 1,
  updated_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_by           TEXT NOT NULL DEFAULT '',
  CONSTRAINT uq_daily_records_date_store UNIQUE (org_id, record_date, store_id)
);

CREATE INDEX IF NOT EXISTS idx_daily_records_date ON daily_records (org_id, record_date);
CREATE INDEX IF NOT EXISTS idx_daily_records_store ON daily_records (org_id, store_id, record_date DESC);

-- 4. 回填打卡状态表
CREATE TABLE IF NOT EXISTS fill_status (
  id          TEXT PRIMARY KEY,               -- "${date}|${metric}"
  org_id      TEXT NOT NULL,
  date        DATE NOT NULL,
  metric      TEXT NOT NULL CHECK (metric IN ('trial_flight', 'revisit', 'mystery_drill', 'video_1min')),
  filled      BOOLEAN NOT NULL DEFAULT FALSE,
  filled_at   TIMESTAMPTZ,
  values_hash TEXT NOT NULL DEFAULT '',
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_by  TEXT NOT NULL DEFAULT ''
);

-- 5. 目标表映射表（支持从真实 xlsx 导入后多端同步切换）
CREATE TABLE IF NOT EXISTS sheet_maps (
  id             TEXT PRIMARY KEY,
  org_id         TEXT NOT NULL,
  provisional    BOOLEAN NOT NULL DEFAULT TRUE,
  source         TEXT NOT NULL DEFAULT 'spec-A.2',
  file_name      TEXT NOT NULL DEFAULT '',
  captured_at    TEXT NOT NULL DEFAULT '',
  header_row     INTEGER NOT NULL DEFAULT 1,
  first_data_row INTEGER NOT NULL DEFAULT 2,
  sheets         JSONB NOT NULL DEFAULT '[]'::jsonb,
  is_active      BOOLEAN NOT NULL DEFAULT TRUE,
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_by     TEXT NOT NULL DEFAULT ''
);

-- 6. 应用配置表（轮次时间、指标词、nick_map、分析层阈值）
CREATE TABLE IF NOT EXISTS app_config (
  org_id     TEXT NOT NULL,
  key        TEXT NOT NULL,
  value      JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_by TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (org_id, key)
);

-- 7. 分析快照表（分析层沉淀结果，可溯源历史周/月复盘口径）
CREATE TABLE IF NOT EXISTS analysis_snapshots (
  id               TEXT PRIMARY KEY,
  org_id           TEXT NOT NULL,
  range_start      DATE NOT NULL,
  range_end        DATE NOT NULL,
  denominator_mode TEXT NOT NULL CHECK (denominator_mode IN ('active_days', 'calendar_days')),
  thresholds       JSONB NOT NULL,
  summary          JSONB NOT NULL,
  supervisor_stats JSONB NOT NULL,
  anomalies        JSONB NOT NULL,
  computed_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  computed_by      TEXT NOT NULL DEFAULT ''
);

CREATE INDEX IF NOT EXISTS idx_analysis_snapshots_range ON analysis_snapshots (org_id, range_start, range_end, computed_at DESC);

-- 8. 同步冲突审计日志表（记录所有人工修正优先裁决与双端自动解析差异）
CREATE TABLE IF NOT EXISTS conflict_logs (
  id                  TEXT PRIMARY KEY,
  org_id              TEXT NOT NULL,
  entity_type         TEXT NOT NULL DEFAULT 'daily_record',
  entity_id           TEXT NOT NULL,
  record_date         TEXT NOT NULL DEFAULT '',
  store_id            TEXT NOT NULL DEFAULT '',
  metric              TEXT NOT NULL DEFAULT '',
  local_value         INTEGER,
  remote_value        INTEGER,
  resolved_value      INTEGER,
  resolution_strategy TEXT NOT NULL,
  reason              TEXT NOT NULL DEFAULT '',
  local_actor         TEXT NOT NULL DEFAULT '',
  remote_actor        TEXT NOT NULL DEFAULT '',
  resolved_at         TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_conflict_logs_time ON conflict_logs (org_id, resolved_at DESC);

-- =============================================================================
-- 行级安全（RLS）配置 —— 严格拒绝匿名访问
-- 说明：请根据 CloudBase PG 实际提供的鉴权函数名（如 auth.uid() 或 current_setting('request.jwt.claim.sub', true)）
--       确认以下 helper 函数；未登录/空 UID 一律返回 NULL，所有策略求值为 FALSE。
-- =============================================================================

CREATE OR REPLACE FUNCTION current_app_uid() RETURNS TEXT
LANGUAGE sql STABLE AS $$
  SELECT NULLIF(COALESCE(
    NULLIF(current_setting('request.jwt.claim.sub', true), ''),
    NULLIF(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub',
    NULLIF(current_setting('app.current_uid', true), ''),
    ''
  ), '');
$$;

CREATE OR REPLACE FUNCTION is_org_member(target_org TEXT) RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT EXISTS (
    SELECT 1 FROM user_memberships
    WHERE user_id = current_app_uid()
      AND org_id = target_org
      AND active = TRUE
  );
$$;

CREATE OR REPLACE FUNCTION can_write_org(target_org TEXT) RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT EXISTS (
    SELECT 1 FROM user_memberships
    WHERE user_id = current_app_uid()
      AND org_id = target_org
      AND active = TRUE
      AND role IN ('admin', 'supervisor')
  );
$$;

CREATE OR REPLACE FUNCTION is_org_admin(target_org TEXT) RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT EXISTS (
    SELECT 1 FROM user_memberships
    WHERE user_id = current_app_uid()
      AND org_id = target_org
      AND active = TRUE
      AND role = 'admin'
  );
$$;

-- 强制开启 RLS（包括表所有者外的所有角色）
ALTER TABLE user_memberships   ENABLE ROW LEVEL SECURITY;
ALTER TABLE stores             ENABLE ROW LEVEL SECURITY;
ALTER TABLE daily_records      ENABLE ROW LEVEL SECURITY;
ALTER TABLE fill_status        ENABLE ROW LEVEL SECURITY;
ALTER TABLE sheet_maps         ENABLE ROW LEVEL SECURITY;
ALTER TABLE app_config         ENABLE ROW LEVEL SECURITY;
ALTER TABLE analysis_snapshots ENABLE ROW LEVEL SECURITY;
ALTER TABLE conflict_logs      ENABLE ROW LEVEL SECURITY;

-- 撤销 public / anon 一切默认权限（CloudBase PG 默认会给 anon 授予 public 表 SELECT），
-- 并收紧 authenticated 至最小必要 DML 权限（无 TRUNCATE/TRIGGER/REFERENCES）
REVOKE ALL ON user_memberships, stores, daily_records, fill_status,
              sheet_maps, app_config, analysis_snapshots, conflict_logs
       FROM PUBLIC, anon, authenticated;

GRANT SELECT, INSERT, UPDATE, DELETE
  ON user_memberships, stores, daily_records, fill_status,
     sheet_maps, app_config, analysis_snapshots
  TO authenticated;
GRANT SELECT, INSERT ON conflict_logs TO authenticated;

-- user_memberships：仅能查看自己所属 org 的成员信息，仅管理员可改成员
CREATE POLICY memberships_read  ON user_memberships FOR SELECT USING (user_id = current_app_uid() OR is_org_admin(org_id));
CREATE POLICY memberships_write ON user_memberships FOR ALL    USING (is_org_admin(org_id)) WITH CHECK (is_org_admin(org_id));

-- daily_records：同 org 成员可读；督导/管理员可插入更新；仅管理员可删除（清空当日）
CREATE POLICY records_select ON daily_records FOR SELECT USING (is_org_member(org_id));
CREATE POLICY records_insert ON daily_records FOR INSERT WITH CHECK (can_write_org(org_id));
CREATE POLICY records_update ON daily_records FOR UPDATE USING (can_write_org(org_id)) WITH CHECK (can_write_org(org_id));
CREATE POLICY records_delete ON daily_records FOR DELETE USING (is_org_admin(org_id));

-- 其余业务表统一策略：成员可读、督导/管理员可写、管理员可删
CREATE POLICY stores_read       ON stores FOR SELECT USING (is_org_member(org_id));
CREATE POLICY stores_write      ON stores FOR INSERT WITH CHECK (can_write_org(org_id));
CREATE POLICY stores_update     ON stores FOR UPDATE USING (can_write_org(org_id)) WITH CHECK (can_write_org(org_id));
CREATE POLICY stores_delete     ON stores FOR DELETE USING (is_org_admin(org_id));

CREATE POLICY fill_read         ON fill_status FOR SELECT USING (is_org_member(org_id));
CREATE POLICY fill_write        ON fill_status FOR INSERT WITH CHECK (can_write_org(org_id));
CREATE POLICY fill_update       ON fill_status FOR UPDATE USING (can_write_org(org_id)) WITH CHECK (can_write_org(org_id));
CREATE POLICY fill_delete       ON fill_status FOR DELETE USING (is_org_admin(org_id));

CREATE POLICY sheetmaps_read    ON sheet_maps FOR SELECT USING (is_org_member(org_id));
CREATE POLICY sheetmaps_write   ON sheet_maps FOR INSERT WITH CHECK (can_write_org(org_id));
CREATE POLICY sheetmaps_update  ON sheet_maps FOR UPDATE USING (can_write_org(org_id)) WITH CHECK (can_write_org(org_id));

CREATE POLICY config_read       ON app_config FOR SELECT USING (is_org_member(org_id));
CREATE POLICY config_write      ON app_config FOR INSERT WITH CHECK (can_write_org(org_id));
CREATE POLICY config_update     ON app_config FOR UPDATE USING (can_write_org(org_id)) WITH CHECK (can_write_org(org_id));

CREATE POLICY snapshots_read    ON analysis_snapshots FOR SELECT USING (is_org_member(org_id));
CREATE POLICY snapshots_insert  ON analysis_snapshots FOR INSERT WITH CHECK (can_write_org(org_id));
CREATE POLICY snapshots_delete  ON analysis_snapshots FOR DELETE USING (is_org_admin(org_id));

CREATE POLICY conflicts_read    ON conflict_logs FOR SELECT USING (is_org_member(org_id));
CREATE POLICY conflicts_insert  ON conflict_logs FOR INSERT WITH CHECK (can_write_org(org_id));
