# dsh-nexus 跨 DSH 版本兼容设计

日期：2026-12-02
状态：兼容修复已实现；三条指定版本的离线矩阵通过，真实会话及 GUI 未验收。

## 1. 目标

`dsh-nexus` 目前把 20 个 `peerDependencies`、70 个 `devDependencies` 和 `engines.dsh` 全部精确锁在 DSH `0.2.1-rc.2`。DSH 在 `0.2.2` 与 `0.2.3` 两条线上改了子代理、工具批处理、存储、客户端槽位和打包形态，旧代码在 `0.2.2` 上遇到的是**编译期类型错误 + 运行期 API 缺失**，而不是行为差异。

本设计要达成三件事：

1. 一份源码、一份产物同时服务 `0.2.1-rc.2`、`0.2.2-rc.5` 和 `0.2.3-alpha.x`。
2. 兼容逻辑集中、可测试、可删除，不散落在业务代码里。
3. 后续每升一个宿主版本，都有可复跑的验证手段。

## 2. 版本线承诺

| 版本线 | 定位 | 验证强度 |
| --- | --- | --- |
| `0.2.2-rc.5` | **主基线**：`devDependencies` 锁定、`pnpm check` 默认跑 | host/client typecheck + build + 675 用例通过 |
| `0.2.1-rc.2` | 兼容窗口内：现有用户环境 | `src/` 与 client typecheck + build + 离线套件通过 |
| `0.2.3-alpha.3` | 已测预览版本，不外推至其他 alpha | host/client typecheck + build + 离线套件通过 |

退场条件：`0.2.3` 转正式版（`latest` 指向 `0.2.3`）后删除 `0.2.1` 分支，`engines.dsh` 最低线提到 `0.2.2`，同时把兼容窗口改成 `0.2.2`/`0.2.3`。

## 3. 破坏点对照

宿主半的主要契约差异如下；HTTP 准入和原生权限边界的运行期差异另见 §11：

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

子代理 API 的跨版本分支集中在 `src/agent/host-compat.ts`，导出五个函数；上下文根解析和 HTTP 能力注册表分别在所属边界模块适配，不在业务调用点散开：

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

- 升级需同步相关宿主依赖并审查锁文件，避免 `dsh-agent-loop` 等间接包混用版本。矩阵在独立副本里生成该版本线的依赖解析，不删除用户工作区的锁文件作为通用修复。

## 8. 版本矩阵

`scripts/typecheck-matrix.mjs`（`pnpm check:matrix`）：把工作树复制到临时目录、按版本线改写 `@deepseek-ai/*` 的 pin 与工具链、`pnpm install --ignore-scripts`、typecheck + build，结束后删除副本。

| 线 | cordis | loader / group | schemastery | zod | 范围 |
| --- | --- | --- | --- | --- | --- |
| `0.2.1-rc.2` | `~4.0.5` | `1.0.6` / `1.0.5` | `3.18.5` | `4.4.3` | 只查 `src/` |
| `0.2.2-rc.5` | `~4.1.0` | `1.1.0` | `3.19.0` | `4.6.6` | `src/` + 测试源码 |
| `0.2.3-alpha.3` | `~4.2.0-alpha.2` | `1.2.0-alpha.2` | `3.19.0` | `4.6.6` | `src/` + 测试源码 |

`0.2.1` 线不编译测试源码：`@deepseek-ai/dsh-fs-patch` 从 `0.2.2-alpha.3` 才有，而 `0.2.1` 的 `FileSystem` 没有补丁/删除/移动抽象成员，测试替身无法同时满足两版。该线仍通过 `--run` 执行转译后的测试；不承诺测试源码对旧 SDK 的静态类型兼容。

矩阵不进默认门禁（每线约 20–40s 且需要联网安装），发版前跑。

加 `--run`（`node scripts/typecheck-matrix.mjs --run`）会在 build 之后跑默认离线套件，这是三条线唯一的运行期证据来源。测试侧因此有两个约定：版本相关的断言读环境变量 `NEXUS_MATRIX_HOST`（矩阵按线注入），`0.2.1` 线借用 `0.2.2-rc.5` 的 `@deepseek-ai/dsh-fs-patch`（`applyHunks` 是纯函数）。

