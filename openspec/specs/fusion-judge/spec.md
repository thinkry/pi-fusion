# fusion-judge Specification

## Purpose

定义融合收敛阶段的行为：judge 使用哪个模型、收到什么输入、可以用哪些工具核对事实，以及它必须产出什么样的结果。

## Requirements

### Requirement: Judge uses the main session model

judge SHALL 使用当前主会话的模型与 thinking level。系统 MUST NOT 为 judge 单独引入第二个模型选择项。

#### Scenario: 模型一致
- **WHEN** 主会话当前模型为 `deepseek/deepseek-flash`、thinking level 为 `medium`
- **THEN** judge 以同一模型与 thinking level 运行

#### Scenario: 会话内切换模型后
- **WHEN** 用户先 `/model` 切换到另一个模型再执行 `/fusion`
- **THEN** judge 使用切换后的模型

### Requirement: Judge receives context, the question, and anonymous answers

judge SHALL 收到与 member 相同的上下文、本次用户消息、以及所有成功 member 的答复。member 答复 MUST 以匿名标识（如 A1、A2）呈现，MUST NOT 携带模型名或 provider 名。

#### Scenario: 输入构成
- **WHEN** 三路 member 成功返回
- **THEN** judge 看到上下文、用户消息与三份匿名答复，看不到每份答复对应哪个模型

#### Scenario: 丢弃结果不进入 judge
- **WHEN** 某路 member 超时
- **THEN** judge 的输入中不包含该路，也不包含它的错误信息

### Requirement: Judge has the same read-only tools as members

judge SHALL 使用与 member 相同的工具白名单，并 SHALL 能在给出结论前调用这些工具核对事实。

#### Scenario: 核对文件内容
- **WHEN** 多份答复对同一段代码的判断冲突
- **THEN** judge 可以调用只读工具查看该文件后给出结论

### Requirement: Judge tool use is bounded

系统 SHALL 限制 judge 的工具调用轮数上限，达到上限后 MUST 要求 judge 直接给出结论。

#### Scenario: 达到轮数上限
- **WHEN** judge 的工具调用次数达到 `fusion.judge.maxToolCalls`
- **THEN** 系统要求 judge 立即输出结论，不再允许调用工具

### Requirement: Judge outputs exactly one conclusion

judge 的输出 SHALL 是一条可直接作为 assistant 回复的结论。系统 MUST NOT 让 judge 输出分歧清单、来源对比、逐份答复点评或不确定项列表。

#### Scenario: 输出形态
- **WHEN** judge 完成收敛
- **THEN** 输出是一段完整答复，而不是"模型 A 认为…模型 B 认为…"式的评审报告

#### Scenario: 结论方式由 judge 决定
- **WHEN** 某份答复明显优于其它
- **THEN** judge 可以直接采用并修订该答复；否则 judge 可以消化全部答复后自行重新推理

### Requirement: Conclusion carries verifiable anchors

最终答复 SHALL 包含必要的可核验锚点（如文件路径与行号、URL），MUST NOT 包含答复来源归属。

#### Scenario: 引用代码位置
- **WHEN** 结论依赖工作区中的某段代码
- **THEN** 答复中标出对应文件与行号，但不说明该判断来自哪一份 member 答复
