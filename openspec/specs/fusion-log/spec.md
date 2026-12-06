# fusion-log Specification

## Purpose

定义融合过程的可选落盘记录：日志开关的默认值、记录写在什么位置、每路 member 被记录到什么程度，以及敏感内容提示。

## Requirements

### Requirement: Logging is off by default and opt-in

系统 SHALL 仅在 `fusion.log.enabled` 为真时写日志，默认 MUST 关闭。

#### Scenario: 默认不写日志
- **WHEN** 设置中没有 `fusion.log` 或 `enabled` 为 false
- **THEN** 一次融合结束后，磁盘上不新增任何 member 输出记录

#### Scenario: 打开后写日志
- **WHEN** `fusion.log.enabled` 为 true
- **THEN** 每次融合为该回合写出一份记录

### Requirement: Logs live outside the transcript

日志 SHALL 写在主会话文件同目录下的独立路径中，MUST NOT 作为会话消息进入上下文。

#### Scenario: 记录位置
- **WHEN** 主会话文件位于某会话目录
- **THEN** 该回合的记录写在以会话标识命名的子目录中，不修改会话文件的消息内容

#### Scenario: 无会话文件
- **WHEN** 当前会话未落盘（内存会话）
- **THEN** 记录写到 pi 配置目录下的默认日志位置

### Requirement: Each member conversation is recorded in full

每条 member 记录 SHALL 包含该路完整的消息序列，含工具调用与工具结果，以及对应的模型标识、耗时与 token 用量。

#### Scenario: 记录工具调用
- **WHEN** 某路 member 调用了 `read` 与 `deepseek-search`
- **THEN** 记录中能查到这两次调用的参数与结果

#### Scenario: 记录失败原因
- **WHEN** 某路 member 超时或报错
- **THEN** 记录中标明该路失败及原因

### Requirement: Log records carry cost accounting

每个 member 与 judge 的 token 用量 SHALL 记入会话统计，即使该路最终被丢弃。

#### Scenario: 丢弃路的费用
- **WHEN** 一路上成员成功返回后被 judge 判定不采用
- **THEN** 其 token 用量仍出现在会话用量统计中

#### Scenario: 失败路的费用
- **WHEN** 某路 member 在报错前已产生 token 消耗
- **THEN** 这部分消耗仍被记入会话用量统计

### Requirement: Logs contain sensitive content

系统 SHALL 提示日志会包含工作区文件内容与联网抓取内容，日志开关不由扩展自动开启。

#### Scenario: 首次开启提示
- **WHEN** 用户把 `fusion.log.enabled` 设为 true 并执行融合
- **THEN** TUI 中出现一次关于日志含敏感内容的提示
