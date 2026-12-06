/**
 * Subprocess branch runner: one `pi --mode json` child per member.
 *
 * This is the fallback for environments where an in-process nested session is
 * unacceptable. It trades ~1s of cold start per branch for process isolation.
 */

import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { Usage } from "@earendil-works/pi-ai";
import { buildSessionContext, SessionManager } from "@earendil-works/pi-coding-agent";
import { toSeedMessages } from "./context.ts";
import { CHILD_ENV } from "./guard.ts";
import {
	EMPTY_USAGE,
	type BranchRequest,
	type BranchResult,
	type BranchRunner,
	type RunnerContext,
	lastAssistantText,
	sumUsage,
} from "./runner.ts";

interface PiInvocation {
	command: string;
	args: string[];
}

function getPiInvocation(): PiInvocation {
	const script = process.argv[1];
	const isBunVirtualScript =
		script !== undefined && (script.startsWith("/$bunfs/root/") || /^[A-Za-z]:[\\/]~BUN[\\/]root[\\/]/.test(script));
	if (script && !isBunVirtualScript && fs.existsSync(script)) {
		return { command: process.execPath, args: [script] };
	}
	const execName = path.basename(process.execPath).toLowerCase();
	if (!/^(node|bun)(\.exe)?$/.test(execName)) return { command: process.execPath, args: [] };
	return { command: "pi", args: [] };
}

function modelArg(request: BranchRequest): string {
	const base = `${request.model.provider}/${request.model.id}`;
	return request.thinkingLevel ? `${base}:${request.thinkingLevel}` : base;
}

function parseJsonLine(line: string, state: { messages: AgentMessage[] }): void {
	if (line.trim() === "") return;
	let record: { type?: string; message?: AgentMessage };
	try {
		record = JSON.parse(line) as { type?: string; message?: AgentMessage };
	} catch {
		return;
	}
	if (record.type === "message_end" && record.message) state.messages.push(record.message);
}

export function createSubprocessRunner(): BranchRunner {
	const invocation = getPiInvocation();

	return async (request, context: RunnerContext) => {
		const startedAt = Date.now();
		const tempDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "pi-fusion-"));
		const sessionDir = path.join(tempDir, "sessions");
		let sessionFile: string | undefined;

		try {
			const manager = SessionManager.create(context.cwd, sessionDir);
			for (const message of toSeedMessages(context.seedMessages)) manager.appendMessage(message);
			sessionFile = manager.getSessionFile() ?? undefined;
			if (!sessionFile) throw new Error("无法创建临时会话文件");

			const args = [
				...invocation.args,
				"--session",
				sessionFile,
				"--model",
				modelArg(request),
				"--tools",
				request.tools.join(","),
				"--mode",
				"json",
				`--print`,
				request.prompt,
			];

			const collected: AgentMessage[] = [];
			const { code, stderr, killed } = await new Promise<{ code: number | null; stderr: string; killed: boolean }>(
				(resolve) => {
					const child = spawn(invocation.command, args, {
						cwd: context.cwd,
						env: { ...process.env, [CHILD_ENV]: "1" },
						stdio: ["ignore", "pipe", "pipe"],
					});
					let stderrBuffer = "";
					let pending = "";
					let stopped = false;

					const stop = () => {
						if (stopped) return;
						stopped = true;
						child.kill("SIGKILL");
					};

					const timer = setTimeout(stop, context.timeoutMs);
					const onAbort = () => stop();
					context.signal?.addEventListener("abort", onAbort, { once: true });

					child.stdout.setEncoding("utf8");
					child.stdout.on("data", (chunk: string) => {
						pending += chunk;
						const lines = pending.split("\n");
						pending = lines.pop() ?? "";
						for (const line of lines) parseJsonLine(line, { messages: collected });
					});
					child.stderr.setEncoding("utf8");
					child.stderr.on("data", (chunk: string) => {
						stderrBuffer += chunk;
					});

					const finish = (exitCode: number | null) => {
						clearTimeout(timer);
						context.signal?.removeEventListener("abort", onAbort);
						if (pending.trim() !== "") parseJsonLine(pending, { messages: collected });
						resolve({ code: exitCode, stderr: stderrBuffer, killed: stopped });
					};

					child.on("error", (error) => {
						stderrBuffer += String(error);
						finish(null);
					});
					child.on("close", finish);
				},
			);

			// Read the resumed session back so the transcript includes the seeded history.
			let messages: AgentMessage[] = collected;
			try {
				const reader = SessionManager.open(sessionFile);
				const full = buildSessionContext(reader.getEntries()).messages;
				if (full.length > 0) messages = full;
			} catch {
				// keep the streamed events when the file is unreadable
			}

			const text = lastAssistantText(messages);
			const usage: Usage = messages.length > 0 ? sumUsage(messages) : EMPTY_USAGE;
			const failed = killed || (code !== 0 && text.trim() === "");
			return {
				id: request.id,
				provider: request.model.provider,
				model: request.model.id,
				ok: !failed && text.trim() !== "",
				text,
				messages,
				usage,
				durationMs: Date.now() - startedAt,
				droppedReason: killed ? "timeout" : failed ? "error" : undefined,
				error: failed ? stderr.trim().split("\n").slice(-3).join("\n") || "子进程未产出文本" : undefined,
				missingTools: [],
				activeTools: request.tools,
			};
		} catch (error) {
			return {
				id: request.id,
				provider: request.model.provider,
				model: request.model.id,
				ok: false,
				text: "",
				messages: [],
				usage: EMPTY_USAGE,
				durationMs: Date.now() - startedAt,
				droppedReason: "error",
				error: error instanceof Error ? error.message : String(error),
				missingTools: [],
				activeTools: [],
			};
		} finally {
			void fs.promises.rm(tempDir, { recursive: true, force: true }).catch(() => {});
		}
	};
}
