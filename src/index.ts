import { chmodSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { type ExtensionAPI, getAgentDir } from "@earendil-works/pi-coding-agent";

export const EXTENSION_ID = "pi-compaction-autocontinue";
export const CONTINUATION_MESSAGE_TYPE = "pi-compaction-autocontinue";
export const SETTINGS_KEY = "compactionAutocontinue";
export const DEFAULT_CONTINUATION_PROMPT =
	"Continue working on the current user request from the compacted checkpoint. Follow the checkpoint's next steps, use tools as needed, and complete the task. Do not stop merely to report that compaction occurred. If the task is already fully complete, state that succinctly and do not invent additional work.";

export interface CompactionEventLike {
	reason: "manual" | "threshold" | "overflow";
	willRetry: boolean;
}

export interface CompactionAutocontinueOptions {
	continuationPrompt?: string;
	notify?: boolean;
	initialEnabled?: boolean;
	persistEnabled?: (enabled: boolean) => void;
}

export function shouldAutoContinueAfterCompaction(event: CompactionEventLike): boolean {
	return event.reason === "threshold" && !event.willRetry;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function getSettingsPath(): string {
	return join(getAgentDir(), "settings.json");
}

export function readPersistedEnabled(settingsPath = getSettingsPath()): boolean {
	try {
		const settings = JSON.parse(readFileSync(settingsPath, "utf8"));
		if (!isRecord(settings)) return true;
		const extensionSettings = settings[SETTINGS_KEY];
		if (!isRecord(extensionSettings)) return true;
		const { enabled } = extensionSettings;
		return typeof enabled === "boolean" ? enabled : true;
	} catch {
		return true;
	}
}

export function writePersistedEnabled(enabled: boolean, settingsPath = getSettingsPath()): void {
	let settings: Record<string, unknown> = {};
	let existingMode = 0o600;

	try {
		const contents = readFileSync(settingsPath, "utf8");
		const parsed = JSON.parse(contents);
		if (!isRecord(parsed)) throw new Error("expected a JSON object at the top level");
		settings = parsed;
		existingMode = statSync(settingsPath).mode & 0o777;
	} catch (error) {
		const code = error instanceof Error && "code" in error ? (error as NodeJS.ErrnoException).code : undefined;
		if (code !== "ENOENT") {
			const message = error instanceof Error ? error.message : String(error);
			throw new Error(`Cannot update ${settingsPath}: ${message}`);
		}
	}

	const currentExtensionSettings = settings[SETTINGS_KEY];
	settings[SETTINGS_KEY] = {
		...(isRecord(currentExtensionSettings) ? currentExtensionSettings : {}),
		enabled,
	};

	mkdirSync(dirname(settingsPath), { recursive: true });
	const temporaryPath = `${settingsPath}.${process.pid}.${Date.now()}.tmp`;
	try {
		writeFileSync(temporaryPath, `${JSON.stringify(settings, null, 2)}\n`, { encoding: "utf8", mode: existingMode });
		chmodSync(temporaryPath, existingMode);
		renameSync(temporaryPath, settingsPath);
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		throw new Error(`Cannot update ${settingsPath}: ${message}`);
	}
}

export function registerCompactionAutocontinue(pi: ExtensionAPI, options: CompactionAutocontinueOptions = {}): void {
	const configuredPrompt = options.continuationPrompt?.trim();
	const continuationPrompt = configuredPrompt || DEFAULT_CONTINUATION_PROMPT;
	const notify = options.notify ?? true;
	let enabled = options.initialEnabled ?? readPersistedEnabled();
	const persistEnabled = options.persistEnabled ?? writePersistedEnabled;

	pi.registerCommand("compaction-autocontinue", {
		description: "Show, enable, or disable continuation after threshold compaction",
		getArgumentCompletions: (prefix) => {
			const normalizedPrefix = prefix.trim().toLowerCase();
			const choices = ["on", "off", "status"];
			const matches = choices.filter((choice) => choice.startsWith(normalizedPrefix));
			return matches.length > 0 ? matches.map((choice) => ({ value: choice, label: choice })) : null;
		},
		handler: async (rawArguments, ctx) => {
			const command = rawArguments.trim().toLowerCase() || "status";
			if (command === "status") {
				ctx.ui.notify(`${EXTENSION_ID} is ${enabled ? "ON" : "OFF"}`, "info");
				return;
			}

			if (command !== "on" && command !== "off") {
				ctx.ui.notify(`Usage: /compaction-autocontinue [on|off|status]`, "warning");
				return;
			}

			const nextEnabled = command === "on";
			try {
				persistEnabled(nextEnabled);
				enabled = nextEnabled;
				ctx.ui.notify(`${EXTENSION_ID} is now ${enabled ? "ON" : "OFF"}`, "info");
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				ctx.ui.notify(`${EXTENSION_ID}: ${message}`, "error");
			}
		},
	});

	pi.on("session_compact", (event, ctx) => {
		if (!enabled) return;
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
