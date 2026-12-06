# AGENTS.md — dsh-nexus 项目规则

面向在本仓库工作的编码 Agent。**先读这一页，再动手。**

## 1. 这是什么

`dsh-nexus` 是 DeepSeek Harness（DSH）的一个可安装 bundle，同时提供三层内容：

| 层 | 位置 | 说明 |
|---|---|---|
| host 半 | `src/index.ts`、`src/runtime/`、`src/storage/` | harness 进程内的一行 Loader 条目：存储、运行时、路由、设置 |
| Nexus 预设 | `src/preset/`、`src/prompts/` | `nexus` Agent 预设：6 个工具（`read`/`write`/`edit`/`shell`/`web`/`agent`）+ 系统提示词模块 |
| 浏览器半 | `src/client/` | Web UI 的侧栏面板、页面、设置卡片 |
| 线协议 | `src/protocol.ts` | 两侧共享的 wire 类型 |

```
src/            agent/ client/ fs/ http/ locale/ preset/ prompts/ runtime/ shell/ storage/ web/
test/           与 src 同构；integration/ 与 windows/ 各有一套独立 vitest 配置
scripts/        dev-profile.mjs  pack.mjs  precommit.mjs  verify-runtime.mjs
docs/           plans/（设计与计划）  testing/（验收与证据）
.agents/skills/ 随仓库分发的 DSH 插件开发 skill（见 §10）
lib/            构建产物，**必须随源码提交**（Git 直装消费它）
```

## 2. 复用优先（硬性要求）

**所有功能开发先找原生实现；能复用就复用，不自建平行实现。** 判断顺序是「原生有没有 → 能不能用 → 值不值得自建」，不是「先写自己的再说」。

1. **先清点，再设计。** 动手前列出宿主已经提供什么：包 README 里的 Context 服务、事件、Config；`cordis-composition-reference/references/packages.md` 的包清单；本仓库 `src/` 已有实现。在设计文档或任务说明里写清「复用了哪些原生能力 / 哪部分必须自建」，再写代码。
2. **复用是真调用，不是抄一份。** 复用指直接使用原生服务、事件、工具、UI 座位与持久化（例：`shell` 工具用 `dsh-jobs`/`dsh-terminal`/`dsh-subprocess`/`dsh-shell-env`，`read` 用 `ctx.fs` 与 `dsh-attachment`，存储用 `dsh-storage-domain`）。把原生实现复制进 `src/` 不算复用；缺依赖就补 `inject` 或换原生给的替代路径。
3. **自建必须给出理由并留痕。** 只有满足下面任一条才自建，且要在同一处（代码注释或文档）写明为什么不用原生：
   - 原生**不存在**该能力（宿主没有对应服务/座位/事件）；
   - 原生行为与需求**冲突且无法**通过配置或补丁解决（权限语义、所有权模型、持久化形态等）；
   - 原生接口**实测不可用或不好用**（真实运行失败、错误语义不可接受、表达能力缺失）。
4. **自建时按可扩展、可维护设计。** 挂到已有服务或事件上而不是硬编码单一场景；对外契约（工具参数/输出、wire 类型、patch 行 id）保持向后兼容；新增能力优先做成可组合的模块，而不是给单次需求开洞。
5. **不做无差异的壳。** 如果包一层原生只是为了"看起来更整洁"，却没有行为差异或额外约束，那一层就是负债。
6. **选择要能被复核。** 设计文档里写清「为什么用原生 / 为什么自建 / 放弃的替代方案」；只在 commit message 里提一句不算留痕。
7. **宿主的判定就是判定。** 某个决定（浏览器信任、沙箱边界、清理事实、会话归属）宿主已经实现并用来服务它自己的请求时，**直接调用它**，不要照着重写一个更窄的版本。自建的窄版本会在宿主支持的部署形态下必然失败，而单机默认路径全是绿的——真实例子就是 0.1.24 之前的控制台围栏：只信任 loopback Host，隧道与反代下整个面板 403。找不到公开入口时，先查它是否通过 Context 服务 / 事件 / 瀑布暴露（例：`ctx.connection.requestRejection`、`ctx.sandboxPolicy.resolve`、`fs/write-intent`），再考虑自建。

## 3. 命令

```bash
pnpm install            # 首次
pnpm typecheck          # host + client 两套 tsc
pnpm build              # tsdown 产出 lib/
pnpm test               # 默认离线套件（不含 integration/windows）
pnpm test:windows       # 真实 Git Bash / ConPTY / pwsh（Windows 必跑）
pnpm test:integration   # 真实 DSH 服务 + 受控模型提供方
pnpm verify:runtime     # 包身份与接线静态检查
pnpm check              # typecheck + build + test（提交前的完整门）
pnpm check:matrix       # 三条宿主版本线各跑 typecheck + build（临时副本，发版前跑）
node scripts/typecheck-matrix.mjs --run   # 同上，外加每线跑一遍默认离线套件（运行期证据）
pnpm pack:plugin        # 先 check，再打 dist/dsh-nexus-<version>.tgz
pnpm dev:profile        # 在项目内 .dev-home 里起一个隔离 profile（不碰日常 profile）
```

