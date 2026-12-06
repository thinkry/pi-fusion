/**
 * Probes for tasks 3.2, 3.3, 3.4: real nested session through the runner.
 *
 * Run:  pi -e ./probes/branch-runner.ts -p "/frunner"
 * Then: cat probes/out/branch-runner.log
 */

import * as fs from "node:fs";
import * as path from "node:path";
import {
	buildSessionContext,
	createAgentSession,
	getAgentDir,
	SessionManager,
	type ExtensionAPI,
} from "@earendil-works/pi-coding-agent";
import { createInProcessRunner, createLoader, toolSourcesOf } from "../src/runner.ts";
import { createSubprocessRunner } from "../src/subprocess-runner.ts";

const OUT_DIR = path.join(import.meta.dirname, "out");
const OUT = path.join(OUT_DIR, "branch-runner.log");

function log(line: string) {
	fs.appendFileSync(OUT, `${line}\n`);
}

function assert(cond: boolean, label: string) {
	log(`${cond ? "PASS" : "FAIL"} ${label}`);
	if (!cond) process.exitCode = 1;
}

export default function (pi: ExtensionAPI) {
	pi.registerCommand("frunner", {
		description: "probe the in-process branch runner",
		handler: async (_args, ctx) => {
			fs.mkdirSync(OUT_DIR, { recursive: true });
			fs.writeFileSync(OUT, "");

			const seedManager = SessionManager.inMemory(ctx.cwd);
			seedManager.appendMessage({
				role: "user",
				content: [{ type: "text", text: "earlier question" }],
				timestamp: Date.now(),
			} as never);
			seedManager.appendMessage({
				role: "assistant",
				content: [{ type: "text", text: "earlier answer" }],
				api: "openai-completions",
				provider: "test",
				model: "test",
				stopReason: "stop",
				usage: {
					input: 1,
					output: 1,
					cacheRead: 0,
					cacheWrite: 0,
					totalTokens: 2,
					cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
				},
				timestamp: Date.now(),
			} as never);
			const seed = buildSessionContext(seedManager.getEntries()).messages;
			log(`seed roles: ${JSON.stringify(seed.map((message) => message.role))}`);

			const toolSources = toolSourcesOf(pi);
			const tools = ["read", "grep", "find", "ls", "deepseek-search", "bogus-tool"];

			// 3.3: what a trimmed child session actually loads
			{
				const loader = createLoader(
					{ cwd: ctx.cwd, agentDir: getAgentDir(), toolSources, seedMessages: seed, timeoutMs: 5_000 },
					tools,
				);
				await loader.reload();
				const { session, extensionsResult } = await createAgentSession({
					cwd: ctx.cwd,
					sessionManager: SessionManager.inMemory(ctx.cwd),
					model: ctx.model,
					tools,
					resourceLoader: loader,
				});
				try {
					const loaded = extensionsResult.extensions.map((extension) => extension.path);
					log(`3.3 loaded extensions: ${JSON.stringify(loaded)}`);
					assert(
						loaded.length > 0 && loaded.every((entry) => entry.includes("pi-deepseek-web-tools")),
						"3.3 only tool-providing extensions survive trimming",
					);
					assert(
						!loaded.some((entry) => entry.includes("notify-done") || entry.includes("custom-provider")),
						"3.3 unrelated extensions are not loaded",
					);
				} finally {
					session.dispose();
				}
			}

			// 3.2 + 3.4: run a real branch through the runner
			{
				const runner = createInProcessRunner();
				const result = await runner(
					{
						id: "A1",
						model: ctx.model as never,
						tools,
						prompt: "只回复 ok 两个字符，不要调用工具。",
					},
					{
						cwd: ctx.cwd,
						agentDir: getAgentDir(),
						seedMessages: seed,
						timeoutMs: 60_000,
						toolSources,
					},
				);
				log(`3.2 roles: ${JSON.stringify(result.messages.map((message) => message.role))}`);
				log(`3.2 text=${JSON.stringify(result.text.slice(0, 40))} duration=${result.durationMs}ms usage=${result.usage.totalTokens} error=${JSON.stringify(result.error)}`);
				log(`3.4 missing=${JSON.stringify(result.missingTools)} active=${JSON.stringify(result.activeTools)}`);
				assert(result.ok, "3.2 branch completed");
				// pi inserts its (rebuilt) system prompt as a mid-conversation patch when the
				// seeded history does not start with one; that message is expected here.
				const conversational = result.messages.filter((message) => message.role !== "system").map((message) => message.role);
				log(`3.2 conversational roles: ${JSON.stringify(conversational)}`);
				assert(
					JSON.stringify(conversational) === JSON.stringify(["user", "assistant", "user", "assistant"]),
					"3.2 child transcript is seed plus user turn plus answer",
				);
				assert(result.missingTools.length === 1 && result.missingTools[0] === "bogus-tool", "3.4 missing tool reported");
				assert(result.activeTools.includes("deepseek-search"), "3.4 installed tools stay active");
				assert(!result.activeTools.includes("bash"), "3.4 bash is not available");
			}

			// 3.5: deadline drops a slow branch without blocking
			{
				const runner = createInProcessRunner();
				const result = await runner(
					{
						id: "T1",
						model: ctx.model as never,
						tools: ["read"],
						prompt: "详细解释一下你的推理过程。",
					},
					{
						cwd: ctx.cwd,
						agentDir: getAgentDir(),
						seedMessages: [],
						timeoutMs: 50,
						toolSources,
					},
				);
				log(`3.5 ok=${result.ok} reason=${result.droppedReason} duration=${result.durationMs}ms error=${JSON.stringify(result.error)}`);
				assert(!result.ok && result.droppedReason === "timeout", "3.5 slow branch dropped as timeout");
				assert(result.durationMs < 5_000, "3.5 dropping does not block");
			}

			// 3.7: subprocess fallback returns text for the same request shape
			{
				const runner = createSubprocessRunner();
				const result = await runner(
					{
						id: "S1",
						model: ctx.model as never,
						tools: ["read", "grep", "find", "ls"],
						prompt: "只回复 ok 两个字符。",
					},
					{
						cwd: ctx.cwd,
						agentDir: getAgentDir(),
						seedMessages: seed,
						timeoutMs: 90_000,
						toolSources,
					},
				);
				log(`3.7 ok=${result.ok} duration=${result.durationMs}ms text=${JSON.stringify(result.text.slice(0, 40))} roles=${JSON.stringify(result.messages.map((m) => m.role))}`);
				assert(result.ok && result.text.trim() !== "", "3.7 subprocess runner returns text");
				assert(result.durationMs < 90_000, "3.7 subprocess runner finishes");
			}

			// 5.5: an aborted outer signal drops the branch
			{
				const controller = new AbortController();
				const runner = createInProcessRunner();
				const running = runner(
					{ id: "X1", model: ctx.model as never, tools: ["read"], prompt: "详细解释一下你的推理过程。" },
					{
						cwd: ctx.cwd,
						agentDir: getAgentDir(),
						seedMessages: [],
						timeoutMs: 90_000,
						toolSources,
						signal: controller.signal,
					},
				);
				setTimeout(() => controller.abort(), 200);
				const result = await running;
				log(`5.5 ok=${result.ok} reason=${result.droppedReason} duration=${result.durationMs}ms`);
				assert(!result.ok && result.droppedReason === "aborted", "5.5 aborted branch is dropped");
				assert(result.durationMs < 5_000, "5.5 abort returns promptly");
			}

			log("done");
		},
	});
}
