# GLOSSARY.md — 领域词汇表

> 本文件**只定义领域术语与概念关系**，不写实现细节、不做需求规格或临时草稿。代码、测试与文档中的领域命名应与本文件保持一致。

## 核心术语

**`asOf`（统计基准日）**：
由哨兵仓库判定的最近完整 UTC 自然日（`YYYY-MM-DD`），在 `today - 1 … today - 3` 中取所有哨兵当日 star 计数均大于 0 的最近一天；所有窗口增量与榜单快照均以该日为截止日（含当日）。
_避免混用_：`today`、`generatedAt`、`采集日期`

**哨兵仓库（Sentinels）**：
用于验证 `stargazers/history` 接口可用性与判定 `asOf` 数据完整性的高活跃标杆仓库集合（`react/react`、`torvalds/linux`、`microsoft/vscode`）。
_避免混用_：`样例仓库`、`固定上榜仓库`

**候选集（Candidate）**：
两级漏斗第 1 级产出的待选仓库集合，来源于 Search API（新库与活跃老库）及 Trending 页面，已完成按 `id` 去重与 fork/archived/disabled/黑名单过滤，但尚未拉取 `stargazers/history`。
_避免混用_：`跟踪池`、`榜单`

**跟踪池（Pool / `PoolState`）**：
两级漏斗第 2 级选中的仓库集合，在配额上限内接受逐日 `stargazers/history` 精算，并在 `state/` 中持久化跟踪入池时间、30 日增量与低迷连击天数（`lowStreak`）。
_避免混用_：`候选集`、`榜单仓库`

**账本（Ledger）**：
采集器内部状态文件（`state/ledger.json.gz`），记录近 `ledgerKeepDays`（31）天的粗略 star 总数，仅用于在入池补位阶段估算日均增长；不发布到前端站点。
_避免混用_：`每日序列`、`快照`

**每日序列（Series / `SeriesFile`）**：
单个仓库的连续每日 star 增量数组（公开输出 `series/<id>.json`，末尾为 `asOf`，公开保留 `seriesDays` = 210 天），来源于 GitHub `stargazers/history` 聚合接口。
_避免混用_：`账本`、`累计 star 历史`

**窗口（Window / `WindowKey`）**：
榜单统计时间跨度，固定为 `7 / 14 / 30 / 90 / 180` 个连续 UTC 自然日（`[asOf - w + 1, asOf]`）；每个窗口支持绝对增量（`gain`）、相对增速（`rel`）、加速度（`acc = gain - prevGain`）与新仓库（`createdAt >= asOf - w + 1`）四类榜单视角。
_避免混用_：`自然周`、`自然月`

**快照（Snapshot）**：
某一 `asOf` 日期下五个窗口的榜单结果集（`snapshots/YYYY-MM-DD.json` 及其最新副本 `latest.json`，保留近 `snapshotKeepDays` = 180 天并随过期裁剪同步清理仅被过期快照引用的 `repos.json` 条目与 `series/` 文件），由 `RepoRow` 组成，供前端渲染榜单与历史回看。
_避免混用_：`账本`、`元数据（meta.json）`

**名次变化（`rankDelta`）**：
相对前一日历史快照的名次变化值或 `'NEW'`；仅在各窗口「绝对增量 TopN」内的行上有效，其余行为 `null`。
_避免混用_：`相对增速名次变化`、`加速度名次变化`

## 概念关系

- **两级漏斗流向**：**候选集（Candidate）** 经黑名单过滤、配额裁剪与 **账本（Ledger）** 补位评分后进入 **跟踪池（Pool）**；**跟踪池** 成员拉取 **每日序列（Series）** 后按窗口聚合产出 **快照（Snapshot）**。
- 一个 **快照（Snapshot）** 对应唯一一个 **`asOf`**，包含 5 个 **窗口（Window）** 的 `RepoRow[]`。
- 仓库在 **跟踪池（Pool）** 中按淘汰规则演进：连续 `evict.streakDays` 天 30 日增量低于 `evict.minGain30` 则移出跟踪池。
- **三处数据目录边界**：`data` 孤儿分支保存采集器全量产物（含私有 `state/`）；构建发布时仅将公开数据（不含 `state/`）复制至 `dist/data/`；`web/public/data/` 仅存离线开发样例。

## 已消解的歧义

- `今天 / 当日`：曾易混淆采集运行日与数据完整日；现统一用 **`asOf`** 表示经哨兵确认完整的统计截止日，`today` 仅表示运行时 UTC 日期，`generatedAt` 仅表示快照生成时间戳。
- `历史数据`：曾同时指代历史榜单、单仓曲线与采集台账；现统一用 **快照（Snapshot）** 指代历史某日榜单，**每日序列（Series）** 指代单仓 210 天日增数组，**账本（Ledger）** 指代 `state/` 下仅供补位估算的 31 天粗略 star 台账。
- `仓库池`：曾同时指代扫描结果与精算对象；现统一用 **候选集（Candidate）** 指代第 1 级扫描集合，**跟踪池（Pool）** 指代第 2 级精算与持续跟踪集合。
