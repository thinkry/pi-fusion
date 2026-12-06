/**
 * Branch execution: one nested read-only pi session per fusion member.
 *
 * See openspec/changes/add-fusion-command/design.md (D1, D2, D7, D8, D10).
 */

import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { Model, Usage } from "@earendil-works/pi-ai";
import {
	createAgentSession,
	type AgentSession,
	DefaultResourceLoader,
	type ExtensionAPI,
	type InlineExtension,
	type LoadExtensionsResult,
	SessionManager,
} from "@earendil-works/pi-coding-agent";
import { toSeedMessages } from "./context.ts";

/** Extra time granted after the deadline before a branch is abandoned. */
const ABANDON_GRACE_MS = 10_000;

export type DroppedReason = "timeout" | "error" | "aborted";

export interface Deadline {
	/** Resolves as soon as the deadline expires or the outer signal aborts. */
	expired: Promise<Exclude<DroppedReason, "error">>;
	/** Resolves `graceMs` after expiry: the branch did not stop in time. */
	abandoned: Promise<void>;
	dispose(): void;
}

/**
 * Two-phase deadline: `expired` requests a stop, `abandoned` marks a branch
 * that ignored it and must no longer be awaited.
 */
export function createDeadline(options: {
	timeoutMs: number;
	graceMs?: number;
	signal?: AbortSignal;
	onExpire: (reason: Exclude<DroppedReason, "error">) => void;
}): Deadline {
	const graceMs = options.graceMs ?? ABANDON_GRACE_MS;
	let settled: Exclude<DroppedReason, "error"> | undefined;
	let resolveExpired: (reason: Exclude<DroppedReason, "error">) => void = () => {};
	let resolveAbandoned: () => void = () => {};
	let abandonTimer: ReturnType<typeof setTimeout> | undefined;

	const expired = new Promise<Exclude<DroppedReason, "error">>((resolve) => {
		resolveExpired = resolve;
	});
	const abandoned = new Promise<void>((resolve) => {
		resolveAbandoned = resolve;
	});

	const fire = (reason: Exclude<DroppedReason, "error">) => {
		if (settled) return;
		settled = reason;
		options.onExpire(reason);
		resolveExpired(reason);
		abandonTimer = setTimeout(resolveAbandoned, graceMs);
	};

	const timeoutTimer = setTimeout(() => fire("timeout"), options.timeoutMs);
	const onAbort = () => fire("aborted");
	if (options.signal?.aborted) fire("aborted");
	else options.signal?.addEventListener("abort", onAbort, { once: true });

	return {
		expired,
		abandoned,
		dispose() {
			clearTimeout(timeoutTimer);
			if (abandonTimer) clearTimeout(abandonTimer);
			options.signal?.removeEventListener("abort", onAbort);
		},
	};
}

export interface BranchRequest {
	/** Member label used in progress output and logs, e.g. `A1`. */
	id: string;
	model: Model<any>;
	thinkingLevel?: string;
	tools: string[];
	prompt: string;
}

export interface RunnerContext {
	cwd: string;
	agentDir: string;
	/** Transcript before the current user turn. */
	seedMessages: AgentMessage[];
	timeoutMs: number;
	/** Tool name to owning extension path, from `pi.getAllTools()`. */
	toolSources: ReadonlyMap<string, string>;
	signal?: AbortSignal;
	/** Extra inline extensions loaded into the child (e.g. the judge tool budget). */
	extraExtensions?: InlineExtension[];
}

export interface BranchResult {
	id: string;
	ok: boolean;
	/** Provider of the model that ran this branch. */
	provider: string;
	/** Model id of the model that ran this branch. */
	model: string;
	text: string;
	messages: AgentMessage[];
	usage: Usage;
	durationMs: number;
	droppedReason?: DroppedReason;
	error?: string;
	/** Requested tools that the child session did not activate. */
	missingTools: string[];
	/** Tools the child actually had available. */
	activeTools: string[];
}

export type BranchRunner = (request: BranchRequest, context: RunnerContext) => Promise<BranchResult>;

