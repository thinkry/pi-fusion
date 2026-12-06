/**
 * Child-session marker.
 *
 * In-process children are protected by extension trimming (they never load
 * this extension), so the marker mainly guards subprocess children, which
 * always load the full extension set.
 */

export const CHILD_ENV = "PI_FUSION_CHILD";

export function isChildSession(env: Record<string, string | undefined> = process.env): boolean {
	const value = env[CHILD_ENV];
	return value === "1" || value === "true";
}
