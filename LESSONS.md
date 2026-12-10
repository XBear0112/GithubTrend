# LESSONS.md — 项目教训库

> 由 Agent 维护。每次踩坑都要留下「现象 → 根因 → 修复 → 预防」四要素，让同一个坑不再被踩第二次。本文件随项目提交，仅记录本项目特有教训。

## 检索约定

- 每个新任务**开始前**先检索本文件（按模块名 / 关键字），命中项的「预防」直接进入本次检查清单。
- 「影响范围」字段用于按模块定位，是检索的主要维度。
- 条目只增不删；问题真正解决后将「状态」标为 `已闭环`。
- 同一根因出现**第 2 次**，必须升级为自动化防线（测试 / 断言 / Linter / Hook / 脚本），并在条目中注明自动化防线位置。

## 条目模板

每条独立成节，按下列格式填写：

```markdown
### [YYYY-MM-DD] 简短标题

- **状态**：待闭环 | 已闭环
- **现象**：客观描述观察到的错误、触发方式与影响范围
- **根因**：第一性原理层面的因果链——为什么必然错（不写「忘了」「手滑」）
- **修复**：本次采取的具体动作，标注 `文件:行`
- **预防**：可复用的规则或自动化防线，能被下次直接执行
- **影响范围**：涉及的模块、命令、场景关键字
```

---

<!-- 在此下方按时间顺序追加条目 -->

### [2026-12-04] 基于事件流（GH Archive / OSS Insight / ClickHouse github_events）的 Star 统计已失真

- **状态**：已闭环（方案设计阶段规避）
- **现象**：调研数据源时实测：`api.ossinsight.io/v1/trends/repos` 返回空，`data_quality.status=unavailable`，自述 2026-03-01 起事件捕获降至基线约 0.3%；`play.clickhouse.com` 的 `github_events` 中 WatchEvent 月量由 2025-09 的约 363 万跌至 2026-11 的约 20 万；GH Archive 单小时文件仅约 3.9MB。
- **根因**：上述三者都依赖 GitHub 公共事件流（public events firehose），而上游公共事件流供给大幅缩减 → 下游任何「数 WatchEvent」的统计必然严重低估且排序变成噪声。另：GitHub 2026 年中把 `/repos/{o}/{r}/stargazers`（含 `starred_at`）限制为仅仓库管理员/协作者可用，未授权请求实测返回 401，逐个 stargazer 回溯的老方法同样失效。
- **修复**：改用 GitHub 隐私安全的聚合接口 `GET /repos/{owner}/{repo}/stargazers/history`（实测 2026-12-04：无需鉴权返回 200，每页 30 周、含每日 `days[7]` 明细，第一页即覆盖约 210 天 ≥ 180 天窗口）。
- **预防**：任何 Star 增长统计方案，选型前必须先实测数据源近 3 个月的数据量趋势与可访问性，不得凭「业内常用 GH Archive / OSS Insight」的印象选型；实现中对数据源做健康检查（例如单仓库 history 接口状态码与周数断言）。
- **影响范围**：数据源选型、采集器（collector）、stargazers、GH Archive、OSS Insight、ClickHouse、star history

### [2026-12-04] GitHub API 未鉴权限额仅 60 次/小时，调研时极易耗尽

- **状态**：待闭环（实现阶段需使用 Token）
- **现象**：调研时几次探测后 `X-RateLimit-Remaining` 已从 60 降至 12。
- **根因**：未带 Token 的 REST 请求按 IP 计限额，核心限额 60/h；批量采集候选仓库（成百上千个）必然在数分钟内触顶。
- **修复**：实现阶段采集器必须读取 `GITHUB_TOKEN`（认证后 5000/h，Search API 30/min），并按 `X-RateLimit-Remaining/Reset` 自适应退避。
- **预防**：采集器启动时先调用 `/rate_limit` 估算本轮配额是否足够，不足则降级（缩小候选池）而非半途失败；测试中 mock GitHub API，不打真实接口。
- **影响范围**：采集器、GitHub REST API、Search API、rate limit、GITHUB_TOKEN
- **复发记录**：2026-12-04 16:04 准备测试 fixture 时再次触发 403 `API rate limit exceeded`（同一根因第 2 次）。按 §2.4 升级为自动化防线：① 采集器启动时必须调用 `/rate_limit` 预检并据此缩池（`collector/github/client.ts`）；② 所有单测通过注入 `fetch` 使用 fixture，测试中出现真实网络请求即失败（vitest setup 中把全局 `fetch` 替换为抛错的桩）。

