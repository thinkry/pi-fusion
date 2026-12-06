import assert from "node:assert/strict";
import { test } from "node:test";
import {
	type ModelCatalog,
	type ModelHandle,
	parseMember,
	readFusionSettings,
	resolveMembers,
	selectTools,
} from "../src/settings.ts";

const catalog = (entries: string[], withAuth = true): ModelCatalog => {
	const models = new Map<string, ModelHandle>();
	for (const entry of entries) {
		const slash = entry.indexOf("/");
		const provider = entry.slice(0, slash);
		const id = entry.slice(slash + 1);
		models.set(`${provider}/${id}`, { provider, id });
	}
	return {
		find: (provider, modelId) => models.get(`${provider}/${modelId}`),
		hasConfiguredAuth: () => withAuth,
	};
};

test("readFusionSettings applies defaults when the block is absent", () => {
	const { settings, warnings } = readFusionSettings(undefined);
	assert.deepEqual(settings.members, []);
	assert.deepEqual(settings.tools, ["read", "grep", "find", "ls"]);
	assert.equal(settings.timeoutMs, 90_000);
	assert.equal(settings.maxMembers, 8);
	assert.equal(settings.judge.maxToolCalls, 30);
	assert.equal(settings.log.enabled, false);
	assert.deepEqual(warnings, []);
});

test("readFusionSettings ignores malformed shapes but keeps valid fields", () => {
	const { settings, warnings } = readFusionSettings({
		members: "anthropic/claude-opus-4-5",
		tools: ["read", 42, " ", "grep"],
		timeoutMs: -5,
		maxMembers: 0,
		judge: { maxToolCalls: "many" },
		log: { enabled: "yes" },
	});
	assert.deepEqual(settings.members, []);
	assert.deepEqual(settings.tools, ["read", "grep"]);
	assert.equal(settings.timeoutMs, 90_000);
	assert.equal(settings.maxMembers, 8);
	assert.equal(settings.judge.maxToolCalls, 30);
	assert.equal(settings.log.enabled, false);
	assert.equal(warnings.length, 2);
});

test("parseMember reads provider/model with and without thinking level", () => {
	assert.deepEqual(parseMember("openai/gpt-5.2").spec, {
		provider: "openai",
		modelId: "gpt-5.2",
		thinkingLevel: undefined,
	});
	assert.deepEqual(parseMember("anthropic/claude-opus-4-5:high").spec, {
		provider: "anthropic",
		modelId: "claude-opus-4-5",
		thinkingLevel: "high",
	});
});

test("parseMember keeps colons that are not thinking levels", () => {
	assert.deepEqual(parseMember("local/llama:70b").spec, {
		provider: "local",
		modelId: "llama:70b",
		thinkingLevel: undefined,
	});
});

test("parseMember rejects malformed entries", () => {
	assert.equal(parseMember("gpt-5.2").error !== undefined, true);
	assert.equal(parseMember("/gpt-5.2").error !== undefined, true);
	assert.equal(parseMember("openai/").error !== undefined, true);
	assert.equal(parseMember("   ").error !== undefined, true);
});

test("resolveMembers keeps duplicates and order", () => {
	const { settings } = readFusionSettings({
		members: ["anthropic/claude-opus-4-5:high", "deepseek/deepseek-flash", "deepseek/deepseek-flash"],
	});
	const resolved = resolveMembers(settings, catalog(["anthropic/claude-opus-4-5", "deepseek/deepseek-flash"]));
	assert.equal(resolved.available.length, 3);
	assert.deepEqual(
		resolved.available.map((member) => member.raw),
		["anthropic/claude-opus-4-5:high", "deepseek/deepseek-flash", "deepseek/deepseek-flash"],
	);
	assert.equal(resolved.available[0]?.thinkingLevel, "high");
	assert.deepEqual(resolved.unavailable, []);
});

test("resolveMembers reports unknown models and missing auth", () => {
	const { settings } = readFusionSettings({
		members: ["ghost/model", "known/model", "noauth/model"],
	});
	const resolved = resolveMembers(settings, {
		find: (provider, modelId) =>
			provider === "known" || provider === "noauth" ? { provider, id: modelId } : undefined,
		hasConfiguredAuth: (model) => model.provider !== "noauth",
	});
	assert.equal(resolved.available.length, 1);
	assert.equal(resolved.unavailable.length, 2);
	assert.match(resolved.unavailable[0]?.reason ?? "", /不在模型目录/);
	assert.match(resolved.unavailable[1]?.reason ?? "", /凭据/);
	assert.equal(resolved.notices.length, 1);
	assert.match(resolved.notices[0] ?? "", /不可用成员 2 个/);
});

test("resolveMembers truncates to maxMembers and says how many were dropped", () => {
	const members = Array.from({ length: 12 }, (_, index) => `p/m${index}`);
	const { settings } = readFusionSettings({ members, maxMembers: 5 });
	const resolved = resolveMembers(settings, catalog(members));
	assert.equal(resolved.available.length, 5);
	assert.equal(resolved.truncated, 7);
	assert.match(resolved.notices.join("\n"), /已忽略后 7 个/);
});

test("resolveMembers reports an empty member list", () => {
	const { settings } = readFusionSettings({});
	const resolved = resolveMembers(settings, catalog([]));
	assert.equal(resolved.available.length, 0);
	assert.match(resolved.notices.join("\n"), /fusion\.members 为空/);
});

test("selectTools drops unknown tools and keeps duplicates", () => {
	const selection = selectTools(["read", "deepseek-search", "read", "nope"], [
		"read",
		"grep",
		"deepseek-search",
	]);
	assert.deepEqual(selection.tools, ["read", "deepseek-search", "read"]);
	assert.deepEqual(selection.missing, ["nope"]);
});

test("selectTools reports every requested tool as missing on an empty catalog", () => {
	const selection = selectTools(["read", "grep"], []);
	assert.deepEqual(selection.tools, []);
	assert.deepEqual(selection.missing, ["read", "grep"]);
});
