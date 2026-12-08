# AGENTS.md

> 本文件是本项目面向所有 AI Agent 的**强制规则（Rule）**，每轮常驻上下文。仅保留底线约束与导航指针；具体执行 SOP 通过全局 Skill 与指向文档按需加载。

## 1. 第一性原理问题解决（强制）

1. **定义问题** — 用一句话写清「谁、在什么约束下、要把什么从什么状态变到什么状态」。需求仍模糊时，先澄清或建议用户使用 `/grill-me` 对齐再动手。
2. **拆解事实** — 拆解到不可再分的基本事实（输入、输出、边界条件、依赖、可用资源）；通过读文件与检索确认真实实现。
3. **显式假设** — 未验证的推断一律写成 `假设：…`，附验证方式与通过标准；验证前不得当作结论使用。
4. **反推与对比** — 从约束推导必要条件；存在多条路径时，对比复杂度、正确性风险、变更成本与可验证性，并说明取舍理由。
5. **根因定位** — 排查必须给出「为什么必然在这一层出错」的因果链；仅掩盖表象的改动视为未完成。
6. **可验证交付** — 每个结论给出真实命令、断言或复现结果；无法验证时标注「未验证」及原因。

## 2. 纠错闭环（Context Pointer → `LESSONS.md`）

- **任务开始前**：按模块与关键字检索 [LESSONS.md](./LESSONS.md)，将命中的「预防」项列入本次检查清单。
- **触发记录**：命中「命令/构建/测试失败、产出被打回、与预期不符的实际行为、下次仍会踩的坑」任一情况时，**先解决问题，再按 `LESSONS.md` 内模板补录**（模板与填写细则以该文件为单一事实来源）。
- **强制升级**：同一根因出现**第 2 次**，必须升级为自动化防线（断言 / 测试 / Hook / Linter / 脚本），不再依赖人工记忆。

## 3. 执行、验证与上下文卫生

- **最小改动与安全确认**：先读现有实现再编辑；只改当前任务所需范围；删除、覆盖用户数据、对外发布或推送前先向用户确认；凭据与敏感信息绝不入库或外传。
- **接缝测试**：测试写在公开接口（Seam）上，以垂直切片（一次一测试一最小实现）推进，预期值来自独立事实来源；改完运行相关测试/检查并贴出真实输出，失败则修到通过。
- **按需加载全局 Skill**：
  - 难复现/偶现 Bug 或性能退化 → 启用全局 Skill `diagnosing-bugs`（先建会变红的紧反馈回路再猜因）。
  - 中大型或非平凡代码改动收尾 → 启用全局 Skill `code-review`（双轴独立子 Agent 对照 [CODING_STANDARDS.md](./CODING_STANDARDS.md) 与规格审查）。
  - 踩坑会话结束或规则膨胀 → 启用全局 Skill `retro`（机械错误转自动化检查，判断规则进 `CODING_STANDARDS.md`，仅将导航指针留在本文件）。
- **上下文边界**：仅在阶段边界决策切换（Smart Zone 内优先继续 → 后续无关则 `/clear` → 跨工具/跨目录再 Handoff → 独立任务派子 Agent → 最后才 `/compact`）；**所有派发的子 Agent 一律使用全新上下文窗口**。
- **汇报格式**：结论先行，附 `file:line` 依据，如实标注「已验证 / 未验证 / 已跳过 / 失败」。

## 4. 规则冲突与例外

- 本文件与用户更具体、更新的临时指令冲突时，以临时指令为准，并在最终回复中说明冲突点。
- 用户明确要求跳过某条规则时照做，并在回复中记录「本次跳过了哪条及原因」。

## 5. 项目导航与隐性约定

> 常规命令见 `package.json` 与 [README.md](./README.md)，此处仅保留核心指针与配置文件看不出的隐性约定。

- **核心文档**：[LESSONS.md](./LESSONS.md)（教训库）｜[CODING_STANDARDS.md](./CODING_STANDARDS.md)（审查期质量标准）｜[GLOSSARY.md](./GLOSSARY.md)（领域术语）｜[README.md](./README.md)（口径与部署说明）
- **关键目录指针**：`shared/`（前后端契约 `types.ts` 与 `as const` 阈值 `config.ts`）、`collector/`（每日采集器，`index.ts` CLI / `run.ts` 主流程 / `sample.ts` 离线样例）、`web/src/`（Vue 3 + ECharts 静态前端，`lib/` 纯逻辑）、`config/`（手工黑名单 `blocklist.json` 与中文描述 `descriptions.zh.json`）、`tests/`（Vitest 单测与工作流门禁）、`.github/workflows/pipeline.yml`（采集与 Pages 发布）
- **工具链与环境隐性约束**：
  - Windows PowerShell 下必须用 `npm.cmd` / `npx.cmd`（`.ps1` 受执行策略拦截）；多行或含引号的 Node 探测脚本写临时 `.mjs` 执行，勿用内联 `node -e`。
  - Windows 本地启动 Vite 供浏览器或自动化访问时统一加 `--host 127.0.0.1` 并访问 `http://127.0.0.1:<port>/`（避免 `localhost` IPv4/IPv6 绑定错配）。
  - `tests/setup.ts` 已将全局 `fetch` 替换为抛错桩，单测禁止真实网络访问；真实采集需环境变量 `GH_PAT` / `GITHUB_TOKEN`（无 token 仅支持带 `--limit` 小规模运行）。
  - `tsconfig.node.json`（`NodeNext`）包含 `tests/**`，被测试导入的 `web/src/lib/*` 禁止直接 import JSON 或静态资源。
- **运行时数据与服务边界**：
  - `.data/` 与 `data` 孤儿分支中的 `state/` 仅供采集器续跑，严禁发布到 `dist/data/`；`web/public/data/` 为 `sample` 生成的离线开发样例。
  - `config/blocklist.json` 与 `config/descriptions.zh.json` 属手工维护配置，未经确认勿清空覆盖；`pipeline.yml` 中 `upload-pages-artifact` 与 `deploy-pages` 须保持为 `needs:` 串联的独立 job（由 `tests/workflow.test.ts` 门禁）。