### [2026-12-04] Windows PowerShell 下 `npm` 被执行策略拦截

- **状态**：已闭环
- **现象**：在 Agent 的 PowerShell 会话中执行 `npm test` 报 `npm.ps1 cannot be loaded because running scripts is disabled on this system`，命令未执行。
- **根因**：PowerShell 解析 `npm` 时优先命中 `C:\Program Files\nodejs\npm.ps1`；本机执行策略为 Restricted/AllSigned，禁止运行 `.ps1` → 必然失败。`npm.cmd` 是批处理文件，不受执行策略约束。
- **修复**：所有命令改用 `npm.cmd`（如 `npm.cmd test`、`npm.cmd run lint`），不修改系统执行策略（属于环境边界，不擅自变更）。
- **预防**：在 Windows PowerShell 中一律写 `npm.cmd` / `npx.cmd`；AGENTS.md §5「项目事实」中注明。
- **影响范围**：npm、npx、PowerShell、Windows、本地验证命令

### [2026-12-04] 断言抛错必须包裹为函数（MiniMax R1 自查发现）

- **状态**：已闭环
- **现象**：`expect(detectAsOf(...)).toThrow()` 测试失败——异常在求值实参时就抛出，未被 `toThrow` 捕获。
- **根因**：`expect(x)` 先求值 `x`；`toThrow` 只能捕获它自己调用的函数内部抛出的异常，因此必须传入函数。
- **修复**：改为 `expect(() => detectAsOf(...)).toThrow(...)`（`tests/windows.test.ts`）。
- **预防**：所有抛错断言统一写 `expect(() => fn()).toThrow(ErrorType)`；涉及「分组顺序 + 截断」的期望值必须按规则逐项重新推导，不凭直觉写。
- **影响范围**：vitest、测试编写、toThrow

### [2026-12-04] 注入型配置参数不要用 `Pick<typeof config>`（MiniMax R2 自查发现）

- **状态**：已闭环
- **现象**：R2 首轮 `npm test`/typecheck 出现 5 个失败：测试无法向 `sweep`/`fetchTrending` 注入小配置；假 fetch 形参使用不存在的 `RequestInfo` 类型；目录树字节比对时直接 `JSON.parse` base64 文本。
- **根因**：`shared/config.ts` 以 `as const` 导出，`Pick<typeof config, ...>` 把每个键锁成字面量类型（如 `poolCap: 4000`），任何其他值都无法赋值；`@types/node` 只暴露 `RequestInit/Response/Headers`，没有 DOM 的 `RequestInfo`。
- **修复**：`collector/github/search.ts` 的 `SearchConfig`、`collector/trending.ts` 的 `TrendingConfig` 改为显式结构化 interface；假 fetch 形参用 `unknown` 再 `as typeof fetch`；`tests/store.test.ts` 增加显式解码。
- **预防**：接受配置注入的函数一律声明结构化 interface（`number`/`readonly string[]`），不要 `Pick` 一个 `as const` 对象；Node 侧测试不要引用 DOM-only 类型。
- **影响范围**：shared/config.ts、collector 配置注入、vitest 假 fetch、TypeScript as const

### [2026-12-04] 选池配额按预检快照计算会高估剩余量（R2 独立审查发现）

- **状态**：已闭环（R2 Round 2 返工）
- **现象**：`collector/run.ts` 用 `/rate_limit` 预检时的 `core.remaining` 计算池上限，但之后的健康检查与 trending 补抓已消耗最多 ~403 次；同时 `--limit` 小规模运行时仍预留固定 600+200 次，未鉴权（60 次/h）冒烟必然抛 `RateLimitError`。
- **根因**：配额是随时间单调消耗的资源，「预检值」只在预检时刻成立；任何在预检之后、使用之前发生的请求都必须扣除。固定常量预留与运行规模无关，规模缩小时预留反而大于总配额。
- **修复**：剩余量 = `quota.core.remaining - client.calls.core`；预留与第 2 页预算按 `min(常量, limit)` 缩放（`collector/run.ts` 第 8/10 步）。
- **预防**：凡是「预检 → 后续消耗」的配额逻辑，计算时必须用「预检值 − 已用计数」；常量预留须随运行规模缩放，并为最小规模（未鉴权 + `--limit`）写回归测试。
- **影响范围**：collector/run.ts、rate limit、选池 cap、--limit 冒烟

