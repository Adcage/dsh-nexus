# 预设组合：只替换六类能力，其余原生周边一律保留

> 2026-12-07 · 设计记录 · 状态：第一步已实现，第二步（宿主声明派生）待做

## 问题

用户反馈：Nexus 会话里 `/goal`、`/plan` 这类能力没有，输入框旁的 GoalBar／plan 座位也是死的。

根因不是"某个插件被关掉"，而是预设的组合模型：

1. 预设之间**没有继承机制**。`PresetDefinition` 只有 `id/name/description/order/plugins`，`plugins` 就是该预设的全部组合。
2. Web 组合（`dsh-web-app/cordis.patch.yml`）把**每个 Agent 面行**在宿主层 `disabled: true`，交给预设自己挂。官方注释写得很直接：*"The goal service and session driver stay on the host plane... Presets own the human command and model-facing tool."*
3. 于是 `src/preset/definition.ts` 里列了几行，Nexus 会话就只有那几行。`standard` 预设里所有"不属于 Nexus 六件套替代范围"的周边行**不是被判断为冗余才没挂，而是没人把它们写进清单**。

## 证据：三条受支持宿主线各自声明了什么

从各版本发布产物 `@deepseek-ai/dsh-web-app/presets/standard.patch.yml` 读出（`npm pack` 后解包），并对照其 `cordis.patch.yml` 的宿主层 `disabled` 清单：

| 周边能力 | 0.2.1-rc.2 | 0.2.2-rc.5 | 0.2.3-alpha.3 | 宿主层服务 |
|---|---|---|---|---|
| `time-context` | ✅ | ✅ | ✅ | 宿主层无需（读 `agents`／`sessionProjections`） |
| `command-goal` + `tool-goal` | ✅ | ✅ | ✅ | `goals` 在宿主层（`goal` 行未被 disable） |
| `planning` + `plan-mode` | ✅ | ✅ | ✅ | `planMode` 由预设隔离组提供 |
| `tool-schedule` | ✅ | ✅ | ✅ | `schedule` 在宿主层 |
| `present`（`tool-present`） | ✅ | ✅ | ✅ | 无需 |
| `skill-filesystem` + `customSkillDirs` | ❌（无 dirs） | ✅ | ✅ | 依赖声明处的 `baseUrl` |
| `tool-cordis` | ❌ | ❌ | ✅ | `cordisInspect` 在宿主层（三线都有） |
| Office 文档工具 | ❌ | `tool-office` | `tool-document` | `office-kit` 等宿主行 |

## 决策

把组合分成三组，分组本身就是契约：

1. **Nexus 自有**：`dsh-nexus/preset`（六个工具、persona、成员关系）。
2. **保留的原生行**：`agent-instructions`、`time-context`、`skill-filesystem`＋`tool-skill`、`command-goal`＋`tool-goal`、`planning`＋`plan-mode`、`tool-schedule`、`tool-ask-user`、`tool-todo`、`present`。
3. **被替换的原生行**（故意不挂）：`tool-fs`、`tool-fs-search`、`tool-bash`、`tool-pwsh`、`tool-jobs`、`tool-web`、`tool-subagent*`、`workflow-ptc`、`tool-workflow`。

两条硬约束：

- **静态清单只收三线共同的周边行**。一个宿主线不存在的模块会让整个预设在 `retain` 时被判不可用（比少一个功能严重得多），所以线间不一致的能力不在代码里猜。
- **`/compact` 跟着"命令"走，不跟着"组"走**。原先它和压缩引擎同组，一旦宿主层已经提供压缩对，整个组不挂，`/compact` 就一起消失。现在两条分支分别是：无宿主机制 → 隔离组内（引擎＋命令＋pruner）；有宿主机制 → 只挂命令行，命令通过父链读宿主引擎。

## 已知缺口（第二步要补）

`readDocument(id)` 是宿主 `agentPresets` 的公开方法，返回该预设**声明原文**（entry-list YAML，`!!js` 保留），配套 `parseEntryYaml` 也在公开包里。据此可以做"读宿主自身声明 − 替换名单"的派生，把下面这些自动补上，并让宿主以后新增的周边行自动跟随：

- Office 文档工具（线间包名不同）；
- `tool-cordis`（0.2.3 才有）；
- 官方 `dsh-doc` 技能目录（`baseUrl` 依赖，派生时可用宿主声明处的 baseUrl 重写为绝对路径）；
- 宿主未来新增的任意周边行。

派生需要：把定义注册改成异步、为线间差异保留静态快照兜底、把 `!!js` 表达式原样透传（`PresetDefinition` 的 `disabled` 接受 `{ __jsExpr }`）。这一步单独提交，并在三条宿主线上重跑 `pnpm check`。

## 验证

- 新增 `test/preset/ambient.test.ts`：周边工具真的出现在 Nexus 会话的模型请求里；`/goal`、`/compact`、`/plan` 出现在该 Agent 的命令表；`/plan` 之后才出现 `exit_plan_mode`；每条保留行恰好一份、替换行一份都没有；宿主自带压缩对时 `/compact` 仍在；`standard` 夹具上没有这些能力（证明它们来自本预设的行）。
- `test/preset/composition.test.ts`：保留的原生表面与新增的周边表面分开断言。
- `test/integration/preset.test.ts`：宿主继承分支改为"无引擎行、有 `/compact` 命令"。
- `pnpm typecheck`、`pnpm build`、默认离线套件 659 例、集成套件 16 例、`pnpm verify:runtime` 全绿。
- 宿主夹具新增 `dsh-goal`／`dsh-schedule` 宿主层服务（真实实现，不是桩），与 Web 组合的宿主面一致。
- **真实 profile 验收**（0.1.32）：全新隔离 profile + 官方安装命令 + 本地模型桩，得到一个真实请求的 17 个工具、`/goal` 与 `/plan` 的命令返回及其 `goal`/`plan` 投影。证据表在 `docs/testing/verification-record.md` §10。
