/**
 * 冻结业务常量、指标默认配置、26 家门店种子（spec 附录 A.1）与占位表格映射（spec 附录 A.2）
 * 纯函数/纯数据模块，无任何外部依赖。
 */

export const METRIC_KEYS = Object.freeze([
  'trial_flight',
  'revisit',
  'mystery_drill',
  'video_1min',
]);

export const DEFAULT_METRICS = Object.freeze([
  {
    key: 'trial_flight',
    name: '试飞',
    color: '#2563eb',
    sheetDefaultName: '试飞',
    aliases: ['试飞', '试飞量', '试飞次数'],
  },
  {
    key: 'revisit',
    name: '回访',
    color: '#0891b2',
    sheetDefaultName: '回访',
    aliases: ['回访', '回访量', '回访数'],
  },
  {
    key: 'mystery_drill',
    name: '神访演练',
    color: '#7c3aed',
    sheetDefaultName: '神访演练（看整周的、店铺群）',
    aliases: ['神访演练', '神访', '演练', '神秘访客', '神秘顾客'],
  },
  {
    key: 'video_1min',
    name: '1min视频',
    color: '#ea580c',
    sheetDefaultName: '1min视频',
    aliases: [
      '1min视频',
      '1分钟视频',
      '一分钟1MIN视频',
      '一分钟视频',
      '1MIN视频',
      '1min',
      '1分钟',
      '一分钟',
      '1MIN',
      '1分',
      '一分',
    ],
  },
]);

export const TARGET_KDOCS_LINK = 'https://example.com/demo-online-sheet';

/**
 * spec 附录 A.1：26 家门店种子数据
 * - id 固定为 s01 ~ s26，改名不断链（审计修复 #11）
 * - strong: true 表示明确归属（name / short_name 默认视为 strong；此外 spec §1.1 明文规定 "旗舰MALL = 旗舰店"，故标记 strong: true）
 * - 泛称短词如 "中心城"、"云境广场" 保持 strong: false，单独出现时触发影子歧义进入待确认（审计修复 #5）
 */
