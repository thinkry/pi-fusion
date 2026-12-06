import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";
import { markLogNoticeShown, resolveLogDir, shouldShowLogNotice, writeFusionLog } from "../src/log.ts";
import type { FusionOutcome } from "../src/pipeline.ts";
import { EMPTY_USAGE } from "../src/runner.ts";

const outcome: FusionOutcome = {
	ok: true,
	answer: "结论",
	branches: [
		{
			id: "A1",
			ok: true,
			provider: "p",
			model: "m",
			text: "member answer",
			messages: [{ role: "user", content: "q", timestamp: 1 } as never],
			usage: EMPTY_USAGE,
			durationMs: 12,
			missingTools: [],
			activeTools: ["read"],
		},
		{
			id: "A2",
			ok: false,
			provider: "p",
			model: "m2",
			text: "",
			messages: [],
			usage: EMPTY_USAGE,
			durationMs: 30,
			droppedReason: "timeout",
			error: "超时",
			missingTools: [],
			activeTools: [],
		},
	],
	usage: { members: EMPTY_USAGE, judge: EMPTY_USAGE, total: EMPTY_USAGE },
	seedMessages: [],
	question: "q",
};

const tempDir = () => fs.mkdtempSync(path.join(os.tmpdir(), "fusion-log-test-"));

test("resolveLogDir prefers the session directory", () => {
	const dir = resolveLogDir({
		enabled: true,
		agentDir: "/agent",
		sessionId: "s1",
		sessionFile: "/sessions/dir/s1.jsonl",
		turnId: "t1",
	});
	assert.equal(dir, path.join("/sessions/dir", "s1.fusion", "t1"));
});

test("resolveLogDir falls back to the agent directory without a session file", () => {
	const dir = resolveLogDir({ enabled: true, agentDir: "/agent", sessionId: "s1", turnId: "t1" });
	assert.equal(dir, path.join("/agent", "logs/fusion", "s1", "t1"));
});

test("writeFusionLog does nothing when disabled", async () => {
	const root = tempDir();
	const dir = await writeFusionLog({
		enabled: false,
		agentDir: root,
		sessionId: "s1",
		turnId: "t1",
		outcome,
		elapsedMs: 100,
		tools: ["read"],
		timeoutMs: 1000,
		maxToolCalls: 3,
	});
	assert.equal(dir, undefined);
	assert.deepEqual(fs.readdirSync(root), []);
});

test("writeFusionLog writes meta plus one line file per branch and the judge", async () => {
	const root = tempDir();
	const sessionFile = path.join(root, "session.jsonl");
	fs.writeFileSync(sessionFile, "");
	const dir = await writeFusionLog({
		enabled: true,
		agentDir: root,
		sessionId: "s1",
		sessionFile,
		turnId: "t1",
		outcome: { ...outcome, judge: { ...outcome.branches[0]!, id: "judge", usage: EMPTY_USAGE } },
		elapsedMs: 1234,
		tools: ["read", "grep"],
		timeoutMs: 5000,
		maxToolCalls: 4,
	});
	assert.ok(dir);
	const files = fs.readdirSync(dir as string).sort();
	assert.deepEqual(files, ["branch-1.jsonl", "branch-2.jsonl", "judge.jsonl", "meta.json"]);
	const meta = JSON.parse(fs.readFileSync(path.join(dir as string, "meta.json"), "utf8"));
	assert.equal(meta.members.length, 2);
	assert.equal(meta.members[1].droppedReason, "timeout");
	assert.equal(meta.members[1].error, "超时");
	assert.equal(meta.tools.length, 2);
	assert.equal(meta.judge.provider, "p");
	const branch = fs.readFileSync(path.join(dir as string, "branch-1.jsonl"), "utf8").trim().split("\n");
	assert.equal(branch.length, 1);
	assert.match(branch[0] ?? "", /"role":"user"/);
});

test("the log notice is shown once per agent directory", () => {
	const root = tempDir();
	assert.equal(shouldShowLogNotice(root), true);
	markLogNoticeShown(root);
	assert.equal(shouldShowLogNotice(root), false);
});
