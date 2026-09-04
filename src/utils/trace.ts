import * as fs from "node:fs";

/**
 * Opt-in JSONL trace of the Pi RPC conversation and the UI decisions driven by
 * it. Set TURBO_AI_RPC_LOG to a file path to enable; unset, every call is a
 * cheap no-op.
 *
 * Exists because the interesting failures here (a dialog that never appears, a
 * response that never reaches Pi, an agent turn that never ends) are invisible
 * from inside a full-screen TUI - there is nowhere to print.
 */
const TRACE_PATH = process.env.TURBO_AI_RPC_LOG ?? "";

export const traceEnabled = TRACE_PATH.length > 0;

export type TraceDirection = "in" | "out" | "ui" | "note";

export function trace(direction: TraceDirection, text: string): void {
	if (!traceEnabled) return;
	try {
		fs.appendFileSync(TRACE_PATH, `${new Date().toISOString()} ${direction} ${text}\n`);
	} catch {
		/* tracing is best-effort and must never take the app down */
	}
}
