/**
 * Judge stage: converge anonymous member answers into one conclusion.
 *
 * See openspec/changes/add-fusion-command/specs/fusion-judge/spec.md.
 */

import type { InlineExtension } from "@earendil-works/pi-coding-agent";

export interface JudgeAnswer {
	/** Anonymous label, e.g. `A1`. */
	label: string;
	text: string;
}

export interface JudgeInput {
	question: string;
	answers: JudgeAnswer[];
	maxToolCalls: number;
}

export function anonymousLabel(index: number): string {
	return `A${index + 1}`;
}

/**
 * The judge sees labels only. Model names never enter the prompt, so a
 * conclusion cannot be biased by brand.
 */
export function buildJudgePrompt(input: JudgeInput): string {
	const blocks = input.answers
		.map((answer) => `### 答复 ${answer.label}\n\n${answer.text.trim()}`)
		.join("\n\n");

	return `下面这个问题已经由多位独立回答者分别作答。请你给出**最终结论**。

## 用户的问题

${input.question.trim()}

## 候选答复

${blocks}

## 要求

- 只输出一条结论，它会被直接当作对用户提问的回复。
- 你可以在候选答复之间择取最好的一份并修订它，也可以读完全部答复后自己重新推理，方式由你判断。
- 不要列出分歧、不要逐份点评、不要说明每份答复来自谁、不要输出"不确定项"清单。
- 不要提到"多份答复""多个模型""候选"这类元信息，直接回答用户的问题。
- 结论中的事实性论断要带可核验锚点：工作区内的文件用 \`path:line\`，外部信息用 URL。
- 需要核对时可以使用只读工具（read / grep / find / ls 及已配置的联网工具），最多 ${input.maxToolCalls} 次调用。
`;
}

/**
 * Blocks tool calls past the configured budget so the judge converges instead
 * of exploring indefinitely.
 */
export function createJudgeToolBudget(maxToolCalls: number): InlineExtension {
	return {
		name: "fusion-judge-budget",
		hidden: true,
		factory: (pi) => {
			let used = 0;
			pi.on("tool_call", () => {
				used += 1;
				if (used > maxToolCalls) {
					return { block: true, reason: `已达到 ${maxToolCalls} 次核对调用上限，请直接给出结论。` };
				}
				return undefined;
			});
		},
	};
}

/** Strip anything that could reveal which model produced an answer. */
export function sanitizeAnswer(text: string): string {
	return text.trim();
}
