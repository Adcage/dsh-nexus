# 移除内部子 Agent 的独占写作用域

日期：2026-12-06
状态：已实施（等待发布验证）

## 问题

Nexus 的 `agent` 工具比宿主更严格：任何写子 Agent 启动时，都会以一个**整工作区根目录**为键，在部署级的表里登记"独占写作用域"；同一时刻只允许一个写子 Agent 使用重叠的目录树。该表由所有 Nexus 会话共享，因此一个会话的写子 Agent 会挡住其它会话的写委派。

实际事故：

- 一个已结束的写子 Agent 没有走到"已确认清理"的释放边，作用域被标成 `unconfirmed`；
- 之后宿主重启，`restore()` 把持久记录升级成 `retained`，按设计永不自动释放；
- `stop` 依赖进程内保存的原生 activation 句柄，重启后句柄已失，于是 `stop` 变成空操作但仍报告"清理未确认"；
- 结果：整个项目根目录被永久占用，所有会话都不能再派发写子 Agent，且没有公开解锁入口。

根因不是"某个清理函数写错了"，而是**自建了一条宿主没有的约束**：宿主用 `maxActiveSubagents` 控制并发、用沙箱策略控制可写范围，并不存在"一个工作区只能有一个写子 Agent"。这条自建约束一旦丢失释放证据，就会变成不可恢复的全局锁。

## 决定

移除该约束，回到宿主规则：

- 删除写作用域协调器（租约、重叠检查、持久化记录、pin/retain、`WRITE_SCOPE_BUSY`）。
- 并发完全由宿主决定：同一工作区可以同时运行多个写子 Agent，跨会话也一样。
- 保留真正属于 Nexus 的检查：写子 Agent 的目录必须落在其会话被授予的工作区根目录内（`setSandboxMode` 只携带模式，越界无法执行）；只读父会话不能派发写权限；缺少沙箱策略服务时失败关闭。
- 保留持久 child policy：它是该 child id 的收窄与恢复权威，失败启动后仍保留，但**不再占用任何目录**。
- 保留托管资源（shell 进程/终端）的清理事实，但它只是运行时报告，不再当作其它会话的派发闸门。

## 旧数据

`write_scopes` 表保留结构，以免已有存储打不开；运行时打开时把残留记录一次性删除并记一条日志（`retired N write-scope reservation(s) ...`）。旧版本留下的锁不会在升级后继续挡住工作区，也不要求用户手动改存储文件。

## 停止语义

`stop` 不再报告"写作用域仍被保留"，只报告原生释放证明的事实：子 Agent 已从本进程注册表消失即为 `released: true`，否则 `released: false`（提示"仍常驻，未停止"）。shell 范围的未确认清理仍由运行时 teardown 报告单独呈现，两者不再混为一谈。

## 验证

- 新增 `test/agent/concurrency.test.ts`：同会话两写者并行、跨会话同工作区写者并行、旧记录不挡路、失败启动不占位。
- `test/agent/policy.test.ts`、`test/agent/batch.test.ts`、`test/preset/{lifecycle,scope}.test.ts`、`test/integration/native.test.ts` 改为按新契约断言（原先"拒绝第二个写者"的断言已删除）。
- 默认套件全绿；`pnpm test:windows`、`pnpm verify:runtime` 见提交记录。
