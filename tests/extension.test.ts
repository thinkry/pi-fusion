import assert from "node:assert/strict";
import * as path from "node:path";
import { after, test } from "node:test";
import { DefaultResourceLoader, getAgentDir } from "@earendil-works/pi-coding-agent";
import { CHILD_ENV } from "../src/guard.ts";
import {
	FINAL_TYPE,
	USER_TYPE,
	progressLines,
	renderFinalMessage,
	renderUserMessage,
	summarizeBranches,
} from "../src/render.ts";

const indexPath = path.join(import.meta.dirname, "..", "src", "index.ts");
const cwd = path.join(import.meta.dirname, "..");

async function loadCommands(): Promise<Set<string>> {
	const loader = new DefaultResourceLoader({
		cwd,
		agentDir: getAgentDir(),
		noExtensions: true,
		additionalExtensionPaths: [indexPath],
	});
	await loader.reload();
	const commands = new Set<string>();
	for (const extension of loader.getExtensions().extensions) {
		for (const name of extension.commands.keys()) commands.add(name);
	}
	return commands;
}

after(() => {
	delete process.env[CHILD_ENV];
});

test("/fusion is registered in a normal session", async () => {
	delete process.env[CHILD_ENV];
	const commands = await loadCommands();
	assert.equal(commands.has("fusion"), true);
});

test("/fusion is not registered in a child session", async () => {
	process.env[CHILD_ENV] = "1";
	const commands = await loadCommands();
	assert.equal(commands.has("fusion"), false);
});

test("message renderers return components for both custom message types", () => {
	const options = { expanded: false, outputPad: 0, keyHint: () => "" } as never;
	const theme = { fg: (_color: string, text: string) => text } as never;
	const user = renderUserMessage({ customType: USER_TYPE, content: "问题", role: "custom" } as never, options, theme);
	const final = renderFinalMessage({ customType: FINAL_TYPE, content: "结论", role: "custom" } as never, options, theme);
	assert.ok(user && typeof (user as { render?: unknown }).render === "function");
	assert.ok(final && typeof (final as { render?: unknown }).render === "function");
	assert.equal(renderFinalMessage({ customType: FINAL_TYPE, content: "   " } as never, options, theme), undefined);
});

test("summarizeBranches reports elapsed time and cost", () => {
	const branches = [
		{ ok: true, id: "A1" },
		{ ok: false, id: "A2" },
	] as never;
	const line = summarizeBranches(branches, { elapsedMs: 12_300, cost: 0.0123 });
	assert.match(line, /fusion 1\/2/);
	assert.match(line, /丢弃 1/);
	assert.match(line, /12\.3s/);
	assert.match(line, /\$0\.0123/);
});

test("progressLines reports stage, elapsed time and dropped count", () => {
	const members = progressLines({ done: 1, total: 3, dropped: 0, stage: "members", elapsedMs: 1500 });
	assert.match(members[0] ?? "", /并行推理 1\/3/);
	assert.match(members[0] ?? "", /1\.5s/);
	const judge = progressLines({ done: 3, total: 3, dropped: 1, stage: "judge", elapsedMs: 4200 });
	assert.match(judge[0] ?? "", /择优汇总（2\/3 路可用）/);
	assert.match(judge[0] ?? "", /丢弃 1/);
});
