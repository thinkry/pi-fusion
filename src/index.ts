/**
 * pi-fusion: single-shot multi-model fusion for pi.
 *
 * See openspec/changes/add-fusion-command for the specification.
 */

import {
	buildSessionContext,
	type ExtensionAPI,
	type ExtensionCommandContext,
	getAgentDir,
} from "@earendil-works/pi-coding-agent";
import { readFusionConfig } from "./config-file.ts";
import { isChildSession } from "./guard.ts";
import { markLogNoticeShown, shouldShowLogNotice, writeFusionLog } from "./log.ts";
import { labelMembers, runFusion } from "./pipeline.ts";
import {
	FINAL_TYPE,
	PROGRESS_KEY,
	type ProgressState,
	progressLines,
	renderFinalMessage,
	renderUserMessage,
	summarizeBranches,
	USER_TYPE,
} from "./render.ts";
import { createInProcessRunner, toolSourcesOf } from "./runner.ts";
import { readFusionSettings, resolveMembers, selectTools } from "./settings.ts";

const ESCAPE = "\u001b";

export default function fusionExtension(pi: ExtensionAPI) {
	if (isChildSession()) return;

	pi.registerMessageRenderer(USER_TYPE, renderUserMessage);
	pi.registerMessageRenderer(FINAL_TYPE, renderFinalMessage);

	pi.registerCommand("fusion", {
		description: "把这条消息并行交给多个模型推理，再由 judge 给出最终结论",
		handler: async (args: string, ctx: ExtensionCommandContext) => {
			const question = args.trim();
			if (question === "") {
				ctx.ui.notify("用法：/fusion <要向多个模型提出的问题>（成员在 settings.json 的 fusion.members 中配置）", "warning");
				return;
			}

			const config = readFusionConfig({
				agentDir: getAgentDir(),
				cwd: ctx.cwd,
				projectTrusted: ctx.isProjectTrusted(),
			});
			if (config.projectIgnored) {
				ctx.ui.notify(
					`项目配置 ${config.projectIgnored} 已忽略（项目未信任）。运行 /trust 后生效。`,
					"warning",
				);
			}
			if (config.error) {
				ctx.ui.notify(config.error, "error");
				return;
			}
			if (!config.found) {
				ctx.ui.notify(
					`未找到 fusion 配置：请创建 ${config.path} 并配置 members`,
					"error",
				);
				return;
			}
			const { settings, warnings } = readFusionSettings(config.raw);
			for (const warning of warnings) ctx.ui.notify(warning, "warning");

			const resolved = resolveMembers(settings, ctx.modelRegistry);
			for (const notice of resolved.notices) ctx.ui.notify(notice, resolved.available.length === 0 ? "error" : "warning");
			if (resolved.available.length === 0) return;

			const availableTools = pi.getAllTools().map((tool) => tool.name);
			const selection = selectTools(settings.tools, availableTools);
			if (selection.missing.length > 0) {
				ctx.ui.notify(`不可用的工具已忽略：${selection.missing.join("、")}`, "warning");
			}
			if (selection.tools.length === 0) {
				ctx.ui.notify("fusion.tools 没有可用工具，融合无法进行", "error");
				return;
			}
			if (!ctx.model) {
				ctx.ui.notify("当前没有可用模型，无法作为 judge 运行", "error");
				return;
			}

			const seedMessages = buildSessionContext(ctx.sessionManager.buildContextEntries()).messages;
			const members = labelMembers(resolved.available);
			const startedAt = Date.now();
			const state: ProgressState = {
				done: 0,
				total: members.length,
				dropped: 0,
				stage: "members",
				elapsedMs: 0,
			};
			const draw = () => {
				state.elapsedMs = Date.now() - startedAt;
				ctx.ui.setWidget(PROGRESS_KEY, progressLines(state));
			};
			draw();
			const ticker = setInterval(draw, 1000);

			if (settings.log.enabled && shouldShowLogNotice(getAgentDir())) {
				ctx.ui.notify("fusion 日志已开启：日志会包含工作区文件内容与联网抓取内容。", "warning");
				markLogNoticeShown(getAgentDir());
			}

			// Command handlers get no abort signal from pi, so listen for the
			// interrupt key while the fusion runs.
			const controller = new AbortController();
			let unsubscribeInput: (() => void) | undefined;
			if (ctx.hasUI) {
				unsubscribeInput = ctx.ui.onTerminalInput((data) => {
					if (data !== ESCAPE) return undefined;
					state.stage = "done";
					controller.abort();
					return { consume: true };
				});
			}

			try {
				const outcome = await runFusion({
					question,
					members,
					seedMessages,
					cwd: ctx.cwd,
					agentDir: getAgentDir(),
					toolSources: toolSourcesOf(pi),
					tools: selection.tools,
					timeoutMs: settings.timeoutMs,
					maxToolCalls: settings.judge.maxToolCalls,
					mainModel: ctx.model,
					mainThinkingLevel: ctx.thinkingLevel,
					runner: createInProcessRunner(),
					signal: controller.signal,
					onBranchDone: (branch) => {
						state.done += 1;
						if (!branch.ok) state.dropped += 1;
						if (state.done >= state.total) state.stage = "judge";
						draw();
					},
				});

				for (const branch of outcome.branches) {
					if (branch.usage.totalTokens === 0) continue;
					pi.appendUsage({
						kind: "fusion-member",
						provider: branch.provider,
						model: branch.model,
						usage: branch.usage,
						note: branch.id,
					});
				}
				if (outcome.judge && outcome.judge.usage.totalTokens > 0) {
					pi.appendUsage({
						kind: "fusion-judge",
						provider: ctx.model.provider,
						model: ctx.model.id,
						usage: outcome.judge.usage,
						note: "judge",
					});
				}

				if (settings.log.enabled) {
					try {
						const dir = await writeFusionLog({
							enabled: true,
							agentDir: getAgentDir(),
							sessionId: ctx.sessionManager.getSessionId(),
							sessionFile: ctx.sessionManager.getSessionFile() ?? undefined,
							turnId: new Date().toISOString().replace(/[:.]/g, "-"),
							outcome,
							elapsedMs: Date.now() - startedAt,
							tools: selection.tools,
							timeoutMs: settings.timeoutMs,
							maxToolCalls: settings.judge.maxToolCalls,
						});
						if (dir) {
							const summary = summarizeBranches(outcome.branches, {
								elapsedMs: Date.now() - startedAt,
								cost: outcome.usage.total.cost.total,
							});
							ctx.ui.setStatus(PROGRESS_KEY, `${summary} · 日志 ${dir}`);
						}
					} catch (error) {
						ctx.ui.notify(`fusion 日志写入失败：${error instanceof Error ? error.message : String(error)}`, "warning");
					}
				}

				if (!outcome.ok) {
					const detail = controller.signal.aborted ? "已中断" : (outcome.error ?? "融合失败");
					ctx.ui.notify(`fusion 未产出结论：${detail}`, controller.signal.aborted ? "info" : "error");
					return;
				}

				const idle = ctx.isIdle();
				const delivery = idle ? { triggerTurn: false } : { deliverAs: "followUp" as const, triggerTurn: false };
				pi.sendMessage({ customType: USER_TYPE, content: question, display: true }, delivery);
				pi.sendMessage(
					{
						customType: FINAL_TYPE,
						content: outcome.answer,
						display: true,
						details: {
							branches: outcome.branches.map((branch) => ({
								id: branch.id,
								ok: branch.ok,
								droppedReason: branch.droppedReason,
								durationMs: branch.durationMs,
								tokens: branch.usage.totalTokens,
								cost: branch.usage.cost.total,
							})),
							elapsedMs: Date.now() - startedAt,
							cost: outcome.usage.total.cost.total,
						},
					},
					delivery,
				);

				ctx.ui.setStatus(
					PROGRESS_KEY,
					summarizeBranches(outcome.branches, { elapsedMs: Date.now() - startedAt, cost: outcome.usage.total.cost.total }),
				);
			} catch (error) {
				ctx.ui.notify(`fusion 出错：${error instanceof Error ? error.message : String(error)}`, "error");
			} finally {
				clearInterval(ticker);
				unsubscribeInput?.();
				ctx.ui.setWidget(PROGRESS_KEY, undefined);
			}
		},
	});
}