副本放在仓库同卷的兄弟目录（`../.nexus-matrix/`）。此前 `%TEMP%` 副本出现过不同的 filesystem 围栏结果；ACL 是否为原因未被独立证明，不据此声称已定位环境根因。

## 9. 验证证据

| 层 | 结果 |
| --- | --- |
| `pnpm typecheck`（host + client） | 0 错误 |
| `pnpm build` | 成功 |
| `pnpm check`（含默认测试） | 47 文件 / 661 用例通过 |
| `pnpm check:matrix` | 三条线全绿（只 typecheck + build） |
| `node scripts/typecheck-matrix.mjs --run` · `0.2.2-rc.5` | 类型检查、构建、默认离线套件通过 |
| 同上 · `0.2.1-rc.2` | 类型检查、构建、默认离线套件通过（测试源码不单独 typecheck） |
| 同上 · `0.2.3-alpha.3` | 类型检查、构建、默认离线套件通过 |
| `pnpm verify:runtime` | 包身份与静态接线检查通过 |
| `pnpm test:windows`（主基线） | 13/13 通过 |
| `pnpm test:integration`（主基线，原生服务 + 受控模型） | 16/16 通过 |
| `dsh plugin add` 安装本包（`engines.dsh` 为范围） | 0.2.1-rc.2 / 0.2.2-rc.5 / 0.2.3-alpha.3 均无豁免地接受安装 |
| 真实 GUI + DeepSeek（隔离 profile，`deepseek-official/deepseek-flash`） | 0.2.1-rc.2、0.2.2-rc.5、0.2.3-alpha.3 各一轮：read/write/edit/shell/agent 真实执行，两个 write 子代理串行释放 |
| 真实 GUI：`0.2.3` 使用 Node 24.22.3 | 会话正常；此前 24.22.0 低于其声明下限 |

未验证：默认 GUI 服务（其 profile 装的是 0.1.19，且 URL 经 Cloudflare Access）、真实 Git Bash 在受限预设下的可用性（三版 GUI 均因 `0xC0000022` 改用 `engine: pwsh`）。

## 10. 已知限制

1. `0.2.1` 的运行期回归靠 `check:matrix --run`（当前通过），但该线依赖 `isOwnedBy` 判所有权，与 `0.2.2` 的 `parentSession` 语义不完全等价，所以两条线各跑各的用例集，不做交叉断言。
2. 没有子代理句柄的 `0.2.2` 路径无法定向释放（宿主已删除 `drainChildren`），此时 `releaseChild` 不发原生调用，由 `stop` 按 scope 如实报告。
3. `0.2.3` 的客户端槽位新增 `useTheme`/`useMediaQuery`/`useMobile` 等必填 hook；本插件通过 `ctx.slots.register` 的 `inject` 工厂拿宿主 props，三个版本的 Nexus 面板与工具卡片已在真实 GUI 中渲染并可操作。
4. 三线矩阵分别安装、构建，尚未证明同一份预构建产物逐线运行正确；但三个版本各自以打包 tarball 安装、登录真实模型运行过。0.2.3 的 GUI 验收使用 Node 24.22.3。
5. 受限预设（`workspace-write`）下 Git Bash 起不来（MSYS2 `0xC0000022`），三个版本的真实 GUI 会话都复现了这一点，必须显式 `engine: pwsh`；这是宿主的既有行为，插件未加自动 fallback。

## 11. 运行期失败的已核实原因与修复

