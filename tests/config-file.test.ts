import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";
import {
	agentConfigPath,
	FUSION_CONFIG_FILE,
	projectConfigPath,
	readFusionConfig,
	readFusionConfigFile,
} from "../src/config-file.ts";

const tempDir = () => fs.mkdtempSync(path.join(os.tmpdir(), "fusion-config-test-"));

const writeAgent = (agentDir: string, value: unknown) =>
	fs.writeFileSync(agentConfigPath(agentDir), typeof value === "string" ? value : JSON.stringify(value));

const writeProject = (cwd: string, value: unknown) => {
	fs.mkdirSync(path.dirname(projectConfigPath(cwd)), { recursive: true });
	fs.writeFileSync(projectConfigPath(cwd), typeof value === "string" ? value : JSON.stringify(value));
};

test("paths follow the agent directory and the pi config dir name", () => {
	const agentDir = tempDir();
	const cwd = tempDir();
	assert.equal(agentConfigPath(agentDir), path.join(agentDir, FUSION_CONFIG_FILE));
	assert.match(projectConfigPath(cwd), /\.pi[/\\]fusion\.json$/);
});

test("a missing agent file is reported as not found", () => {
	assert.deepEqual(readFusionConfigFile(tempDir()), { found: false });
});

test("a valid file is parsed", () => {
	const agentDir = tempDir();
	writeAgent(agentDir, { members: ["p/m"], timeoutMs: 1000 });
	const result = readFusionConfigFile(agentDir);
	assert.equal(result.found, true);
	assert.equal(result.error, undefined);
	assert.deepEqual(result.raw, { members: ["p/m"], timeoutMs: 1000 });
});

test("a wrapped fusion block is unwrapped", () => {
	const agentDir = tempDir();
	writeAgent(agentDir, { fusion: { members: ["p/m"] } });
	assert.deepEqual(readFusionConfigFile(agentDir).raw, { members: ["p/m"] });
});

test("invalid JSON reports the path and the parse problem", () => {
	const agentDir = tempDir();
	writeAgent(agentDir, "{ members: ");
	const result = readFusionConfigFile(agentDir);
	assert.equal(result.found, true);
	assert.match(result.error ?? "", /不是合法 JSON/);
	assert.match(result.error ?? "", /fusion\.json/);
	assert.equal(result.raw, undefined);
});

test("an empty file and a non-object root are rejected", () => {
	const agentDir = tempDir();
	writeAgent(agentDir, "   ");
	assert.match(readFusionConfigFile(agentDir).error ?? "", /空文件/);
	writeAgent(agentDir, "[1,2]");
	assert.match(readFusionConfigFile(agentDir).error ?? "", /顶层必须是对象/);
});

test("the project file wins over the agent file when trusted", () => {
	const agentDir = tempDir();
	const cwd = tempDir();
	writeAgent(agentDir, { members: ["agent/m"] });
	writeProject(cwd, { members: ["project/m"] });
	const config = readFusionConfig({ agentDir, cwd, projectTrusted: true });
	assert.equal(config.source, "project");
	assert.equal(config.path, projectConfigPath(cwd));
	assert.deepEqual(config.raw, { members: ["project/m"] });
});

test("the project file is ignored when the project is untrusted", () => {
	const agentDir = tempDir();
	const cwd = tempDir();
	writeAgent(agentDir, { members: ["agent/m"] });
	writeProject(cwd, { members: ["project/m"] });
	const config = readFusionConfig({ agentDir, cwd, projectTrusted: false });
	assert.equal(config.source, "agent");
	assert.deepEqual(config.raw, { members: ["agent/m"] });
	assert.equal(config.projectIgnored, projectConfigPath(cwd));
});

test("an untrusted project file is reported even without an agent file", () => {
	const agentDir = tempDir();
	const cwd = tempDir();
	writeProject(cwd, { members: ["project/m"] });
	const config = readFusionConfig({ agentDir, cwd, projectTrusted: false });
	assert.equal(config.found, false);
	assert.equal(config.projectIgnored, projectConfigPath(cwd));
});

test("an invalid project file fails instead of silently falling back", () => {
	const agentDir = tempDir();
	const cwd = tempDir();
	writeAgent(agentDir, { members: ["agent/m"] });
	writeProject(cwd, "{ oops");
	const config = readFusionConfig({ agentDir, cwd, projectTrusted: true });
	assert.equal(config.found, true);
	assert.equal(config.source, "project");
	assert.match(config.error ?? "", /不是合法 JSON/);
});

test("the agent file is used when no project file exists", () => {
	const agentDir = tempDir();
	const cwd = tempDir();
	writeAgent(agentDir, { members: ["agent/m"] });
	const config = readFusionConfig({ agentDir, cwd, projectTrusted: true });
	assert.equal(config.source, "agent");
	assert.deepEqual(config.raw, { members: ["agent/m"] });
	assert.equal(config.projectIgnored, undefined);
});