**改完源码必须 `pnpm build` 并一起提交 `lib/`。** Git 直装不编译插件，`lib/` 旧了就等于发布旧代码。

**跨版本分支只许写在 `src/agent/host-compat.ts`。** 宿主版本号在我们这侧没有可靠来源，判据一律是「能力在不在」（`typeof subagents.rootOf === 'function'` 一类），并在探测处注释它在哪个版本存在、哪个版本删除。测试侧的同类 seam 在 `test/support/{execute,native,tools,kv}.ts`：那里的探测要看**返回形状**，不要看某个函数在不在（0.2.2 既有 `schemas()` 又有 `getAll()`，靠 `typeof schemas === 'function'` 判断会误判并打挂 225 个用例）。

**升 DSH 依赖必须删 `pnpm-lock.yaml` 与 `node_modules` 重装。** 沿用旧锁会把 `dsh-agent-loop` 这类间接宿主包留在旧版本，运行期报 `does not provide an export named 'TOOL_RUNTIME_SCHEDULER'`。

## 4. 三个 id 必须一致

```
package.json "name"  ==  cordis.patch.yml 行 id  ==  src/index.ts `export const name`
```

设置卡片的 namespace 就是该行 id。浏览器半的 loader id 也必须等于包名，否则加载时报 `loaded without registering "<id>"`。

## 5. 注册纪律（非可选）

- 所有注册包在 `ctx.effect(fn, label)` 里并返回 disposer；裸 `register()` 会在卸载/热重载后泄漏。
- 绝不注册不是自己声明的 slot（`slots.inject(ownerKey, cb)` 里做）。
- 要改宿主已有控件：用**更低 priority shadow**，不要替换；相同 priority 会抛错。
- slot 的 `inject` 工厂里不许抛异常——抛了会被静默退役一整个页面生命周期；跨界字段一律当可选。
- **命名路由的浏览器信任不是我们的事。** 两种宿主世代，两种事实，都用能力探测选：
  - 0.2.3+：`webServer.authorize()` 在 handler 之前跑 `webserver/authorize`，Connection 的钩子在那里做 Host/Origin 围栏；路由声明 `auth: 'anonymous'` 即可（跳过凭据校验≠跳过围栏）。**不要**再调 `admit()`：它会读内部服务 `connection.authentication`，而 Cordis 把服务调用绑定到调用者上下文，会报 `cannot get property "..." without inject`。
  - 0.2.1/0.2.2：WebServer 没有 authorizer，路由直接进 handler，必须自己问 `ctx.connection.requestRejection({ headers })`。
  - 两者都不存在：路由仍然注册，每请求回一个具名 503，**绝不静默不注册**（0.1.24 的 `typeof requestRejection === 'function'` 早退就把面板变成 404，且激活看起来正常）。
  - 写入的 instance token 保留为第二道；把这两条事实的契约断言写进 `test/http/trust.test.ts`，矩阵每条线都会拿**实装包**去验。
- 浏览器半不 import 宿主 UI 包；样式只用 `--dsw-alias-*` token；文案走 `src/locale/{zh,en}.json`。

## 6. 工具契约（模型可见）

- **不要用「必填」来表达语义。** 0.1.17 的教训：`shell` 的判据曾经是唯一必填字段，模型要么漏写、要么把命令塞进去；改成「可选 `mode` + 形状优先」后，真实会话 24 次调用 0 次形状错误。新增工具或多动作工具一律按这个方向设计。
- 工具描述只写模型需要的事实；示例要可直接复制成一次调用。
- 改参数/输出契约时，**同一提交内**改对应的契约用例（`test/{shell,agent,web}/*.test.ts`）。
- 输出字段进 `presentationMeta` 前想清楚回放：改键名要给客户端旧键回退（见 `src/client/tool-models.ts` 的 `meta.mode ?? meta.action`）。

## 7. 危险区域（改动前先读，改完必跑 `pnpm test:windows`）

| 区域 | 风险 |
|---|---|
| `src/shell/{jobs,process,terminals,engines}.ts` | 进程/终端所有权、清理确认、沙箱事实；"已清理"不能猜 |
| `src/agent/{tool,coordination,policy}.ts` | 子 Agent 生命周期、写作用域租约、父权限上限 |
| `src/fs/*` | 先读后改、编码/换行保真、用户已有工作保护 |
| `src/runtime/`、`src/http/routes.ts` | 冷路径、权限、路由围栏 |

不可静默降级或提升权限。Windows 受限预设下 Git Bash 可能起不来（MSYS2 `0xC0000022`），工具会要求显式 `engine: "pwsh"`——这是设计，不要加自动 fallback。

改动这些区域后，除三线矩阵外还要验证**部署形态**：带前缀的反代（`/ui/` 映射到上游）+ 非 loopback 域名（`--trusted-host`）。这类 bug 只在真实代理下显形，单机 loopback 测试永远是绿的。

