# 门店运营数据日报 · Hybrid AI 非结构化提取与全景数据看板（公开脱敏演示版）

[![Tests](https://github.com/lilwhich/store-daily-report-demo/actions/workflows/test.yml/badge.svg)](https://github.com/lilwhich/store-daily-report-demo/actions/workflows/test.yml)
![Pure Core](https://img.shields.io/badge/core-20%20pure%20modules-2563eb)
![PWA](https://img.shields.io/badge/PWA-offline%20ready-16a34a)

> **在线体验（零登录、开箱即用）**：https://lilwhich.github.io/store-daily-report-demo/
>
> 本仓库为**公开脱敏演示版**：全部门店、督导姓名、微信昵称、目标表行序与台账数据均为虚构示例；默认运行于浏览器本地 `IndexedDB` + Mock 多端同步模式，首次访问自动灌入 10 天演示数据（含人工修正锁、连续未报异常、数据突变与审计日志）。

---

## 一、界面预览

### 全景数据看板（KPI + 全库状态条）
![全景数据看板总览](./docs/screenshots/02-dashboard.png)

### 门店 × 日期全景矩阵 + 回填打卡进度 + 督导汇总
![门店日期矩阵与双栏汇总](./docs/screenshots/03-dashboard-matrix.png)

### 合并版「门店与发送者映射」（按门店总览 / 按微信名明细 + 批量导入）
![门店与发送者映射合并视图](./docs/screenshots/05-settings-merged.png)

<table>
  <tr>
    <td width="50%">
      <strong>工作台（粘贴解析 → 复核 → 回填）</strong><br/>
      <img src="./docs/screenshots/01-workbench.png" alt="今日工作台" />
    </td>
    <td width="50%">
      <strong>分析与复盘（异常识别 / 督导 / 排行）</strong><br/>
      <img src="./docs/screenshots/04-analysis.png" alt="分析与复盘" />
    </td>
  </tr>
</table>

<p align="center">
  <img src="./docs/screenshots/06-mobile-dashboard.png" alt="移动端 390px 自适应看板" width="260" />
  <br/>
  <sub>移动端 390×844 PWA 自适应布局（底部 5 键导航，零横向溢出）</sub>
</p>

---

## 二、背景与痛点

区域督导每天需要从微信群收集 **26 家门店** 的 **4 项日常运营指标**（试飞、回访、神访演练、1min视频），原有人工流程面临：
- 群聊文本高度非结构化（同行时间、微信三行导出、补报、引用块、中文口语数字、表情/符号/繁体/小型大写微信昵称、只发微信名不报门店名）；
- 手工汇总易出错（重复汇报误累加、`1min视频` 中 `1` 误读为数值、跨周粘贴覆盖周汇总公式）；
- 缺少一屏全量看板、督导维度完成率口径与异常预警闭环。

---

## 三、架构设计：Hybrid AI + 数据中台四层链路

```mermaid
flowchart LR
  A["接入层 (Ingestion)<br/>微信群聊 / xlsx / 截图"] --> B["治理层 (Governance)<br/>18 条清洗与防误匹配规则<br/>Hybrid AI 护栏 · 发送者映射"]
  B --> C["服务层 (Serving)<br/>配置驱动 SheetMap · 纯数值回填<br/>幂等台账 (date, store_id)"]
  C --> D["分析与看板层 (Analytics)<br/>全景矩阵 · 督导汇总 · 3 类预警<br/>6 表 xlsx / CSV 导出"]
  D --> E["多端底座 (CloudBase PG)<br/>8 张表 · RLS 行级权限<br/>离线队列 · 冲突审计 · PWA"]
```

| 层级 | 核心模块（`src/`） | 关键设计 |
|---|---|---|
| **接入层** | `core/split.js` · `core/xlsx.js` | 逐行语法分类状态机切分，兼容微信三行导出、`昵称：内容`、`昵称 12-20 09:30`、引用块隔离与跨年 xlsx 读写 |
| **治理层** | `core/scrub.js` · `core/values.js` · `core/match.js` · `core/sender-mapping.js` · `core/ai.js` | **18 条治理规则**：标签遮蔽保护、防偷守卫、中文口语数字、最长别名匹配、`store_id` 稳定主键、微信名→门店可配置映射（支持改绑留史与批量导入）、**AI 逐指标规则复核与防幻觉护栏** |
| **服务层** | `core/ledger.js` · `core/fill.js` · `core/sheetmap.js` | `(record_date, store_id)` 唯一约束、人工修正锁防静默覆盖、多报取最大值不累加、`sheetmap` 配置驱动（跨周自动分段跳过汇总公式列） |
| **分析与看板** | `core/analysis.js` · `core/dashboard.js` | 双分母完成率口径（`active_days` / `calendar_days`）、督导维度店日加权微平均、连续未报/低完成率/因果基线突变三类预警；全库门店×日期全景矩阵、回填打卡进度、分类审计日志、CSV 与 6 表 `.xlsx` 导出 |
| **多端底座** | `store/idb-repo.js` · `store/cloud-adapter.js` · `cloudbase/schema.sql` | 本地 `IndexedDB` 优先写入 + 离线队列去重 + 「人工修正优先」四象限冲突裁决 + `conflict_logs` 追加审计；PostgreSQL 17 RLS 拒绝匿名读写 |

---

## 四、Hybrid AI 关键取舍（防幻觉与成本控制）

相比直接套壳大模型做文本总结，本项目将**可控计算留给确定性规则引擎，只把模糊语义/视觉交给 LLM**（见 `src/core/ai.js`）：

1. **契约约束消除时间幻觉**：`buildSystemPrompt` 内置 9 条硬约束，**严禁模型输出 `date` 字段**，日期归属完全由 `Asia/Shanghai` 22:00 轮次窗口控制。
2. **逐指标规则仲裁与 `unconsumedPool` 护栏**：`mergeAiWithRules` 对 AI 返回的 `raw` 原文强制重跑规则引擎——规则命中标签时**一律以规则为准**并累计 `autoCorrected`；规则未命中标签时，仅当模型数值存在于原文未消费候选数字池（或视觉截图模式）才放行，拦截模型幻觉与擅自求和。
3. **门店边界校验与漏报兜底**：AI 返回的 `store` 字符串不直接采信，必须回流 `matchStoreForMessage` 校验（名单外/歧义店名强制进待确认区）；同时以全文 `ruleBase` 作为底表，防止模型漏提消息。
4. **Human-in-the-Loop 自学习闭环**：未知发送者进待确认区，人工绑定一次即沉淀至 `sender_mappings` 并同步云端，后续同发送者变为零成本规则直出。

### 离线评测对比（Eval Benchmark）

| 策略 | 字段 Exact Match | 幻觉/求和拦截数 | 人工兜底率 | 平均延迟 / 成本 |
|---|---|---|---|---|
| 纯规则引擎 | *待真实脱敏样本回测补填* | — | *待填* | ~0 ms / 0 |
| 纯 LLM（无护栏） | *待填* | 0 | *待填* | *待填* |
| Hybrid（规则 + LLM + 护栏） | *待填* | *待填* | *待填* | *待填* |

---

## 五、指标字典（核心口径）

| 指标 / Key | 业务定义 | 聚合规则 | 缺报处理 | 默认日目标 |
|---|---|---|---|---|
| 试飞 (`trial_flight`) | 门店当日试飞完成次数 | 同店多报取最大值（不累加） | 未报补 `0`，区分 `reported` 与 `src` | `1`（可调） |
| 回访 (`revisit`) | 门店当日客户回访次数 | 同店多报取最大值（不累加） | 未报补 `0`，区分 `reported` 与 `src` | `1`（可调） |
| 神访演练 (`mystery_drill`) | 当日神秘顾客演练次数 | 同店多报取最大值（不累加） | 未报补 `0`，区分 `reported` 与 `src` | `1`（可调） |
| 1min视频 (`video_1min`) | 1 分钟短视频产出数（保护 `1` 不误取） | 同店多报取最大值（不累加） | 未报补 `0`，区分 `reported` 与 `src` | `1`（可调） |
| 轮次归属 | 固定 `Asia/Shanghai` 22:00 开报 | `[D 22:00, D+1 22:00)` 归同一轮 | 跨零点补报不丢弃 | 偏移 `0` 天 |
| 异常预警 | 连续未报 / 完成率偏低 / 数据突变 | 因果历史基线对比（过滤极小基数噪声） | `active_days` 排除全空白日 | 连续 ≥2 天 / <60% / 波动 ≥50% |

---

## 六、可量化工程指标

- **业务建模**：26 家门店 / 3 个督导组（`10 / 11 / 5`）/ 4 项核心指标 / 27 条真实发送者映射（本演示版全部脱敏替换）
- **质量保障**：核心引擎 `src/core/` **20 个纯函数模块**（零 DOM、零网络、零存储依赖），原生产版 **69 / 69** 自动化测试通过；本公开演示版 **7 / 7** 回归测试由 GitHub Actions 自动运行
- **云端底座**：腾讯云 CloudBase PostgreSQL 17.11 **8 张表** + 严格 **RLS**（显式回收 `anon` 默认 `SELECT` 权限）+ HTTP 云函数透传 JWT 校验 + Network-First **PWA**

---

## 七、本地运行与测试

```bash
# 启动本地静态服务（默认 http://localhost:5173）
npm start

# 运行脱敏演示版自动化测试
npm test
```

> **个人职责说明**：本项目由本人主导需求拆解、18 条数据质量审计规则设计、Hybrid AI 护栏契约、统计口径定义、架构拍板与真实环境验收，开发实现过程中借助 AI 协作完成。
