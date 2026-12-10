# GithubTrend

GitHub 星标增长趋势榜：每天自动采集，静态站点展示 7 / 14 / 30 / 90 / 180 天窗口的
「绝对增量 / 相对增速 / 加速度 / 新仓库」四类榜单，并可回看历史快照与单个仓库的每日 star 曲线。

> 截图占位：部署完成后把站点截图放到 `docs/screenshot.png` 并在此处引用。
>
> ```markdown
> ![站点截图](docs/screenshot.png)
> ```

## 功能

- **多窗口榜单**：7 / 14 / 30 / 90 / 180 天五个窗口，每个窗口给出绝对增量榜、相对增速榜、加速度榜、新仓库榜。
- **历史回看**：每天生成一份快照（`snapshots/YYYY-MM-DD.json`），前端可切换任意历史日期，并显示相对前一日的名次变化（`rankDelta`，新上榜标 `NEW`）。
- **单仓库趋势**：点击任意仓库打开抽屉，展示每日 star 增量曲线（`series/<id>.json`，210 天）。
- **筛选与排序**：按语言、关键词、榜单类型筛选，支持中英文切换与深浅色主题。
- **全自动**：GitHub Actions 每天 18:07 UTC（北京时间 02:07）采集并发布到 `data` 分支，随后构建并部署到 GitHub Pages；另设 02:23 UTC（北京时间 10:23）备援槽兜底原生 schedule 丢单，并带同日幂等跳过（已覆盖昨日 UTC 日或距上次采集不足 12 小时则直接跳过，零 API 配额浪费）；无需服务器、无需数据库。
- **冷启动友好**：首次运行时没有历史数据，页面会显示冷启动提示而不是报错。

## 数据口径与原理

### 两级漏斗

采集器是一个「先收窄、再精算」的两级漏斗：先用廉价的 Search / Trending 接口把候选面收窄到
配额允许的规模，再用较贵的 history 接口对入池仓库做逐日精算。

```mermaid
flowchart TD
  A["第 1 级 · 候选扫描（Search API）<br/>新库：stars >= 200 且创建 <= 180 天<br/>活跃库：pushed <= 30 天且 stars >= 1000"] --> B["候选集 candidates<br/>按 id 去重 · 排除 fork / archived / disabled · 黑名单过滤"]
  T["Trending 页面<br/>daily / weekly / monthly x 18 种语言"] --> B
  B --> C["第 2 级 · 入池选择 selectPool<br/>1. Trending 命中（按 stars）<br/>2. 已在池成员（按 lastGain30）<br/>3. 补位：账本日增估算，新库用 stars / 年龄<br/>上限 cap = min(poolCap, 剩余 core 配额 - 预留 - 第 2 页预算)"]
  C --> D["逐仓库拉取 stargazers/history<br/>第 1 页约 210 天；增量前 200 名补第 2 页"]
  D --> E["快照 rank<br/>绝对增量 / 相对增速 / 加速度 / 新库<br/>每榜 TopN = 200"]
```

入池后每天还会淘汰：连续 `evict.streakDays`（14）天 30 日增量低于 `evict.minGain30`（30）的仓库出池。

### 每日计数来源

- 每日 star 计数来自 GitHub 聚合接口 `GET /repos/{owner}/{repo}/stargazers/history`（按仓库 id 调用
  `/repositories/{id}/stargazers/history`）。该接口返回按周分组的数据，每组含 `week`（周日 00:00 UTC 时间戳）
  与 `days[7]` 七个每日计数，展平后即得到逐日序列。
- 选择该接口的原因：公共事件流（GH Archive / OSS Insight / ClickHouse `github_events`）的 WatchEvent 供给已大幅缩减，
  用事件流统计会严重失真；逐个 stargazer 回溯又受权限限制。该 history 接口无需鉴权即可读取聚合结果。
- **口径**：所有日期均为 **UTC 自然日**（`YYYY-MM-DD`）。窗口增量 `gain(w)` = `Σ series[asOf - k]`，`k ∈ [0, w)`，
  即包含 `asOf` 当天在内的最近 `w` 个自然日之和。
- **asOf 由哨兵仓库判定**：采集时先对 `sentinels`（`react/react`、`torvalds/linux`、`microsoft/vscode`）做健康检查
  （周数不足 26 直接失败，防止接口语义变更被静默吞掉），再在 `today-1 … today-3` 中取**最近的、所有哨兵当日计数都 > 0** 的日期
  作为 `asOf`。这样保证 `asOf` 当天的数据在 GitHub 侧已经完整，不会把半天数据当成一天。
