import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { describe, expect, it } from "vitest";
import {
	CONTINUATION_MESSAGE_TYPE,
	DEFAULT_CONTINUATION_PROMPT,
	readPersistedEnabled,
	registerCompactionAutocontinue,
	shouldAutoContinueAfterCompaction,
	writePersistedEnabled,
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
type TestCommand = {
	getArgumentCompletions?: (prefix: string) => Array<{ value: string; label: string }> | null;
	handler: (arguments_: string, context: TestContext) => unknown;
};

function createHarness(options: { pending?: boolean; enabled?: boolean } = {}) {
	let handler: TestHandler | undefined;
	const sent: Array<{ message: unknown; options: unknown }> = [];
	const notifications: Array<{ message: string; level: string }> = [];
	const persisted: boolean[] = [];
	let command: TestCommand | undefined;
	const api = {
		on(eventName: string, eventHandler: unknown) {
			if (eventName === "session_compact") handler = eventHandler as TestHandler;
		},
		registerCommand(commandName: string, commandOptions: TestCommand) {
			if (commandName === "compaction-autocontinue") command = commandOptions;
		},
		sendMessage(message: unknown, sendOptions: unknown) {
			sent.push({ message, options: sendOptions });
		},
	} as unknown as ExtensionAPI;

	registerCompactionAutocontinue(api, {
		initialEnabled: options.enabled ?? true,
		persistEnabled: (value) => persisted.push(value),
	});
	if (!handler) throw new Error("Expected session_compact handler to register");
	if (!command) throw new Error("Expected compaction-autocontinue command to register");

	return {
		handler,
		command,
		sent,
		notifications,
		persisted,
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
			registerCommand() {},
		} as unknown as ExtensionAPI;
		registerCompactionAutocontinue(api, {
			continuationPrompt: "  Keep going.  ",
			notify: false,
			initialEnabled: true,
		});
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

	it("shows status and persists on/off changes immediately", () => {
		const harness = createHarness();

		harness.command.handler("", harness.context);
		harness.command.handler("off", harness.context);
		harness.handler({ reason: "threshold", willRetry: false }, harness.context);
		harness.command.handler("on", harness.context);
		harness.handler({ reason: "threshold", willRetry: false }, harness.context);

		expect(harness.persisted).toEqual([false, true]);
		expect(harness.sent).toHaveLength(1);
		expect(harness.notifications.slice(0, 3)).toEqual([
			{ message: "pi-compaction-autocontinue is ON", level: "info" },
			{ message: "pi-compaction-autocontinue is now OFF", level: "info" },
			{ message: "pi-compaction-autocontinue is now ON", level: "info" },
		]);
	});

	it("offers command completions and explains invalid arguments", () => {
		const harness = createHarness();

		expect(harness.command.getArgumentCompletions?.("o")).toEqual([
			{ value: "on", label: "on" },
			{ value: "off", label: "off" },
		]);
		harness.command.handler("toggle", harness.context);

		expect(harness.persisted).toHaveLength(0);
		expect(harness.notifications).toEqual([
			{ message: "Usage: /compaction-autocontinue [on|off|status]", level: "warning" },
		]);
	});

	it("does not change in-memory state when persistence fails", () => {
		let handler: TestHandler | undefined;
		let command: TestCommand | undefined;
		const sent: unknown[] = [];
		const notifications: Array<{ message: string; level: string }> = [];
		const api = {
			on(eventName: string, eventHandler: TestHandler) {
				if (eventName === "session_compact") handler = eventHandler;
			},
			registerCommand(_name: string, options: TestCommand) {
				command = options;
			},
			sendMessage(message: unknown) {
				sent.push(message);
			},
		} as unknown as ExtensionAPI;
		registerCompactionAutocontinue(api, {
			initialEnabled: true,
			persistEnabled: () => {
				throw new Error("disk full");
			},
		});
		if (!handler || !command) throw new Error("Expected handlers to register");
		const context = {
			hasPendingMessages: () => false,
			hasUI: true,
			ui: { notify: (message: string, level: string) => notifications.push({ message, level }) },
		} satisfies TestContext;

		command.handler("off", context);
		handler({ reason: "threshold", willRetry: false }, context);

		expect(sent).toHaveLength(1);
		expect(notifications[0]).toEqual({ message: "pi-compaction-autocontinue: disk full", level: "error" });
	});

	it("stores the setting in Pi's settings file without replacing other keys", () => {
		const directory = mkdtempSync(join(tmpdir(), "pi-compaction-autocontinue-"));
		const settingsPath = join(directory, "settings.json");
		try {
			writeFileSync(
				settingsPath,
				`${JSON.stringify({ packages: ["example"], compactionAutocontinue: { note: "keep" } }, null, 2)}\n`,
			);

			writePersistedEnabled(false, settingsPath);

			expect(readPersistedEnabled(settingsPath)).toBe(false);
			expect(JSON.parse(readFileSync(settingsPath, "utf8"))).toEqual({
				packages: ["example"],
				compactionAutocontinue: { note: "keep", enabled: false },
			});
		} finally {
			rmSync(directory, { recursive: true, force: true });
		}
	});
});
