import { test } from "node:test";
import assert from "node:assert/strict";
import { eventToEntries, plainText, toUiDialogRequest, toUiSideEffect } from "../src/rpc/events.js";
import { ConfirmDialog } from "../src/ui/confirm-dialog.js";
import { ListDialog } from "../src/ui/list-dialog.js";
import { EditorDialog } from "../src/ui/editor-dialog.js";
import { Screen } from "../src/ui/screen.js";
import { buildPromptMessage, isPiCommand } from "../src/commands/commands.js";

// ------------------------------------------------------------ request parsing

test("toUiDialogRequest parses each blocking dialog method", () => {
	const select = toUiDialogRequest({ id: "a", method: "select", title: "Pick", options: ["One", "Two"], timeout: 5000 });
	assert.deepEqual(select, { id: "a", timeout: 5000, method: "select", title: "Pick", options: ["One", "Two"] });

	const confirm = toUiDialogRequest({ id: "b", method: "confirm", title: "Sure?", message: "All gone." });
	assert.deepEqual(confirm, { id: "b", timeout: undefined, method: "confirm", title: "Sure?", message: "All gone." });

	const input = toUiDialogRequest({ id: "c", method: "input", title: "Name", placeholder: "type..." });
	assert.deepEqual(input, { id: "c", timeout: undefined, method: "input", title: "Name", placeholder: "type..." });

	const editor = toUiDialogRequest({ id: "d", method: "editor", title: "Edit", prefill: "a\nb" });
	assert.deepEqual(editor, { id: "d", timeout: undefined, method: "editor", title: "Edit", prefill: "a\nb" });
});

test("toUiDialogRequest supplies titles and coerces option values", () => {
	const r = toUiDialogRequest({ id: "x", method: "select", options: [1, "two"] });
	assert.equal(r?.title, "Select");
	assert.deepEqual(r?.method === "select" ? r.options : null, ["1", "two"]);
});

test("toUiDialogRequest rejects requests it cannot render", () => {
	// No id: there is nothing to correlate a response with.
	assert.equal(toUiDialogRequest({ method: "input", title: "x" }), null);
	// An empty select can never be answered by the user.
	assert.equal(toUiDialogRequest({ id: "a", method: "select", options: [] }), null);
	// Fire-and-forget methods are not dialogs.
	assert.equal(toUiDialogRequest({ id: "a", method: "notify", message: "hi" }), null);
});

test("toUiSideEffect parses fire-and-forget updates", () => {
	assert.deepEqual(toUiSideEffect({ method: "setTitle", title: "pi - proj" }), { method: "setTitle", title: "pi - proj" });
	assert.deepEqual(toUiSideEffect({ method: "set_editor_text", text: "hello" }), { method: "set_editor_text", text: "hello" });
	assert.deepEqual(toUiSideEffect({ method: "setStatus", statusKey: "k", statusText: "busy" }), {
		method: "setStatus",
		statusKey: "k",
		statusText: "busy",
	});
});

test("toUiSideEffect treats an absent statusText as a clear", () => {
	const fx = toUiSideEffect({ method: "setStatus", statusKey: "k" });
	assert.deepEqual(fx, { method: "setStatus", statusKey: "k" });
	assert.equal(fx?.method === "setStatus" ? fx.statusText : "unset", undefined);
});

// -------------------------------------------------------------- event routing

test("eventToEntries surfaces a dialog request instead of swallowing it", () => {
	const res = eventToEntries({ type: "extension_ui_request", id: "1", method: "confirm", title: "T", message: "M" });
	assert.equal(res.uiDialog?.id, "1");
	assert.equal(res.uiDialog?.method, "confirm");
	assert.equal(res.entries.length, 0);
});

test("eventToEntries keeps rendering notify as a panel entry", () => {
	const res = eventToEntries({ type: "extension_ui_request", id: "1", method: "notify", message: "done", notifyType: "error" });
	assert.equal(res.uiDialog, undefined);
	assert.equal(res.entries[0]?.kind, "error");
	assert.equal(res.entries[0]?.text, "done");
});

