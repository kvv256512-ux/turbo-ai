let buffer = "";
let sessionFile;
let sessionName;
let model = null;
let thinkingLevel = "off";
const models = process.env.TURBO_AI_TEST_MODEL ? [{ provider: "test", id: process.env.TURBO_AI_TEST_MODEL, name: "Test", api: "test" }] : [];
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
	buffer += chunk;
	for (;;) {
		const index = buffer.indexOf("\n");
		if (index === -1) break;
		const line = buffer.slice(0, index);
		buffer = buffer.slice(index + 1);
		const command = JSON.parse(line);
		if (command.type === "get_messages") continue;
		if (command.type === "bash" && command.command === "split-utf8") {
			const message = Buffer.from(`${JSON.stringify({ type: "response", command: command.type, success: true, id: command.id, data: { output: "Привет 🌦" } })}\n`);
			const split = message.indexOf(Buffer.from("П")) + 1;
			process.stdout.write(message.subarray(0, split));
			setTimeout(() => process.stdout.write(message.subarray(split)), 25);
			continue;
		}
		if (command.type === "bash" && command.command === "exit-now") {
			process.exit(3);
		}
		if (command.type === "switch_session" && command.sessionPath.includes("fail-session")) {
			process.stdout.write(`${JSON.stringify({ type: "response", command: command.type, success: false, id: command.id, error: "switch rejected" })}\n`);
			continue;
		}
		if (command.type === "switch_session" && !command.sessionPath.includes("cancel-session")) {
			sessionFile = command.sessionPath;
			sessionName = "Resumed session";
		}
		if (command.type === "set_model") model = { provider: command.provider, id: command.modelId };
		if (command.type === "set_thinking_level") thinkingLevel = command.level;
		const data = command.type === "get_state"
			? { model, thinkingLevel, sessionFile, sessionName, messageCount: sessionFile ? 2 : 0, isStreaming: false, isCompacting: false, sessionId: "fake" }
			: command.type === "get_available_models" ? { models }
			: command.type === "switch_session" ? { cancelled: command.sessionPath.includes("cancel-session") }
			: command.type === "bash" ? { cwd: process.cwd(), token: process.env.TURBO_AI_TEST_TOKEN }
			: {};
		process.stdout.write(`${JSON.stringify({ type: "response", command: command.type, success: true, id: command.id, data })}\n`);
	}
});