## 8. Git 与发布

- 提交前缀：`feat:` / `fix:` / `docs:` / `test:` / `refactor:` / `build:` / `chore:`。
- 不提交：`debug/`、`tmp/`、`dist/`、`.dev-home/`、`.superpowers/`、`node_modules/`、`.pi/`、`docs/superpowers/`。
- 用户未提交的改动属于用户：不覆盖、不 stash、不 reset。
- 提交钩子（可选启用）：`git config core.hooksPath .githooks`，提交前跑 `pnpm check` 并只暂存 `lib/`。

发布流程（0.1.17 起）：

```bash
# 1. bump package.json version（同版本重装是静默空操作，必须 bump）
# 2. 提交 + 推送
git push origin main
# 3. 打 tag 并发 Release
git tag -a vX.Y.Z -m "dsh-nexus X.Y.Z: <一句话>"
git push origin vX.Y.Z
gh release create vX.Y.Z --verify-tag --title "..." --notes-file <中文说明>
# 4. 安装/升级（固定 tag，避免跟随分支）
dsh plugin --profile <profile> add git+https://github.com/Adcage/dsh-nexus.git#vX.Y.Z
```

`dist/` 里的 tarball 只是本地产物，不是分发渠道。

## 9. 文档

| 我要写… | 放哪 |
|---|---|
| 设计 / 实施计划 | `docs/plans/YYYY-MM-DD-<topic>{,-design,-implementation}.md` |
| 验收清单 / 验证证据 | `docs/testing/` |
| 一次性讨论、会话总结、历史计划 | 不要入库（`docs/superpowers/` 等被 ignore 的本地区域） |

`docs/superpowers/` 与 `.superpowers/` 是**本机历史**（早期规格、编排产物、worktree），被 `.gitignore` 忽略且不跟踪；不要往里放需要入库的文档，也不要把它们搬进 `docs/`。

索引与「DSH 官方文档在哪读」见 `docs/README.md`。

## 10. 外部权威文档

按顺序读，不要凭记忆：

1. `.agents/skills/dsh-plugin-creator/SKILL.md` + `references/`（随仓库分发）。
2. DSH 安装目录里的官方 skills：`<dsh>/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-agent-preset/skills/`
   - `cordis-plugin-development/`、`cordis-composition-reference/`（含 `references/packages.md`：全部可安装包 + Loader 方言）、`editing-cordis-compositions/`、`agent-experience/`（写工具定义时读）。
3. 具体包的 `README.md` 就是它的契约（Context 增强、事件、Config）。

> 注意：`dsh-plugin-creator/scripts/dsh-sdk.mjs` 默认读**桌面版** `app.asar`。本机是 CLI 安装（`node_global`），直接读上面的 `node_modules` 路径。

## 11. 验证与如实报告

按层声明你到底验证到哪一步：

1. `pnpm typecheck` / 单元测试
2. `pnpm build` + `pnpm verify:runtime`
3. 真实 profile 组合（`--dump-config` 里有一行 `dsh-nexus`）
4. 真实 DSH 会话（会话日志里 `agentPreset: nexus` + 模型收到的工具 schema）
5. GUI 渲染
6. 部署形态：带前缀的反代 + 非 loopback 域名（`--trusted-host`）；只跑 loopback 不算验证过部署

上一层的通过**不能**当作下一层的证据。"装上了/entry active" ≠ "面板渲染正确"；本机没有浏览器自动化时，明确写"视觉检查未执行"。

## 12. 版本与发布契约

一个包名、一条版本线、一份产物；**不按宿主版本拆包名或拆变体**。宿主兼容性由 `engines.dsh` 范围 + 能力探测共同表达。

1. **范围 = 证据。** `engines.dsh` 只能等于发布前 `node scripts/typecheck-matrix.mjs --run` 实际跑绿的宿主线；矩阵**不得**改写这个字段（改写会让“能测但装不上”的 bug 隐形，0.1.22 之前就踩过）。预发布上界收敛到下一 minor（`<0.2.3`、`<0.2.4`），不写 `<0.3.0` 替未测版本背书。
2. **一条线挂了就二选一**：修好，或从范围里删掉。不允许留在范围里“大概能跑”。
3. **发版门禁**：`pnpm check` + 三线 `--run` + `pnpm verify:runtime` 全绿；改动 `src/shell`、`src/agent`、`src/fs`、`src/runtime`、`src/http` 时加跑 `pnpm test:windows`，并做一次真实 profile + GUI 验收。
4. **砍线 = 让老用户停在最后支持版**：新版本移除该线，发布说明写明“<老线> 用户请留在 <最后支持版本>”；不要 `npm unpublish`，回退走“发新补丁版 + 必要时移动 dist-tag”。
5. **每次发布 bump 版本并打 tag**（同版本重装是静默空操作）；发布说明必带“支持的宿主线”对照表。
6. 宿主破坏且能力探测盖不住时，插件升 **major**，旧 major 继续维护——才是有多版本并存的真实场景，仍然共用一个包名。
