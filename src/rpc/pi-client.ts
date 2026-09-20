import { spawn, type ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import * as fs from "node:fs";
import * as path from "node:path";
import { parseRpcLine, type RpcCommand, type RpcEvent, type RpcResponse } from "./types.js";

export interface PiClientOptions {
	/** Command used to launch pi. Defaults to "pi" (resolved via PATH). */
	command?: string;
	args?: string[];
	env?: NodeJS.ProcessEnv;
	cwd?: string;
}

/**
 * Subprocess client for Pi RPC mode.
 *
 * Protocol notes (from docs/rpc.md of pi-coding-agent 0.78.0):
 * - JSONL over stdin/stdout, LF-delimited; accept CRLF by stripping trailing \r.
 * - Do NOT use node readline: it also splits on U+2028/U+2029 which may occur
 *   inside JSON strings. Manual buffering below follows the documented framing.
 */
export class PiClient extends EventEmitter {
	private proc: ChildProcess | null = null;
	private buffer = "";
	private nextId = 1;
	private pending = new Map<string, (r: RpcResponse) => void>();
	private exited = false;
	readonly options: PiClientOptions;

	constructor(options: PiClientOptions = {}) {
		super();
		this.options = options;
	}

	get running(): boolean {
		return this.proc !== null && !this.exited && this.proc.exitCode === null;
	}

	start(): Promise<void> {
		if (this.proc) return Promise.reject(new Error("Pi is already started"));
		this.exited = false;
		this.buffer = "";
		this.stderrText = "";
		let command = this.options.command ?? process.env.PI_CMD ?? "pi";
		let args = this.options.args ?? ["--mode", "rpc"];
		// npm's Windows shim points to a JS entry point. Launch Node directly:
		// no shell quoting, and executable paths containing spaces work normally.
		if (process.platform === "win32") {
			const dirs = path.isAbsolute(command) || /[\\/]/.test(command) ? [""] : (process.env.PATH ?? "").split(path.delimiter);
			outer: for (const dir of dirs) {
				for (const suffix of path.extname(command) ? [""] : [".exe", ".cmd", ""]) {
					const file = path.resolve(dir, command + suffix);
					if (!fs.existsSync(file)) continue;
					command = file;
					if (file.toLowerCase().endsWith(".cmd")) {
						const script = /"%dp0%[\\/]([^"\r\n]+\.(?:m?js))"/i.exec(fs.readFileSync(file, "utf8"))?.[1];
						if (!script) return Promise.reject(new Error(`Unsupported shim: ${file}. Use an executable for PI_CMD.`));
						command = process.execPath;
						args = [path.resolve(path.dirname(file), script), ...args];
					}
					break outer;
				}
			}
		}
		return new Promise((resolve, reject) => {
			let settled = false;
			let proc: ChildProcess;
			try {
				proc = spawn(command, args, {
					cwd: this.options.cwd ?? process.cwd(),
					env: this.options.env ?? process.env,
					stdio: ["pipe", "pipe", "pipe"],
					shell: false,
					windowsHide: true,
				});
			} catch (err) {
				reject(new Error("ERROR: Pi coding agent not found."));
				return;
			}
			this.proc = proc;

			let disconnected = false;
			const disconnect = (code?: number | null) => {
				if (disconnected || this.proc !== proc) return;
				disconnected = true;
				this.exited = true;
				this.resolvePending("PI DISCONNECTED");
				this.emit("disconnected", code);
			};
			proc.on("error", () => {
				if (!settled) {
					settled = true;
					reject(new Error("ERROR: Pi coding agent not found."));
				}
				clearTimeout(startupTimer);
				disconnect();
			});
			proc.stdin?.on("error", () => disconnect());

			// Readiness is an RPC handshake, not an arbitrary startup delay.
			const startupTimer = setTimeout(() => {
				if (!settled) {
					settled = true;
					void this.dispose();
					reject(new Error("Pi startup timed out"));
				}
			}, 30000);
			proc.once("spawn", () => {
				void this.request({ type: "get_state" }, 30000).then((resp) => {
					if (settled) return;
					settled = true;
					clearTimeout(startupTimer);
					if (resp.success) resolve();
					else { void this.dispose(); reject(new Error(resp.error ?? "Pi handshake failed")); }
				});
			});

			proc.once("exit", (code) => {
				clearTimeout(startupTimer);
				disconnect(code);
				if (!settled) {
					settled = true;
					const stderr = this.stderrText.trim();
					reject(
						new Error(
							stderr
								? `ERROR: Unable to connect to Pi.\n${stderr.split("\n").slice(-5).join("\n")}`
								: "ERROR: Unable to connect to Pi.",
						),
					);
				}
			});

			proc.stdout?.setEncoding("utf8");
			proc.stdout?.on("data", (chunk: string) => { if (this.proc === proc) this.onData(chunk); });
			proc.stderr?.setEncoding("utf8");
			proc.stderr?.on("data", (chunk: string) => {
				this.stderrText += chunk;
				if (this.stderrText.length > 16384) this.stderrText = this.stderrText.slice(-8192);
			});
		});
	}

	private stderrText = "";

	private onData(chunk: string): void {
		this.buffer += chunk;
		for (;;) {
			const idx = this.buffer.indexOf("\n");
			if (idx === -1) break;
			let line = this.buffer.slice(0, idx);
			this.buffer = this.buffer.slice(idx + 1);
			if (line.endsWith("\r")) line = line.slice(0, -1);
			this.handleLine(line);
		}
	}

	private handleLine(line: string): void {
		const msg = parseRpcLine(line);
		if (!msg) return;
		if (msg.type === "response") {
			if (msg.id) {
				const cb = this.pending.get(msg.id);
				if (cb) {
					this.pending.delete(msg.id);
					cb(msg);
					return;
				}
			}
			this.emit("response", msg as RpcResponse);
			return;
		}
		this.emit("event", msg as RpcEvent);
	}

	send(cmd: RpcCommand): void {
		if (!this.running) return;
		this.proc?.stdin?.write(`${JSON.stringify(cmd)}\n`);
	}

	/** Send a command and wait for its correlated response. */
	request<T = unknown>(cmd: RpcCommand, timeoutMs = 15000): Promise<RpcResponse & { data?: T }> {
		return new Promise((resolve) => {
			if (!this.running) {
				resolve({ type: "response", command: String(cmd.type), success: false, error: "PI DISCONNECTED" });
				return;
			}
			const id = `tui-${this.nextId++}`;
			const timer = setTimeout(() => {
				if (this.pending.has(id)) {
					this.pending.delete(id);
					resolve({ type: "response", command: String(cmd.type), success: false, id, error: "timeout" });
				}
			}, timeoutMs);
			this.pending.set(id, (resp) => {
				clearTimeout(timer);
				resolve(resp as RpcResponse & { data?: T });
			});
			this.send({ ...cmd, id } as RpcCommand);
		});
	}

	private resolvePending(error: string): void {
		for (const [id, cb] of this.pending) cb({ type: "response", command: "exit", success: false, id, error });
		this.pending.clear();
	}

	async dispose(): Promise<void> {
		const proc = this.proc;
		this.proc = null;
		this.resolvePending("PI DISPOSED");
		if (!proc || proc.exitCode !== null || !proc.pid) return;
		await new Promise<void>((resolve) => {
			const timer = setTimeout(() => { proc.kill("SIGKILL"); resolve(); }, 2000);
			proc.once("close", () => { clearTimeout(timer); resolve(); });
			if (process.platform === "win32") {
				const killer = spawn("taskkill", ["/PID", String(proc.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
				killer.on("error", () => proc.kill());
				killer.on("exit", (code) => { if (code !== 0) proc.kill(); });
			} else proc.kill();
		});
	}
}
