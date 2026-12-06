/**
 * Probe for task 4.3: run a real judge over conflicting answers.
 *
 * Run:  pi -e ./probes/judge.ts -p "/fjudge"
 * Then: cat probes/out/judge.log
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { getAgentDir, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { createJudgeToolBudget, buildJudgePrompt } from "../src/judge.ts";
import { createInProcessRunner, toolSourcesOf } from "../src/runner.ts";

const OUT_DIR = path.join(import.meta.dirname, "out");
const OUT = path.join(OUT_DIR, "judge.log");

function log(line: string) {
	fs.appendFileSync(OUT, `${line}\n`);
}

function assert(cond: boolean, label: string) {
	log(`${cond ? "PASS" : "FAIL"} ${label}`);
	if (!cond) process.exitCode = 1;
}

export default function (pi: ExtensionAPI) {
	pi.registerCommand("fjudge", {
		description: "probe the judge stage",
		handler: async (_args, ctx) => {
			fs.mkdirSync(OUT_DIR, { recursive: true });
			fs.writeFileSync(OUT, "");

			const tools = ["read", "grep", "find", "ls"];
			const prompt = buildJudgePrompt({
				question: "这个仓库 openspec/config.yaml 里配置的 schema 是什么？只回答名字。",
				answers: [
					{ label: "A1", text: "schema 是 `spec-driven`，在 openspec/config.yaml 第一行。" },
					{ label: "A2", text: "schema 是 `openspec-driven`，这是 OpenSpec 的默认值。" },
					{ label: "A3", text: "文件里没有写 schema。" },
				],
				maxToolCalls: 6,
			});

			const runner = createInProcessRunner();
			const result = await runner(
				{ id: "judge", model: ctx.model as never, thinkingLevel: ctx.thinkingLevel, tools, prompt },
				{
					cwd: ctx.cwd,
					agentDir: getAgentDir(),
					seedMessages: [],
					timeoutMs: 90_000,
					toolSources: toolSourcesOf(pi),
					extraExtensions: [createJudgeToolBudget(6)],
				},
			);

			const toolCalls = result.messages.flatMap((message) =>
				message.role === "assistant"
					? (message.content as Array<{ type: string; name?: string }>).filter((part) => part.type === "toolCall").map((part) => part.name)
					: [],
			);

			log(`ok=${result.ok} duration=${result.durationMs}ms tools=${JSON.stringify(toolCalls)}`);
			log("--- answer ---");
			log(result.text);
			log("--- checks ---");

			assert(result.ok, "4.3 judge produced a conclusion");
			assert(/spec-driven/.test(result.text), "4.3 judge resolved the conflicting claim");
			assert(!/答复?\s*A\d/.test(result.text), "4.3 answer does not reference candidate labels");
			assert(!/候选|多个模型|多份答复/.test(result.text), "4.3 answer hides fusion mechanics");
			assert(/config\.yaml|openspec\//.test(result.text), "4.3 answer carries a verifiable anchor");

			log("done");
		},
	});
}