test("eventToEntries cancels a malformed dialog so the agent never wedges", () => {
	// A select with no options still has Pi blocked waiting for a response.
	const res = eventToEntries({ type: "extension_ui_request", id: "9", method: "select", options: [] });
	assert.equal(res.uiCancel, "9");
	assert.equal(res.entries[0]?.isError, true);
});

test("eventToEntries ignores unknown extension UI methods without cancelling", () => {
	// Unknown methods are fire-and-forget by default; cancelling would be wrong.
	const res = eventToEntries({ type: "extension_ui_request", id: "9", method: "setFuturePiThing", value: "a" });
	assert.equal(res.uiCancel, undefined);
	assert.equal(res.uiDialog, undefined);
	assert.equal(res.entries.length, 0);
});

// ------------------------------------------------------------------- dialogs

test("ConfirmDialog defaults to No and toggles", () => {
	const d = new ConfirmDialog(80, 25, "Clear session?", "All messages will be lost.");
	assert.equal(d.confirmed, false);
	d.toggle();
	assert.equal(d.confirmed, true);
	d.select(false);
	assert.equal(d.confirmed, false);
});

test("ConfirmDialog button hit-boxes sit on the rendered button row", () => {
	const d = new ConfirmDialog(80, 25, "T", "message");
	const btn = d.buttons();
	assert.equal(btn.y, d.rect.y + d.rect.h - 3);
	assert.ok(btn.noX > btn.yesX + btn.yesW, "Yes and No must not overlap");
	assert.ok(btn.yesX >= d.rect.x, "buttons stay inside the frame");
});

test("ConfirmDialog renders a long message without throwing", () => {
	const screen = new Screen(80, 25);
	const d = new ConfirmDialog(80, 25, "T", "word ".repeat(200));
	d.render(screen);
});

test("ListDialog navigates, wraps, and reports the selected option", () => {
	const d = new ListDialog(80, 25, "Pick", ["a", "b", "c"]);
	assert.equal(d.value(), "a");
	d.down();
	assert.equal(d.value(), "b");
	d.end();
	assert.equal(d.value(), "c");
	d.down(); // wraps
	assert.equal(d.value(), "a");
	d.up(); // wraps backwards
	assert.equal(d.value(), "c");
	d.home();
	assert.equal(d.value(), "a");
});

test("ListDialog scrolls to keep the selection visible", () => {
	const options = Array.from({ length: 60 }, (_, i) => `option-${i}`);
	const d = new ListDialog(80, 25, "Pick", options);
	d.end();
	assert.equal(d.value(), "option-59");
	assert.ok(d.scrollOffset > 0, "selecting the last item must scroll the view");
	assert.ok(d.scrollOffset <= options.length - d.visibleRows, "scroll never runs past the end");
	d.home();
	assert.equal(d.scrollOffset, 0);
});

test("ListDialog renders a long list without throwing", () => {
	const screen = new Screen(80, 25);
	const d = new ListDialog(80, 25, "Pick", Array.from({ length: 60 }, (_, i) => `option-${i}`));
	d.end();
	d.render(screen);
});

test("EditorDialog round-trips prefilled multi-line text", () => {
	const d = new EditorDialog(80, 25, "Edit", "Line 1\nLine 2\nLine 3");
	assert.equal(d.value(), "Line 1\nLine 2\nLine 3");
	assert.equal(d.row, 2);
	assert.equal(d.col, 6);
});

test("EditorDialog edits across line boundaries", () => {
	const d = new EditorDialog(80, 25, "Edit", "ab\ncd");
	d.home();
	assert.equal(d.row, 1);
	assert.equal(d.col, 0);
	// Backspace at column 0 joins with the previous line.
	d.backspace();
	assert.equal(d.value(), "abcd");
	assert.equal(d.row, 0);
	assert.equal(d.col, 2);
	// Enter splits it again at the cursor.
	d.newline();
	assert.equal(d.value(), "ab\ncd");
});