export const EMPTY_USAGE: Usage = {
	input: 0,
	output: 0,
	cacheRead: 0,
	cacheWrite: 0,
	totalTokens: 0,
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

export function addUsage(left: Usage, right: Usage): Usage {
	return {
		input: left.input + right.input,
		output: left.output + right.output,
		cacheRead: left.cacheRead + right.cacheRead,
		cacheWrite: left.cacheWrite + right.cacheWrite,
		totalTokens: left.totalTokens + right.totalTokens,
		cost: {
			input: left.cost.input + right.cost.input,
			output: left.cost.output + right.cost.output,
			cacheRead: left.cost.cacheRead + right.cost.cacheRead,
			cacheWrite: left.cost.cacheWrite + right.cost.cacheWrite,
			total: left.cost.total + right.cost.total,
		},
	};
}

export function sumUsage(messages: AgentMessage[]): Usage {
	let total = EMPTY_USAGE;
	for (const message of messages) {
		if (message.role !== "assistant") continue;
		const usage = (message as { usage?: Usage }).usage;
		if (usage) total = addUsage(total, usage);
	}
	return total;
}

export function lastAssistantText(messages: AgentMessage[]): string {
	for (let index = messages.length - 1; index >= 0; index--) {
		const message = messages[index];
		if (!message || message.role !== "assistant") continue;
		const content = (message as { content?: unknown }).content;
		if (!Array.isArray(content)) return "";
		return content
			.filter((part) => (part as { type?: string }).type === "text")
			.map((part) => (part as { text: string }).text)
			.join("\n")
			.trim();
	}
	return "";
}

/** Error carried by the final assistant message, if the provider failed. */
export function assistantError(messages: AgentMessage[]): { reason: DroppedReason; error: string } | undefined {
	for (let index = messages.length - 1; index >= 0; index--) {
		const message = messages[index];
		if (!message || message.role !== "assistant") continue;
		const stopReason = (message as { stopReason?: string }).stopReason;
		const errorMessage = (message as { errorMessage?: string }).errorMessage;
		if (stopReason === "error") return { reason: "error", error: errorMessage ?? "模型调用失败" };
		if (stopReason === "aborted") return { reason: "aborted", error: errorMessage ?? "已中断" };
		return undefined;
	}
	return undefined;
}

/**
 * Keep only extensions that declare at least one whitelisted tool, so a child
 * session does not re-run unrelated `session_start` side effects (MCP
 * connections, checkpoints, notifications). Built-in tools are registered
 * outside the extension list and are unaffected.
 */
export function trimExtensions(base: LoadExtensionsResult, toolSources: ReadonlyMap<string, string>, tools: string[]): LoadExtensionsResult {
	const owners = new Set<string>();
	for (const tool of tools) {
		const source = toolSources.get(tool);
		if (source && !source.startsWith("builtin:")) owners.add(source);
	}
	const kept = base.extensions.filter((extension) => {
		const path = extension.path;
		if (owners.has(path)) return true;
		for (const name of tools) {
			if (extension.tools.has(name)) return true;
		}
		return false;
	});
	return { ...base, extensions: kept };
}

export function createLoader(context: RunnerContext, tools: string[]): DefaultResourceLoader {
	return new DefaultResourceLoader({
		cwd: context.cwd,
		agentDir: context.agentDir,
		extensionFactories: context.extraExtensions,
		extensionsOverride: (base) => {
			const trimmed = trimExtensions(base, context.toolSources, tools);
			const inline = base.extensions.filter((extension) => extension.path === "<inline>");
			return { ...trimmed, extensions: [...inline, ...trimmed.extensions] };
		},
	});
}

function seedManager(context: RunnerContext): SessionManager {
	const manager = SessionManager.inMemory(context.cwd);
	for (const message of toSeedMessages(context.seedMessages)) {
		manager.appendMessage(message);
	}
	return manager;
}

function abandon(session: AgentSession): void {
	try {
		void Promise.resolve(session.dispose()).catch(() => {});
	} catch {
		// dispose is best effort
	}
}

export function createInProcessRunner(): BranchRunner {
	return async (request, context) => {
		const startedAt = Date.now();
		const duration = () => Date.now() - startedAt;
		const missingTools: string[] = [];
		let session: AgentSession | undefined;

		const fail = (reason: DroppedReason, error: string): BranchResult => ({
			id: request.id,
			ok: false,
			provider: request.model.provider,
			model: request.model.id,
			text: "",
			messages: [],
			usage: EMPTY_USAGE,
			durationMs: duration(),
			droppedReason: reason,
			error,
			missingTools,
			activeTools: [],
		});

		try {
			const loader = createLoader(context, request.tools);
			await loader.reload();
			const created = await createAgentSession({
				cwd: context.cwd,
				sessionManager: seedManager(context),
				model: request.model,
				thinkingLevel: request.thinkingLevel as never,
				tools: request.tools,
				resourceLoader: loader,
			});
			session = created.session;
		} catch (error) {
			return fail("error", error instanceof Error ? error.message : String(error));
		}

		if (!session) return fail("error", "会话创建失败");
		const active = session.getActiveToolNames();
		for (const tool of request.tools) {
			if (!active.includes(tool)) missingTools.push(tool);
		}

		const running = session;
		const stop = (reason: Exclude<DroppedReason, "error">) => {
			try {
				void Promise.resolve(running.abort()).catch(() => {});
			} catch {
				// abort is best effort
			}
			droppedReason = reason;
		};
		let droppedReason: Exclude<DroppedReason, "error"> | undefined;
		const deadline = createDeadline({
			timeoutMs: context.timeoutMs,
			onExpire: stop,
			signal: context.signal,
		});

		try {
			const run = running.prompt(request.prompt).catch((error: unknown) => error);
			const first = await Promise.race([
				run.then((outcome) => ({ kind: "run" as const, outcome })),
				deadline.expired.then((reason) => ({ kind: "deadline" as const, reason })),
			]);

			if (first.kind === "deadline") {
				const settled = await Promise.race([
					run.then(() => "settled" as const),
					deadline.abandoned.then(() => "abandoned" as const),
				]);
				const snapshot = running.messages.slice();
				abandon(running);
				return {
					id: request.id,
					ok: false,
					provider: request.model.provider,
					model: request.model.id,
					text: lastAssistantText(snapshot),
					messages: snapshot,
					usage: sumUsage(snapshot),
					durationMs: duration(),
					droppedReason: first.reason,
					error:
						settled === "abandoned"
							? first.reason === "timeout"
								? "超时后未能及时终止"
								: "中断后未能及时终止"
							: first.reason === "timeout"
								? "超时"
								: "已中断",
					missingTools,
					activeTools: active,
				};
			}

			const outcome = first.outcome;
			const messages = running.messages.slice();
			const text = running.getLastAssistantText() ?? lastAssistantText(messages);
			const usage = sumUsage(messages);
			const failed = outcome instanceof Error;
			const providerError = assistantError(messages);
			const reason: DroppedReason | undefined = failed ? "error" : (providerError?.reason ?? droppedReason);
			const failure =
				failed ? (outcome as Error).message : (providerError?.error ?? (text.trim() === "" ? "没有产出文本" : undefined));
			const result: BranchResult = {
				id: request.id,
				ok: !reason && text.trim() !== "",
				provider: request.model.provider,
				model: request.model.id,
				text,
				messages,
				usage,
				durationMs: duration(),
				droppedReason: reason,
				error: failure,
				missingTools,
				activeTools: active,
			};
			abandon(running);
			return result;
		} finally {
			deadline.dispose();
		}
	};
}

/** Run branch requests with bounded concurrency, preserving input order. */
export async function runBranches(
	requests: BranchRequest[],
	context: RunnerContext,
	runner: BranchRunner,
	concurrency: number,
): Promise<BranchResult[]> {
	const results = new Array<BranchResult>(requests.length);
	let next = 0;
	const limit = Math.max(1, Math.min(concurrency, requests.length || 1));
	const workers = Array.from({ length: limit }, async () => {
		while (true) {
			const index = next++;
			if (index >= requests.length) return;
			const request = requests[index] as BranchRequest;
			results[index] = await runner(request, context);
		}
	});
	await Promise.all(workers);
	return results;
}

/** Collect tool provenance from the running session, for extension trimming. */
export function toolSourcesOf(pi: ExtensionAPI): Map<string, string> {
	const sources = new Map<string, string>();
	for (const tool of pi.getAllTools()) {
		sources.set(tool.name, tool.sourceInfo.path);
	}
	return sources;
}
