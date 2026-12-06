/**
 * Fusion pipeline: fan out to members, then let the judge converge.
 *
 * Pure orchestration over injected runners so it can be unit tested without a
 * pi runtime.
 */

import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { Model } from "@earendil-works/pi-ai";
import { anonymousLabel, buildJudgePrompt, createJudgeToolBudget } from "./judge.ts";
import {
	type BranchRequest,
	type BranchResult,
	type BranchRunner,
	type RunnerContext,
	runBranches,
	sumUsage,
	addUsage,
	EMPTY_USAGE,
} from "./runner.ts";
import type { MemberSpec } from "./settings.ts";

export interface FusionMember extends MemberSpec {
	id: string;
	model: Model<any>;
}

export interface FusionInput {
	question: string;
	members: FusionMember[];
	seedMessages: AgentMessage[];
	cwd: string;
	agentDir: string;
	toolSources: ReadonlyMap<string, string>;
	tools: string[];
	timeoutMs: number;
	maxToolCalls: number;
	mainModel: Model<any>;
	mainThinkingLevel?: string;
	runner: BranchRunner;
	/** Defaults to `runner`; tests can inject a different judge runner. */
	judgeRunner?: BranchRunner;
	signal?: AbortSignal;
	onBranchDone?: (result: BranchResult) => void;
}

export type FusionFailure = "no-members" | "all-branches-failed" | "judge-failed";

export interface FusionOutcome {
	ok: boolean;
	answer: string;
	branches: BranchResult[];
	judge?: BranchResult;
	failure?: FusionFailure;
	error?: string;
	usage: {
		members: ReturnType<typeof sumUsage>;
		judge: ReturnType<typeof sumUsage>;
		total: ReturnType<typeof sumUsage>;
	};
	seedMessages: AgentMessage[];
	question: string;
}

export function labelMembers(members: Array<MemberSpec & { model: Model<any> }>): FusionMember[] {
	return members.map((member, index) => ({ ...member, id: anonymousLabel(index) }));
}

export function buildBranchRequests(members: FusionMember[], tools: string[], question: string): BranchRequest[] {
	return members.map((member) => ({
		id: member.id,
		model: member.model,
		thinkingLevel: member.thinkingLevel,
		tools,
		prompt: question,
	}));
}

function failure(
	input: FusionInput,
	branches: BranchResult[],
	failure: FusionFailure,
	error: string,
	judge?: BranchResult,
): FusionOutcome {
	const memberUsage = branches.reduce((total, branch) => addUsage(total, branch.usage), EMPTY_USAGE);
	const judgeUsage = judge?.usage ?? EMPTY_USAGE;
	return {
		ok: false,
		answer: "",
		branches,
		judge,
		failure,
		error,
		usage: { members: memberUsage, judge: judgeUsage, total: addUsage(memberUsage, judgeUsage) },
		seedMessages: input.seedMessages,
		question: input.question,
	};
}

export async function runFusion(input: FusionInput): Promise<FusionOutcome> {
	if (input.members.length === 0) {
		return failure(input, [], "no-members", "没有可用的 fusion 成员");
	}

	const requests = buildBranchRequests(input.members, input.tools, input.question);
	const context: RunnerContext = {
		cwd: input.cwd,
		agentDir: input.agentDir,
		seedMessages: input.seedMessages,
		timeoutMs: input.timeoutMs,
		toolSources: input.toolSources,
		signal: input.signal,
	};

	const branches = await runBranches(requests, context, input.runner, requests.length);
	for (const branch of branches) input.onBranchDone?.(branch);

	const successful = branches.filter((branch) => branch.ok && branch.text.trim() !== "");
	if (successful.length === 0) {
		return failure(input, branches, "all-branches-failed", "所有分支均失败，未产生结论");
	}

	const judgePrompt = buildJudgePrompt({
		question: input.question,
		answers: successful.map((branch, index) => ({ label: anonymousLabel(index), text: branch.text })),
		maxToolCalls: input.maxToolCalls,
	});

	const judgeRunner = input.judgeRunner ?? input.runner;
	const judge = await judgeRunner(
		{
			id: "judge",
			model: input.mainModel,
			thinkingLevel: input.mainThinkingLevel,
			tools: input.tools,
			prompt: judgePrompt,
		},
		{ ...context, extraExtensions: [createJudgeToolBudget(input.maxToolCalls)] },
	);

	const memberUsage = branches.reduce((total, branch) => addUsage(total, branch.usage), EMPTY_USAGE);
	const judgeUsage = judge.usage;
	if (!judge.ok || judge.text.trim() === "") {
		const outcome = failure(
			input,
			branches,
			"judge-failed",
			judge.error ?? "judge 未产出结论",
			judge,
		);
		outcome.usage = { members: memberUsage, judge: judgeUsage, total: addUsage(memberUsage, judgeUsage) };
		return outcome;
	}

	return {
		ok: true,
		answer: judge.text.trim(),
		branches,
		judge,
		usage: { members: memberUsage, judge: judgeUsage, total: addUsage(memberUsage, judgeUsage) },
		seedMessages: input.seedMessages,
		question: input.question,
	};
}

export { sumUsage };
