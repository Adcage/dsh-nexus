# dsh-nexus 跨 DSH 版本兼容设计

日期：2026-12-02
状态：已实施（`f607820`）

## 1. 目标

`dsh-nexus` 目前把 20 个 `peerDependencies`、70 个 `devDependencies` 和 `engines.dsh` 全部精确锁在 DSH `0.2.1-rc.2`。DSH 在 `0.2.2` 与 `0.2.3` 两条线上改了子代理、工具批处理、存储、客户端槽位和打包形态，旧代码在 `0.2.2` 上遇到的是**编译期类型错误 + 运行期 API 缺失**，而不是行为差异。

本设计要达成三件事：

1. 一份源码、一份产物同时服务 `0.2.1-rc.2`、`0.2.2-rc.5` 和 `0.2.3-alpha.x`。
2. 兼容逻辑集中、可测试、可删除，不散落在业务代码里。
3. 后续每升一个宿主版本，都有可复跑的验证手段。

## 2. 版本线承诺

| 版本线 | 定位 | 验证强度 |
| --- | --- | --- |
| `0.2.2-rc.5` | **主基线**：`devDependencies` 锁定、`pnpm check` 默认跑 | typecheck + build + 674 用例全绿 |
| `0.2.1-rc.2` | 兼容窗口内：现有用户环境 | `src/` typecheck + build（运行期不做承诺） |
| `0.2.3-alpha.x` | 预览线：只做静态验证，等 `rc`/正式版 | `src/` + 测试源码 typecheck + build + 能力探测 11/11 |

退场条件：`0.2.3` 转正式版（`latest` 指向 `0.2.3`）后删除 `0.2.1` 分支，`engines.dsh` 最低线提到 `0.2.2`，同时把兼容窗口改成 `0.2.2`/`0.2.3`。

## 3. 破坏点对照

宿主半只暴露了 5 个真实破坏点，全部落在 `@deepseek-ai/dsh-subagent` 与 `@deepseek-ai/dsh-agent`：

| 我们的用法 | 0.2.1-rc.2 | 0.2.2+ | 适配方式 |
| --- | --- | --- | --- |
| `agents.isOwnedBy(id, owner)` | 有 | 删 | 有 `isOwnedBy` 就用；否则读 `agent.session.header.parentSession` |
| `startActivation({ provider, label, childId, request })` | `request` 里包 `prompt`/`parent`/`cwd` | 字段平铺到顶层 | 由同一组事实组装两种形状 |
| `listChildren(sessionId, signal)` | 有 | 改名 `listDescendants` | 后者过滤 `kind === 'child' && depth === 1` |
| `drainChildren(agent, [childId])` | 有 | 删 | 两版都有 `activation.dispose()`；无句柄时 v1 落 `drainChildren`，v2 不发调用 |
| `service.list()`（能力自检） | 返回已注册 provider 名 | 删 | v1 用 `list()`；v2 订阅 `subagent/provider-added` / `provider-removed` |
| `ctx.root`（运行时缓存键） | cordis ~4.0/4.1 的实例属性 | cordis ~4.2 改为 `Context.root` 符号 | `rootOf(ctx)` 两个拼法都认（`Symbol.for('cordis.root')`） |

测试面另有三类契约变化：`ctx.tools.execute()` 由单调用变批处理、`KvUnit.deleteRecords` 变必填、`FileSystem` 新增 `patchText`/`deleteFile`/`moveFile`。

## 4. 为什么用能力探测

宿主包的版本号在我们这一侧没有可靠来源：浏览器半拿不到，宿主半只能读 `require` 缓存，且 `dsh@0.2.2-rc.5` 在 npm 上并不存在（宿主由一组 `@deepseek-ai/*` 包拼成）。因此判据一律是「能力在不在」：

```ts
// src/agent/host-compat.ts
export function usesTreeOwnership(subagents: SubagentRuntime): boolean {
  return typeof (subagents as unknown as { rootOf?: unknown }).rootOf === 'function'
}
```

被探测的方法名都来自 DSH 自己的迁移指南，不是我们编的约定；每处探测旁边都注释了它在哪个版本存在、哪个版本删除。

## 5. 宿主半适配层

`src/agent/host-compat.ts` 是唯一的跨版本分支点，导出五个函数：

- `usesTreeOwnership(subagents)` — 判据本身。
- `startChild(subagents, spec)` — 组装两版启动规格并调用 `startActivation`。
- `countLiveChildren(subagents, agents, owner)` — 子代理名额占用计数。
- `listDirectChildren(subagents, owner)` — 归一化成 `{ id, mode, label }`。
- `releaseChild(subagents, owner, childId, activation?)` — 定向释放。

调用方 `src/agent/internal.ts` 保持原有业务语义（名额、策略、scope 报告），只是把原生调用换成适配层调用；`src/http/capabilities.ts` 的 `internalAgent` 自检通过 `createSubagentProviderRegistry(ctx)` 追踪注册表。

选择「结构接口 + 单一适配文件」而不是「分版本目录」的理由：五个破坏点的差异只有字段形状和存在性，分支总和不到 60 行；拆成 `v1/`、`v2/` 目录会让每个调用点都要先选实现，反而把版本条件扩散到全仓库。

## 6. 测试侧 seam

测试的 19 处 `ctx.tools.execute()` 调用统一走 `test/support/execute.ts`，做法不是判断版本，而是**一次请求同时带两种形状，按返回形状解包**：

