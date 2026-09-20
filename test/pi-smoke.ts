// Optional integration check: installed Pi required, no model requests are sent.
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { App } from "../src/main.js";
import { PiClient } from "../src/rpc/pi-client.js";
import { piEnvironment, saveCustomModel } from "../src/commands/commands.js";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "turbo-ai-pi-smoke-"));
const config = path.join(root, "config");
const project = path.join(root, "project with spaces");
fs.mkdirSync(config);
fs.mkdirSync(project);
const originalConfig = process.env.PI_CONFIG_DIR;
process.env.PI_CONFIG_DIR = config;
fs.writeFileSync(path.join(project, ".env"), "TURBO_AI_SMOKE_KEY=not-a-real-key\n");
const factory = (cwd: string) => new PiClient({ cwd,
	args: ["--mode", "rpc", "--no-extensions", "--no-skills", "--no-prompt-templates", "--no-themes", "--offline"],
	env: { ...piEnvironment(cwd), PI_CODING_AGENT_SESSION_DIR: path.join(root, "sessions"), PI_SKIP_VERSION_CHECK: "1" },
});
const app = new App(project, factory);
const internal = app as unknown as {
	client: PiClient;
	loadRecentSession(file: string): Promise<void>;
	reloadAvailableModels(): Promise<boolean>;
	switchWorkingDirectory(dir: string): Promise<void>;
	statusMessage: string | null;
	panel: { getExportText(): string };
};
try {
	saveCustomModel("smoke", { id: "first", name: "First", reasoning: false, contextWindow: 8192, maxTokens: 512 },
		{ api: "openai-completions", baseUrl: "http://127.0.0.1:1/v1", apiKey: "$TURBO_AI_SMOKE_KEY" });
	await internal.client.start();
	const selected = await internal.client.request({ type: "set_model", provider: "smoke", modelId: "first" });
	assert.equal(selected.success, true, selected.error);
	const session = path.join(root, "saved.jsonl");
	const timestamp = new Date().toISOString();
	fs.writeFileSync(session, [
		{ type: "session", version: 3, id: "smoke-session", timestamp, cwd: project },
		{ type: "model_change", id: "model", parentId: null, timestamp, provider: "smoke", modelId: "first" },
		{ type: "message", id: "user", parentId: "model", timestamp, message: { role: "user", content: [{ type: "text", text: "Preserve this transcript" }], timestamp: Date.now() } },
	].map(entry => JSON.stringify(entry)).join("\n") + "\n");
	await internal.loadRecentSession(session);
	assert.match(internal.panel.getExportText(), /Preserve this transcript/);
	saveCustomModel("smoke", { id: "second", name: "Second", reasoning: false, contextWindow: 8192, maxTokens: 512 });
	assert.equal(await internal.reloadAvailableModels(), true, internal.statusMessage ?? "reload failed");
	const state = await internal.client.request<{ sessionFile: string }>({ type: "get_state" });
	assert.equal(state.data?.sessionFile, session);
	const models = await internal.client.request<{ models: Array<{ provider: string; id: string }> }>({ type: "get_available_models" });
	assert.ok(models.data?.models.some(m => m.provider === "smoke" && m.id === "second"));
	assert.match(internal.panel.getExportText(), /Preserve this transcript/);
	const secondProject = path.join(root, "second project");
	fs.mkdirSync(secondProject);
	await internal.switchWorkingDirectory(secondProject);
	assert.equal(app.cwd, secondProject);
	assert.equal(internal.client.options.cwd, secondProject);
	console.log("Installed Pi: launch, custom models, .env, session restore and directory switch passed (no LLM calls).");
} finally {
	await internal.client.dispose();
	if (originalConfig === undefined) delete process.env.PI_CONFIG_DIR;
	else process.env.PI_CONFIG_DIR = originalConfig;
	fs.rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
}