const RAW_SEED_STORES = [
  [
    "s01",
    "示例品牌授权体验店(星耀中心A馆)",
    "星耀A馆",
    [
      "!示例品牌授权体验店(星耀中心A馆)",
      "!星耀A馆",
      "SKP示例",
      "星耀中心"
    ]
  ],
  [
    "s02",
    "示例品牌授权体验店(云境广场)",
    "云境广场",
    [
      "!示例品牌授权体验店(云境广场)",
      "!云境广场",
      "云境"
    ]
  ],
  [
    "s03",
    "示例品牌授权体验店(云境广场二店)",
    "云境广场二店",
    [
      "!示例品牌授权体验店(云境广场二店)",
      "!云境广场二店",
      "云境二店"
    ]
  ],
  [
    "s04",
    "示例品牌授权体验店(青溪步行街)",
    "青溪街",
    [
      "!示例品牌授权体验店(青溪步行街)",
      "!青溪街",
      "青溪步行街",
      "青溪"
    ]
  ],
  [
    "s05",
    "示例品牌授权体验店(东城中心城)",
    "东城中心城",
    [
      "!示例品牌授权体验店(东城中心城)",
      "!东城中心城"
    ]
  ],
  [
    "s06",
    "示例品牌授权体验店(创谷科技城)",
    "创谷科技城",
    [
      "!示例品牌授权体验店(创谷科技城)",
      "!创谷科技城",
      "创谷"
    ]
  ],
  [
    "s07",
    "示例品牌授权体验店(悦享荟)",
    "悦享荟",
    [
      "!示例品牌授权体验店(悦享荟)",
      "!悦享荟",
      "悦享"
    ]
  ],
  [
    "s08",
    "示例品牌授权体验店(中央广场)",
    "中央广场",
    [
      "!示例品牌授权体验店(中央广场)",
      "!中央广场",
      "中央"
    ]
  ],
  [
    "s09",
    "示例品牌授权体验店(南湖印象城)",
    "南湖印象城",
    [
      "!示例品牌授权体验店(南湖印象城)",
      "!南湖印象城",
      "南湖印象"
    ]
  ],
  [
    "s10",
    "示例品牌授权体验店(银泰生活馆)",
    "银泰生活馆",
    [
      "!示例品牌授权体验店(银泰生活馆)",
      "!银泰生活馆",
      "银泰"
    ]
  ],
  [
    "s11",
    "示例品牌授权体验店(北城广场)",
    "北城广场",
    [
      "!示例品牌授权体验店(北城广场)",
      "!北城广场",
      "北城"
    ]
  ],
  [
    "s12",
    "示例品牌授权体验店(滨海万象汇)",
    "滨海万象汇",
    [
      "!示例品牌授权体验店(滨海万象汇)",
      "!滨海万象汇",
      "滨海"
    ]
  ],
  [
    "s13",
    "示例品牌授权体验店(山城广场)",
    "山城广场",
    [
      "!示例品牌授权体验店(山城广场)",
      "!山城广场",
      "山城"
    ]
  ],
  [
    "s14",
    "示例品牌授权体验店(西区购物公园)",
    "西区购物公园",
    [
      "!示例品牌授权体验店(西区购物公园)",
      "!西区购物公园",
      "西区公园"
    ]
  ],
  [
    "s15",
    "示例品牌授权体验店(北区旗舰店)",
    "旗舰店",
    [
      "!示例品牌授权体验店(北区旗舰店)",
      "!旗舰店",
      "!旗舰MALL",
      "核心广场"
    ]
  ],
  [
    "s16",
    "示例品牌授权体验店(森屿家居中心)",
    "森屿中心",
    [
      "!示例品牌授权体验店(森屿家居中心)",
      "!森屿中心",
      "森屿"
    ]
  ],
  [
    "s17",
    "示例品牌授权体验店(中心城)",
    "中心城",
    [
      "!示例品牌授权体验店(中心城)",
      "中心城"
    ]
  ],
  [
    "s18",
    "示例品牌授权体验店(立方天地)",
    "立方天地",
    [
      "!示例品牌授权体验店(立方天地)",
      "!立方天地",
      "立方"
    ]
  ],
  [
    "s19",
    "示例品牌授权体验店(北湖花园城)",
    "北湖花园城",
    [
      "!示例品牌授权体验店(北湖花园城)",
      "!北湖花园城",
      "北湖花园"
    ]
  ],
  [
    "s20",
    "示例品牌授权体验店(河畔天街)",
    "河畔天街",
    [
      "!示例品牌授权体验店(河畔天街)",
      "!河畔天街",
      "河畔"
    ]
  ],
  [
    "s21",
    "示例品牌授权体验店(新月天街)",
    "新月天街",
    [
      "!示例品牌授权体验店(新月天街)",
      "!新月天街",
      "新月"
    ]
  ],
  [
    "s22",
    "示例品牌授权体验店(摩尔时尚中心)",
    "摩尔中心",
    [
      "!示例品牌授权体验店(摩尔时尚中心)",
      "!摩尔中心",
      "摩尔"
    ]
  ],
  [
    "s23",
    "示例品牌授权体验店(明湖广场)",
    "明湖广场",
    [
      "!示例品牌授权体验店(明湖广场)",
      "!明湖广场",
      "明湖"
    ]
  ],
  [
    "s24",
    "示例品牌授权体验店(江湾国贸)",
    "江湾国贸",
    [
      "!示例品牌授权体验店(江湾国贸)",
      "!江湾国贸",
      "江湾"
    ]
  ],
  [
    "s25",
    "示例品牌授权体验店(新城吾悦)",
    "新城吾悦",
    [
      "!示例品牌授权体验店(新城吾悦)",
      "!新城吾悦",
      "新城"
    ]
  ],
  [
    "s26",
    "示例品牌体验俱乐部(湖滨路店)",
    "俱乐部",
    [
      "!示例品牌体验俱乐部(湖滨路店)",
      "!俱乐部",
      "体验俱乐部"
    ]
  ]
];

export function parseAliasEntry(rawAlias, shortName = '', fullName = '') {
  if (typeof rawAlias === 'object' && rawAlias !== null) {
    return { text: String(rawAlias.text || '').trim(), strong: Boolean(rawAlias.strong) };
  }
  const s = String(rawAlias || '').trim();
  if (s.startsWith('!')) {
    return { text: s.slice(1).trim(), strong: true };
  }
  const isOfficial = s === shortName || s === fullName;
  return { text: s, strong: isOfficial };
}

export function createSeedStores() {
  return RAW_SEED_STORES.map(([id, name, short_name, aliases], idx) => ({
    id,
    name,
    short_name,
    supervisor: '', // 数据驱动的督导/分组字段（可在设置中按实际分组维护，不在代码里硬编码绑定）
    aliases: aliases
      .map((a) => parseAliasEntry(a, short_name, name))
      .filter((a) => a.text.length > 0),
    sort_order: idx + 1,
    active: true,
  }));
}

/**
 * 分析层默认统计口径与异常阈值（全部可在 UI 调整，定义见《规范.md》§9）
 */
