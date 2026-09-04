import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { App } from "../src/main.js";
import { PiClient } from "../src/rpc/pi-client.js";
import type { RpcCommand, RpcEvent } from "../src/rpc/types.js";
import type { AppAction } from "../src/utils/keys.js";
import type { UiDispatcher } from "../src/rpc/ui-dispatcher.js";
import type { WidgetStore } from "../src/ui/widget-store.js";

/**
 * Drives the App's extension dialog flow end to end without a terminal: RPC
 * events go in through onRpcEvent, keys through handleAction, and the
 * responses that would reach Pi are captured on the client.
 */
interface AppInternals {
	client: PiClient;
	ui: UiDispatcher;
	extWidgets: WidgetStore;
	extStatus: Map<string, string>;
	overlay: { kind: string; id?: string } | null;
	onRpcEvent(evt: RpcEvent): void;
	handleAction(action: AppAction): void;
	openPrompt(title: string, prefill: string, onSubmit: (value: string) => void): void;
	closeOverlay(): void;
	onDisconnected(): void;
	draw(): void;
}

function harness() {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "turbo-ai-dialogs-"));
	// The client is never started: the captured send is all this test needs from Pi.
	const app = new App(dir, (cwd) => new PiClient({ cwd }));
	const internal = app as unknown as AppInternals;
	const sent: RpcCommand[] = [];
	internal.client.send = (cmd: RpcCommand) => {
		sent.push(cmd);
		return true;
	};
	const confirm = (id: string): RpcEvent =>
		({ type: "extension_ui_request", id, method: "confirm", title: "T", message: "M" }) as unknown as RpcEvent;
	const cleanup = () => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
	return { internal, sent, confirm, cleanup };
}

test("Alt+F cannot open a menu over a blocking extension dialog", () => {
	const { internal, sent, confirm, cleanup } = harness();
	try {
		internal.onRpcEvent(confirm("c1"));
		assert.equal(internal.overlay?.kind, "extConfirm");

		internal.handleAction({ kind: "openMenu", menu: "File" });
		// The dialog is still up and Pi has not been answered behind the user's back.
		assert.equal(internal.overlay?.kind, "extConfirm");
		assert.deepEqual(sent, []);

		internal.handleAction({ kind: "char", ch: "y" });
		assert.deepEqual(sent, [{ type: "extension_ui_response", id: "c1", confirmed: true }]);
		assert.equal(internal.overlay, null);
	} finally {
		cleanup();
	}
});

test("answering one dialog shows the next queued one instead of cancelling it", () => {
	const { internal, sent, confirm, cleanup } = harness();
	try {
		internal.onRpcEvent(confirm("c1"));
		internal.onRpcEvent(confirm("c2"));
		assert.equal(internal.overlay?.id, "c1");

		internal.handleAction({ kind: "enter" });
		// c1 answered (No is the default), c2 now on screen and still unanswered.
		assert.deepEqual(sent, [{ type: "extension_ui_response", id: "c1", confirmed: false }]);
		assert.equal(internal.overlay?.kind, "extConfirm");
		assert.equal(internal.overlay?.id, "c2");

		internal.handleAction({ kind: "char", ch: "n" });
		assert.equal(sent.length, 2);
		assert.deepEqual(sent[1], { type: "extension_ui_response", id: "c2", confirmed: false });
		assert.equal(internal.overlay, null);
	} finally {
		cleanup();
	}
});

test("a dialog arriving while a prompt is open waits instead of discarding the prompt", () => {
	const { internal, sent, confirm, cleanup } = harness();
	try {
		let submitted: string | null = null;
		internal.openPrompt("Rename", "", (v) => {
			submitted = v;
		});
		assert.equal(internal.overlay?.kind, "prompt");

		internal.onRpcEvent(confirm("c1"));
		// The prompt, and its callback, survive; the request is queued, not answered.
		assert.equal(internal.overlay?.kind, "prompt");
		assert.equal(internal.ui.pendingCount, 1);
		assert.deepEqual(sent, []);

		// Finish the prompt; the next frame hands the slot to the waiting dialog.
		internal.handleAction({ kind: "char", ch: "x" });
		internal.handleAction({ kind: "enter" });
		assert.equal(submitted, "x");
		internal.draw();
		assert.equal(internal.overlay?.kind, "extConfirm");
		assert.equal(internal.overlay?.id, "c1");
	} finally {
		cleanup();
	}
});

test("Escape on an extension dialog cancels exactly that request", () => {
	const { internal, sent, confirm, cleanup } = harness();
	try {
		internal.onRpcEvent(confirm("c1"));
		internal.closeOverlay();
		assert.deepEqual(sent, [{ type: "extension_ui_response", id: "c1", cancelled: true }]);
		internal.closeOverlay();
		assert.equal(sent.length, 1, "a second dismissal must not send a duplicate");
	} finally {
		cleanup();
	}
});

test("a Pi disconnect cancels open dialogs and drops pinned widgets and status", () => {
	const { internal, sent, confirm, cleanup } = harness();
	try {
		internal.onRpcEvent({ type: "extension_ui_request", method: "setWidget", widgetKey: "w", widgetLines: ["a"], widgetPlacement: "aboveEditor" } as unknown as RpcEvent);
		internal.onRpcEvent({ type: "extension_ui_request", method: "setStatus", statusKey: "s", statusText: "busy" } as unknown as RpcEvent);
		internal.onRpcEvent(confirm("c1"));
		assert.equal(internal.extWidgets.size, 1);
		assert.equal(internal.extStatus.size, 1);

		internal.onDisconnected();
		assert.deepEqual(sent, [{ type: "extension_ui_response", id: "c1", cancelled: true }]);
		assert.equal(internal.overlay, null);
		assert.equal(internal.extWidgets.size, 0);
		assert.equal(internal.extStatus.size, 0);
	} finally {
		cleanup();
	}
});
