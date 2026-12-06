/**
 * Optional per-turn fusion logs.
 *
 * Layout:
 *   <session dir>/<sessionId>.fusion/<turnId>/meta.json
 *   <session dir>/<sessionId>.fusion/<turnId>/branch-<n>.jsonl
 *
 * Fallback when the session is not persisted:
 *   <agentDir>/logs/fusion/<sessionId>/<turnId>/
 */

import * as fs from "node:fs";
import * as path from "node:path";
import type { FusionOutcome } from "./pipeline.ts";

const NOTICE_MARKER = "fusion-log-notice-shown";
const FALLBACK_DIR = "logs/fusion";

export interface LogTarget {
	enabled: boolean;
	agentDir: string;
	sessionId: string;
	sessionFile?: string;
	turnId: string;
}

export function resolveLogDir(target: LogTarget): string {
	if (target.sessionFile && target.sessionFile.trim() !== "") {
		return path.join(path.dirname(target.sessionFile), `${target.sessionId}.fusion`, target.turnId);
	}
	return path.join(target.agentDir, FALLBACK_DIR, target.sessionId, target.turnId);
}

/** Returns true the first time it is called for an agent directory. */
export function shouldShowLogNotice(agentDir: string): boolean {
	return !fs.existsSync(path.join(agentDir, NOTICE_MARKER));
}

export function markLogNoticeShown(agentDir: string): void {
	try {
		fs.mkdirSync(agentDir, { recursive: true });
		fs.writeFileSync(path.join(agentDir, NOTICE_MARKER), new Date().toISOString());
	} catch {
		// a missing marker only means the notice repeats
	}
}

export interface FusionLogInput extends LogTarget {
	outcome: FusionOutcome;
	elapsedMs: number;
	tools: string[];
	timeoutMs: number;
	maxToolCalls: number;
}

export async function writeFusionLog(input: FusionLogInput): Promise<string | undefined> {
	if (!input.enabled) return undefined;
	const dir = resolveLogDir(input);
	await fs.promises.mkdir(dir, { recursive: true });

	const meta = {
		turnId: input.turnId,
		sessionId: input.sessionId,
		question: input.outcome.question,
		elapsedMs: input.elapsedMs,
		ok: input.outcome.ok,
		failure: input.outcome.failure,
		error: input.outcome.error,
		tools: input.tools,
		timeoutMs: input.timeoutMs,
		maxToolCalls: input.maxToolCalls,
		members: input.outcome.branches.map((branch) => ({
			id: branch.id,
			provider: branch.provider,
			model: branch.model,
			ok: branch.ok,
			droppedReason: branch.droppedReason,
			error: branch.error,
			durationMs: branch.durationMs,
			missingTools: branch.missingTools,
			activeTools: branch.activeTools,
			usage: branch.usage,
		})),
		judge: input.outcome.judge
			? {
					provider: input.outcome.judge.provider,
					model: input.outcome.judge.model,
					ok: input.outcome.judge.ok,
					durationMs: input.outcome.judge.durationMs,
					usage: input.outcome.judge.usage,
				}
			: undefined,
		usage: input.outcome.usage,
	};
	await fs.promises.writeFile(path.join(dir, "meta.json"), `${JSON.stringify(meta, null, 2)}\n`, "utf8");

	for (const [index, branch] of input.outcome.branches.entries()) {
		const lines = branch.messages.map((message) => JSON.stringify(message)).join("\n");
		await fs.promises.writeFile(path.join(dir, `branch-${index + 1}.jsonl`), `${lines}\n`, "utf8");
	}

	if (input.outcome.judge) {
		const lines = input.outcome.judge.messages.map((message) => JSON.stringify(message)).join("\n");
		await fs.promises.writeFile(path.join(dir, "judge.jsonl"), `${lines}\n`, "utf8");
	}

	return dir;
}
