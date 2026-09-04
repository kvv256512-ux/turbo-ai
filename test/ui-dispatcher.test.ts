import { test } from "node:test";
import assert from "node:assert/strict";
import { UiDispatcher, type UiResponsePayload } from "../src/rpc/ui-dispatcher.js";
import type { UiDialogRequest } from "../src/rpc/events.js";

function req(id: string, timeout?: number): UiDialogRequest {
	return { id, timeout, method: "confirm", title: "T", message: "M" };
}

/** Build a dispatcher with recording stubs for the two side effects it drives. */
function harness() {
	const sent: Array<{ id: string; payload: UiResponsePayload }> = [];
	const shown: Array<string | null> = [];
	// Flip to false to simulate the app having no free overlay slot.
	const slot = { free: true };
	const ui = new UiDispatcher(
		(id, payload) => sent.push({ id, payload }),
		(r) => {
			if (r && !slot.free) return false;
			shown.push(r ? r.id : null);
			return true;
		},
	);
	return { ui, sent, shown, slot };
}

test("a request is shown and its answer is sent to Pi", () => {
	const { ui, sent, shown } = harness();
	ui.enqueue(req("a"));
	assert.equal(ui.current?.id, "a");
	assert.deepEqual(shown, ["a"]);

	ui.answer("a", { confirmed: true });
	assert.deepEqual(sent, [{ id: "a", payload: { confirmed: true } }]);
	assert.equal(ui.current, null);
	assert.equal(ui.pendingCount, 0);
});

test("a request is answered exactly once no matter how often it is answered", () => {
	const { ui, sent } = harness();
	ui.enqueue(req("a"));
	ui.answer("a", { confirmed: true });
	// Every one of these must be a no-op: Pi rejects a duplicate response.
	ui.answer("a", { confirmed: false });
	ui.answer("a", { cancelled: true });
	ui.cancelActive();
	ui.cancelAll();
	assert.deepEqual(sent, [{ id: "a", payload: { confirmed: true } }]);
});

test("dialogs queue behind the active one and appear in order", () => {
	const { ui, sent, shown } = harness();
	ui.enqueue(req("a"));
	ui.enqueue(req("b"));
	ui.enqueue(req("c"));
	// Only one dialog can occupy the single overlay slot.
	assert.equal(ui.current?.id, "a");
	assert.deepEqual(shown, ["a"]);
	assert.equal(ui.pendingCount, 3);

	ui.answer("a", { confirmed: true });
	assert.equal(ui.current?.id, "b");
	ui.answer("b", { confirmed: false });
	assert.equal(ui.current?.id, "c");
	ui.answer("c", { cancelled: true });
	assert.equal(ui.current, null);

	assert.deepEqual(
		sent.map((s) => s.id),
		["a", "b", "c"],
	);
	assert.deepEqual(shown, ["a", null, "b", null, "c", null]);
});

test("cancelActive answers only the dialog on screen", () => {
	const { ui, sent } = harness();
	ui.enqueue(req("a"));
	ui.enqueue(req("b"));
	ui.cancelActive();
	assert.deepEqual(sent, [{ id: "a", payload: { cancelled: true } }]);
	assert.equal(ui.current?.id, "b");
});

test("cancelAll answers every outstanding request so nothing is stranded", () => {
	const { ui, sent, shown } = harness();
	ui.enqueue(req("a"));
	ui.enqueue(req("b"));
	ui.enqueue(req("c"));
	ui.cancelAll();

	// All three must be answered, or Pi stays blocked on the unanswered ones.
	assert.deepEqual(
		sent.map((s) => s.id).sort(),
		["a", "b", "c"],
	);
	assert.ok(sent.every((s) => s.payload.cancelled === true));
	assert.equal(ui.pendingCount, 0);
	assert.equal(ui.current, null);
	assert.equal(shown.at(-1), null);
});

test("answering after cancelAll sends nothing", () => {
	const { ui, sent } = harness();
	ui.enqueue(req("a"));
	ui.cancelAll();
	ui.answer("a", { confirmed: true });
	assert.equal(sent.length, 1);
	assert.equal(sent[0]?.payload.cancelled, true);
});

test("a duplicate request id is ignored once answered", () => {
	const { ui, sent } = harness();
	ui.enqueue(req("a"));
	ui.answer("a", { confirmed: true });
	ui.enqueue(req("a"));
	assert.equal(ui.current, null);
	assert.equal(sent.length, 1);
});

test("a timeout drops the dialog WITHOUT sending a late response", async () => {
	const { ui, sent, shown } = harness();
	ui.enqueue(req("a", 20));
	ui.enqueue(req("b"));
	assert.equal(ui.current?.id, "a");

	await new Promise((r) => setTimeout(r, 60));

	// Pi auto-resolves on its own timeout, so a response now would be a duplicate.
	assert.deepEqual(sent, []);
	// The next queued dialog must still take over.
	assert.equal(ui.current?.id, "b");
	assert.deepEqual(shown, ["a", null, "b"]);
});

test("a timeout on a queued dialog skips it when its turn arrives", async () => {
	const { ui, sent } = harness();
	ui.enqueue(req("a"));
	ui.enqueue(req("b", 20));
	ui.enqueue(req("c"));

	await new Promise((r) => setTimeout(r, 60));
	ui.answer("a", { confirmed: true });

	// b expired while queued, so it is skipped entirely.
	assert.equal(ui.current?.id, "c");
	assert.deepEqual(
		sent.map((s) => s.id),
		["a"],
	);
});

test("answering promptly cancels the timeout", async () => {
	const { ui, sent } = harness();
	ui.enqueue(req("a", 20));
	ui.answer("a", { confirmed: true });
	await new Promise((r) => setTimeout(r, 60));
	// The expired timer must not fire a second response or reopen anything.
	assert.deepEqual(sent, [{ id: "a", payload: { confirmed: true } }]);
	assert.equal(ui.current, null);
});

test("a request the app cannot show yet waits, unanswered, until resume()", () => {
	const { ui, sent, shown, slot } = harness();
	slot.free = false;
	ui.enqueue(req("a"));
	// Not shown, not answered, not lost.
	assert.equal(ui.current?.id, undefined);
	assert.deepEqual(shown, []);
	assert.deepEqual(sent, []);
	assert.equal(ui.pendingCount, 1);

	// Resuming while the slot is still busy changes nothing.
	ui.resume();
	assert.equal(ui.current?.id, undefined);

	slot.free = true;
	ui.resume();
	assert.equal(ui.current?.id, "a");
	assert.deepEqual(shown, ["a"]);
});

test("a deferred request keeps its place ahead of later ones", () => {
	const { ui, shown, slot } = harness();
	slot.free = false;
	ui.enqueue(req("a"));
	ui.enqueue(req("b"));
	slot.free = true;
	ui.resume();
	assert.equal(ui.current?.id, "a");
	ui.answer("a", { confirmed: true });
	assert.equal(ui.current?.id, "b");
	assert.deepEqual(shown, ["a", null, "b"]);
});

test("a request that times out while deferred is dropped, not shown late", async () => {
	const { ui, sent, shown, slot } = harness();
	slot.free = false;
	ui.enqueue(req("a", 20));
	await new Promise((r) => setTimeout(r, 60));
	slot.free = true;
	ui.resume();
	assert.equal(ui.current, null);
	assert.deepEqual(shown, []);
	assert.deepEqual(sent, []);
});
