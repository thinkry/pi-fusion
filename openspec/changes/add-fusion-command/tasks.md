# Tasks

## 1. 复现与前置验证

- [x] 1.1 在真实 pi 进程中复现嵌套会话：临时扩展注册探针命令，创建 `createAgentSession` 并断言模型解析成功，验证方式为探针日志显示 child 模型与 6 个工具激活
- [x] 1.2 验证 `extensionsOverride` 裁剪后模型仍可解析：只保留提供 `deepseek-search` 的扩展，断言 child 的 `session.model` 非空且 `getActiveToolNames()` 含白名单工具，验证方式为探针输出
- [x] 1.3 验证终止行为：对一路嵌套会话在推理中调用 `abort()`，记录退出耗时，验证方式为探针测得的耗时与 `session.messages` 最终状态
- [x] 1.4 验证继承的真实性：用 `buildSessionContext` 取出两条历史并预置，断言 child `session.messages` 长度与角色序列一致，验证方式为断言通过

## 2. 扩展包骨架与设置

- [x] 2.1 建立扩展包结构（`package.json` 含 `pi.extensions`、`src/index.ts` 导出默认工厂），验证方式为 `pi -e ./src/index.ts -p "/help"` 能加载无报错
- [x] 2.2 实现 `fusion` 设置读取：members 解析（`provider/model:thinkingLevel`）、不可用成员收集、`maxMembers` 截断、`tools` 白名单解析，验证方式为覆盖正常、重复项、未知模型、空列表四种输入的单测
- [x] 2.3 实现设置缺省与提示：members 为空、模型不存在、工具名不存在三类提示，验证方式为单测断言提示文案字段与继续运行的成员数
- [x] 2.4 在 README 写清 `fusion` 设置段与每个字段含义，验证方式为按文档配置后命令可运行

## 3. 上下文与分支执行器

- [x] 3.1 定义 `BranchSpec` / `BranchResult` / `BranchRunner` 接口并抽出默认实现，验证方式为接口单测（假 runner 返回固定结果时上层流程可跑通）
- [x] 3.2 实现上下文快照：`buildSessionContext(ctx.sessionManager.buildContextEntries()).messages` 原样灌入子会话并追加本次用户消息，验证方式为断言 child 消息序列等于父上下文加一条 user 消息
- [x] 3.3 实现子会话资源裁剪：按 `pi.getAllTools()[].sourceInfo.path` 建立工具来源映射，用 `extensionsOverride` 只保留提供白名单工具的扩展并排除 fusion 自身，验证方式为断言 child 加载的扩展集合符合预期
- [x] 3.4 实现工具可用性校验：创建后用 `getActiveToolNames()` 与白名单求差集并汇总提示，验证方式为单测覆盖"工具未安装"与"全部可用"两种情况
- [x] 3.5 实现每路独立超时与中止：`timeoutMs` 到达后 `abort()`，超时后不阻塞等待，验证方式为用延迟假 runner 断言在超时时间内返回并标记丢弃
- [x] 3.6 实现 `PI_FUSION_CHILD` 自递归防护并在子会话中跳过命令注册，验证方式为在 child 会话里断言 `/fusion` 不在命令列表
- [x] 3.7 实现子进程 fallback runner：`pi --session <临时会话文件> --model ... --tools ... --mode text -p "<Q>"`，验证方式为命令行手测同一问题在两种 runner 下都能返回文本

## 4. Judge 阶段

- [x] 4.1 构造 judge 会话：模型与 thinking level 取自 `ctx.model` / `ctx.thinkingLevel`，工具白名单与 member 相同，验证方式为断言 judge 会话的模型与工具集
- [x] 4.2 构建 judge 输入：上下文 + 用户消息 + 匿名答复 `A1..An`，验证方式为单测断言输入文本不含任何 member 的 provider/model 名
- [x] 4.3 实现 judge 提示约束：禁止分歧清单与来源对比、要求单条结论与可核验锚点，验证方式为用两条冲突答复跑一次真实 judge，人工确认输出形态
- [x] 4.4 实现 `judge.maxToolCalls` 上限与到限后强制收敛，验证方式为用需多次取证的输入断言调用次数不超过配置
- [x] 4.5 实现失败路径：全部 member 失败时不调用 judge 且不注入内容；单路成功仍进入 judge，验证方式为两条单测

