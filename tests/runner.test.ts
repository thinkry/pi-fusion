import assert from "node:assert/strict";
import { test } from "node:test";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { LoadExtensionsResult } from "@earendil-works/pi-coding-agent";
import { appendUserTurn, lastUserText, toSeedMessages } from "../src/context.ts";
import {
	addUsage,
	createDeadline,
	EMPTY_USAGE,
	type BranchRequest,
	type BranchResult,
	type BranchRunner,
	lastAssistantText,
	runBranches,
	sumUsage,
	trimExtensions,
} from "../src/runner.ts";

const userMessage = (text: string): AgentMessage => ({ role: "user", content: [{ type: "text", text }], timestamp: 1 }) as AgentMessage;

const assistantMessage = (text: string, usage?: unknown): AgentMessage =>
	({
		role: "assistant",
		content: [{ type: "text", text }],
		api: "openai-completions",
		provider: "test",
		model: "test",
		usage,
		timestamp: 1,
	}) as never;

const fakeExtension = (path: string, toolNames: string[]) =>
	({
		path,
		resolvedPath: path,
		tools: new Map(toolNames.map((name) => [name, {}])),
	}) as unknown as LoadExtensionsResult["extensions"][number];

test("createDeadline fires timeout once", async () => {
	const reasons: string[] = [];
	const deadline = createDeadline({
		timeoutMs: 20,
		graceMs: 5,
		onExpire: (reason) => reasons.push(reason),
	});
	try {
		assert.equal(await deadline.expired, "timeout");
		await deadline.abandoned;
		assert.deepEqual(reasons, ["timeout"]);
	} finally {
		deadline.dispose();
	}
});

test("createDeadline fires aborted when the outer signal aborts", async () => {
	const controller = new AbortController();
	const reasons: string[] = [];
	const deadline = createDeadline({
		timeoutMs: 5_000,
		graceMs: 5,
		signal: controller.signal,
		onExpire: (reason) => reasons.push(reason),
	});
	try {
		controller.abort();
		assert.equal(await deadline.expired, "aborted");
		assert.deepEqual(reasons, ["aborted"]);
	} finally {
		deadline.dispose();
	}
});

test("createDeadline fire is idempotent", async () => {
	const reasons: string[] = [];
	const controller = new AbortController();
	const deadline = createDeadline({
		timeoutMs: 10,
		graceMs: 5,
		signal: controller.signal,
		onExpire: (reason) => reasons.push(reason),
	});
	try {
		controller.abort();
		await deadline.expired;
		await new Promise((resolve) => setTimeout(resolve, 30));
		assert.equal(reasons.length, 1);
	} finally {
		deadline.dispose();
	}
});

test("runBranches preserves order while running with a concurrency limit", async () => {
	const seen: string[] = [];
	const runner: BranchRunner = async (request) => {
		seen.push(request.id);
		await new Promise((resolve) => setTimeout(resolve, request.id === "A" ? 20 : 1));
		return { id: request.id, ok: true, text: request.id } as BranchResult;
	};
	const requests = ["A", "B", "C"].map((id) => ({ id }) as BranchRequest);
	const results = await runBranches(requests, {} as never, runner, 2);
	assert.deepEqual(
		results.map((result) => result.id),
		["A", "B", "C"],
	);
	assert.equal(seen.length, 3);
});

test("runBranches keeps the results of failed branches", async () => {
	const runner: BranchRunner = async (request) => ({
		id: request.id,
		ok: request.id !== "B",
		text: request.id,
		droppedReason: request.id === "B" ? "timeout" : undefined,
	}) as BranchResult;
	const results = await runBranches([{ id: "A" }, { id: "B" }] as BranchRequest[], {} as never, runner, 2);
	assert.equal(results.filter((result) => result.ok).length, 1);
	assert.equal(results[1]?.droppedReason, "timeout");
});

test("trimExtensions keeps only extensions that own a whitelisted tool", () => {
	const base = {
		extensions: [fakeExtension("/x/web.ts", ["deepseek-search", "deepseek-fetch"]), fakeExtension("/x/notify.ts", [])],
		errors: [],
		runtime: {},
	} as unknown as LoadExtensionsResult;
	const sources = new Map([
		["read", "builtin:read"],
		["deepseek-search", "/x/web.ts"],
	]);
	const trimmed = trimExtensions(base, sources, ["read", "deepseek-search"]);
	assert.deepEqual(
		trimmed.extensions.map((extension) => extension.path),
		["/x/web.ts"],
	);
	assert.deepEqual(base.extensions.length, 2);
});

test("trimExtensions drops everything when only builtin tools are whitelisted", () => {
	const base = {
		extensions: [fakeExtension("/x/web.ts", ["deepseek-search"])],
		errors: [],
		runtime: {},
	} as unknown as LoadExtensionsResult;
	const trimmed = trimExtensions(base, new Map([["read", "builtin:read"]]), ["read", "grep"]);
	assert.equal(trimmed.extensions.length, 0);
});

test("sumUsage adds every assistant message and ignores the rest", () => {
	const usage = { ...EMPTY_USAGE, input: 10, output: 5, totalTokens: 15 };
	const messages = [userMessage("hi"), assistantMessage("a", usage), assistantMessage("b", usage)];
	const total = sumUsage(messages);
	assert.equal(total.input, 20);
	assert.equal(total.output, 10);
	assert.equal(total.totalTokens, 30);
	assert.deepEqual(addUsage(EMPTY_USAGE, EMPTY_USAGE), EMPTY_USAGE);
});

test("sumUsage returns empty usage when nothing is reported", () => {
	assert.deepEqual(sumUsage([userMessage("hi")]), EMPTY_USAGE);
});

test("lastAssistantText returns the newest assistant text", () => {
	const messages = [assistantMessage("old"), userMessage("q"), assistantMessage("new")];
	assert.equal(lastAssistantText(messages), "new");
	assert.equal(lastAssistantText([userMessage("q")]), "");
});

test("toSeedMessages drops coding-agent specific roles", () => {
	const messages = [
		userMessage("hi"),
		{ role: "bashExecution", command: "ls", output: "", timestamp: 1 } as unknown as AgentMessage,
		assistantMessage("a"),
	];
	assert.deepEqual(
		toSeedMessages(messages).map((message) => message.role),
		["user", "assistant"],
	);
});

test("appendUserTurn appends exactly one user message", () => {
	const messages = appendUserTurn([userMessage("first")], "second");
	assert.equal(messages.length, 2);
	assert.equal(lastUserText(messages), "second");
});
