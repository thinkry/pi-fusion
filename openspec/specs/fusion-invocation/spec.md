# fusion-invocation Specification

## Purpose

定义 `/fusion` 单次融合回合的调用语义：用户消息如何被多路并行推理、失败如何降级、以及最终答复如何回到主会话并继续对话。

## Requirements

### Requirement: Fusion command accepts a user message

`/fusion` SHALL 把命令之后的全部文本当作本次用户消息。命令不接受模型名、provider 名或其它参数。

#### Scenario: 正常调用
- **WHEN** 用户输入 `/fusion 这个模块有没有并发问题`
- **THEN** 系统把 `这个模块有没有并发问题` 作为本次融合回合的用户消息，并按 `fusion.members` 逐路推理

#### Scenario: 空消息
- **WHEN** 用户输入 `/fusion` 后面没有任何文本
- **THEN** 系统不启动任何 member，直接提示需要提供用户消息

### Requirement: Fusion turn is a single-shot read-only turn

融合回合 SHALL 单次生效且不改变会话模式。该回合内 SHALL 只允许只读工具，系统 MUST NOT 在该回合中修改文件。

#### Scenario: 只读工具集
- **WHEN** 融合回合运行
- **THEN** 每个 member 与 judge 可用的工具限于 `read`、`grep`、`find`、`ls` 以及配置中列出的只读联网工具，`bash`、`edit`、`write` 不可用

#### Scenario: 回合结束后恢复
- **WHEN** 融合回合结束
- **THEN** 下一次普通输入回到常规回合，主 agent 使用其原有工具集

#### Scenario: 要求修改文件的请求
- **WHEN** 用户输入 `/fusion 把这个 bug 修掉`
- **THEN** 系统仍只执行只读融合，产出分析与修改建议，不修改任何文件

### Requirement: Members receive the main session context unchanged

每个 member SHALL 收到与主 agent 相同的上下文内容，系统 MUST NOT 额外裁剪、摘要或截断工具结果，也 MUST NOT 向 member 追加角色设定或任务指令。

#### Scenario: 上下文完整继承
- **WHEN** 主会话已有历史消息并包含工具调用结果
- **THEN** 每个 member 的上下文与主 agent 下一次请求将发送的内容一致，仅追加本次用户消息

#### Scenario: 无额外指令
- **WHEN** member 开始推理
- **THEN** member 收到的消息中不包含"你是多个模型之一""给出最佳答案"之类的融合专用指令

### Requirement: Failed members are dropped

单个 member 超时或报错时 SHALL 被丢弃且不影响其它 member。至少一个 member 成功时 SHALL 继续进入 judge 阶段；全部失败时 MUST 结束本次融合且不产生最终答复。

#### Scenario: 部分失败
- **WHEN** 三路 member 中一路超时、两路正常返回
- **THEN** 系统用两路结果进入 judge 阶段，并在状态行标注丢弃了一路

#### Scenario: 全部失败
- **WHEN** 所有 member 都超时或报错
- **THEN** 系统不调用 judge，不产生最终答复，向用户报告失败原因

#### Scenario: 单路成功
- **WHEN** 只有一路 member 成功返回
- **THEN** 系统仍进入 judge 阶段，由 judge 决定是否直接采用该结果

### Requirement: Member count is bounded

系统 SHALL 限制单次融合的 member 数量上限，并在配置超出上限时截断。

#### Scenario: 超出上限
- **WHEN** `fusion.members` 有 12 项而 `maxMembers` 为 8
- **THEN** 系统只运行前 8 项，并提示其余被忽略

### Requirement: Final answer enters the conversation as a normal turn

系统 SHALL 把本次用户消息与 judge 的最终答复都写入主会话上下文，使其可被后续对话引用。最终答复 SHALL 在 TUI 中显示；各个 member 的原始答复 MUST NOT 在 TUI 中显示。

#### Scenario: 后续追问
- **WHEN** 融合完成后用户接着问"你刚才说的第二点展开讲讲"
- **THEN** 主 agent 能看到本次用户消息与最终答复，并据此回答

#### Scenario: 不展示分支原文
- **WHEN** 融合完成并显示结果
- **THEN** TUI 只显示状态摘要与最终答复，不显示任何 member 的完整输出

### Requirement: Fusion exposes progress and is cancellable

运行期间系统 SHALL 显示每个 member 的状态（运行中、成功、丢弃）。用户中断时系统 MUST 终止所有运行中的 member 与 judge，且不写入最终答复。

#### Scenario: 运行中状态
- **WHEN** 融合正在运行
- **THEN** 状态行显示已完成路数与总路数，并在结束后显示耗时

#### Scenario: 用户中断
- **WHEN** 用户在融合运行期间按下中断键
- **THEN** 所有 member 与 judge 被终止，会话中不出现最终答复
