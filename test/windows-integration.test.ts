import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { App } from "../src/main.js";
import { MAIN_MENUS } from "../src/ui/menu-bar.js";
import { computeLayout } from "../src/utils/layout.js";
import type { MouseEvent } from "../src/utils/terminal.js";
import { Screen } from "../src/ui/screen.js";
import { InputLine } from "../src/ui/input-line.js";

type WindowId = "tree" | "agent" | "input";

interface AppHarness {
	focus: WindowId;
	wm: {
		windows: ReadonlyArray<{ id: WindowId }>;
		activeId: WindowId;
		zoomedId: WindowId | null;
		mode: string;
		updateLayout(layout: unknown): void;
		get(id: WindowId): { rect: { x: number; y: number; w: number; h: number }; visible: boolean };
		hitTest(x: number, y: number): WindowId | null;
		focus(id: WindowId): void;
		next(): WindowId;
		hide(id: WindowId): void;
		tile(): void;
		cascade(): void;
		toggleZoom(id: WindowId): void;
		move(id: WindowId, x: number, y: number): void;
		resize(id: WindowId, w: number, h: number): void;
	};
	layout: { cols: number; rows: number } | null;
	term: { size(): { cols: number; rows: number } };
	screen: { flush(cursor?: { x: number; y: number }): string };
	panel: { addEntry(e: unknown): void; getExportText(): string };
	windowDrag: unknown;
	activeDrag: unknown;
	handleMouse(evt: MouseEvent): void;
	handleAction(action: unknown): void;
	dispatchCommand(cmd: string): void;
	draw(): void;
	refreshSize(): void;
}

function mouse(x: number, y: number, action: MouseEvent["action"] = "down"): MouseEvent {
	return { button: "left", action, x, y, shift: false, ctrl: false, alt: false };
}

function wheel(x: number, y: number, dir: "up" | "down" = "up"): MouseEvent {
	return { button: dir === "up" ? "wheelUp" : "wheelDown", action: "down", x, y, shift: false, ctrl: false, alt: false };
}

function makeApp(): { app: App; internal: AppHarness; dir: string } {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "turbo-ai-windows-"));
	const app = new App(dir);
	const internal = app as unknown as AppHarness;
	internal.term.size = () => ({ cols: 80, rows: 24 });
	internal.refreshSize();
	internal.draw();
	return { app, internal, dir };
}

function cleanup(dir: string, app: App): void {
	try {
		(app as unknown as { client?: { dispose(): Promise<void> } }).client?.dispose()?.catch(() => {});
	} catch { /* ignore */ }
	fs.rmSync(dir, { recursive: true, force: true });
}

function titlePoint(r: { x: number; y: number; w: number; h: number }): { x: number; y: number } {
	// Middle of the title bar; safe from close [x+2..x+4] and zoom [x+w-5..x+w-3] for w >= 16.
	const x = r.x + Math.floor(r.w / 2);
	return { x, y: r.y };
}

test("floating input is opaque including padding and shows restore icon", () => {
	const screen = new Screen(80, 24);
	screen.fill(0, 0, 80, 24, 0, "X");
	const input = new InputLine();
	const r = { x: 5, y: 3, w: 16, h: 5 };
	input.render(screen, r, true, null, null, false, true);
	for (let y = r.y + 1; y < r.y + r.h - 1; y++) {
		for (let x = r.x + 1; x < r.x + r.w - 1; x++) {
			assert.notEqual(screen.getCell(x, y)?.ch, "X", "lower window is covered");
		}
	}
	assert.equal(screen.getCell(r.x + r.w - 4, r.y)?.ch, "↕");
	assert.equal(screen.getCell(r.x - 1, r.y)?.ch, "X", "outside untouched");
});

