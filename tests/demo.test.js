/**
 * 公开脱敏演示版核心链路与安全红线回归测试
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { DEFAULT_METRICS, createDefaultConfig } from '../src/core/constants.js';
import { DEFAULT_STORES_DATA } from '../src/data/default-stores.js';
import { DEFAULT_SHEET_MAP } from '../src/data/default-sheetmap.js';
import { buildDemoSeedData } from '../src/data/demo-seed.js';
import { parseChat, resolvePendingItem } from '../src/core/parser.js';
import { batchImportSenderMappings } from '../src/core/sender-mapping.js';
import { planImport } from '../src/core/ledger.js';
import { analyzeLedger } from '../src/core/analysis.js';
import { buildSingleDayFill } from '../src/core/fill.js';
import { resolveRecordConflict } from '../src/core/sync.js';
import {
  buildDashboardData,
  buildDashboardRecordsCsv,
  buildDashboardWorkbookSheets,
} from '../src/core/dashboard.js';
import { readWorkbookXlsx, writeWorkbookXlsx } from '../src/core/xlsx.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

describe('公开脱敏演示版 · 数据中台四层链路验证', () => {
  it('[demo#01] src/core/ 保持零 DOM / 零网络 / 零存储纯函数纪律', () => {
    const coreDir = path.join(rootDir, 'src', 'core');
    const forbidden = /\b(window|document|localStorage|sessionStorage|indexedDB|fetch|XMLHttpRequest)\b/;
    for (const f of fs.readdirSync(coreDir).filter((x) => x.endsWith('.js'))) {
      const code = fs.readFileSync(path.join(coreDir, f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
      assert.equal(forbidden.test(code), false, `src/core/${f} contains forbidden global`);
    }
  });

  it('[demo#02] 接入+治理层：微信三行格式 / 冒号格式 / 符号昵称 / 防偷守卫 / 最长匹配 / 同店取最大值', () => {
    const { senderMappings } = buildDemoSeedData('2026-12-19');
    const chat = [
      '星耀小王：试飞 5 回访 12 神访演练 1 1min视频 2',
      '星耀小王 22:15 试飞 8 回访 10',
      '^ 22:03 试飞 3 回访 9',
      '^ ^ 22:04 试飞 4 回访 11',
      '云境广场二店 22:10 试飞 6 回访 14 神秘顾客 1 一分钟1MIN视频 2',
      '森屿中心 22:20 完成率90% 用时30分钟 试飞 4 回访 1min视频3',
      '未知昵称Z 22:25 试飞 2 回访 5',
    ].join('\n');

    const res = parseChat(chat, {
      stores: DEFAULT_STORES_DATA,
      metrics: DEFAULT_METRICS,
      senderMappings,
      dataDate: '2026-12-19',
    });
    assert.equal(res.pending.length, 1);
    assert.equal(res.pending[0].nickname, '未知昵称Z');
    assert.equal(res.rows.find((r) => r.store_id === 's01').values.trial_flight, 8); // max(5,8)
    assert.equal(res.rows.find((r) => r.store_id === 's08').values.trial_flight, 4); // ^ 与 ^ ^ 合并
    assert.equal(res.rows.find((r) => r.store_id === 's03').values.video_1min, 2);
    assert.equal(res.rows.find((r) => r.store_id === 's16').values.revisit, 0); // 防偷守卫
    assert.equal(res.rows.find((r) => r.store_id === 's16').values.video_1min, 3);

    const bound = resolvePendingItem(res, res.pending[0].id, { action: 'resolve', storeId: 's04', rememberNick: true }, DEFAULT_STORES_DATA);
    assert.equal(bound.result.pending.length, 0);
  });

  it('[demo#03] 发送者映射批量导入与同名冲突拦截', () => {
    const res = batchImportSenderMappings([], '新店长甲\t星耀A馆\n缺失门店\n新店长甲\t青溪街', DEFAULT_STORES_DATA);
    assert.equal(res.addedCount, 1);
    assert.equal(res.failed.length, 2);
  });

  it('[demo#04] 服务层回填：26 店行序精确对齐，试飞/1min/神访与回访列位差 7 天', () => {
    const seed = buildDemoSeedData('2026-12-19');
    const rec19 = seed.records.filter((r) => r.record_date === '2026-12-19');
    const cards = buildSingleDayFill('2026-12-19', DEFAULT_SHEET_MAP, rec19, DEFAULT_STORES_DATA, []);
    assert.equal(cards.length, 4);
    assert.equal(cards.find((c) => c.metric === 'trial_flight').startCell, 'AF2');
    assert.equal(cards.find((c) => c.metric === 'revisit').startCell, 'Y2');
    for (const c of cards) assert.equal(c.previewRows.length, 26);
  });

  it('[demo#05] 分析层与冲突裁决：三组督导 (10/11/5)、连续未报预警、人工修正优先', () => {
    const seed = buildDemoSeedData('2026-12-19');
    const cfg = createDefaultConfig();
    const report = analyzeLedger({
      records: seed.records,
      stores: DEFAULT_STORES_DATA,
      startDate: '2026-12-10',
      endDate: '2026-12-19',
      config: cfg.analysis,
    });
    assert.equal(report.supervisorSummary.length, 3);
    assert.deepEqual(report.supervisorSummary.map((g) => g.storeCount).sort((a, b) => a - b), [5, 10, 11]);
    assert.ok(report.anomalies.length > 0);

    const rLoc = { id: '2026-12-19|s01', record_date: '2026-12-19', store_id: 's01', reported: true, values: { trial_flight: 14, revisit: 0, mystery_drill: 0, video_1min: 0 }, src: { trial_flight: 'manual' }, manual: { trial_flight: { value: 14, at: '2026-12-19T10:00:00Z' } } };
    const rRem = { id: '2026-12-19|s01', record_date: '2026-12-19', store_id: 's01', reported: true, values: { trial_flight: 20, revisit: 0, mystery_drill: 0, video_1min: 0 }, src: { trial_flight: 'rule' }, manual: {} };
    const merged = resolveRecordConflict(rLoc, rRem);
    assert.equal(merged.merged.values.trial_flight, 14);
    assert.equal(merged.conflicts[0].resolution_strategy, 'manual_wins_local');
  });

  it('[demo#06] 幂等入表与人工锁保护', () => {
    const s = DEFAULT_STORES_DATA[0];
    const base = planImport([], [{ store_id: s.id, values: { trial_flight: 10, revisit: 20, mystery_drill: 1, video_1min: 2 }, src: { trial_flight: 'manual', revisit: 'rule', mystery_drill: 'rule', video_1min: 'rule' }, edited: { trial_flight: true } }], '2026-12-20', DEFAULT_STORES_DATA).nextRecords;
    assert.equal(base.length, 26);
    const reimp = planImport(base, [{ store_id: s.id, values: { trial_flight: 25, revisit: 20, mystery_drill: 1, video_1min: 2 }, src: { trial_flight: 'rule', revisit: 'rule', mystery_drill: 'rule', video_1min: 'rule' } }], '2026-12-20', DEFAULT_STORES_DATA);
    assert.equal(reimp.nextRecords.find((r) => r.store_id === s.id).values.trial_flight, 10);
    assert.equal(reimp.protectedCount, 1);
  });

  it('[demo#07] 全景数据看板：全量跨日聚合、督导筛选、日志分类与 CSV / 6 表 XLSX 导出', async () => {
    const seed = buildDemoSeedData('2026-12-19');
    const cfg = createDefaultConfig();
    const dash = buildDashboardData({
      records: seed.records,
      stores: DEFAULT_STORES_DATA,
      fillStatuses: [],
      senderMappings: seed.senderMappings,
      conflictLogs: seed.conflictLogs,
      analysisSnapshots: [],
      sheetMap: DEFAULT_SHEET_MAP,
      analysisConfig: cfg.analysis,
      rangeMode: 'all',
    });

    assert.equal(dash.range.allDatesCount, 10);
    assert.equal(dash.matrix.rows.length, 26);
    assert.equal(dash.overview.activeMappingCount, 6);
    assert.equal(dash.overview.syncConflictCount, 1);
    assert.equal(dash.overview.mappingAuditCount, 1);
    assert.ok(dash.overview.sheetMapExpiry.minMaxDate);

    const csv = buildDashboardRecordsCsv(dash.filteredRecords);
    assert.equal(csv.startsWith('\uFEFF'), true);
    const sheets = buildDashboardWorkbookSheets(dash);
    assert.equal(sheets.length, 6);
    const parsed = await readWorkbookXlsx(writeWorkbookXlsx(sheets));
    assert.equal(parsed.sheets.length, 6);
  });
});