### [2026-12-06] 前端抽屉焦点时机、异步竞态与 CSS 变量读取时序（R3 独立审查发现）

- **状态**：已闭环（R3 Round 2 返工）
- **现象**：R3 首轮审查发现 5 处运行时隐患：① `<RepoDrawer>` 常驻挂载但内部用 `v-if="row"`，打开抽屉时 `onMounted` 不会触发焦点移入且关闭时仍监听全局 Esc；② 快速切换仓库或历史日期时，旧异步响应晚到会覆盖新状态；③ `useTheme` 默认 `flush: 'pre'` 更新 `data-theme`，与 `StarChart` 同帧读取 `getComputedStyle` 存在竞争，且未监听 `locale`；④ `FilterBar` 卸载未清理防抖 `setTimeout`；⑤ `loadBase()` 失败后继续调 `loadSnapshot()` 会覆盖清空 `error`。
- **根因**：Vue 生命周期与响应式调度边界未对齐——组件常驻时「显现」是 prop 变更而非 mount；多异步请求天然乱序返回；DOM 属性副作用在默认异步 flush 下晚于或无序于同帧子组件读取。
- **修复**：`RepoDrawer.vue` 改用 `watch(() => props.row)` + `nextTick` 聚焦并判断 `props.row !== null`；`App.vue` / `useData.ts` 用单调递增序号 `seriesSeq`/`snapSeq` 丢弃过期响应；`useTheme.ts` 设 `flush: 'sync'`；`StarChart.vue` 监听 `locale` 并改用 `windowStartIndex`；`FilterBar.vue` 在 `onBeforeUnmount` 清理定时器；`loadBase()` 返回 `boolean` 阻断后续清空错误。
- **预防**：凡是常驻挂载但内部条件渲染的弹层/抽屉，焦点与快捷键必须绑定可见状态而非 `onMounted`；凡是依赖切换的异步加载必须带单调序号或 `AbortController`；凡是依赖 `getComputedStyle` 读主题变量的组件，主题 DOM 写入须用 `flush: 'sync'`。
- **影响范围**：web/src/App.vue、RepoDrawer.vue、StarChart.vue、FilterBar.vue、useData.ts、useTheme.ts

### [2026-12-06] Windows 下 Vite 默认 `localhost` 绑定导致浏览器 `ERR_CONNECTION_REFUSED`

- **状态**：已闭环
- **现象**：运行 `npx.cmd vite --port 5173`（或 `vite preview`）打印 `Local: http://localhost:5173/`，但浏览器与本地探测访问 `http://localhost:5173/` 均报 `ERR_CONNECTION_REFUSED`。
- **根因**：Windows 下 Node/Vite 未传 `--host` 时按系统 DNS 解析 `localhost`，可能仅监听 IPv6 `::1` 或仅监听 IPv4 `127.0.0.1`，而客户端解析到另一地址族 → 连接被拒。
- **修复**：本地预览/验证显式指定 `--host 127.0.0.1` 并访问 `http://127.0.0.1:5173/`，验证立即通过。
- **预防**：Windows 本地启动 Vite 供自动化测试或浏览器子代理访问时，统一加 `--host 127.0.0.1` 并使用 `http://127.0.0.1:<port>/`。
- **影响范围**：vite、vite preview、Windows、localhost、浏览器验证

### [2026-12-06] 负向断言必须配合抽取正向断言（R4 独立审查发现）

- **状态**：已闭环（R4 Round 2 返工）
- **现象**：`tests/workflow.test.ts` 的 `runBlocks()` 把 YAML 块标量 `run: |` 当作单行内容 `'|'` 收集，导致「脚本内不含 `${{`」的负向断言实际上从未检查多行脚本体，却始终通过。
- **根因**：只做「不存在违规字符」的负向断言而未校验「目标文本确实被抽取出」，当解析器静默失效时断言退化为恒真（tautology）。
- **修复**：`tests/workflow.test.ts` 识别 YAML 块标量指示符 `/^[|>][+-]?\d*$/`，并新增正向回归用例断言多行脚本体确实包含 `git push -f` 与 `dist/data/`。
- **预防**：所有基于文本/正则抽取的负向安全断言，必须附带「抽取结果确实命中预期片段」的正向断言。
- **影响范围**：tests/workflow.test.ts、YAML 静态检查、负向断言