export const DEFAULT_ANALYSIS_CONFIG = Object.freeze({
  denominatorMode: 'active_days', // 'active_days' | 'calendar_days'
  dailyTargets: Object.freeze({
    trial_flight: 1,
    revisit: 1,
    mystery_drill: 1,
    video_1min: 1,
  }),
  consecutiveMissedThreshold: 2,
  lowCompletionThreshold: 0.6,
  mutationRatioThreshold: 0.5,
  mutationMinBaseAvg: 2,
  mutationMinAbsDiff: 3,
  mutationBaselineDays: 7,
  mutationMinHistoryDays: 2,
});

/**
 * spec 附录 A.2 占位行序（仅作拿到目标表 xlsx 前的占位，严禁编造任何日期列号！）
 */
export const SPEC_A2_PLACEHOLDER_ROWS = Object.freeze([
  "示例品牌授权体验店(星耀中心A馆)",
  "示例品牌授权体验店(云境广场)",
  "示例品牌授权体验店(云境广场二店)",
  "示例品牌授权体验店(青溪步行街)",
  "示例品牌授权体验店(东城中心城)",
  "示例品牌授权体验店(创谷科技城)",
  "示例品牌授权体验店(悦享荟)",
  "示例品牌授权体验店(中央广场)",
  "示例品牌授权体验店(南湖印象城)",
  "示例品牌授权体验店(银泰生活馆)",
  "示例品牌授权体验店(滨海万象汇)",
  "示例品牌授权体验店(西区购物公园)",
  "示例品牌授权体验店(北区旗舰店)",
  "示例品牌授权体验店(森屿家居中心)",
  "示例品牌授权体验店(中心城)",
  "示例品牌授权体验店(立方天地)",
  "示例品牌授权体验店(北湖花园城)",
  "示例品牌授权体验店(河畔天街)",
  "示例品牌授权体验店(新月天街)",
  "示例品牌授权体验店(摩尔时尚中心)",
  "示例品牌体验俱乐部(湖滨路店)",
  "示例品牌授权体验店(北城广场)",
  "示例品牌授权体验店(山城广场)",
  "示例品牌授权体验店(明湖广场)",
  "示例品牌授权体验店(江湾国贸)",
  "示例品牌授权体验店(新城吾悦)"
]);

/**
 * 创建占位 SheetMap：provisional = true，date_cols 严格为空对象 {}（绝不编造列号）
 * 四表顺序与 spec §5.2 一致：试飞 / 1min视频 / 回访 / 神访演练
 */
export function createProvisionalSheetMap() {
  const sheetDefs = [
    { metric: 'trial_flight', sheet_name: '试飞' },
    { metric: 'video_1min', sheet_name: '1min视频' },
    { metric: 'revisit', sheet_name: '回访' },
    { metric: 'mystery_drill', sheet_name: '神访演练（看整周的、店铺群）' },
  ];
  return {
    provisional: true,
    source: 'spec-A.2',
    file_name: '未导入目标表（当前为 spec 附录 A.2 占位行序）',
    captured_at: '',
    header_row: 1,
    first_data_row: 2,
    sheets: sheetDefs.map((d) => ({
      metric: d.metric,
      sheet_name: d.sheet_name,
      row_order: [...SPEC_A2_PLACEHOLDER_ROWS],
      date_cols: {},
      max_date: null,
    })),
  };
}

export function createDefaultConfig() {
  return {
    report_start: '22:00',
    date_offset_days: 0,
    zero_fill_metric: true,
    zero_fill_store: true,
    use_llm: false,
    llm: {
      base_url: '',
      api_key: '',
      model: '',
      vision: false,
    },
    metrics: DEFAULT_METRICS.map((m) => ({
      key: m.key,
      name: m.name,
      color: m.color,
      aliases: [...m.aliases],
    })),
    nick_map: {},
    sender_mappings: [],
    sheet_link: TARGET_KDOCS_LINK,
    analysis: {
      ...DEFAULT_ANALYSIS_CONFIG,
      dailyTargets: { ...DEFAULT_ANALYSIS_CONFIG.dailyTargets },
    },
  };
}

/**
 * 工作台一键演示样例聊天记录（涵盖同行时间、微信三行导出、补报最大值、前缀数字、1分钟保护、未知昵称与中心城歧义）
 */
export const SAMPLE_CHAT_TEXT = `旗舰MALL 22:03
试飞 8 回访 30 神访演练 2 1min视频 3

星耀A馆 22:06
试飞 5 回访 18 1min视频 1

青溪街
2026年12月20日 00:08
试飞 5 回访 22 神访演练 1 1min视频 2

青溪街 23:40
试飞 9 回访 20

创谷科技城 22:18
8 试飞 24 回访 神访 1 一分钟1MIN视频 2

森屿中心 22:25
完成率92%，用时30分钟 试飞 4 回访 15 1分钟3

阿杰 22:30
试飞 6 回访 14 1min视频 1

今天大家辛苦了，记得打卡！`;