test("all hidden windows ignore Tab and input until explicitly reopened", () => {
	const { app, internal, dir } = makeApp();
	try {
		for (const id of ["tree", "agent", "input"] as WindowId[]) {
			internal.dispatchCommand(`window.${id === "tree" ? "files" : id}`);
			const r = internal.wm.get(id).rect;
			internal.handleMouse(mouse(r.x + 3, r.y));
		}
		internal.handleAction({ kind: "tab" });
		internal.handleAction({ kind: "char", ch: "x" });
		assert.equal(internal.wm.windows.length, 0);
		const input = (internal as unknown as { input: InputLine }).input;
		assert.deepEqual(input.getLines(), [""]);
		internal.dispatchCommand("window.input");
		internal.handleAction({ kind: "char", ch: "y" });
		assert.deepEqual(input.getLines(), ["y"]);
	} finally { cleanup(dir, app); }
});

test("overlapping windows route wheel and selection only to the front window", () => {
	const { app, internal, dir } = makeApp();
	try {
		internal.dispatchCommand("window.cascade");
		const calls: string[] = [];
		const parts = internal as unknown as {
			tree: { handleKey(key: string): void };
			panel: { scrollDown(n: number): void; startSelection(y: number, x: number): void };
			input: { startSelection(x: number, y: number): void };
		};
		parts.tree.handleKey = () => { calls.push("tree"); };
		parts.panel.scrollDown = () => { calls.push("agent-wheel"); };
		parts.panel.startSelection = () => { calls.push("agent-select"); };
		parts.input.startSelection = () => { calls.push("input-select"); };
		const r = internal.wm.get("input").rect;
		const p = { x: r.x + 6, y: r.y + 2 };
		internal.handleMouse(wheel(p.x, p.y, "down"));
		assert.deepEqual(calls, [], "short input must not pass wheel through");
		internal.handleMouse(mouse(p.x, p.y));
		assert.deepEqual(calls, ["input-select"]);
		internal.handleMouse(mouse(p.x, p.y, "up"));
		internal.dispatchCommand("window.agent");
		internal.handleMouse(wheel(p.x, p.y, "down"));
		internal.handleMouse(mouse(p.x, p.y));
		assert.deepEqual(calls, ["input-select", "agent-wheel", "agent-select"]);
	} finally { cleanup(dir, app); }
});

test("Window menu has Tile/Cascade plus Next/Zoom/focus-reopen commands", () => {
	const windowMenu = MAIN_MENUS.find((m) => m.title === "Window");
	assert.ok(windowMenu, "Window menu exists");
	const actions = new Map<string, string>();
	for (const item of windowMenu.items) {
		if (!item.separator) actions.set(item.action ?? "", item.label ?? "");
	}
	assert.ok(actions.has("window.next"), "Next pane present");
	assert.ok(actions.has("window.zoom"), "Zoom/Restore present");
	assert.ok(actions.has("window.files"), "Project files present");
	assert.ok(actions.has("window.agent"), "Agent output present");
	assert.ok(actions.has("window.input"), "Message input present");
	assert.ok(actions.has("window.tile"), "Tile windows present");
	assert.ok(actions.has("window.cascade"), "Cascade windows present");
	// Unique mnemonics within the Window menu.
	const seen = new Set<string>();
	for (const item of windowMenu.items) {
		if (item.separator || !item.mnemonic) continue;
		const key = item.mnemonic.toLowerCase();
		assert.ok(!seen.has(key), `Duplicate Window mnemonic: ${key}`);
		seen.add(key);
	}
});

test("first draw tiles three overlapping-capable windows", () => {
	const { app, internal, dir } = makeApp();
	try {
		const ids = internal.wm.windows.map((w) => w.id).sort();
		assert.deepEqual(ids, ["agent", "input", "tree"]);
		assert.equal(internal.wm.zoomedId, null);
		const layout = computeLayout(80, 24, 3);
		assert.ok(layout);
		for (const id of ["tree", "agent", "input"] as WindowId[]) {
			const r = internal.wm.get(id).rect;
			assert.ok(r.w >= 16, `${id} meets min width`);
			assert.ok(r.x >= 0 && r.y >= 1, `${id} inside desktop`);
			assert.ok(r.x + r.w <= layout.cols, `${id} fits cols`);
			assert.ok(r.y + r.h <= layout.rows - 1, `${id} fits above key bar`);
		}
	} finally {
		cleanup(dir, app);
	}
});