### [2026-12-06] PowerShell 内联 `node -e` 复杂脚本会被引号与转义破坏

- **状态**：已闭环
- **现象**：`git show FETCH_HEAD:repos.json | node -e "…"` 首次成功，第二次在脚本含 `'\t'` 与多层引号时报 `SyntaxError: Invalid or unexpected token`，退出码 1。
- **根因**：PowerShell 字符串转义（反引号）、双引号边界与工具层传参三层叠加，脚本里只要出现制表符或引号组合，实际执行的字符串就与源码不再一致。
- **修复**：把脚本写入 `$env:TEMP\*.mjs`（PowerShell 单引号 here-string `@'…'@` 原样保留），再用 `node <文件>` 执行。
- **预防**：PowerShell 下需要多行或含引号/转义的 node 脚本，一律写临时 `.mjs`/ `.cjs` 文件执行，禁止内联 `node -e`；仅无引号的单行探测命令可内联。
- **影响范围**：PowerShell、node -e、命令行引号、数据统计脚本

### [2026-12-06] 被 tests 导入的前端模块不能直接 import JSON（node 侧 tsconfig 为 NodeNext）

- **状态**：已闭环
- **现象**：`web/src/lib/desc.ts` 中 `import zhMap from '../../../config/descriptions.zh.json'` 触发 `TS1543: Importing a JSON file into an ECMAScript module requires a 'type: "json"' import attribute when 'module' is set to 'NodeNext'`。
- **根因**：`tsconfig.node.json`（module NodeNext）包含 `tests/**/*.ts`，测试导入 `web/src/lib/*` 会把这些文件拉进 node 侧类型检查；NodeNext 对 JSON 模块强制要求导入属性，而 `tsconfig.web.json`（Bundler）不需要，两侧约束无法同时满足。
- **修复**：逻辑与数据分离——`web/src/lib/desc.ts` 只接收映射参数；JSON 导入隔离到仅前端引用的 `web/src/lib/descMap.ts`；映射文件校验测试改用 `readFileSync` + `JSON.parse`（`tests/web/desc.test.ts`）。
- **预防**：任何会被 `tests/**` 导入的前端模块都不得直接 import JSON 或其他静态资源；需要时放进只被组件引用、不被测试导入的模块，或在测试里用文件读取。
- **影响范围**：tsconfig.node.json、tsconfig.web.json、web/src/lib、tests/web、JSON 导入、NodeNext

### [2026-12-06] Vue 模板 `:title` 等 DOM 属性绑定不接受 null

- **状态**：已闭环
- **现象**：`RepoTable.vue` 中 `:title="descOf(row)"`（返回 `string | null`）报 `TS2322: Type 'string | null' is not assignable to type 'string | undefined'`。
- **根因**：DOM 属性类型为 `string | undefined`，`null` 不在联合类型内；可空值必须先归一。
- **修复**：`descOf` 返回 `descriptionOf(...) ?? undefined`（`web/src/components/RepoTable.vue`）。
- **预防**：绑定 `title` / `alt` / `aria-*` 等 DOM 属性的表达式统一用 `?? undefined` 归一，不要直接传可空值。
- **影响范围**：Vue 模板、DOM 属性类型、RepoTable.vue

### [2026-12-06] 会话浏览器截图在长列表页面上超时，且失败后该标签页持续无响应

- **状态**：待闭环（截图能力本身未修复，仅有规避方案）
- **现象**：对渲染 200 行表格的 `http://127.0.0.1:5173/` 调用 `screenshot` 连续两次 90s 超时（`Timed out after 90s waiting for the browser (screenshot)`），随后同一标签页的 `evaluate` / `page_health` 也全部 90s 超时；`tab_close` + `tab_open` 新开标签页后 `evaluate` 立即恢复正常。
- **根因**：截图走浏览器扩展的整页捕获路径，在 DOM 很大时超时；超时后该标签页的调试通道处于挂起状态，后续所有调用都排队等待同一通道，因此表现为「整个标签页死了」而不是单次调用失败。
- **修复**：放弃截图，改用 `evaluate` 做 DOM 断言（`clientHeight` / `scrollHeight` / `getComputedStyle` / `getAttribute('title')`）完成布局与悬停属性验证；标签页无响应时直接 `tab_close` 再 `tab_open`。
- **预防**：验证页面行为优先用 `evaluate` 断言而非截图；一旦某个浏览器调用 90s 超时，不要在同一标签页上继续重试其他调用，先换新标签页。
- **影响范围**：会话浏览器、screenshot、evaluate、tab_close、长列表页面验证