test("EditorDialog delete at end of line pulls the next line up", () => {
	const d = new EditorDialog(80, 25, "Edit", "ab\ncd");
	d.up();
	d.end();
	d.delete();
	assert.equal(d.value(), "abcd");
});

test("EditorDialog preserves whitespace rather than trimming it", () => {
	// PromptDialog.submit() trims; the editor must not, or extensions that edit
	// indented content would silently lose it.
	const d = new EditorDialog(80, 25, "Edit", "  indented  \n\n  tail  ");
	assert.equal(d.value(), "  indented  \n\n  tail  ");
});

test("EditorDialog inserts typed characters at the cursor", () => {
	const d = new EditorDialog(80, 25, "Edit", "ac");
	d.left();
	d.insert("b");
	assert.equal(d.value(), "abc");
});

test("EditorDialog handles an empty prefill", () => {
	const d = new EditorDialog(80, 25, "Edit", "");
	assert.equal(d.value(), "");
	d.insert("x");
	assert.equal(d.value(), "x");
});

test("EditorDialog renders with a cursor inside the text area", () => {
	const screen = new Screen(80, 25);
	const d = new EditorDialog(80, 25, "Edit", Array.from({ length: 80 }, (_, i) => `line ${i}`).join("\n"));
	const pos = d.render(screen);
	assert.ok(pos.cursorY >= d.rect.y && pos.cursorY < d.rect.y + d.rect.h, "cursor stays within the frame");
	assert.ok(pos.cursorX >= d.rect.x && pos.cursorX < d.rect.x + d.rect.w, "cursor stays within the frame");
});

// ------------------------------------------------- prompt vs command dispatch

test("buildPromptMessage leaves a slash command untouched in PLAN mode", () => {
	// Pi runs "/kylocode" as an extension command with no LLM turn. Prefixing it
	// would make it ordinary prose and send it to the model instead - which is
	// what left the Thinking counter spinning with no extension output.
	assert.equal(buildPromptMessage("/kylocode", true), "/kylocode");
	assert.equal(buildPromptMessage("  /kylocode", true), "  /kylocode");
	assert.equal(buildPromptMessage("/kylocode", false), "/kylocode");
});

test("buildPromptMessage still prefixes ordinary prompts in PLAN mode", () => {
	const out = buildPromptMessage("refactor the parser", true);
	assert.ok(out.startsWith("[PLAN MODE:"));
	assert.ok(out.endsWith("refactor the parser"));
});

test("buildPromptMessage passes prompts through untouched in BUILD mode", () => {
	assert.equal(buildPromptMessage("refactor the parser", false), "refactor the parser");
});

test("isPiCommand only treats a leading slash command name as a command", () => {
	assert.equal(isPiCommand("/kylocode"), true);
	assert.equal(isPiCommand("   /kylocode"), true);
	assert.equal(isPiCommand("/model gpt-5"), true);
	assert.equal(isPiCommand("/set-model"), true);
	assert.equal(isPiCommand("use the / operator"), false);
	assert.equal(isPiCommand(""), false);
	assert.equal(isPiCommand("/"), false);
	// A prompt that starts with a path is a prompt, and must keep PLAN mode.
	assert.equal(isPiCommand("/src/rpc/pi-client.ts - walk me through this"), false);
	assert.ok(buildPromptMessage("/src/app.ts explain", true).startsWith("[PLAN MODE"));
});

// ------------------------------------------------------------ setWidget lines

test("toUiSideEffect parses a string-array widget", () => {
	const fx = toUiSideEffect({
		method: "setWidget",
		widgetKey: "kylocode",
		widgetLines: ["--- KyloCode ---", "BBKirby"],
		widgetPlacement: "belowEditor",
	});
	assert.deepEqual(fx, {
		method: "setWidget",
		widgetKey: "kylocode",
		widgetLines: ["--- KyloCode ---", "BBKirby"],
		widgetPlacement: "belowEditor",
	});
});

test("toUiSideEffect defaults widget placement to aboveEditor", () => {
	const fx = toUiSideEffect({ method: "setWidget", widgetKey: "k", widgetLines: ["a"] });
	assert.equal(fx?.method === "setWidget" ? fx.widgetPlacement : null, "aboveEditor");
});

