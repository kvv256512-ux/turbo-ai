import { test } from "node:test";
import assert from "node:assert/strict";
import { processInputBuffer, type KeyEvent } from "../src/utils/terminal.js";

test("modified arrows and unknown CSI sequences do not trap subsequent keys", () => {
	const keys: KeyEvent[] = [];
	const pending = processInputBuffer("\x1b[1;5D\x1b[99;3~abc", k => keys.push(k), () => {});
	assert.equal(pending, "");
	assert.equal(keys[0]?.name, "left");
	assert.equal(keys[0]?.ctrl, true);
	assert.equal(keys.filter(k => !k.name).map(k => k.sequence).join(""), "abc");
});

test("fragmented CSI and mouse packets resume, F3 differs from CSI-u Enter", () => {
	const keys: KeyEvent[] = [];
	let mouseCount = 0;
	const key = (k: KeyEvent) => keys.push(k);
	const mouse = () => mouseCount++;
	let pending = processInputBuffer("\x1b[1;", key, mouse);
	assert.equal(keys.length, 0);
	pending = processInputBuffer(pending + "5D\x1b[<0;5;", key, mouse);
	assert.equal(keys[0]?.name, "left");
	assert.equal(processInputBuffer(pending + "6M\x1b[13~\x1b[13;2u\x1b[Z", key, mouse), "");
	assert.equal(mouseCount, 1);
	assert.equal(keys[1]?.name, "f3");
	assert.equal(keys[2]?.name, "enter");
	assert.equal(keys[2]?.shift, true);
	assert.equal(keys[3]?.shift, true);
});
