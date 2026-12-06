# Design

## Context

See `proposal.md` - Why. 目标运行环境是 pi 1.8.0 的扩展 API。以下事实来自实测，它们决定了方案边界：

| 事实 | 证据 |
|---|---|
| 命令 handler 没有 `ctx.tools` / `ctx.executeTool()`，无法直接调用其它扩展注册的工具 | `extensions.md` 的 ExtensionContext 章节 |
| 在活跃会话的 handler 里可以创建嵌套 `AgentSession` | `pi -e probe.ts -p "/probe"` 成功，child 模型解析、6 个工具激活 |
| 嵌套会话创建成本约 10ms | 连续创建 3 个，各 10ms |
| 子进程冷启动约 900ms | `pi -p "say ok" --no-session` × 2 |
| 嵌套会话可继承上下文并真实跑完工具循环 | 3 路并行，均调用 `read` 并返回，1.7s 内完成 |
| 嵌套会话会重新加载全部扩展并触发 `session_start` | `custom-provider` 的告警从 2 条变 4 条（对照组本身已有 2 条） |
| 上下文可用 `buildSessionContext(entries).messages` 原样取出 | 实测返回 `[user, assistant]` |
| 历史可用 `SessionManager.inMemory()` + `appendMessage` 预置 | 实测 child `session.messages` 长度正确 |
| `DefaultResourceLoader` 有 `extensionsOverride`，工具元数据带来源扩展路径 | `resource-loader.d.ts`、`pi.getAllTools()[].sourceInfo.path` |

## Goals / Non-Goals

**Goals:**

- 融合回合完全不影响主 agent 的工具集与会话状态，结束后可无缝继续对话
- 每个 member 是完整的 pi 会话（真实工具循环、真实 system prompt），而不是手写的模型调用循环
- 分支执行方式可替换，便于在嵌套会话出问题时切到子进程而不动上层逻辑
- 成本可观测：每个 member 与 judge 的 token 都进入会话统计

**Non-Goals:**

- 不实现融合模式的开关状态（无 `/fusion on|off`）
- 不为 fusion 单独实现联网搜索/抓取工具，直接复用当前环境已安装的工具
- 不做 member 之间的通信、投票或多数表决
- 不做跨会话的 fusion 结果持久化（结果只留在当前会话上下文与可选日志里）

## Decisions

### D1: 分支用进程内嵌套 AgentSession，而不是子进程或自写工具循环

`createAgentSession({ cwd, model, sessionManager, resourceLoader })` 让每个 member 成为真实会话。

- 相比自写工具循环：无需重实现工具装配、system prompt、重试与 compaction；且 `deepseek-search` 这类第三方工具只能在真实会话里获得（命令上下文拿不到 `ctx.tools`）。
- 相比子进程：10ms vs 900ms，且不需要序列化/解析 stdout。
- 保留子进程为 fallback（见 D7）。

### D2: 用 `extensionsOverride` 把子会话的扩展集裁剪到"提供所需工具的那些"

子会话重启 `session_start` 会让 MCP 重连、其它扩展做副作用（例如 git stash）。做法：

1. `pi.getAllTools()` 取每个工具的 `sourceInfo.path`，建立 `toolName -> extensionPath` 映射。
2. 取 `fusion.tools` 白名单里每一项对应的扩展路径集合。
3. 为子会话构造 `DefaultResourceLoader`，用 `extensionsOverride` 只保留这些扩展；fusion 自身永远排除。
4. `noToolDiscovery` 之外仍需 `resources` 目录与 skills 保留（上下文一致性要求）。

副作用预期：provider 注册发生在扩展加载期而非 `session_start`，因此模型解析不受裁剪影响。

### D3: member 集合只来自 `fusion.json`