### [2026-12-06] 本机未配置 git 身份导致 commit 失败，而 push 仍返回成功

- **状态**：已闭环
- **现象**：`git commit` 报 `Author identity unknown … fatal: unable to auto-detect email address (got '15482@David_Laptop.(none)')`，退出码 128；紧接着的 `git push origin main` 却输出 `Everything up-to-date` 且退出码 0，远程 HEAD 仍停在旧提交。
- **根因**：仓库级与全局都没有 `user.name` / `user.email`，git 无法从主机名推断可用身份；push 的成败只取决于「是否有新提交可推」，没有新提交时它必然返回成功，于是「commit 失败 + push 成功」看起来像已完成。
- **修复**：经用户确认后写入仓库级 `git config user.name / user.email`（沿用现有提交作者 `XBear0112 <XBear0112@users.noreply.github.com>`，不改全局），再 commit + push。
- **预防**：任何 commit 前先执行 `git config --get user.email` 确认身份；push 之后必须用 `git ls-remote --heads origin <branch>` 与本地 HEAD 比对，确认远端确实前进，不能只看 push 的退出码。
- **影响范围**：git commit、git push、Windows、提交身份、发布流程

### [2026-12-08] 同 job 内串联 `upload-pages-artifact` 与 `deploy-pages` 触发最终一致性竞态

- **状态**：已闭环（run `#8` / `47967642912` 远端实测验证通过：`Upload Pages artifact` `02:03:32Z` 完成，`deploy` job 于 `02:03:41Z` 执行 `Deploy to GitHub Pages` 间隔 9s 成功部署）
- **现象**：2026-12-07 定时运行（run #5, id `47784024232`）中，`collect` 成功更新 `data` 分支，`deploy` job 的 `Upload Pages artifact` 在 `09:23:21Z` 成功完成（GitHub API 可查到 artifact `id=16044509421`, `name=github-pages`, `size=1158020`），紧随其后在同一秒（`09:23:21Z`）启动的 `actions/deploy-pages@v4` 抛出 `No artifacts named "github-pages" were found for this workflow run`（`Found 0 artifact(s)`）导致部署失败。
- **根因**：`actions/deploy-pages`（v4 与 v5 源码 `src/internal/api-client.js` 一致）的 `getArtifactMetadata()` 仅调用一次 `DefaultArtifactClient.listArtifacts()`（Twirp `ArtifactService/ListArtifacts`），**无任何重试**；而 `actions/upload-artifact@v4` 完成写入与 `ListArtifacts` 索引可见之间存在后端最终一致性延迟（数百毫秒至秒级）。两者放在同一 job 的相邻步骤时，步骤切换间隔仅毫秒级，只要索引延迟略大于切换时间就必然查到 0 个 artifact 而失败。同时，单 job 结构还会导致点击「Re-run failed jobs」时在同一 workflow run 内再次上传同名 artifact，触发 `Multiple artifacts named "github-pages" were unexpectedly found` 二次死锁。
- **修复**：将 `.github/workflows/pipeline.yml`（lines 103–168）的单 `deploy` job 拆分为独立 `build`（`needs: collect`，`contents: read`，构建并执行 `upload-pages-artifact@v3`）与 `deploy`（`needs: build`，`pages: write` + `id-token: write`，仅执行 `configure-pages@v5` 与 `deploy-pages@v4`）；在 `tests/workflow.test.ts`（lines 44–57, 108–130）新增 job 级隔离回归测试，锁定两者不得再合回同一 job。
- **预防**：凡使用 GitHub Pages Actions 部署的工作流，一律将「构建 + `upload-pages-artifact`」与「`deploy-pages`」拆分为两个通过 `needs:` 串联的独立 job，并在 `tests/workflow.test.ts` 中通过 job 块正/负向断言持续门禁（同时实现 `npm ci` 与 `pages: write`/`id-token: write` 的最小权限隔离）。
- **影响范围**：.github/workflows/pipeline.yml、tests/workflow.test.ts、GitHub Pages、upload-pages-artifact、deploy-pages、Actions artifact 最终一致性

