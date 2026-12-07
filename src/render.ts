/**
 * TUI rendering for fusion messages and the progress widget.
 */

import type { AgentMessage } from "@earendil-works/pi-agent-core";
import { getMarkdownTheme, type MessageRenderer } from "@earendil-works/pi-coding-agent";
import { Markdown, Text } from "@earendil-works/pi-tui";
import type { BranchResult } from "./runner.ts";

export const USER_TYPE = "fusion-user";
export const FINAL_TYPE = "fusion-final";
export const PROGRESS_KEY = "fusion-progress";

/** The question is shown as a normal user turn. */
export const renderUserMessage: MessageRenderer = (message, options, theme) => {
	const text = typeof message.content === "string" ? message.content : "";
	return new Text(theme.fg("userMessageText", text), options.outputPad, 0);
};

/** The conclusion is shown as a normal assistant turn, rendered as Markdown. */
export const renderFinalMessage: MessageRenderer = (message, options, theme) => {
	const text = typeof message.content === "string" ? message.content : "";
	if (text.trim() === "") return undefined;
	return new Markdown(text, options.outputPad, 0, getMarkdownTheme());
};

export interface ProgressState {
	done: number;
	total: number;
	dropped: number;
	stage: "members" | "judge" | "done";
	elapsedMs: number;
}

export function progressLines(state: ProgressState): string[] {
	const stage =
		state.stage === "members"
			? `并行推理 ${state.done}/${state.total}`
			: state.stage === "judge"
				? `择优汇总（${state.done - state.dropped}/${state.total} 路可用）`
				: `融合完成 ${state.done - state.dropped}/${state.total}`;
	const parts = [stage, `${(state.elapsedMs / 1000).toFixed(1)}s`];
	if (state.dropped > 0) parts.push(`丢弃 ${state.dropped}`);
	return [parts.join(" · ")];
}

export function summarizeBranches(
	branches: BranchResult[],
	metrics?: { elapsedMs: number; cost: number },
): string {
	const ok = branches.filter((branch) => branch.ok).length;
	const dropped = branches.length - ok;
	const parts = [`fusion ${ok}/${branches.length}`];
	if (dropped > 0) parts.push(`丢弃 ${dropped}`);
	if (metrics) {
		parts.push(`${(metrics.elapsedMs / 1000).toFixed(1)}s`);
		parts.push(`$${metrics.cost.toFixed(4)}`);
	}
	return parts.join(" · ");
}

export function branchOutcomeLine(branch: BranchResult): string {
	if (branch.ok) return `${branch.id} ok ${branch.durationMs}ms`;
	return `${branch.id} ${branch.droppedReason ?? "failed"} ${branch.durationMs}ms`;
}

/** Plain-text transcript used when writing a member log. */
export function messageToLogRecord(message: AgentMessage): unknown {
	return message;
}
