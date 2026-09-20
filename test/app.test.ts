import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { App } from "../src/main.js";
import { PiClient } from "../src/rpc/pi-client.js";
import { AgentPanel } from "../src/ui/agent-panel.js";

const fixture = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures", "fake-pi.mjs");

interface AppInternals {
	switchWorkingDirectory(value: string): Promise<void>;
	loadRecentSession(value: string): Promise<void>;
	client: PiClient;
	panel: AgentPanel;
	recentSessions: string[];
	sessionName: string | null;
	reloadAvailableModels(): Promise<boolean>;
	modelsCache: Array<{ id: string }> | null;
}

test("App changes cwd only after the replacement Pi client is ready", async () => {
	const first = fs.mkdtempSync(path.join(os.tmpdir(), "turbo-ai-app-first-"));
	const second = fs.mkdtempSync(path.join(os.tmpdir(), "turbo-ai-app-second-"));
	const factory = (cwd: string) => new PiClient({ command: process.execPath, args: [fixture], cwd });
	const app = new App(first, factory);
	const internal = app as unknown as AppInternals;
	try {
		await internal.switchWorkingDirectory(second);
		assert.equal(app.cwd, path.resolve(second));
		const response = await internal.client.request<{ cwd: string }>({ type: "bash", command: "cwd" });
		assert.equal(response.data?.cwd, path.resolve(second));
	} finally {
		await internal.client.dispose();
		fs.rmSync(first, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
		fs.rmSync(second, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
	}
});

test("cancelled session switches preserve transcript and recent entries retain full paths", async () => {
	const project = fs.mkdtempSync(path.join(os.tmpdir(), "turbo-ai-app-recent-"));
	const app = new App(project, cwd => new PiClient({ command: process.execPath, args: [fixture], cwd }));
	const internal = app as unknown as AppInternals;
	try {
		await internal.client.start();
		internal.panel.addEntry({ kind: "agent", text: "original" });
		const content = [JSON.stringify({ type: "session", sessionName: "Same friendly title" }), JSON.stringify({ type: "message", message: { role: "assistant", content: "replacement" } })].join("\n");
		const cancelled = path.join(project, "cancel-session.jsonl");
		fs.writeFileSync(cancelled, content);
		await internal.loadRecentSession(cancelled);
		assert.match(internal.panel.getExportText(), /original/);
		assert.equal(internal.recentSessions.length, 0);
		const target = path.join(project, "session.jsonl");
		fs.writeFileSync(target, content);
		await internal.loadRecentSession(target);
		assert.equal(internal.recentSessions[0], target);
		internal.panel.clear();
		await internal.loadRecentSession(internal.recentSessions[0]!);
		assert.match(internal.panel.getExportText(), /replacement/);
		const before = internal.panel.getExportText();
		await internal.loadRecentSession("missing.jsonl");
		assert.equal(internal.panel.getExportText(), before);
	} finally {
		await internal.client.dispose();
		fs.rmSync(project, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
	}
});

test("configuration reload starts a new Pi with fresh environment and restores the session", async () => {
	const project = fs.mkdtempSync(path.join(os.tmpdir(), "turbo-ai-app-reload-"));
	let token = "before";
	const app = new App(project, cwd => new PiClient({ command: process.execPath, args: [fixture], cwd,
		env: { ...process.env, TURBO_AI_TEST_TOKEN: token, TURBO_AI_TEST_MODEL: token } }));
	const internal = app as unknown as AppInternals;
	try {
		await internal.client.start();
		const target = path.join(project, "session.jsonl");
		fs.writeFileSync(target, JSON.stringify({ type: "message", message: { role: "assistant", content: "keep this conversation" } }));
		await internal.loadRecentSession(target);
		const previous = internal.client;
		token = "after";
		assert.equal(await internal.reloadAvailableModels(), true);
		assert.notEqual(internal.client, previous);
		assert.equal(previous.running, false);
		const state = await internal.client.request<{ sessionFile: string }>({ type: "get_state" });
		assert.equal(state.data?.sessionFile, target);
		const env = await internal.client.request<{ token: string }>({ type: "bash", command: "env" });
		assert.equal(env.data?.token, "after");
		assert.equal(internal.modelsCache?.[0]?.id, "after");
		assert.match(internal.panel.getExportText(), /keep this conversation/);
	} finally {
		await internal.client.dispose();
		fs.rmSync(project, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
	}
});

test("App preserves the current transcript when Pi rejects session switching", async () => {
	const project = fs.mkdtempSync(path.join(os.tmpdir(), "turbo-ai-app-session-"));
	const app = new App(project, (cwd) => new PiClient({ command: process.execPath, args: [fixture], cwd }));
	const internal = app as unknown as AppInternals;
	try {
		await internal.client.start();
		internal.panel.addEntry({ kind: "agent", text: "current transcript" });
		const sessionPath = path.join(project, "fail-session.jsonl");
		fs.writeFileSync(sessionPath, [
			JSON.stringify({ type: "session", cwd: project, sessionName: "FAILED" }),
			JSON.stringify({ type: "message", message: { role: "assistant", content: "replacement transcript" } }),
		].join("\n"), "utf8");
		await internal.loadRecentSession(sessionPath);
		const transcript = internal.panel.getExportText();
		assert.match(transcript, /current transcript/);
		assert.doesNotMatch(transcript, /replacement transcript/);
	} finally {
		await internal.client.dispose();
		fs.rmSync(project, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
	}
});

test("App keeps the current cwd when replacement Pi startup fails", async () => {
	const first = fs.mkdtempSync(path.join(os.tmpdir(), "turbo-ai-app-rollback-"));
	const second = fs.mkdtempSync(path.join(os.tmpdir(), "turbo-ai-app-target-"));
	const app = new App(first, cwd => cwd === first
		? new PiClient({ command: process.execPath, args: [fixture], cwd })
		: new PiClient({ command: path.join(cwd, "missing-pi-executable"), args: [] }));
	const internal = app as unknown as AppInternals;
	try {
		await internal.client.start();
		const previous = internal.client;
		internal.panel.addEntry({ kind: "agent", text: "original conversation" });
		await internal.switchWorkingDirectory(second);
		assert.equal(app.cwd, first);
		assert.equal(internal.client, previous);
		assert.equal((await previous.request({ type: "get_state" })).success, true);
		assert.match(internal.panel.getExportText(), /original conversation/);
	} finally {
		await internal.client.dispose();
		fs.rmSync(first, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
		fs.rmSync(second, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
	}
});
