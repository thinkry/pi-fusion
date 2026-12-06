/**
 * Parsing and validation of the `fusion` configuration block.
 *
 * This module deliberately depends on nothing but structural types so the
 * parser can be unit tested without a pi runtime.
 */

export const THINKING_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
export type ThinkingLevel = (typeof THINKING_LEVELS)[number];

export const READ_ONLY_TOOLS = ["read", "grep", "find", "ls"] as const;

export interface FusionSettings {
	members: string[];
	tools: string[];
	timeoutMs: number;
	maxMembers: number;
	judge: { maxToolCalls: number };
	log: { enabled: boolean };
}

export interface MemberSpec {
	/** Raw entry as written in settings. */
	raw: string;
	provider: string;
	modelId: string;
	thinkingLevel?: ThinkingLevel;
}

export interface UnavailableMember {
	raw: string;
	reason: string;
}

export interface ModelHandle {
	provider: string;
	id: string;
}

export interface ModelCatalog<TModel extends ModelHandle = ModelHandle> {
	find(provider: string, modelId: string): TModel | undefined;
	hasConfiguredAuth?(model: TModel): boolean;
}

export interface ResolvedMembers<TModel extends ModelHandle = ModelHandle> {
	/** Members in configured order, duplicates preserved. */
	available: Array<MemberSpec & { model: TModel }>;
	unavailable: UnavailableMember[];
	/** How many configured entries were dropped by maxMembers. */
	truncated: number;
	/** Human readable messages the caller should surface. */
	notices: string[];
}

export interface ToolSelection {
	tools: string[];
	missing: string[];
}

const DEFAULTS: FusionSettings = {
	members: [],
	tools: [...READ_ONLY_TOOLS],
	timeoutMs: 90_000,
	maxMembers: 8,
	judge: { maxToolCalls: 30 },
	log: { enabled: false },
};

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readStringArray(value: unknown): { value?: string[]; dropped: number } {
	if (!Array.isArray(value)) return { dropped: 0 };
	const kept = value
		.filter((entry): entry is string => typeof entry === "string" && entry.trim() !== "")
		.map((entry) => entry.trim());
	return { value: kept, dropped: value.length - kept.length };
}

function readPositiveInt(value: unknown, fallback: number): number {
	if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
	const rounded = Math.floor(value);
	return rounded > 0 ? rounded : fallback;
}

export function readFusionSettings(raw: unknown): { settings: FusionSettings; warnings: string[] } {
	const warnings: string[] = [];
	const block = isRecord(raw) ? raw : {};
	if (raw !== undefined && !isRecord(raw)) warnings.push("fusion 设置必须是对象，已忽略并改用默认值");

	const membersRead = readStringArray(block.members);
	if (membersRead.value === undefined && block.members !== undefined) {
		warnings.push("fusion.members 必须是字符串数组，已忽略并改用默认值");
	} else if (membersRead.dropped > 0) {
		warnings.push(`fusion.members 中有 ${membersRead.dropped} 个无效条目已忽略`);
	}

	const toolsRead = readStringArray(block.tools);
	if (toolsRead.value === undefined && block.tools !== undefined) {
		warnings.push("fusion.tools 必须是字符串数组，已忽略并改用默认值");
	} else if (toolsRead.dropped > 0) {
		warnings.push(`fusion.tools 中有 ${toolsRead.dropped} 个无效条目已忽略`);
	}

	const judgeBlock = isRecord(block.judge) ? block.judge : {};
	const logBlock = isRecord(block.log) ? block.log : {};

	return {
		settings: {
			members: membersRead.value ?? DEFAULTS.members,
			tools: toolsRead.value ?? DEFAULTS.tools,
			timeoutMs: readPositiveInt(block.timeoutMs, DEFAULTS.timeoutMs),
			maxMembers: readPositiveInt(block.maxMembers, DEFAULTS.maxMembers),
			judge: { maxToolCalls: readPositiveInt(judgeBlock.maxToolCalls, DEFAULTS.judge.maxToolCalls) },
			log: { enabled: logBlock.enabled === true },
		},
		warnings,
	};
}

/**
 * Parse `provider/model` or `provider/model:thinkingLevel` (alias `:level`).
 * A trailing `:<level>` is only treated as a thinking level when it matches a
 * known level, so model ids containing `:` stay intact.
 */
export function parseMember(raw: string): { spec?: Omit<MemberSpec, "raw">; error?: string } {
	const trimmed = raw.trim();
	if (trimmed === "") return { error: "成员条目为空" };

	const colon = trimmed.lastIndexOf(":");
	let body = trimmed;
	let thinkingLevel: ThinkingLevel | undefined;
	if (colon > 0) {
		const suffix = trimmed.slice(colon + 1);
		if ((THINKING_LEVELS as readonly string[]).includes(suffix)) {
			thinkingLevel = suffix as ThinkingLevel;
			body = trimmed.slice(0, colon);
		}
	}

	const slash = body.indexOf("/");
	if (slash <= 0 || slash === body.length - 1) {
		return { error: "成员必须写成 provider/model 或 provider/model:thinkingLevel" };
	}

	return {
		spec: {
			provider: body.slice(0, slash),
			modelId: body.slice(slash + 1),
			thinkingLevel,
		},
	};
}

export function resolveMembers<TModel extends ModelHandle>(
	settings: FusionSettings,
	catalog: ModelCatalog<TModel>,
): ResolvedMembers<TModel> {
	const unavailable: UnavailableMember[] = [];
	const available: Array<MemberSpec & { model: TModel }> = [];
	const notices: string[] = [];

	if (settings.members.length === 0) {
		notices.push("fusion.members 为空：请在 fusion.json 中配置成员列表");
		return { available, unavailable, truncated: 0, notices };
	}

	const considered = settings.members.slice(0, settings.maxMembers);
	const truncated = settings.members.length - considered.length;

	for (const raw of considered) {
		const parsed = parseMember(raw);
		if (!parsed.spec) {
			unavailable.push({ raw, reason: parsed.error ?? "无法解析" });
			continue;
		}
		const model = catalog.find(parsed.spec.provider, parsed.spec.modelId);
		if (!model) {
			unavailable.push({ raw, reason: `模型 ${parsed.spec.provider}/${parsed.spec.modelId} 不在模型目录中` });
			continue;
		}
		if (catalog.hasConfiguredAuth && !catalog.hasConfiguredAuth(model)) {
			unavailable.push({ raw, reason: `${parsed.spec.provider}/${parsed.spec.modelId} 缺少可用凭据` });
			continue;
		}
		available.push({ raw, ...parsed.spec, model });
	}

	if (unavailable.length > 0) {
		notices.push(`不可用成员 ${unavailable.length} 个：${unavailable.map((entry) => `${entry.raw}（${entry.reason}）`).join("；")}`);
	}
	if (truncated > 0) {
		notices.push(`成员数超过 maxMembers=${settings.maxMembers}，已忽略后 ${truncated} 个`);
	}

	return { available, unavailable, truncated, notices };
}

/** Keep configured order, drop unknown names, preserve duplicates. */
export function selectTools(requested: string[], availableNames: readonly string[]): ToolSelection {
	const known = new Set(availableNames);
	const tools: string[] = [];
	const missing: string[] = [];
	for (const name of requested) {
		if (known.has(name)) tools.push(name);
		else missing.push(name);
	}
	return { tools, missing };
}
