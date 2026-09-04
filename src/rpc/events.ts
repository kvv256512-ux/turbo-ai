import type { RpcEvent, ToolCallContent } from "./types.js";

export type EntryKind = "user" | "agent" | "tool" | "error" | "info" | "thinking";

export interface AgentEntry {
	kind: EntryKind;
	/** Text of the entry. Streaming entries accumulate into `text`. */
	text: string;
	/** Tool tag like [READ]; only for kind === "tool". */
	tag?: string;
	isError?: boolean;
}

/**
 * A blocking extension UI request. Pi's RPC docs are explicit that the four
 * dialog methods block the agent until a matching `extension_ui_response`
 * arrives, so every one of these MUST be answered exactly once.
 */
export type UiDialogRequest = { id: string; title: string; timeout?: number } & (
	| { method: "select"; options: string[] }
	| { method: "confirm"; message: string }
	| { method: "input"; placeholder: string }
	| { method: "editor"; prefill: string }
);

/** A fire-and-forget extension UI update. No response is expected. */
export type UiSideEffect =
	| { method: "setStatus"; statusKey: string; statusText?: string }
	| { method: "setWidget"; widgetKey: string; widgetLines?: string[]; widgetPlacement: "aboveEditor" | "belowEditor" }
	| { method: "setTitle"; title: string }
	| { method: "set_editor_text"; text: string };

/** The methods that block the agent until answered. */
export const DIALOG_METHODS = new Set(["select", "confirm", "input", "editor"]);

function str(v: unknown, fallback = ""): string {
	return typeof v === "string" ? v : fallback;
}

