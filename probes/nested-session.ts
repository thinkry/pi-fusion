/**
 * Probes for tasks 1.1 - 1.4: nested AgentSession inside a live pi session.
 *
 * Run:  pi -e ./probes/nested-session.ts -p "/fprobe"
 * Then: cat probes/out/nested-session.log
 *
 * This file is a development probe, not part of the extension runtime.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import {
	buildSessionContext,
	createAgentSession,
	DefaultResourceLoader,
	getAgentDir,
	SessionManager,
	type ExtensionAPI,
	type LoadExtensionsResult,
} from "@earendil-works/pi-coding-agent";

const WHITELIST = ["read", "grep", "find", "ls", "deepseek-search", "deepseek-fetch"];
const OUT_DIR = path.join(import.meta.dirname, "out");
const OUT = path.join(OUT_DIR, "nested-session.log");

function log(line: string) {
	fs.appendFileSync(OUT, `${line}\n`);
}

function assert(cond: boolean, label: string) {
	log(`${cond ? "PASS" : "FAIL"} ${label}`);
	if (!cond) process.exitCode = 1;
}

export default function (pi: ExtensionAPI) {
	pi.registerCommand("fprobe", {
		description: "probe nested AgentSession behaviour",
		handler: async (_args, ctx) => {
			fs.mkdirSync(OUT_DIR, { recursive: true });
			fs.writeFileSync(OUT, "");
			const cwd = ctx.cwd;

			// --- tool provenance (input for 3.3 filtering) ---
			const all = pi.getAllTools();
			const provenance = all.map((t) => `${t.name} <- ${t.sourceInfo.path}`);
			log(`tools: ${all.length}`);
			for (const p of provenance) log(`  ${p}`);

			// --- 1.1 nested session basics ---
			{
				const t0 = performance.now();
				const { session } = await createAgentSession({
					cwd,
					sessionManager: SessionManager.inMemory(cwd),
					model: ctx.model,
					tools: WHITELIST,
				});
				const ms = performance.now() - t0;
				try {
					const active = session.getActiveToolNames();
					log(`1.1 create=${ms.toFixed(0)}ms model=${session.model?.provider}/${session.model?.id}`);
					log(`1.1 active=${JSON.stringify(active)}`);
					assert(Boolean(session.model), "1.1 model resolved");
					assert(WHITELIST.every((n) => active.includes(n)), "1.1 all whitelisted tools active");
					assert(session.systemPrompt.length > 1000, "1.1 system prompt built");
				} finally {
					session.dispose();
				}
			}

			// --- 1.4 context inheritance ---
			{
				const sm = SessionManager.inMemory(cwd);
				sm.appendMessage({
					role: "user",
					content: [{ type: "text", text: "earlier question" }],
					timestamp: Date.now(),
				} as never);
				sm.appendMessage({
					role: "assistant",
					content: [{ type: "text", text: "earlier answer" }],
					timestamp: Date.now(),
				} as never);
				const snapshot = buildSessionContext(sm.getEntries()).messages;
				const { session } = await createAgentSession({
					cwd,
					sessionManager: sm,
					model: ctx.model,
					tools: WHITELIST,
				});
				try {
					const roles = session.messages.map((m) => m.role);
					log(`1.4 snapshot=${JSON.stringify(snapshot.map((m) => m.role))} child=${JSON.stringify(roles)}`);
					assert(snapshot.length === 2, "1.4 snapshot has two messages");
					assert(roles.length === 2 && roles[0] === "user" && roles[1] === "assistant", "1.4 child inherited history");
				} finally {
					session.dispose();
				}
			}

			// --- 1.2 extension trimming via extensionsOverride ---
			{
				const settingsManager = undefined;
				const loader = new DefaultResourceLoader({
					cwd,
					agentDir: getAgentDir(),
					settingsManager,
					extensionsOverride: (base: LoadExtensionsResult): LoadExtensionsResult => {
						const kept = base.extensions.filter((extension) =>
							WHITELIST.some((name) => extension.tools.has(name)),
						);
						log(`1.2 kept extensions: ${JSON.stringify(kept.map((e) => e.path))}`);
						log(`1.2 dropped extensions: ${JSON.stringify(base.extensions.filter((e) => !kept.includes(e)).map((e) => e.path))}`);
						return { ...base, extensions: kept };
					},
				});
				await loader.reload();
				const { session } = await createAgentSession({
					cwd,
					sessionManager: SessionManager.inMemory(cwd),
					model: ctx.model,
					tools: WHITELIST,
					resourceLoader: loader,
				});
				try {
					const active = session.getActiveToolNames();
					log(`1.2 model=${session.model?.provider}/${session.model?.id} active=${JSON.stringify(active)}`);
					assert(Boolean(session.model), "1.2 model still resolves with trimmed extensions");
					assert(active.includes("deepseek-search"), "1.2 web tool survived trimming");
					assert(active.includes("read"), "1.2 builtin tools survived trimming");
				} finally {
					session.dispose();
				}
			}

			// --- 1.3 abort behaviour ---
			{
				const { session } = await createAgentSession({
					cwd,
					sessionManager: SessionManager.inMemory(cwd),
					model: ctx.model,
					tools: WHITELIST,
				});
				try {
					const t0 = performance.now();
					const run = session.prompt("数到三百，每个数字单独一行输出。").catch((error: Error) => error);
					await new Promise((resolve) => setTimeout(resolve, 500));
					const tAbort = performance.now();
					await session.abort();
					const stopMs = performance.now() - tAbort;
					const outcome = await run;
					const totalMs = performance.now() - t0;
					log(`1.3 abort_ack=${stopMs.toFixed(0)}ms total=${totalMs.toFixed(0)}ms outcome=${outcome instanceof Error ? outcome.message : "resolved"}`);
					log(`1.3 messages=${JSON.stringify(session.messages.map((m) => m.role))}`);
					assert(stopMs < 5000, "1.3 abort returned promptly");
				} finally {
					session.dispose();
				}
			}

			log("done");
		},
	});
}
