# Proposal

## Why

单个模型在难题上会犯错，且很难自查：同样的上下文、同样的工具，换一个模型往往给出不同结论。目前在 pi 里要对比多个模型只能手工切换 `/model`、重跑、自己比对，既慢又丢失并行带来的独立性。

`/fusion` 让用户在一次调用中把同一份上下文并行交给多个模型，再由一个 judge 收敛成一条最终答复，从而在不改变日常工作流的前提下提高答案的正确性和视角覆盖面。

## What Changes

- 新增 `/fusion <用户消息>` 命令：单次生效，把这条消息作为一次融合回合处理，不引入任何"融合模式"的持续状态。
- 融合回合内并行启动 N 个候选模型（member），每个 member 是一个独立的只读 pi 子会话，共享主会话的完整上下文，可用工具限定为 `read` / `grep` / `find` / `ls` 以及已安装的只读联网工具。
- member 的模型列表只从设置读取，`/fusion` 之后的内容永远是用户消息，不是模型名。列表允许重复项。
- 某个 member 超时或报错时丢弃该路，其余继续；全部分支失败则本次融合失败，不产生最终答复。
- 新增 judge 阶段：使用当前主会话的模型与 thinking level，工具集与 member 相同。judge 输出**一条结论**，不输出分歧清单、来源对比或不确定项列表。
- 最终答复以可继续对话的方式进入主会话上下文（用户消息 + 最终答复两条记录），TUI 中渲染为普通的问答。
- 新增可选的融合日志：把每个 member 的完整会话（含工具调用与结果）写入会话目录下的独立日志文件，默认关闭。
- 新增 `fusion` 设置段：member 列表、工具白名单、单路超时、并发上限、judge 配置、日志开关。
- 新增分支执行器抽象：默认在进程内创建嵌套会话，保留子进程实现的替换点。

## Capabilities

### New Capabilities

- `fusion-invocation`: `/fusion <用户消息>` 的调用语义、只读约束、失败降级、进度反馈，以及最终答复如何进入主会话上下文。
- `fusion-members`: `fusion.members` 配置结构、`provider/model:thinkingLevel` 语法、重复项语义、不可用 member 的处理。
- `fusion-judge`: judge 的模型来源、输入构成、工具与轮数上限、输出必须为单条结论的约束。
- `fusion-log`: 融合日志的开关、存放位置与每个 member 的记录内容。

### Modified Capabilities

无。项目此前没有任何 capability。

## Impact

- 新增一个 pi 扩展包（本项目即该包的源码仓库），通过 pi 的扩展发现机制加载。
- 新依赖：pi 的 SDK 导出 `createAgentSession`、`SessionManager`、`buildSessionContext`、`DefaultResourceLoader`。
- 依赖 pi 的既有能力：`settings.json` 的未知键保留（`additionalProperties: true`）与 user/project 分层、`registerCommand`、`sendMessage`、`appendUsage`、`registerMessageRenderer`、`ui.setWidget`。
- 运行时副作用：每个 member 都是一个子会话，会重新加载扩展并触发其 `session_start`。需通过裁剪扩展集合把副作用限制在"提供所需工具的扩展"上。
- 成本：一次融合约等于 `(N + 1) × 主会话上下文` 的输入 token，外加每个 member 的输出。费用通过 `appendUsage` 记入会话统计。
- 安全：member 与 judge 只有只读工具，但仍可读取工作区文件与联网内容；日志开启后这些内容会被落盘。
