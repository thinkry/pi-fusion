/**
 * Context snapshot helpers.
 *
 * Only type imports from pi, so these helpers can be unit tested without a
 * pi runtime.
 */

import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { Message } from "@earendil-works/pi-ai";

/** Text of the final user turn, or "" when the snapshot has none. */
export function lastUserText(messages: AgentMessage[]): string {
	for (let index = messages.length - 1; index >= 0; index--) {
		const message = messages[index];
		if (!message || message.role !== "user") continue;
		const content = message.content;
		if (typeof content === "string") return content;
		return content
			.filter((part) => part.type === "text")
			.map((part) => (part as { text: string }).text)
			.join("\n");
	}
	return "";
}

/** Append the current user message as its own turn. */
export function appendUserTurn(messages: AgentMessage[], text: string): AgentMessage[] {
	const message: Message = { role: "user", content: [{ type: "text", text }], timestamp: Date.now() };
	return [...messages, message as AgentMessage];
}

/**
 * Narrow a transcript to provider messages. Coding-agent specific roles
 * (bash executions, custom messages) carry no meaning for a nested session
 * that rebuilds its own prompt, so they are dropped.
 */
export function toSeedMessages(messages: AgentMessage[]): Message[] {
	return messages.filter((message): message is Message =>
		message.role === "system" || message.role === "user" || message.role === "assistant" || message.role === "toolResult",
	);
}