配置放在 pi 配置目录下的独立文件，与 `settings.json` 同级：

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
}
```

- 复用 pi `enabledModels` 的 `provider/model:thinkingLevel` 语法，用户不必学第二套写法。
- 独立文件而不是 `settings.json` 的键：`settings.json` 是 pi 自己的配置契约，扩展往里塞键会污染它，也不便于单独拷贝/备份。
- 优先级：`<cwd>/<CONFIG_DIR_NAME>/fusion.json` > `<agentDir>/fusion.json`。先命中者整体生效，不做字段级合并，避免"改了项目文件却继承了全局某个字段"的隐形耦合。
- 项目级文件受 pi 的项目信任约束：未信任时忽略并提示，与其它项目本地资源的处理一致。
- 每次 `/fusion` 重新读取文件，所以改配置即时生效，不需要 `/reload`。
- 成员解析用 `ctx.modelRegistry.getAvailable()` 对照，避免"静默少跑一路"。
- 允许重复项：数组而非集合，UI 用 `A1/A2` 区分。

### D4: 上下文完全等价复制，不加任何融合专用指令

`buildSessionContext(ctx.sessionManager.buildContextEntries()).messages` 原样灌入每个子会话的 `SessionManager`，末尾追加本次用户消息。不裁剪工具结果、不加"你是 N 个模型之一"之类的角色提示。

理由：分支越接近"主 agent 自己会怎么答"，多路差异才反映真实不确定性，而不是 prompt 造成的偏差。

### D5: 结果注入用两条 custom message

命令 handler 执行时用户消息尚未进入 transcript，因此两者都要显式写回：

```ts
pi.sendMessage({ customType: "fusion-user",  content: question, display: true }, { deliverAs: "nextTurn" });
pi.sendMessage({ customType: "fusion-final", content: answer,   display: true }, { deliverAs: "nextTurn" });
```

- 用 `registerMessageRenderer` 把 `fusion-user` 渲染成 user 气泡、`fusion-final` 渲染成 assistant 气泡，让 transcript 读起来像普通问答。
- 注入文本本身不含"这是 fusion 生成的"，下一轮主 agent 把它当自己的答复继续讲，语义连贯；出处由 `customType` 保留。
- 备选方案（`pi.appendEntry` 只显示不进上下文）会让后续追问失去上下文，弃用；`pi.sendUserMessage` 会真的触发主模型回合，等于白跑一次融合，弃用。

### D6: judge 复用主会话模型，输入匿名化，输出强制单条结论

- judge 是又一个嵌套会话，`model: ctx.model`、`thinkingLevel: ctx.thinkingLevel`，工具白名单与 member 相同。
- 输入 = 上下文 + 用户消息 + `A1..An`（不带模型名，避免偏向品牌）。
- judge 的 system 提示硬性禁止：分歧清单、来源对比、逐份点评、不确定项列表；要求输出可直接作为 assistant 回复的结论，并保留 `file:line` / URL 锚点。
- 允许 judge 自行选择"采用某一份并修订"或"消化后重推理"。
- 工具轮数受 `judge.maxToolCalls` 约束，达到上限后要求立即收敛。

### D7: 抽取 runBranch 执行器接口，保留子进程实现

```ts
interface BranchSpec { model: Model; thinkingLevel?: ThinkingLevel; tools: string[]; messages: AgentMessage[]; signal: AbortSignal; }
interface BranchResult { ok: boolean; text?: string; messages?: AgentMessage[]; usage?: Usage; error?: string; }
type BranchRunner = (spec: BranchSpec) => Promise<BranchResult>;
```

- 默认实现：进程内嵌套会话（D1）。
- 备选实现：`pi --session <临时会话文件> --model ... --tools ... --mode text -p "<Q>"`。会话文件可由 `SessionManager.create(cwd, tmpDir)` 预置继承上下文，无需手写 JSONL。
- 若 D1 在真实环境暴露出无法缓解的副作用，只替换实现。

### D8: 超时与中止

- 每路独立 `AbortSignal`，到 `timeoutMs` 调用 `session.abort()`。
- 若 `abort()` 后仍不退出（provider SDK 忽略取消），标记该路为"未收敛"并在本次融合中禁止复用该子会话；宿主进程不阻塞等待。
- 中断（Ctrl+C）传播到所有分支与 judge，本次融合不注入任何内容。

### D9: 日志独立于 transcript

```
<session 目录>/<sessionId>.fusion/<turnId>/
  meta.json         配置快照、每路模型、耗时、token、失败原因
  branch-1.jsonl    该 member 的完整消息序列（含工具调用与结果）
```

- 无会话文件时回退 `~/.pi/agent/logs/fusion/`。
- `enabled: false` 为默认；首次开启时提示日志含工作区与联网内容的副本。
- 无论是否写日志，`pi.appendUsage({ kind: "fusion-member", ... })` 都要调用，保证被丢弃的分支费用也进统计。

### D10: 自递归防护

`createAgentSession` 会给子会话加载扩展。为避免子会话里的 fusion 再次响应命令：在创建前设置进程内标志（`process.env.PI_FUSION_CHILD = "1"`），扩展在 `CHILD` 为真时只注册不响应，或干脆不注册命令。D2 的 `extensionsOverride` 已把 fusion 自身排除，二者互为兜底。

## Risks / Trade-offs

| 风险 | 缓解 |
|---|---|
| 第三方扩展在 `session_start` 做不检查 mode 的副作用（如 git stash） | D2 裁剪扩展集，只保留提供目标工具的扩展 |
| provider SDK 忽略 `abort()` 导致分支悬挂 | D8 独立信号 + 不等待 + 标记未收敛；最坏情况切 D7 的子进程实现 |
| 一次融合的输入 token ≈ `(N+1) × 上下文`，长会话成本陡增 | 状态行显示本次耗时与费用；`maxMembers` 上限；不额外裁剪是明确取舍 |
| 子会话的 system prompt 与主会话并非逐字节相同（cwd 一致但会话元数据不同） | 视为可接受差异；实测 child system prompt 正常生成且包含 context files 与 skills |
| `extensionsOverride` 裁剪后某些工具的内部依赖缺失（工具依赖同扩展注册的辅助状态） | 裁剪粒度是"整个扩展"，不拆扩展内部；先跑冒烟测试再放开 |
| 注入的是 user 侧 custom message，角色不完全等价于 assistant | 渲染层伪装 + `customType` 保留出处；接受的已知瑕疵 |
| 日志含敏感内容 | 默认关闭 + 首次开启提示 |

## Migration Plan

本项目是新建扩展包，无既有用户；变更本身即首次发布。回退方式：从 `settings.json` 的 `extensions`/`packages` 中移除本包即可，`fusion` 设置段残留无副作用。

## Open Questions

- **大上下文下的 token 计数偏大**：一次 68k token 上下文的实测中，每路 member 报告 `input=137394`（约为上下文的 2 倍），而同等规模的独立探测显示为 1 倍。费用与 `pi.appendUsage` 记录、会话统计三者完全一致，所以记账没错，怀疑是 provider 在该规模下把缓存命中的 prompt token 计入了 `input`。需要在调优成本时再确认，不影响行为契约。
- ~~`extensionsOverride` 是否影响扩展在加载期注册的 provider/model 可见性~~ **已由 task 1.2 关闭**：裁剪后模型仍可解析，因为 provider 注册发生在扩展加载期。
- ~~状态行的具体呈现~~ **已在实现中定稿**：`fusion <ok>/<total> · 丢弃 N · <elapsed>s · $<cost>`。