- HTTP 503 来自 0.2.3 的原生 WebServer：缺省认证为 required，而测试未提供 authorizer，并不是 Nexus 的 `assertAvailable()` 返回不可用。仅 Nexus 路由声明 anonymous，原有 loopback、Host/Origin、Sec-Fetch 和写操作 CSRF 围栏仍执行；未全局关闭认证。
- 客户端测试按宿主的动态模块 factory 加载 slots bundle，再加载 renderer，不再把 Node require 返回的空命名空间当模块导出。它验证客户端 bundle 接线，不证明 GUI 已渲染。
- 未配置模型的通知测试在 0.2.3 请求失败后，会看到同一消息被宿主重新入队。消息身份去重用于统计通知；连续十次唤醒的用例另外注册可成功答复的受控模型，仍要求每次被领取且最终 inbox 清空。原先“只是队列排空较慢”的判断不成立。
- 0.2.1/0.2.2 的 sandbox 从不可变 session header 读根目录；0.2.3 优先从 working-directory 服务读取当前目录。插件不改工作目录、不追加授权来扩大写权。策略测试要求实际边界只能是父工作区或请求的子目录、租约与实际边界一致，并实测边界外写入被拒。
- 真正的租约 bug：创建钩子按实际写边界替换预留租约时，旧记录绑定的 Agent 实例没有带入新记录。该实例已被标记为 claimed，无法再次绑定；结果既可能忽略真实实例的退出，也可能接受其他同 id 实例的退出。替换记录现在保留原实例身份。新增回归用例先拒绝错误实例的退出，再验证真实实例退出释放租约；已有冷恢复和串行 batch 用例也通过。
- 提示词测试保留存储正文逐字相等的断言；仅对宿主最终渲染时的章节末尾空白做 `trimEnd()`，内文空白及模板字面量仍检查。
- 真实 GUI 暴露的插件缺陷（离线套件未覆盖）：GUI 先创建空白 Agent、再由模式选择器绑定 Nexus，这条路径没有 `agent/created`，而 `agent/pre-step` 晚于提示词装配，所以六个 Nexus 工具全部被「不是 Nexus 预设」拒绝、人格也不生效。修法是改用宿主原生的 scoped `system-prompt/assemble` waterfall（在装配时 `await sessions.initialize(agent)` 后替换同名 persona 段）与 scoped `agent/pre-step` 成员登记，并用宿主自己的 `agentCarrier` 过滤 `agent-preset/selected`，不靠猜 preset id。新增两条 GUI 路径回归用例（选择进入、切走清除）。
- 控制台 API 的**浏览器信任曾经是自研的**：我们只接受 loopback Host、要求 Host 端口等于监听端口、要求 Origin 协议与监听协议一致。这三点恰好各自拒绝了隧道/反代的正常请求（Host 变成公网域、端口变化、TLS 终结在代理），症状是面板报“操作失败或返回数据无效”，而其余界面正常——因为我们的 `/api/dsh-nexus` 比宿主的 `/api` 更具体，抢先匹配，宿主的信任与鉴权全部不经过。现在改为向宿主的 Connection 服务要决定：`ctx.connection.requestRejection({ headers })`（宿主文档：*apply the Host/Origin fence and require an authenticated live Peer*），自研围栏与它的一批用例删除；CSRF 仍保留为写入的第二道。
- **0.2.3 又动了同一处契约**：`requestRejection`、`authorizeIndex`、`admitConnection` 在 0.2.2-rc.2 被删，`admit` 取而代之。0.1.24 的能力探测只认 `requestRejection`，于是**静默不注册路由**（面板 404，激活仍显示成功）。改用 `admit` 也不够：它内部读 `connection.authentication`，而 Cordis 把服务调用绑定到调用者上下文，直接报 `cannot get property "connection.authentication" without inject`（实测 500）。最终形态是按「谁在 handler 之前做围栏」选事实：0.2.3+ 的 `webServer.authorize()` 已经跑过 `webserver/authorize`（Connection 钩子在此做 Host/Origin 围栏），路由声明 `auth: 'anonymous'` 即可；0.2.1/0.2.2 没有 authorizer，才由 handler 调 `requestRejection`；两者都没有则每请求回具名 503。契约断言直接读取**实装包**的 prototype，矩阵每条线都会验。
- 同一 bug 的部署侧结论：隧道/反代需要用户在 `dsh web` 上显式声明 `--trusted-host <authority>`（`--public-url` 不授予信任）。已用 `harness.localhost:19531` 前缀代理实测：面板加载出真实数据；不带该域名的请求被宿主围栏拒绝（403），证明门是真的，不是被绕过。
- 注册顺序也是坑：Connection 由另一行挂载，与本行无先后保证。只读一次 `ctx.get('connection')` 会让连接晚到时**静默不注册路由**（实测首轮就 404）；改为 `ctx.inject(['connection'], …)` 等它出现再注册，路由随 scope 自动回收。
- 安装兼容同样是真实安装才暴露的：“engines.dsh” 曾钉死 `0.2.2-rc.5`，0.2.1/0.2.3 的 `dsh plugin add` 直接拒绝安装，而矩阵把该字段改成本线版本，看不见这个问题。现在包内保留 peer 范围，矩阵不再改写它，新增断言盯住范围。
