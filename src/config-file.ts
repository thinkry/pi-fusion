/**
 * Reads the fusion configuration.
 *
 * Precedence: `<cwd>/<CONFIG_DIR_NAME>/fusion.json` (project) wins over
 * `<agentDir>/fusion.json`. The project file is only honoured when the project
 * is trusted, matching how pi treats other project-local resources.
 *
 * The file is read on every invocation, so edits take effect without
 * reloading or restarting pi.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { CONFIG_DIR_NAME } from "@earendil-works/pi-coding-agent";

export const FUSION_CONFIG_FILE = "fusion.json";

export type ConfigSource = "project" | "agent";

export interface ConfigLocation {
	source: ConfigSource;
	path: string;
}

export function agentConfigPath(agentDir: string): string {
	return path.join(agentDir, FUSION_CONFIG_FILE);
}

export function projectConfigPath(cwd: string): string {
	return path.join(cwd, CONFIG_DIR_NAME, FUSION_CONFIG_FILE);
}

export interface ConfigFileResult {
	found: boolean;
	/** Parsed JSON when the file exists and parses. */
	raw?: unknown;
	/** Human readable problem to surface to the user. */
	error?: string;
}

/** Exported for callers that need a single, explicit location. */
export function fusionConfigPath(agentDir: string): string {
	return agentConfigPath(agentDir);
}

function readFile(file: string): ConfigFileResult {
	let text: string;
	try {
		text = fs.readFileSync(file, "utf8");
	} catch (error) {
		const code = (error as { code?: string }).code;
		if (code === "ENOENT") return { found: false };
		return { found: true, error: `无法读取 ${file}：${(error as Error).message}` };
	}

	if (text.trim() === "") return { found: true, error: `${file} 是空文件` };

	let parsed: unknown;
	try {
		parsed = JSON.parse(text);
	} catch (error) {
		return { found: true, error: `${file} 不是合法 JSON：${(error as Error).message}` };
	}

	if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
		return { found: true, error: `${file} 的顶层必须是对象` };
	}

	// Allow both `{ "members": ... }` and `{ "fusion": { "members": ... } }`
	// so an existing settings.json block can be pasted as-is.
	const block = parsed as Record<string, unknown>;
	return { found: true, raw: "fusion" in block && typeof block.fusion === "object" ? block.fusion : block };
}

export function readFusionConfigFile(agentDir: string): ConfigFileResult {
	return readFile(agentConfigPath(agentDir));
}

export interface ResolvedConfig extends ConfigFileResult {
	/** Which file the values came from, empty when nothing was found. */
	source?: ConfigSource;
	path: string;
	/** A project config exists but was ignored because the project is untrusted. */
	projectIgnored?: string;
}

export interface ReadFusionConfigOptions {
	agentDir: string;
	cwd: string;
	projectTrusted: boolean;
}

export function readFusionConfig(options: ReadFusionConfigOptions): ResolvedConfig {
	const projectPath = projectConfigPath(options.cwd);
	const project = readFile(projectPath);

	if (project.found) {
		if (!options.projectTrusted) {
			const agent = readFile(agentConfigPath(options.agentDir));
			return {
				...agent,
				source: agent.found ? "agent" : undefined,
				path: agent.found ? agentConfigPath(options.agentDir) : projectPath,
				projectIgnored: projectPath,
			};
		}
		return { ...project, source: "project", path: projectPath };
	}

	const agentPath = agentConfigPath(options.agentDir);
	const agent = readFile(agentPath);
	return { ...agent, source: agent.found ? "agent" : undefined, path: agentPath };
}
