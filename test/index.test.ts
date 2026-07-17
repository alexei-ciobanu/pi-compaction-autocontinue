import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { describe, expect, it } from "vitest";
import {
	CONTINUATION_MESSAGE_TYPE,
	DEFAULT_CONTINUATION_PROMPT,
	registerCompactionAutocontinue,
	shouldAutoContinueAfterCompaction,
} from "../src/index.js";

interface TestEvent {
	reason: "manual" | "threshold" | "overflow";
	willRetry: boolean;
}

interface TestContext {
	hasPendingMessages: () => boolean;
	hasUI: boolean;
	ui: {
		notify: (message: string, level: string) => void;
	};
}

type TestHandler = (event: TestEvent, context: TestContext) => unknown;

function createHarness(options: { pending?: boolean } = {}) {
	let handler: TestHandler | undefined;
	const sent: Array<{ message: unknown; options: unknown }> = [];
	const notifications: Array<{ message: string; level: string }> = [];
	const api = {
		on(eventName: string, eventHandler: unknown) {
			if (eventName === "session_compact") handler = eventHandler as TestHandler;
		},
		sendMessage(message: unknown, sendOptions: unknown) {
			sent.push({ message, options: sendOptions });
		},
	} as unknown as ExtensionAPI;

	registerCompactionAutocontinue(api);
	if (!handler) throw new Error("Expected session_compact handler to register");

	return {
		handler,
		sent,
		notifications,
		context: {
			hasPendingMessages: () => options.pending === true,
			hasUI: true,
			ui: {
				notify: (message: string, level: string) => notifications.push({ message, level }),
			},
		} satisfies TestContext,
	};
}

describe("compaction continuation policy", () => {
	it("continues only after non-retrying threshold compaction", () => {
		expect(shouldAutoContinueAfterCompaction({ reason: "threshold", willRetry: false })).toBe(true);
		expect(shouldAutoContinueAfterCompaction({ reason: "threshold", willRetry: true })).toBe(false);
		expect(shouldAutoContinueAfterCompaction({ reason: "overflow", willRetry: true })).toBe(false);
		expect(shouldAutoContinueAfterCompaction({ reason: "manual", willRetry: false })).toBe(false);
	});

	it("queues one hidden follow-up after threshold compaction", () => {
		const harness = createHarness();
		harness.handler({ reason: "threshold", willRetry: false }, harness.context);

		expect(harness.sent).toEqual([
			{
				message: {
					customType: CONTINUATION_MESSAGE_TYPE,
					content: DEFAULT_CONTINUATION_PROMPT,
					display: false,
					details: { version: 1, trigger: "threshold-compaction" },
				},
				options: { deliverAs: "followUp", triggerTurn: true },
			},
		]);
		expect(harness.notifications).toEqual([
			{ message: "pi-compaction-autocontinue: continuing after threshold compaction", level: "info" },
		]);
	});

	it("does not interfere with manual or overflow compaction", () => {
		const harness = createHarness();
		harness.handler({ reason: "manual", willRetry: false }, harness.context);
		harness.handler({ reason: "overflow", willRetry: true }, harness.context);

		expect(harness.sent).toHaveLength(0);
		expect(harness.notifications).toHaveLength(0);
	});

	it("does not add a duplicate continuation when a message is already queued", () => {
		const harness = createHarness({ pending: true });
		harness.handler({ reason: "threshold", willRetry: false }, harness.context);

		expect(harness.sent).toHaveLength(0);
		expect(harness.notifications).toHaveLength(0);
	});

	it("supports an embedding-provided prompt without changing package defaults", () => {
		let handler: TestHandler | undefined;
		const sent: Array<{ message: unknown; options: unknown }> = [];
		const api = {
			on(eventName: string, eventHandler: unknown) {
				if (eventName === "session_compact") handler = eventHandler as TestHandler;
			},
			sendMessage(message: unknown, options: unknown) {
				sent.push({ message, options });
			},
		} as unknown as ExtensionAPI;
		registerCompactionAutocontinue(api, { continuationPrompt: "  Keep going.  ", notify: false });
		if (!handler) throw new Error("Expected session_compact handler to register");

		handler(
			{ reason: "threshold", willRetry: false },
			{
				hasPendingMessages: () => false,
				hasUI: true,
				ui: { notify: () => undefined },
			},
		);

		expect(sent[0]).toMatchObject({ message: { content: "Keep going." } });
	});
});