test("toUiSideEffect treats absent widgetLines as a clear", () => {
	const fx = toUiSideEffect({ method: "setWidget", widgetKey: "k" });
	assert.equal(fx?.method === "setWidget" ? fx.widgetLines : "unset", undefined);
});

test("toUiSideEffect ignores a widget with no key", () => {
	assert.equal(toUiSideEffect({ method: "setWidget", widgetLines: ["a"] }), null);
});

test("eventToEntries routes setWidget as a side effect, not a dialog", () => {
	const res = eventToEntries({
		type: "extension_ui_request",
		id: "1",
		method: "setWidget",
		widgetKey: "k",
		widgetLines: ["a", "b"],
	});
	assert.equal(res.uiSideEffect?.method, "setWidget");
	assert.equal(res.uiDialog, undefined);
	assert.equal(res.uiCancel, undefined);
});

// ------------------------------------------------------------ sanitising

test("plainText strips escape sequences and control characters", () => {
	assert.equal(plainText("\x1b[31mred\x1b[0m"), "red");
	assert.equal(plainText("\x1b]0;title\x07after"), "after");
	assert.equal(plainText("\x1b]0;title\x1b\\after"), "after");
	assert.equal(plainText("a\tb"), "a    b");
	assert.equal(plainText("bell\x07 del\x7f nl\n cr\r"), "bell del nl cr");
	assert.equal(plainText("line1\nline2", true), "line1\nline2");
});

test("extension-supplied text is sanitised on the way in", () => {
	const fx = toUiSideEffect({
		method: "setWidget",
		widgetKey: "k",
		widgetLines: ["\x1b[1mbold\x1b[0m", "tab\there"],
		widgetPlacement: "aboveEditor",
	});
	assert.equal(fx?.method, "setWidget");
	if (fx?.method === "setWidget") assert.deepEqual(fx.widgetLines, ["bold", "tab    here"]);

	const status = toUiSideEffect({ method: "setStatus", statusKey: "s", statusText: "\x1b[2Jrun" });
	if (status?.method === "setStatus") assert.equal(status.statusText, "run");

	const title = toUiSideEffect({ method: "setTitle", title: "t\x1b]2;x\x07" });
	if (title?.method === "setTitle") assert.equal(title.title, "t");

	const confirm = toUiDialogRequest({ id: "1", method: "confirm", title: "\x1b[7mT", message: "a\nb\x07" });
	if (confirm?.method === "confirm") {
		assert.equal(confirm.title, "T");
		assert.equal(confirm.message, "a\nb");
	}

	const select = toUiDialogRequest({ id: "2", method: "select", title: "S", options: ["\x1b[31mx", "y"] });
	if (select?.method === "select") assert.deepEqual(select.options, ["x", "y"]);

	// Editor content keeps its newlines: it is multi-line by design.
	const editor = toUiDialogRequest({ id: "3", method: "editor", title: "E", prefill: "l1\nl2\x1b[0m" });
	if (editor?.method === "editor") assert.equal(editor.prefill, "l1\nl2");
});

// ------------------------------------------------------------ ConfirmDialog sizing

test("ConfirmDialog grows with the screen and flags what still does not fit", () => {
	const message = Array.from({ length: 30 }, (_, i) => `line ${i + 1}`).join("\n");
	const tall = new ConfirmDialog(120, 60, "T", message);
	// 60 rows leave room for all 30 lines: nothing is dropped.
	assert.equal(tall.rect.h, 7 + 30);

	const short = new ConfirmDialog(120, 24, "T", message);
	assert.equal(short.rect.h, 24 - 2);
	const screen = new Screen(120, 24);
	short.render(screen);
	let text = "";
	for (let y = short.rect.y; y < short.rect.y + short.rect.h; y++) {
		for (let x = short.rect.x; x < short.rect.x + short.rect.w; x++) text += screen.getCell(x, y)?.ch ?? "";
		text += "\n";
	}
	assert.match(text, /more lines/);
});