## 5. 命令、注入与交互

- [x] 5.1 注册 `/fusion` 命令并处理空消息，验证方式为手测空参数时提示且不产生任何模型调用
- [x] 5.2 实现结果注入：`fusion-user` 与 `fusion-final` 两条 custom message，`deliverAs: "nextTurn"`，验证方式为断言注入后下一轮请求的上下文中同时含问题与答复
- [x] 5.3 实现消息渲染器：把两条 custom message 分别渲染成 user 与 assistant 样式，验证方式为 TUI 手测观感与原文不可分辨
- [x] 5.4 实现进度状态行：显示已完成路数、丢弃路数、结束后的耗时与费用，验证方式为手测三路融合时状态随完成更新
- [x] 5.5 实现中断传播：中断时终止所有 member 与 judge 且不注入内容，验证方式为运行中按 Ctrl+C 后断言会话无最终答复

## 6. 日志与用量

- [x] 6.1 实现日志写入：`<session 目录>/<sessionId>.fusion/<turnId>/meta.json` 与 `branch-<i>.jsonl`，含完整消息、模型、耗时、失败原因，验证方式为开启日志跑一次融合并检查文件内容
- [x] 6.2 实现默认关闭、无会话文件回退路径、首次开启的敏感内容提示，验证方式为三条单测
- [x] 6.3 实现 `pi.appendUsage` 记账：每个 member 与 judge 都记，包含被丢弃的分支，验证方式为断言 `/session` 中的费用分解出现融合条目
- [x] 6.4 在 README 补充日志位置、内容与敏感数据说明，验证方式为按文档路径能找到文档描述的产物

## 7. 集成检查

- [x] 7.1 只读性检查：在融合回合中让 member 尝试调用 `bash` / `edit` / `write`，确认不可用，验证方式为日志中出现的工具调用集合仅含白名单工具
- [x] 7.2 会话连续性检查：融合结束后立刻追问"你刚才说的第二点展开讲讲"，确认主 agent 能引用刚生成的结论
- [x] 7.3 长会话成本检查：在上下文超过 30k token 的会话里跑三路融合，记录输入 token 与耗时并确认状态行显示的费用与实际一致
- [x] 7.4 失败降级检查：人为让一路 member 使用无效凭据，确认该路被丢弃且融合仍产出结论

## 8. 配置外置为独立文件

- [x] 8.1 实现 `fusion.json` 读取：缺失、空文件、非法 JSON、顶层非对象四类错误，并移除 `settings.json` 读取路径，验证方式为 `tests/config-file.test.ts` 的 6 条单测通过
- [x] 8.2 命令在配置缺失时报出文件绝对路径，验证方式为 RPC 手测出现 `未找到 fusion 配置：请在 /Users/.../fusion.json 中配置 members`
- [x] 8.3 迁移现有配置到 `~/.pi/agent/fusion.json` 并从 `settings.json` 移除，验证方式为 `settings.json` 不再含 `fusion` 键且融合仍为 `4/4`
- [x] 8.4 同步更新 README、`fusion-members` 规格与 design D3，验证方式为 `openspec validate --strict` 通过

## 9. 项目级配置覆盖

- [x] 9.1 实现两级查找：项目 `.pi/fusion.json` 优先，全局 `<agentDir>/fusion.json` 兜底，验证方式为 `tests/config-file.test.ts` 的优先级与回退单测通过
- [x] 9.2 项目文件受信任约束：未信任时回退并提示被忽略的路径，验证方式为 `pi -na` 下探针输出 `trusted:false / source:agent / ignored:<项目路径>`
- [x] 9.3 项目文件解析失败时不静默回退，验证方式为单测断言 `source:project` 且带解析错误
- [x] 9.4 更新 README 优先级表格、`fusion-members` 规格与 design D3，验证方式为 `openspec validate --strict` 通过

## Workflow follow-up

- 在设计评审通过后归档本变更，并确认归档后的主 specs 中 `fusion-*` 四个 capability 的 Purpose 正确写入。
