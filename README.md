# pi-fusion

单次多模型融合：把一条用户消息并行交给多个模型推理，再由 judge 收敛成一条结论。

```
/fusion 这个 auth 模块有没有并发问题
```

- 融合回合是**只读**的，member 与 judge 只有 `read` / `grep` / `find` / `ls` 以及你配置的只读联网工具。
- 每个 member 都是完整的 pi 会话，继承主会话的完整上下文，不加任何融合专用提示词。
- 最终答复会作为一次普通问答写回会话，可以继续追问。

## 安装

```sh
pi install npm:pi-fusion
```

或本地开发时直接加载：

```sh
pi -e ./src/index.ts
```

## 配置

成员只从配置文件读取，`/fusion` 后面永远是用户消息，不是模型名。

配置文件按优先级查找，先命中者生效：

| 优先级 | 路径 | 说明 |
|---|---|---|
| 1 | `<项目>/.pi/fusion.json` | 项目级，仅在项目被信任时生效 |
| 2 | `<agent dir>/fusion.json` | 全局，默认 `~/.pi/agent/fusion.json`；用 `--agent-dir` 启动时跟随该目录 |

项目级文件存在但项目未信任时，会在状态区提示并回退到全局配置；用 `/trust` 保存信任，或 `pi -a` 对单次运行授权。

```json
{
  "members": [
    "anthropic/claude-opus-4-5:high",
    "openai/gpt-5.2",
    "deepseek/deepseek-flash",
    "deepseek/deepseek-flash"
  ],
  "tools": ["read", "grep", "find", "ls", "deepseek-search", "deepseek-fetch"],
  "timeoutMs": 90000,
  "maxMembers": 8,
  "judge": { "maxToolCalls": 30 },
  "log": { "enabled": false }
}
```

项目级只需要放差异部分，未写的字段使用默认值（不做与全局配置的字段级合并）：

```json
{
  "members": ["deepseek/deepseek-flash:high", "deepseek/deepseek-v4-pro"],
  "timeoutMs": 60000
}
```

文件在每次 `/fusion` 时读取，改完直接生效，不需要 `/reload`。若把整段配置包在 `{"fusion": {...}}` 里也能被识别，方便从旧的 `settings.json` 段落直接粘贴。

| 字段 | 默认值 | 说明 |
|---|---|---|
| `members` | `[]` | 成员列表，按顺序启动。每项写成 `provider/model` 或 `provider/model:thinkingLevel`。允许重复项，重复项会被当成独立 member 各跑一遍。 |
| `tools` | `["read","grep","find","ls"]` | member 与 judge 的工具白名单。只能列只读工具；写错的工具名会被忽略并提示。真正的只读边界由这里决定，不要加 `bash` / `edit` / `write`。 |
| `timeoutMs` | `90000` | 单个 member 的超时。到时会中止该路并丢弃它的结果，其余继续。 |
| `maxMembers` | `8` | 单次融合最多启动的成员数。超出部分被忽略并提示。 |
| `judge.maxToolCalls` | `30` | judge 在收敛前最多能调用多少次只读工具，到限后必须直接给结论。 |
| `log.enabled` | `false` | 是否把每个 member 的完整会话写入日志文件。默认关闭。 |

`thinkingLevel` 可取值：`off`、`minimal`、`low`、`medium`、`high`、`xhigh`、`max`。省略时用模型自身的默认值。

### 日志

`log.enabled` 为 `true` 时，每次融合会在会话文件旁写一份记录：

```
<sessions 目录>/<sessionId>.fusion/<turnId>/
  meta.json          配置快照、每路模型、耗时、token、费用、失败原因
  branch-1.jsonl     该 member 的完整消息序列（含工具调用与工具结果）
  branch-2.jsonl
  judge.jsonl
```

会话未落盘时写到 `~/.pi/agent/logs/fusion/<sessionId>/<turnId>/`。

日志包含工作区文件内容与联网抓取内容，因此默认关闭；首次开启时会提示一次。无论日志是否开启，每个 member 与 judge 的 token 都会记入会话用量统计。

### 成员不可用时

成员解析不出来（模型不在目录中、缺少凭据、写法错误）时会给出提示，并用其余成员继续跑；如果所有成员都不可用，本次融合不会启动。

## 开发

```sh
npm install
npm test          # 单元测试
npm run typecheck # 类型检查
```