- 相对增速 `rel = gain / (stars - gain)`，仅当起始 star ≥ `minStartStarsForRel`（100）时计算，否则为 `null`；
  加速度 `acc = gain - prevGain`，`prevGain` 为前一个等长窗口之和，序列覆盖不足时为 `null`；
  新库榜只收录 `createdAt >= asOf - w + 1` 的仓库；`gain <= 0` 的仓库不进任何榜。

### 冷启动说明

- 首次运行没有历史快照：`prevGain`、`acc`、`rankDelta` 均为 `null`，加速度榜为空，名次变化不显示。
- 账本为空时，补位评分退化为「新库 `stars / 年龄`」，老库不参与补位，因此首日入池以 Trending 与新库为主。
- 单个仓库的 history 第 1 页约覆盖 210 天，180 天窗口的 `prevGain` 需要 360 天覆盖，因此首日 180 天窗口的加速度榜
  依赖补抓第 2 页；补抓失败时保留第 1 页结果并记入 `meta.warnings`。
- 站点在 `.data/latest.json` 缺失时（尚未首次采集）会显示加载错误提示，部署流程会用 `::warning::` 明确提示。

### 已知限制

- **候选池规则之外的仓库看不到**：只有满足「创建 ≤ 180 天且 stars ≥ 200」或「最近 30 天有 push 且 stars ≥ 1000」
  的仓库，加上 Trending 页面出现的仓库，才会进入候选集；低 star 的老仓库即使某天突然暴涨也不会上榜。
- **依赖单一接口**：全部每日计数依赖 `stargazers/history`。该接口不可用或语义变更时，采集会失败（哨兵健康检查会先报错），
  页面继续展示上一次成功的数据。
- **Search API 1000 条上限**：单个查询区间命中超过 1000 条时会被截断并写入 `warnings`，极端区间可能漏掉尾部仓库。
- **配额约束**：未鉴权时 core 配额仅 60 次/小时，因此正式采集必须提供 `GH_PAT`；配额不足时采集器会按剩余配额缩小入池规模，
  剩余量连最小规模都不够时直接失败而不是产出残缺数据。

## 部署步骤

1. **创建公开仓库并推送**：新建一个 public 仓库，把本项目推送上去（默认分支 `main`）。
   仓库必须是公开的，否则 GitHub Pages 与公开仓库的 API 读取都会受限。
2. **创建 fine-grained PAT**：GitHub → Settings → Developer settings → Personal access tokens → Fine-grained tokens → Generate new token。
   *Repository access* 选择 **Public repositories (read-only)** 即可，无需任何其他权限；
   公开仓库的 `stargazers/history` 与 Search 接口只需要只读访问。
3. **添加仓库 Secret**：仓库 → Settings → Secrets and variables → Actions → **New repository secret**，
   名称填 `GH_PAT`，值填上一步的 token。
4. **启用 Pages**：仓库 → Settings → Pages → *Build and deployment* → Source 选择 **GitHub Actions**。
5. **手动触发首次采集**：仓库 → Actions → `pipeline` → **Run workflow**（`workflow_dispatch`）。
   首次运行时 `data` 分支不存在，采集步骤会跳过 checkout 并新建该分支；部署步骤会提示尚无数据。
   采集成功后可在 Actions 中重新运行一次（或等待次日 18:07 UTC（北京时间 02:07）的定时任务）完成首次发布。
6. **访问站点**：`https://<user>.github.io/<repo>/`。

之后每天主槽 18:07 UTC（北京时间 02:07）+ 备援槽 02:23 UTC（北京时间 10:23）自动采集并部署，带同日幂等跳过。流水线还带两道 keepalive 保险：重新 enable 定时工作流，
以及当 `main` 最新提交超过 50 天时推送一个空提交，防止公开仓库长期无活动导致 cron 被停用。

## 本地开发

环境：Node.js 版本见 `.nvmrc`（24），Windows PowerShell 下请使用 `npm.cmd` / `npx.cmd`。

```powershell
npm.cmd ci                 # 安装依赖
npm.cmd run sample         # 生成离线示例数据到 web/public/data（无需网络）
npm.cmd run dev            # 启动 Vite 开发服务器
npm.cmd test               # vitest 全量测试（测试中禁止真实网络访问）
npm.cmd run lint           # ESLint
npm.cmd run typecheck      # tsc + vue-tsc 类型检查
npm.cmd run build          # 类型检查 + 生产构建到 dist/
```

小规模真实采集（消耗 GitHub API 配额，建议先小样本验证）：

```powershell
$env:GH_PAT='<你的 token>'; npm.cmd run collect -- --out .data --limit 50
```

`--out` 必填；`--limit N` 会把候选池与各项预留配额按 N 缩放；`--dry-run` 只跑流程不写盘；`--today YYYY-MM-DD` 固定基准日期（调试用）。
采集结果目录结构与 `data` 分支一致：`meta.json`、`latest.json`、`repos.json`、`snapshots/`、`series/`、`state/`（`state/` 仅供采集器续跑，不发布到站点）。