```ts
const output = await tools.execute({
  calls: [{ type: 'tool-call', id: request.callId, name: request.name, arguments: JSON.stringify(request.arguments ?? {}) }],
  callId: request.callId, name: request.name, arguments: request.arguments,
  ...(request.agent ? { agent: request.agent } : {}), signal: request.signal,
} as Parameters<ToolsService['execute']>[0] & Record<string, unknown>)
if (Array.isArray((output as { results?: unknown }).results)) return (output as BatchOutput).results[0].result
return output as ToolExecutionResult
```

早期版本用 `typeof tools.schemas === 'function'` 判断版本，结果把 `0.2.2` 误判成旧线（`0.2.2` 同时有 `schemas()`），225 个用例因此失败——这次教训写在这里：**跨版本探测要看输出形状，不要看某个函数在不在**。

其余 seam：

| 文件 | 作用 |
| --- | --- |
| `test/support/native.ts` | `startNativeChild()` 直连原生 `startActivation`，`agentOptionsOf()` 读两种规格里的 `agentOptions` |
| `test/support/tools.ts` | `toolSchemas(source)`：`schemas()`（≤0.2.2）→ `getAll()`（0.2.3 根注册表） |
| `test/support/kv.ts` | `withBatchDelete(unit, options)`：0.2.2 必填的 `deleteRecords` 假实现 |

## 7. 依赖与 peer 策略

- `engines.dsh`：`0.2.2-rc.5`（主基线；`scripts/verify-runtime.mjs` 只要求是具体版本号）。
- `devDependencies`：全部 `0.2.2-rc.5`；`zod` 对齐宿主 `4.6.6`（两份 zod 会让 `z.storage` 的类型推导爆栈，实测 tsc 8GB OOM）；`cordis-plugin-loader`/`cordis-plugin-group` 升 `1.1.0`；`schemastery` 升 `3.19.0`。
- `peerDependencies`：写范围而非精确版本。注意 semver 的预发布规则——`>=0.2.1-rc.2 <0.3.0` 对 `0.2.2-rc.5` 返回 false，必须显式列出预发布区间：

```
>=0.2.1-rc.2 <0.2.2 || >=0.2.2-rc.1 <0.2.3 || >=0.2.3-alpha.1 <0.3.0
```

- 升级后必须删除 `pnpm-lock.yaml` 与 `node_modules` 重装：沿用旧锁会让 `dsh-agent-loop` 停在旧版本，运行期报 `does not provide an export named 'TOOL_RUNTIME_SCHEDULER'`。

## 8. 版本矩阵

`scripts/typecheck-matrix.mjs`（`pnpm check:matrix`）：把工作树复制到临时目录、按版本线改写 `@deepseek-ai/*` 的 pin 与工具链、`pnpm install --ignore-scripts`、typecheck + build，结束后删除副本。

| 线 | cordis | loader / group | schemastery | zod | 范围 |
| --- | --- | --- | --- | --- | --- |
| `0.2.1-rc.2` | `~4.0.5` | `1.0.6` / `1.0.5` | `3.18.5` | `4.4.3` | 只查 `src/` |
| `0.2.2-rc.5` | `~4.1.0` | `1.1.0` | `3.19.0` | `4.6.6` | `src/` + 测试源码 |
| `0.2.3-alpha.3` | `~4.2.0-alpha.2` | `1.2.0-alpha.2` | `3.19.0` | `4.6.6` | `src/` + 测试源码 |

`0.2.1` 线不编译测试源码：`@deepseek-ai/dsh-fs-patch` 从 `0.2.2-alpha.3` 才有，而 `0.2.1` 的 `FileSystem` 没有补丁/删除/移动抽象成员，测试替身无法同时满足两版。宿主加载的是 `lib/`，所以这条线只验证产物能否构建。

矩阵不进默认门禁（每线约 20–40s 且需要联网安装），发版前跑。

## 9. 验证证据

| 层 | 结果 |
| --- | --- |
| `pnpm typecheck`（host + client） | 0 错误 |
| `pnpm build` | 成功 |
| `pnpm test` | 46 文件 / 674 用例全通过 |
| `pnpm check:matrix` | 三条线全绿（21.5s / 25.4s / 25.0s） |
| 0.2.3 能力探测 | 11/11：插件挂载、`toolSchemas` 读 5 个工具、`executeOnce` 解包、`releaseChild` 安静返回、`provider-added` 事件被追踪 |

未验证：真实 DSH 会话、GUI 渲染、`0.2.1` 运行期行为。

## 10. 已知限制

1. `0.2.1` 只保证能装能跑起静态检查，运行期没有回归用例——该线的 `countLiveChildren` 依赖 `isOwnedBy`，语义与 `0.2.2` 的 `parentSession` 不完全等价。
2. 没有子代理句柄的 `0.2.2` 路径无法定向释放（宿主已删除 `drainChildren`），此时 `releaseChild` 不发原生调用，由 `stop` 按 scope 如实报告。
3. `0.2.3` 的客户端槽位新增 `useTheme`/`useMediaQuery`/`useMobile` 等必填 hook；本插件通过 `ctx.slots.register` 的 `inject` 工厂拿宿主 props，`0.2.3` 的 client typecheck 已通过，但 GUI 渲染未实测。