// CSI, OSC (BEL- or ST-terminated) and two-byte escape sequences.
const ANSI_RE = /\x1b\[[0-?]*[ -\/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-Z\\-_]/g;

/**
 * Reduce extension-supplied text to printable characters.
 *
 * The screen is a plain character grid whose flush writes cells verbatim, so
 * an escape sequence or control character that got into a cell would reach
 * the terminal and desynchronise the cursor tracking. Tabs become spaces;
 * newlines survive only when asked for (multi-line editor content).
 */
export function plainText(s: string, keepNewlines = false): string {
	const flat = s.replace(ANSI_RE, "").replace(/\t/g, "    ").replace(/\r/g, "");
	return keepNewlines ? flat.replace(/[\x00-\x09\x0b-\x1f\x7f]/g, "") : flat.replace(/[\x00-\x1f\x7f]/g, "");
}

/** Narrow an `extension_ui_request` event to a blocking dialog, or null. */
export function toUiDialogRequest(event: { [key: string]: unknown }): UiDialogRequest | null {
	const id = str(event.id);
	if (!id) return null;
	const timeout = typeof event.timeout === "number" && event.timeout > 0 ? event.timeout : undefined;

	switch (event.method) {
		case "select": {
			const raw = Array.isArray(event.options) ? event.options : [];
			const options = raw.map((o) => plainText(typeof o === "string" ? o : String(o)));
			// A select with no options can never be answered by the user; treat it
			// as malformed so the caller cancels it rather than showing an empty box.
			if (options.length === 0) return null;
			return { id, timeout, method: "select", title: plainText(str(event.title, "Select")), options };
		}
		case "confirm":
			return { id, timeout, method: "confirm", title: plainText(str(event.title, "Confirm")), message: plainText(str(event.message), true) };
		case "input":
			return { id, timeout, method: "input", title: plainText(str(event.title, "Input")), placeholder: plainText(str(event.placeholder)) };
		case "editor":
			return { id, timeout, method: "editor", title: plainText(str(event.title, "Editor")), prefill: plainText(str(event.prefill), true) };
		default:
			return null;
	}
}

/** Narrow an `extension_ui_request` event to a fire-and-forget update, or null. */
export function toUiSideEffect(event: { [key: string]: unknown }): UiSideEffect | null {
	switch (event.method) {
		case "setStatus": {
			const statusKey = str(event.statusKey);
			if (!statusKey) return null;
			// Per the RPC docs an absent statusText clears that key's entry.
			return typeof event.statusText === "string"
				? { method: "setStatus", statusKey, statusText: plainText(event.statusText) }
				: { method: "setStatus", statusKey };
		}
		case "setWidget": {
			const widgetKey = str(event.widgetKey);
			if (!widgetKey) return null;
			const placement = event.widgetPlacement === "belowEditor" ? "belowEditor" : "aboveEditor";
			// Pi only forwards string arrays in RPC mode; component factories are
			// dropped agent-side and never reach us. An absent array clears the key.
			if (!Array.isArray(event.widgetLines)) return { method: "setWidget", widgetKey, widgetPlacement: placement };
			const widgetLines = event.widgetLines.map((l) => plainText(typeof l === "string" ? l : String(l)));
			return { method: "setWidget", widgetKey, widgetLines, widgetPlacement: placement };
		}
		case "setTitle":
			return { method: "setTitle", title: plainText(str(event.title)) };
		case "set_editor_text":
			return { method: "set_editor_text", text: plainText(str(event.text), true) };
		default:
			return null;
	}
}

/**
 * Map Pi tool names to compact DOS-style tags.
 * Unknown tools get a generic uppercase tag so nothing is silently dropped.
 */
export function toolTag(toolName: string): string {
	const known: Record<string, string> = {
		read: "[READ]",
		edit: "[EDIT]",
		write: "[WRITE]",
		bash: "[BASH]",
		grep: "[SEARCH]",
		glob: "[SEARCH]",
		find: "[SEARCH]",
		list: "[SEARCH]",
		task: "[RUN]",
	};
	return known[toolName.toLowerCase()] ?? `[${toolName.toUpperCase()}]`;
}

/** Short human-readable summary of a tool call from its name + args/result. */
export function toolSummary(
	toolName: string,
	args: Record<string, unknown> | undefined,
	result?: { content?: Array<{ type: string; text?: string }>; details?: unknown } | null,
	isError?: boolean,
): { tag: string; text: string; isError: boolean } {
	const tag = isError ? "[ERROR]" : toolTag(toolName);
	let text = "";
	if (args) {
		for (const key of ["path", "file_path", "filePath", "command", "pattern", "query", "url"]) {
			const v = args[key];
			if (typeof v === "string") {
				text = v;
				break;
			}
		}
	}
	if (isError && result?.content) {
		const errText = result.content
			.filter((c) => c.type === "text")
			.map((c) => c.text ?? "")
			.join(" ")
			.trim();
		if (errText) text = `${text ? text + ": " : ""}${firstLine(errText, 120)}`;
	} else if (!isError && result && toolName.toLowerCase() === "bash") {
		const out = firstLine(
			(result.content ?? [])
				.filter((c) => c.type === "text")
				.map((c) => c.text ?? "")
				.join("\n"),
			80,
		);
		if (out) text = text ? `${text} -> ${out}` : out;
	}
	return { tag, text, isError: Boolean(isError) };
}

export function firstLine(s: string, maxLen: number): string {
	const line = s.split("\n", 1)[0] ?? "";
	return line.length > maxLen ? line.slice(0, maxLen - 1) + "…" : line;
}

/** Extract the toolCall object from a stream event if present. */
export function extractToolCall(evt: { toolCall?: unknown }): ToolCallContent | undefined {
	if (evt.toolCall && typeof evt.toolCall === "object" && "name" in evt.toolCall) {
		return evt.toolCall as ToolCallContent;
	}
	return undefined;
}

/**
 * Convert a raw RPC event into zero or more agent panel entries.
 * Pure function — the panel just appends the results.
 */
export function eventToEntries(event: RpcEvent): {
	entries: AgentEntry[];
	streamDelta?: string;
	thinkingDelta?: string;
	streamReset?: boolean;
	agentStarted?: boolean;
	agentEnded?: boolean;
	error?: string;
	/** A blocking extension dialog: Pi waits for an extension_ui_response. */
	uiDialog?: UiDialogRequest;
	/** A fire-and-forget extension UI update; no response is expected. */
	uiSideEffect?: UiSideEffect;
	/** A malformed dialog request that must still be answered, with a cancel. */
	uiCancel?: string;
} {
	switch (event.type) {
		case "agent_start":
			return { entries: [], agentStarted: true };

		case "agent_end":
			return { entries: [], agentEnded: true };

		case "message_update": {
			const e = event.assistantMessageEvent;
			if (!e) return { entries: [] };
			if (e.type === "text_delta" && typeof e.delta === "string") {
				return { entries: [], streamDelta: e.delta };
			}
			if (e.type === "thinking_delta" && typeof e.delta === "string") {
				return { entries: [], thinkingDelta: e.delta };
			}
			if (e.type === "text_start" || e.type === "thinking_start") {
				return { entries: [], streamReset: true };
			}
			if (e.type === "toolcall_end") {
				const tc = extractToolCall(e);
				if (tc) {
					return {
						entries: [{ kind: "tool", text: "", tag: toolTag(tc.name), isError: false }],
					};
				}
			}
			if (e.type === "error") {
				const errMsg = e.errorMessage ?? e.reason ?? "Model error";
				return {
					entries: [{ kind: "error", text: errMsg, tag: "[ERROR]", isError: true }],
					error: errMsg,
				};
			}
			return { entries: [] };
		}

		case "message_end": {
			const msg = event.message as any;
			if (msg && (msg.stopReason === "error" || msg.errorMessage || msg.error)) {
				let errText = msg.errorMessage ?? msg.error;
				if (!errText && Array.isArray(msg.content)) {
					const textParts = msg.content
						.filter((c: any) => c.type === "text" && typeof c.text === "string")
						.map((c: any) => c.text);
					if (textParts.length > 0) errText = textParts.join("\n");
				}
				const fullErr = errText ? `${errText}` : "Model generation failed (check API key, rate limits or endpoint)";
				return { entries: [{ kind: "error", text: fullErr, tag: "[ERROR]", isError: true }], error: fullErr };
			}
			return { entries: [] };
		}

		case "extension_error":
			return {
				entries: [{ kind: "error", text: (event as any).error ?? "Extension error", tag: "[ERROR]", isError: true }],
			};

		case "auto_retry_start":
			return {
				entries: [
					{
						kind: "info",
						text: `API retry attempt ${(event as any).attempt ?? 1}/${(event as any).maxAttempts ?? 3}${(event as any).errorMessage ? `: ${(event as any).errorMessage}` : ""}...`,
					},
				],
			};

		case "auto_retry_end":
			if (!(event as any).success && (event as any).finalError) {
				return {
					entries: [{ kind: "error", text: `Retry failed: ${(event as any).finalError}`, tag: "[ERROR]", isError: true }],
					error: (event as any).finalError,
				};
			}
			return { entries: [] };

		case "turn_end":
			return { entries: [], streamReset: true };

		case "tool_execution_start":
			return {
				entries: [
					{
						kind: "tool",
						text: argsSummary(event.args),
						tag: toolTag(event.toolName),
						isError: false,
					},
				],
			};

		case "tool_execution_end":
			// The start entry already exists; this produces a completion marker on errors.
			if (event.isError) {
				const s = toolSummary(event.toolName, event.args, event.result, true);
				return { entries: [{ kind: "error", text: s.text || "tool failed", tag: "[ERROR]", isError: true }] };
			}
			return { entries: [] };

		case "extension_ui_request": {
			if (event.method === "notify") {
				const t = (event.notifyType as string) ?? "info";
				return {
					entries: [
						{
							kind: t === "error" ? "error" : "info",
							text: String(event.message ?? ""),
							tag: t === "error" ? "[ERROR]" : undefined,
							isError: t === "error",
						},
					],
				};
			}
			const dialog = toUiDialogRequest(event);
			if (dialog) return { entries: [], uiDialog: dialog };
			const sideEffect = toUiSideEffect(event);
			if (sideEffect) return { entries: [], uiSideEffect: sideEffect };
			// A dialog method we could not build a dialog for (missing id, empty
			// option list) still has Pi blocked on a reply. Cancel it rather than
			// leaving the agent wedged forever.
			if (DIALOG_METHODS.has(String(event.method)) && typeof event.id === "string") {
				return {
					entries: [
						{
							kind: "error",
							text: `Extension sent an unusable ${String(event.method)} dialog; cancelled.`,
							tag: "[ERROR]",
							isError: true,
						},
					],
					uiCancel: event.id,
				};
			}
			return { entries: [] };
		}

		case "compaction_end":
			if (event.errorMessage) return { entries: [{ kind: "error", text: `Compaction failed: ${event.errorMessage}`, tag: "[ERROR]", isError: true }] };
			return { entries: [{ kind: "info", text: "Context compacted." }] };

		case "auto_retry_start":
			return {
				entries: [
					{ kind: "info", text: `Retrying (${(event.attempt ?? 0) + 1}/${event.maxAttempts ?? "?"}): ${firstLine(event.errorMessage ?? "", 100)}` },
				],
			};

		case "auto_retry_end":
			if (event.success === false) {
				return { entries: [{ kind: "error", text: `Retry failed: ${firstLine(event.finalError ?? "", 120)}`, tag: "[ERROR]", isError: true }] };
			}
			return { entries: [] };

		case "extension_error":
			return { entries: [{ kind: "error", text: `Extension error: ${firstLine(String(event.error ?? ""), 120)}`, tag: "[ERROR]", isError: true }] };

		default:
			return { entries: [] };
	}
}

function argsSummary(args: Record<string, unknown> | undefined): string {
	if (!args) return "";
	for (const key of ["path", "file_path", "filePath", "command", "pattern", "query", "url"]) {
		const v = args[key];
		if (typeof v === "string") return v;
	}
	return "";
}