test("desktop click focuses and raises the topmost hit window", () => {
	const { app, internal, dir } = makeApp();
	try {
		const agentRect = internal.wm.get("agent").rect;
		const cx = agentRect.x + Math.min(agentRect.w - 6, 6);
		const cy = agentRect.y + Math.min(agentRect.h - 2, 2);
		const top = internal.wm.hitTest(cx, cy);
		assert.equal(top, "agent");
		internal.handleMouse(mouse(cx, cy));
		assert.equal(internal.focus, "agent");
		assert.equal(internal.wm.activeId, "agent");
		// Topmost window is last in bottom-to-top order.
		const order = internal.wm.windows.map((w) => w.id);
		assert.equal(order[order.length - 1], "agent");
	} finally {
		cleanup(dir, app);
	}
});

test("close box hides the window and never clears the transcript", () => {
	const { app, internal, dir } = makeApp();
	try {
		internal.panel.addEntry({ kind: "agent", text: "keep-this-transcript-line" });
		const before = internal.panel.getExportText();
		assert.match(before, /keep-this-transcript-line/);
		const r = internal.wm.get("agent").rect;
		internal.handleMouse(mouse(r.x + 3, r.y));
		assert.ok(!internal.wm.windows.some((w) => w.id === "agent"), "agent hidden");
		assert.match(internal.panel.getExportText(), /keep-this-transcript-line/);
		// Window menu focus command reopens it.
		internal.dispatchCommand("window.agent");
		assert.ok(internal.wm.windows.some((w) => w.id === "agent"), "agent reopened");
		assert.equal(internal.focus, "agent");
		assert.match(internal.panel.getExportText(), /keep-this-transcript-line/);
	} finally {
		cleanup(dir, app);
	}
});

test("zoom toggles per window including input and restores", () => {
	const { app, internal, dir } = makeApp();
	try {
		internal.dispatchCommand("window.input");
		assert.equal(internal.focus, "input");
		internal.dispatchCommand("window.zoom");
		assert.equal(internal.wm.zoomedId, "input");
		internal.dispatchCommand("window.zoom");
		assert.equal(internal.wm.zoomedId, null);

		// Mouse zoom box on tree.
		const r = internal.wm.get("tree").rect;
		internal.handleMouse(mouse(r.x + r.w - 4, r.y));
		assert.equal(internal.wm.zoomedId, "tree");
		const zr = internal.wm.get("tree").rect;
		internal.handleMouse(mouse(zr.x + zr.w - 4, zr.y));
		assert.equal(internal.wm.zoomedId, null);
	} finally {
		cleanup(dir, app);
	}
});

test("Tab cycles windows and stays synchronized with the manager", () => {
	const { app, internal, dir } = makeApp();
	try {
		const start = internal.focus;
		internal.handleAction({ kind: "tab" });
		assert.equal(internal.focus, internal.wm.activeId);
		assert.notEqual(internal.focus, start);
		assert.ok(["tree", "agent", "input"].includes(internal.focus));
		internal.handleAction({ kind: "tab" });
		assert.equal(internal.focus, internal.wm.activeId);
		assert.ok(["tree", "agent", "input"].includes(internal.focus));
	} finally {
		cleanup(dir, app);
	}
});

