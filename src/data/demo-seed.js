/**
 * 公开脱敏演示版 · 首次访问自动灌入 10 天虚构台账、示例发送者映射与冲突审计日志
 * 仅用于简历与作品集在线预览，全部数据均为确定性虚构。
 */

import { DEFAULT_STORES_DATA } from './default-stores.js';
import { addDays } from '../core/date.js';

function pseudoRand(seed) {
  const x = Math.sin(seed * 9301 + 49297) * 233280;
  return x - Math.floor(x);
}

export function buildDemoSeedData(todayStr = '2026-12-19') {
  const stores = DEFAULT_STORES_DATA;
  const records = [];
  const days = 10;

  for (let d = days - 1; d >= 0; d -= 1) {
    const dateStr = addDays(todayStr, -d);
    for (let i = 0; i < stores.length; i += 1) {
      const s = stores[i];
      const seed = (d + 1) * 131 + (i + 1) * 37;
      // 模拟 3 家门店连续未报（触发分析层异常预警）
      const isChronicallyMissed =
        (i === 10 && d <= 3) || (i === 18 && d <= 2) || (i === 23 && d <= 1);
      const isRandomMissed = !isChronicallyMissed && pseudoRand(seed) < 0.1;
      const reported = !isChronicallyMissed && !isRandomMissed;

      const trial = reported ? Math.max(1, Math.round(2 + pseudoRand(seed + 1) * 6)) : 0;
      const revisit = reported ? Math.max(4, Math.round(8 + pseudoRand(seed + 2) * 22)) : 0;
      const drill = reported ? (pseudoRand(seed + 3) > 0.35 ? 1 + Math.floor(pseudoRand(seed + 4) * 2) : 0) : 0;
      const video = reported ? (pseudoRand(seed + 5) > 0.25 ? 1 + Math.floor(pseudoRand(seed + 6) * 3) : 0) : 0;

      // 模拟 1 条数据突变（突增）触发分析层突变检测
      const finalTrial = i === 0 && d === 0 ? 14 : trial;

      records.push({
        id: `${dateStr}|${s.id}`,
        record_date: dateStr,
        store_id: s.id,
        store_name_snapshot: s.name,
        short_name_snapshot: s.short_name,
        reported,
        values: {
          trial_flight: finalTrial,
          revisit,
          mystery_drill: drill,
          video_1min: video,
        },
        src: {
          trial_flight: reported ? (i === 0 && d === 0 ? 'manual' : 'rule') : 'zero',
          revisit: reported ? 'rule' : 'zero',
          mystery_drill: reported ? 'rule' : 'zero',
          video_1min: reported ? 'rule' : 'zero',
        },
        manual: i === 0 && d === 0 ? { trial_flight: { value: 14, at: `${dateStr}T14:20:00Z` } } : {},
        trace: {},
        reporter_nickname: reported ? `示例店长${String(i + 1).padStart(2, '0')}` : '',
        raw_text: reported ? `${s.short_name} 22:0${i % 9} 试飞 ${finalTrial} 回访 ${revisit} 神访演练 ${drill} 1min视频 ${video}` : '',
        note: '',
        version: 1,
        updated_at: `${dateStr}T14:30:00Z`,
        updated_by: 'demo-seed',
      });
    }
  }

  const nowIso = '2026-12-20T09:00:00Z';
  const senderMappings = [
    { id: 'demo_sm_1', sender: '星耀小王', sender_key: '星耀小王', store_id: 's01', active: true, note: '示例映射', created_at: nowIso, updated_at: nowIso, updated_by: 'demo' },
    { id: 'demo_sm_2', sender: '🌟', sender_key: '🌟', store_id: 's02', active: true, note: 'Emoji 昵称示例', created_at: nowIso, updated_at: nowIso, updated_by: 'demo' },
    { id: 'demo_sm_3', sender: 'CloudTwo', sender_key: 'cloudtwo', store_id: 's03', active: true, note: '最长匹配示例', created_at: nowIso, updated_at: nowIso, updated_by: 'demo' },
    { id: 'demo_sm_4', sender: '^', sender_key: '^', store_id: 's08', active: true, note: '符号昵称示例', created_at: nowIso, updated_at: nowIso, updated_by: 'demo' },
    { id: 'demo_sm_5', sender: '^ ^', sender_key: '^ ^', store_id: 's08', active: true, note: '含空格符号昵称示例', created_at: nowIso, updated_at: nowIso, updated_by: 'demo' },
    { id: 'demo_sm_6', sender: 'ᴅᴇᴍᴏ', sender_key: 'ᴅᴇᴍᴏ', store_id: 's22', active: true, note: 'Unicode 小型大写示例', created_at: nowIso, updated_at: nowIso, updated_by: 'demo' },
  ];

  const conflictLogs = [
    {
      id: 'demo_cf_1',
      entity_type: 'daily_record',
      entity_id: `${todayStr}|s01`,
      record_date: todayStr,
      store_id: 's01',
      metric: 'trial_flight',
      local_value: 14,
      remote_value: 9,
      resolved_value: 14,
      resolution_strategy: 'manual_wins_local',
      reason: '人工修正优先：保留本地人工值 14，拦截远端非人工值 9',
      local_actor: 'demo-supervisor-pc',
      remote_actor: 'mobile-peer',
      resolved_at: '2026-12-20T08:12:00Z',
    },
    {
      id: 'demo_cf_2',
      entity_type: 'sender_mapping',
      entity_id: 'demo_sm_2',
      record_date: '2026-12-20',
      store_id: 's02',
      metric: '🌟',
      local_value: null,
      remote_value: null,
      resolved_value: null,
      resolution_strategy: 'mapping_add',
      reason: '新增示例映射：「🌟」→「云境广场」',
      local_actor: 'demo-supervisor-pc',
      remote_actor: 'config',
      resolved_at: '2026-12-20T08:00:00Z',
    },
  ];

  return { records, senderMappings, conflictLogs };
}
