import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

export const EXTENSION_ID = "pi-compaction-autocontinue";
export const CONTINUATION_MESSAGE_TYPE = "pi-compaction-autocontinue";
export const DEFAULT_CONTINUATION_PROMPT =
	"Continue working on the current user request from the compacted checkpoint. Follow the checkpoint's next steps, use tools as needed, and complete the task. Do not stop merely to report that compaction occurred. If the task is already fully complete, state that succinctly and do not invent additional work.";

export interface CompactionEventLike {
	reason: "manual" | "threshold" | "overflow";
	willRetry: boolean;
}

export interface CompactionAutocontinueOptions {
	continuationPrompt?: string;
	notify?: boolean;
}

export function shouldAutoContinueAfterCompaction(event: CompactionEventLike): boolean {
	return event.reason === "threshold" && !event.willRetry;
}

export function registerCompactionAutocontinue(pi: ExtensionAPI, options: CompactionAutocontinueOptions = {}): void {
	const configuredPrompt = options.continuationPrompt?.trim();
	const continuationPrompt = configuredPrompt || DEFAULT_CONTINUATION_PROMPT;
	const notify = options.notify ?? true;

	pi.on("session_compact", (event, ctx) => {
		if (!shouldAutoContinueAfterCompaction(event)) return;

		// Pi already continues when a message is queued. Avoid adding a redundant turn.
		if (ctx.hasPendingMessages()) return;

		pi.sendMessage(
			{
				customType: CONTINUATION_MESSAGE_TYPE,
				content: continuationPrompt,
				display: false,
				details: {
					version: 1,
					trigger: "threshold-compaction",
				},
			},
			{
				deliverAs: "followUp",
				triggerTurn: true,
			},
		);

		if (notify && ctx.hasUI) {
			ctx.ui.notify(`${EXTENSION_ID}: continuing after threshold compaction`, "info");
		}
	});
}

export default function compactionAutocontinueExtension(pi: ExtensionAPI): void {
	registerCompactionAutocontinue(pi);
}