## 配置调参

所有阈值集中在 `shared/config.ts`（`as const` 导出，采集器与前端共用类型）：

| 键 | 默认值 | 含义 |
| --- | --- | --- |
| `topN` | 200 | 每个窗口、每类榜单保留的仓库数 |
| `newRepoMaxAgeDays` | 180 | 「新库」候选规则：创建时间距 `asOf` 不超过该天数 |
| `newRepoMinStars` | 200 | 「新库」候选规则：star 数下限 |
| `activePushedDays` | 30 | 「活跃老库」候选规则：最近 push 距 `asOf` 不超过该天数 |
| `activeMinStars` | 1000 | 「活跃老库」候选规则：star 数下限 |
| `poolCap` | 4000 | 单轮入池仓库数上限（实际还受剩余 core 配额约束） |
| `coreReserve` | 600 | 为后续步骤预留的 core 配额（按 `--limit` 缩放） |
| `page2TopN` | 200 | 额外补抓 history 第 2 页的仓库数（按 180 天增量排序） |
| `evict.minGain30` | 30 | 淘汰阈值：30 日增量低于该值记一次「低迷」 |
| `evict.streakDays` | 14 | 淘汰条件：连续低迷天数达到该值则出池 |
| `minStartStarsForRel` | 100 | 计算相对增速所需的最小起始 star 数 |
| `ledgerKeepDays` | 31 | 账本保留天数（用于估算日增） |
| `seriesDays` | 210 | `series/<id>.json` 输出的天数 |
| `trendingLanguages` | 17 种语言 + 空字符串 | 抓取 Trending 页面的语言列表（空字符串表示「全部语言」） |
| `trendingSince` | daily / weekly / monthly | 抓取 Trending 页面的时间范围 |
| `sentinels` | react/react、torvalds/linux、microsoft/vscode | 判定 `asOf` 与接口健康检查的哨兵仓库 |
| `concurrency` | 6 | history 抓取并发数 |
| `maxFailureRatio` | 0.2 | 序列抓取失败比例超过该值则整轮失败 |
| `trendingExtraFetchCap` | 400 | Trending 命中但不在候选集时，补抓仓库详情的上限 |
| `searchMinIntervalMs` | 2100 | Search API 最小请求间隔（对应 30 次/分钟限额） |
| `maxRateLimitWaitMs` | 3900000 | 触发限流后最长等待时间，超出则抛错 |

## 黑名单

`config/blocklist.json` 用于把指定仓库或整个 owner 排除在榜单之外（大小写不敏感匹配）：

```json
{
  "repos": ["owner/repo"],
  "owners": ["some-owner"]
}
```

黑名单在入池阶段生效（`isEligible`），因此被拉黑的仓库不会消耗 history 配额。

## 目录结构

```
collector/            采集器（Node + tsx）
  index.ts            CLI 入口（--out / --limit / --dry-run / --today）
  run.ts              采集主流程（配额预检 → 哨兵 → 扫描 → 入池 → 序列 → 快照 → 写盘）
  store.ts            原子写盘与状态读取（state/ 账本与池状态）
  windows.ts          日期工具、history 展平、窗口增量、asOf 判定
  pool.ts             入池选择与淘汰
  rank.ts             榜单快照构建
  ledger.ts           每日 star 账本与日增估算
  trending.ts         Trending 页面解析
  github/             client（限流退避）/ search / repo / history
  sample.ts           离线示例数据生成
shared/               前后端共享的 config 与类型
web/                  Vue 3 + Vite 前端（ECharts、vue-i18n、vue-router）
tests/                vitest 用例与 fixture
config/blocklist.json 黑名单
.github/workflows/    pipeline.yml（采集 + 部署）
```

## License

[MIT](./LICENSE) © 2026 GithubTrend contributors

---

## English summary

GithubTrend is a fully static GitHub star-growth dashboard. A scheduled GitHub Actions workflow
(`pipeline.yml`, primary slot 18:07 UTC / 02:07 Beijing time plus a backup slot at 02:23 UTC / 10:23 Beijing
time with same-day idempotent skip) collects daily star counts from the aggregated
`stargazers/history` endpoint, publishes them to a `data` branch, then builds the Vue app and
deploys it to GitHub Pages. The site shows 7 / 14 / 30 / 90 / 180-day leaderboards by absolute
gain, relative growth, acceleration and new repositories, with historical snapshots and per-repo
daily curves. Setup only needs a public repository, a read-only fine-grained PAT stored as the
`GH_PAT` secret, and Pages set to GitHub Actions. Licensed under MIT.