### [2026-12-08] GitHub Actions `needs` 链中默认 `success()` 会跨层传递祖先 job 的 `skipped` 状态

- **状态**：已闭环（run `#8` / `47967642912` 远端实测 `push` 事件下 `collect=skipped`、`build=success`、`deploy=success`）
- **现象**：run `#7`（id `47963989688`, `push`, `ef35545`）整体显示 `success`，但展开 job 明细发现 `collect` 为 `skipped`、`build` 为 `success`（已上传 `github-pages` artifact），而 `deploy`（声明了 `needs: build` 且无显式 `if`）被静默标记为 `skipped` 未执行部署。
- **根因**：GitHub Actions 对无显式 `if:` 的 job 自动套用 `if: success()`，该状态检查沿 `needs` 依赖图回溯**全部传递祖先**而非仅看直接父 job。因此 `collect (skipped) -> build (always() -> success) -> deploy (默认 success())` 链条中，`collect` 的 `skipped` 会跨过成功的 `build` 继续传递到 `deploy`，导致 `deploy` 必然被跳过。
- **修复**：在 `.github/workflows/pipeline.yml`（lines 151–158）为 `deploy` job 显式增加 `if: ${{ !cancelled() && needs.build.result == 'success' }}`（使用 `!cancelled()` 覆盖默认 `success()` 同时保留手动取消语义）；在 `tests/workflow.test.ts`（line 118）新增断言门禁。
- **预防**：凡三层及以上 `needs` 链（`A -> B -> C`）中存在可能 `skipped` 的上游 job `A`，下游每一层依赖 job（不仅是直接依赖 `B`，也包括间接依赖 `C`）都必须显式写 `!cancelled() && needs.<direct>.result == 'success'` 并在单测断言；检查远端 workflow 结果时必须核对每个 job 的 `conclusion`，不可只看 run 级 `success`。
- **影响范围**：.github/workflows/pipeline.yml、tests/workflow.test.ts、GitHub Actions、needs、skipped、success()、!cancelled()

### [2026-12-10] GitHub Actions 原生 schedule 存在 8–11 小时延迟与高负载静默丢单

- **状态**：待闭环（方案 A 已上线，实测观察 3–4 天）
- **现象**：定时运行 `#5`（`2026-12-07 08:50Z`）与 `#10`（`2026-12-08 11:11Z`）当时的排程基准是旧的 `00:30 UTC`（`cron: '30 0 * * *'`），实际触发分别延迟 `+8h 20m` 与 `+10h 41m`；2026-12-09 改为 `18:07 UTC` 后首日触发被静默丢弃，当天没有任何 run 被创建（靠 `workflow_dispatch` 手动补跑才恢复）。
- **根因**：`on.schedule` 走 GitHub 的 best-effort 共享排程队列，不保证准点，高负载时排在队尾甚至直接丢单；单槽位 cron 一旦丢单当天没有任何补偿路径，只能人工介入。
- **修复**：方案 A（零外部依赖）：`.github/workflows/pipeline.yml` 改为双错峰 cron（主槽 `7 18 * * *` = 18:07 UTC / 北京 02:07，备援槽 `23 2 * * *` = 02:23 UTC / 北京 10:23，错开 8 小时）；新增 `collector/schedule-guard.ts`（仅 Node 内置模块、可在 `npm ci` 之前原生 `node` 运行），仅对 `schedule` 事件读取 `.data/meta.json`，当 `asOf >= 昨日 UTC` 或距上次 `generatedAt` 不足 12 小时冷却窗时输出 `skip=true`，后续采集 / 发布 / build / deploy 全部跳过；`build` 条件增加 `needs.collect.outputs.skipped_idempotent != 'true'`；`tests/schedule-guard.test.ts` 与 `tests/workflow.test.ts` 新增门禁断言。
- **预防**：凡依赖 `on.schedule` 的关键流水线不得只配单一 cron，也不得依赖准点；用错峰双槽 + 基于产物状态的幂等守卫兜底；守卫脚本若要在安装依赖前运行，必须只用 Node 内置模块且不使用 enum / namespace / 参数属性等不可擦除 TS 语法；`run:` 块内一律通过 `env:` 传参，禁止 `${{` 插值。
- **影响范围**：.github/workflows/pipeline.yml、collector/schedule-guard.ts、tests/schedule-guard.test.ts、tests/workflow.test.ts、GitHub Actions、on.schedule、cron、幂等守卫