test("title drag moves, corner resizes, release ends drag", () => {
	const { app, internal, dir } = makeApp();
	try {
		// The initial tree occupies the full desktop height, so first make room
		// for a vertical move (the manager correctly prevents offscreen motion).
		internal.wm.resize("tree", 22, 12);
		const r = internal.wm.get("tree").rect;
		const t = titlePoint(r);
		assert.equal(internal.wm.hitTest(t.x, t.y), "tree");
		internal.handleMouse(mouse(t.x, t.y));
		assert.ok(internal.windowDrag, "move drag started");
		const orig = { ...internal.wm.get("tree").rect };
		internal.handleMouse({ button: "left", action: "drag", x: t.x + 4, y: t.y + 2, shift: false, ctrl: false, alt: false });
		const moved = internal.wm.get("tree").rect;
		assert.equal(moved.x, orig.x + 4);
		assert.equal(moved.y, orig.y + 2);
		assert.equal(internal.wm.zoomedId, null);
		internal.handleMouse(mouse(moved.x, moved.y, "up"));
		assert.equal(internal.windowDrag, null);

		// Resize via bottom-right corner.
		const r2 = internal.wm.get("tree").rect;
		internal.handleMouse(mouse(r2.x + r2.w - 1, r2.y + r2.h - 1));
		assert.ok(internal.windowDrag, "resize drag started");
		internal.handleMouse({ button: "left", action: "drag", x: r2.x + r2.w + 3, y: r2.y + r2.h + 1, shift: false, ctrl: false, alt: false });
		const resized = internal.wm.get("tree").rect;
		assert.ok(resized.w >= r2.w && resized.h >= r2.h, "resize grows window");
		internal.handleMouse(mouse(resized.x, resized.y, "up"));
		assert.equal(internal.windowDrag, null);
		assert.equal(internal.activeDrag, null);
	} finally {
		cleanup(dir, app);
	}
});

test("wheel scrolls only the topmost window", () => {
	const { app, internal, dir } = makeApp();
	try {
		const beforeCursor = (internal as unknown as { tree: { cursor: number } }).tree.cursor;
		const agentRect = internal.wm.get("agent").rect;
		internal.handleMouse(wheel(agentRect.x + 4, agentRect.y + 2, "down"));
		// Tree cursor untouched when wheeling over agent.
		assert.equal((internal as unknown as { tree: { cursor: number } }).tree.cursor, beforeCursor);
		const treeRect = internal.wm.get("tree").rect;
		internal.handleMouse(wheel(treeRect.x + 2, treeRect.y + 2, "down"));
		assert.ok((internal as unknown as { tree: { cursor: number } }).tree.cursor >= beforeCursor);
	} finally {
		cleanup(dir, app);
	}
});

test("tile and cascade show all windows and clear zoom", () => {
	const { app, internal, dir } = makeApp();
	try {
		internal.wm.hide("agent");
		assert.ok(!internal.wm.windows.some((w) => w.id === "agent"));
		internal.dispatchCommand("window.tile");
		assert.equal(internal.wm.windows.length, 3);
		assert.equal(internal.wm.zoomedId, null);

		internal.dispatchCommand("window.cascade");
		assert.equal(internal.wm.windows.length, 3);
		assert.equal(internal.wm.zoomedId, null);
		const rects = (["tree", "agent", "input"] as WindowId[]).map((id) => internal.wm.get(id).rect);
		const origins = new Set(rects.map((r) => `${r.x},${r.y}`));
		assert.ok(origins.size > 1, "cascade staggers windows");
	} finally {
		cleanup(dir, app);
	}
});

test("input cursor is hidden when another window covers it", () => {
	const { app, internal, dir } = makeApp();
	try {
		internal.dispatchCommand("window.input");
		let seen: { x: number; y: number } | undefined | null = null;
		const origFlush = internal.screen.flush.bind(internal.screen);
		(internal.screen as unknown as { flush(c?: { x: number; y: number }): string }).flush = (c) => {
			seen = c ?? null;
			return origFlush(c);
		};
		try {
			internal.draw();
			assert.ok(seen && typeof (seen as { x: number }).x === "number", "cursor visible when input on top");
			const cursor = seen as unknown as { x: number; y: number };
			// Cover the cursor with the agent window and raise it.
			const agent = internal.wm.get("agent").rect;
			const dx = cursor.x - agent.x;
			const dy = cursor.y - agent.y;
			internal.wm.move("agent", agent.x + dx, agent.y + dy);
			internal.wm.focus("agent");
			(internal as unknown as { focus: WindowId }).focus = "input";
			// Keep App focus on input but manager top is agent: cursor must hide.
			assert.equal(internal.wm.hitTest(cursor.x, cursor.y), "agent");
			internal.draw();
			assert.equal(seen, null);
		} finally {
			(internal.screen as unknown as { flush(c?: { x: number; y: number }): string }).flush = origFlush;
		}
	} finally {
		cleanup(dir, app);
	}
});
