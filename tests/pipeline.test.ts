import assert from "node:assert/strict";
import { test } from "node:test";
import type { Model } from "@earendil-works/pi-ai";
import { buildJudgePrompt, createJudgeToolBudget } from "../src/judge.ts";
import { type FusionInput, labelMembers, runFusion } from "../src/pipeline.ts";
import { EMPTY_USAGE, type BranchRequest, type BranchResult, type BranchRunner } from "../src/runner.ts";
import type { ThinkingLevel } from "../src/settings.ts";

const model = (provider: string, id: string) => ({ provider, id }) as unknown as Model<any>;

const member = (raw: string, provider: string, id: string, thinkingLevel?: ThinkingLevel) => ({
	raw,
	provider,
	modelId: id,
	thinkingLevel,
	model: model(provider, id),
});

const baseInput = (runner: BranchRunner, overrides: Partial<FusionInput> = {}): FusionInput => ({
	question: "这个模块有没有并发问题",
	members: labelMembers([member("p/m1", "p", "m1"), member("p/m2", "p", "m2")]),
	seedMessages: [],
	cwd: "/tmp",
	agentDir: "/tmp/agent",
	toolSources: new Map(),
	tools: ["read", "grep"],
	timeoutMs: 1_000,
	maxToolCalls: 3,
	mainModel: model("main", "judge"),
	mainThinkingLevel: "high",
	runner,
	...overrides,
});

const okBranch = (request: BranchRequest, text: string): BranchResult => ({
	id: request.id,
	provider: request.model.provider,
	model: request.model.id,
	ok: true,
	text,
	messages: [],
	usage: EMPTY_USAGE,
	durationMs: 1,
	missingTools: [],
	activeTools: request.tools,
});

test("labelMembers produces anonymous labels and keeps duplicates", () => {
	const members = labelMembers([member("p/m", "p", "m"), member("p/m", "p", "m")]);
	assert.deepEqual(
		members.map((entry) => entry.id),
		["A1", "A2"],
	);
});

test("buildJudgePrompt carries the question, labels, and constraints", () => {
	const prompt = buildJudgePrompt({
		question: "这段代码有问题吗",
		answers: [
			{ label: "A1", text: "有问题：竞态条件" },
			{ label: "A2", text: "没有明显问题" },
		],
		maxToolCalls: 7,
	});
	assert.match(prompt, /这段代码有问题吗/);
	assert.match(prompt, /### 答复 A1/);
	assert.match(prompt, /### 答复 A2/);
	assert.match(prompt, /只输出一条结论/);
	assert.match(prompt, /不要列出分歧/);
	assert.match(prompt, /最多 7 次调用/);
});

test("buildJudgePrompt never mentions a member model name", () => {
	const prompt = buildJudgePrompt({
		question: "q",
		answers: [{ label: "A1", text: "answer" }],
		maxToolCalls: 3,
	});
	for (const marker of ["deepseek", "claude", "gpt", "provider", "anthropic", "openai"]) {
		assert.equal(prompt.toLowerCase().includes(marker), false, `prompt leaked ${marker}`);
	}
});

test("createJudgeToolBudget blocks calls past the budget", () => {
	const handlers: Array<() => unknown> = [];
	const fakePi = {
		on: (event: string, handler: () => unknown) => {
			if (event === "tool_call") handlers.push(handler);
			return () => {};
		},
	};
	const extension = createJudgeToolBudget(2);
	assert.equal(typeof extension, "object");
	if (typeof extension === "object") extension.factory(fakePi as never);
	assert.equal(handlers.length, 1);
	const fire = handlers[0] as () => unknown;
	assert.equal(fire(), undefined);
	assert.equal(fire(), undefined);
	const blocked = fire() as { block?: boolean };
	assert.equal(blocked.block, true);
});

test("runFusion sends member answers to the judge with the main model and member tools", async () => {
	let judgeRequest: BranchRequest | undefined;
	const runner: BranchRunner = async (request) => okBranch(request, `answer from ${request.id}`);
	const judgeRunner: BranchRunner = async (request) => {
		judgeRequest = request;
		return okBranch(request, "最终结论");
	};
	const outcome = await runFusion(baseInput(runner, { judgeRunner }));
	assert.equal(outcome.ok, true);
	assert.equal(outcome.answer, "最终结论");
	if (!judgeRequest) throw new Error("judge was not called");
	assert.equal(judgeRequest.model.id, "judge");
	assert.equal(judgeRequest.thinkingLevel, "high");
	assert.deepEqual(judgeRequest.tools, ["read", "grep"]);
	assert.match(judgeRequest.prompt, /answer from A1/);
	assert.match(judgeRequest.prompt, /answer from A2/);
});

test("runFusion does not call the judge when every member fails", async () => {
	let judgeCalls = 0;
	const runner: BranchRunner = async (request) => ({
		...okBranch(request, ""),
		ok: false,
		droppedReason: "timeout",
	});
	const judgeRunner: BranchRunner = async (request) => {
		judgeCalls += 1;
		return okBranch(request, "should not happen");
	};
	const outcome = await runFusion(baseInput(runner, { judgeRunner }));
	assert.equal(outcome.ok, false);
	assert.equal(outcome.failure, "all-branches-failed");
	assert.equal(judgeCalls, 0);
	assert.equal(outcome.answer, "");
});

test("runFusion still runs the judge when a single member succeeds", async () => {
	let judgeCalls = 0;
	const runner: BranchRunner = async (request) =>
		request.id === "A1" ? okBranch(request, "solitary answer") : { ...okBranch(request, ""), ok: false, droppedReason: "error" };
	const judgeRunner: BranchRunner = async (request) => {
		judgeCalls += 1;
		return okBranch(request, "conclusion");
	};
	const outcome = await runFusion(baseInput(runner, { judgeRunner }));
	assert.equal(judgeCalls, 1);
	assert.equal(outcome.ok, true);
	assert.equal(outcome.branches.filter((branch) => branch.ok).length, 1);
});

test("runFusion reports no members without calling anything", async () => {
	let calls = 0;
	const runner: BranchRunner = async (request) => {
		calls += 1;
		return okBranch(request, "x");
	};
	const outcome = await runFusion(baseInput(runner, { members: [] }));
	assert.equal(outcome.ok, false);
	assert.equal(outcome.failure, "no-members");
	assert.equal(calls, 0);
});

test("runFusion fails when the judge produces nothing", async () => {
	const runner: BranchRunner = async (request) => okBranch(request, "member answer");
	const judgeRunner: BranchRunner = async (request) => ({ ...okBranch(request, ""), ok: false, droppedReason: "error" });
	const outcome = await runFusion(baseInput(runner, { judgeRunner }));
	assert.equal(outcome.ok, false);
	assert.equal(outcome.failure, "judge-failed");
	assert.equal(outcome.branches.length, 2);
});
