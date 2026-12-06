# fusion-members Specification

## Purpose

定义融合成员（member）的配置结构：成员如何声明模型与 thinking level、允许重复的语义、以及不可用成员在运行时的处理方式。

## Requirements

### Requirement: Members come from a dedicated config file

member 列表 SHALL 只来自 `fusion.json` 的 `members` 字段，MUST NOT 通过 `/fusion` 命令行参数指定，也 MUST NOT 从 `settings.json` 读取。

#### Scenario: 使用默认成员
- **WHEN** 用户输入 `/fusion 解释这个错误`
- **THEN** 系统按 `fusion.json` 中声明的顺序启动各路 member

#### Scenario: 项目级配置优先
- **WHEN** 项目内存在 `.pi/fusion.json` 且项目已被信任
- **THEN** 系统使用该文件，全局配置被完全忽略（不做字段级合并）

#### Scenario: 项目未信任
- **WHEN** 项目内存在 `.pi/fusion.json` 但项目未被信任
- **THEN** 系统提示该项目文件被忽略，并回退到全局配置

#### Scenario: 配置文件缺失
- **WHEN** 项目与全局都没有 `fusion.json`
- **THEN** 系统不启动任何 member，并提示期望的绝对路径

#### Scenario: 配置文件不是合法 JSON
- **WHEN** `fusion.json` 无法解析或顶层不是对象
- **THEN** 系统不启动任何 member，并提示解析错误

#### Scenario: 未配置成员
- **WHEN** `members` 不存在或为空
- **THEN** 系统不启动任何 member，并提示需要先配置成员列表

#### Scenario: 修改立即生效
- **WHEN** 用户修改 `fusion.json` 后再次执行 `/fusion`
- **THEN** 本次融合使用修改后的配置，无需重新加载扩展

### Requirement: Member entries name a model and an optional thinking level

每个 member SHALL 用 `provider/model` 字符串声明，SHALL 允许以 `provider/model:thinkingLevel` 追加 thinking level。未声明 thinking level 时 SHALL 使用该 member 的模型默认值。

#### Scenario: 带 thinking level
- **WHEN** 成员声明为 `anthropic/claude-opus-4-5:high`
- **THEN** 该 member 使用 `claude-opus-4-5` 且 thinking level 为 `high`

#### Scenario: 省略 thinking level
- **WHEN** 成员声明为 `openai/gpt-5.2`
- **THEN** 该 member 使用模型自身的默认 thinking level

### Requirement: Duplicate members are allowed

`fusion.members` SHALL 允许重复的 `provider/model` 组合，每个重复项都作为独立 member 运行。

#### Scenario: 重复成员
- **WHEN** 成员列表包含两个 `deepseek/deepseek-flash`
- **THEN** 系统启动两个独立 member，且状态行用可区分的标识分别表示

### Requirement: Unavailable members are reported not silently skipped

无法解析或缺少凭据的 member MUST NOT 被静默忽略。系统 SHALL 在启动前报告不可用的成员，并按其可用成员数继续。

#### Scenario: 模型不存在
- **WHEN** 某个成员声明的模型在模型目录中不存在
- **THEN** 系统提示该成员不可用，并用其余成员运行，最终结果基于少于配置的成员数

#### Scenario: 全部成员不可用
- **WHEN** 没有任何成员可解析出模型或可用凭据
- **THEN** 系统不启动融合，报告所有不可用成员

### Requirement: Member tool list is configurable

系统 SHALL 从 `fusion.tools` 读取 member 与 judge 的工具白名单，仅允许其中列出的工具；未列出的工具即使已安装也不可用。

#### Scenario: 限定工具
- **WHEN** `fusion.tools` 只包含 `read`、`grep`、`find`、`ls`
- **THEN** member 与 judge 无法调用任何联网工具

#### Scenario: 工具名写错或未安装
- **WHEN** `fusion.tools` 中某项在当前环境不存在
- **THEN** 系统提示该项不可用，且不因为缺少它而中止融合
