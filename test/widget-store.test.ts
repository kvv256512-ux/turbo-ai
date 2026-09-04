import { test } from "node:test";
import assert from "node:assert/strict";
import { WidgetStore } from "../src/ui/widget-store.js";

test("a widget's lines come back for its placement only", () => {
	const s = new WidgetStore();
	s.set("a", ["one", "two"], "aboveEditor");
	assert.deepEqual(s.linesFor("aboveEditor"), ["one", "two"]);
	assert.deepEqual(s.linesFor("belowEditor"), []);
});

test("several widgets concatenate in the order their keys first appeared", () => {
	// KyloCode pins its status panel first and its activity block second; the
	// activity block must stay underneath.
	const s = new WidgetStore();
	s.set("status", ["panel"], "aboveEditor");
	s.set("activity", ["working"], "aboveEditor");
	assert.deepEqual(s.linesFor("aboveEditor"), ["panel", "working"]);
});

test("re-setting a widget keeps its position rather than moving it last", () => {
	const s = new WidgetStore();
	s.set("status", ["panel v1"], "aboveEditor");
	s.set("activity", ["working"], "aboveEditor");
	// The status panel refreshes constantly; it must not leapfrog the activity block.
	s.set("status", ["panel v2"], "aboveEditor");
	assert.deepEqual(s.linesFor("aboveEditor"), ["panel v2", "working"]);
});

test("an absent or empty line array clears the key", () => {
	const s = new WidgetStore();
	s.set("status", ["panel"], "aboveEditor");
	s.set("activity", ["working"], "aboveEditor");
	assert.equal(s.size, 2);

	// The activity block clears itself when its last worker finishes.
	s.set("activity", undefined, "aboveEditor");
	assert.deepEqual(s.linesFor("aboveEditor"), ["panel"]);
	s.set("status", [], "aboveEditor");
	assert.deepEqual(s.linesFor("aboveEditor"), []);
	assert.equal(s.size, 0);
});

test("a cleared widget reappears at the end when it comes back", () => {
	const s = new WidgetStore();
	s.set("status", ["panel"], "aboveEditor");
	s.set("activity", ["working"], "aboveEditor");
	s.set("activity", undefined, "aboveEditor");
	s.set("activity", ["working again"], "aboveEditor");
	assert.deepEqual(s.linesFor("aboveEditor"), ["panel", "working again"]);
});

test("placements are kept apart and a widget can move between them", () => {
	const s = new WidgetStore();
	s.set("a", ["top"], "aboveEditor");
	s.set("b", ["bottom"], "belowEditor");
	assert.deepEqual(s.linesFor("aboveEditor"), ["top"]);
	assert.deepEqual(s.linesFor("belowEditor"), ["bottom"]);

	s.set("b", ["moved"], "aboveEditor");
	assert.deepEqual(s.linesFor("aboveEditor"), ["top", "moved"]);
	assert.deepEqual(s.linesFor("belowEditor"), []);
});

test("clear drops every widget", () => {
	const s = new WidgetStore();
	s.set("a", ["x"], "aboveEditor");
	s.set("b", ["y"], "belowEditor");
	s.clear();
	assert.equal(s.size, 0);
	assert.deepEqual(s.linesFor("aboveEditor"), []);
	assert.deepEqual(s.linesFor("belowEditor"), []);
});
