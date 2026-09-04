import { test } from "node:test";
import assert from "node:assert/strict";
import { computeLayout, centerRect, formatTokens, inner, minSize, widgetBandHeight, WIDGET_MAX_HEIGHT_FRACTION, widgetViewport } from "../src/utils/layout.js";

test("computeLayout produces non-overlapping panes at 120x40", () => {
	const l = computeLayout(120, 40);
	assert.ok(l);
	assert.equal(l.menuBar.h, 1);
	assert.equal(l.keyBar.y, 39);
	assert.ok(l.projectPane.w >= 20 && l.projectPane.w <= 38);
	assert.equal(l.projectPane.w + l.agentPane.w, 120);
	assert.equal(l.agentPane.x, l.projectPane.w);
});

test("computeLayout stays usable below 120x40", () => {
	const l = computeLayout(80, 24);
	assert.ok(l);
	assert.equal(l.inputLine.y + l.inputLine.h, l.keyBar.y);
});

test("computeLayout rejects tiny terminals", () => {
	assert.equal(computeLayout(50, 20), null);
	assert.equal(computeLayout(120, 10), null);
	assert.ok(minSize().cols === 60);
});

test("centerRect clamps to terminal bounds", () => {
	const r = centerRect(80, 24, 100, 30);
	assert.ok(r.x >= 0 && r.y >= 0);
	assert.ok(r.w <= 80 && r.h <= 24);
});

test("inner shrinks by frame", () => {
	const i = inner({ x: 0, y: 0, w: 10, h: 5 });
	assert.deepEqual(i, { x: 1, y: 1, w: 8, h: 3 });
});

test("formatTokens formats like a TP status bar", () => {
	assert.equal(formatTokens(18400), "18.4k tokens");
	assert.equal(formatTokens(950), "950 tokens");
	assert.equal(formatTokens(null), null);
});

test("computeLayout adapts dynamically to inputHeight and clamps to half screen", () => {
	// Standard 1-line prompt
	const l1 = computeLayout(80, 24, 3);
	assert.ok(l1);
	assert.equal(l1.inputLine.h, 3);
	assert.equal(l1.agentPane.h, 22 - 3);

	// 5-line prompt
	const l5 = computeLayout(80, 24, 7);
	assert.ok(l5);
	assert.equal(l5.inputLine.h, 7);
	assert.equal(l5.agentPane.h, 22 - 7);
	assert.equal(l5.inputLine.y + l5.inputLine.h, l5.keyBar.y);

	// Multi-line prompt exceeding half screen (24 / 2 = 12)
	const lMax = computeLayout(80, 24, 20);
	assert.ok(lMax);
	assert.equal(lMax.inputLine.h, 12); // clamped to half screen (24 / 2)
	assert.equal(lMax.agentPane.h, 22 - 12);
	assert.equal(lMax.inputLine.y + lMax.inputLine.h, lMax.keyBar.y);
});

test("computeLayout reserves bands for extension widgets", () => {
	const base = computeLayout(80, 24, 3);
	const withAbove = computeLayout(80, 24, 3, 5);
	assert.ok(base && withAbove);
	// The band comes out of the agent pane, not the input window.
	assert.equal(withAbove.widgetAbove.h, 5);
	assert.equal(withAbove.inputLine.h, base.inputLine.h);
	assert.equal(withAbove.agentPane.h, base.agentPane.h - 5);
	// Stacked top to bottom with no gaps or overlap.
	assert.equal(withAbove.widgetAbove.y, withAbove.agentPane.y + withAbove.agentPane.h);
	assert.equal(withAbove.inputLine.y, withAbove.widgetAbove.y + withAbove.widgetAbove.h);
});

test("computeLayout places a belowEditor band under the input window", () => {
	const l = computeLayout(80, 24, 3, 0, 4);
	assert.ok(l);
	assert.equal(l.widgetAbove.h, 0);
	assert.equal(l.widgetBelow.h, 4);
	assert.equal(l.widgetBelow.y, l.inputLine.y + l.inputLine.h);
	// The last band must still sit above the key bar.
	assert.ok(l.widgetBelow.y + l.widgetBelow.h <= l.keyBar.y);
});

test("computeLayout never lets widgets squeeze out the agent pane", () => {
	// A greedy extension asking for far more rows than exist.
	const l = computeLayout(80, 24, 3, 100, 100);
	assert.ok(l);
	assert.ok(l.agentPane.h >= 3, "agent pane keeps its 3-row floor");
	assert.ok(l.widgetAbove.h + l.widgetBelow.h + l.agentPane.h + l.inputLine.h <= l.desktop.h);
	assert.ok(l.widgetBelow.y + l.widgetBelow.h <= l.keyBar.y);
});

test("computeLayout with no widgets matches the original geometry", () => {
	const a = computeLayout(120, 40, 3);
	const b = computeLayout(120, 40, 3, 0, 0);
	assert.deepEqual(a, b);
});

test("widgetBandHeight is zero when the extension has no lines", () => {
	assert.equal(widgetBandHeight(0, 40), 0);
	assert.equal(widgetBandHeight(-1, 40), 0);
});

test("widgetBandHeight fits the content plus a frame when there is room", () => {
	// 10 lines + 2 frame rows, comfortably under the share of a tall terminal.
	assert.equal(widgetBandHeight(10, 60), 12);
});

test("widgetBandHeight caps a tall widget at two thirds of the terminal", () => {
	assert.equal(WIDGET_MAX_HEIGHT_FRACTION, 2 / 3);
	// A 32-line panel wants 34 rows; the cap decides on shorter terminals.
	assert.equal(widgetBandHeight(32, 50), Math.floor(50 * (2 / 3)));
	assert.equal(widgetBandHeight(32, 24), 16);
	assert.equal(widgetBandHeight(32, 60), 34, "under the cap it uses only what it needs");
});

test("widgetBandHeight keeps a usable band on a tiny terminal", () => {
	assert.equal(widgetBandHeight(30, 4), 3);
});

test("computeLayout honours a two-thirds band while keeping the agent floor", () => {
	const rows = 50;
	const h = widgetBandHeight(32, rows);
	const l = computeLayout(120, rows, 3, h);
	assert.ok(l);
	assert.equal(l.widgetAbove.h, h);
	assert.ok(l.widgetAbove.h / rows <= 2 / 3 + 0.01, "band stays within its share");
	assert.ok(l.agentPane.h >= 3);
	assert.equal(l.widgetAbove.h + l.agentPane.h + l.inputLine.h, l.desktop.h);
});

test("widgetViewport reports the interior of the largest possible band", () => {
	const cols = 120;
	const rows = 40;
	const vp = widgetViewport(cols, rows);
	assert.ok(vp);
	const l = computeLayout(cols, rows, 3, Math.floor(rows * WIDGET_MAX_HEIGHT_FRACTION));
	assert.ok(l);
	// Interior, so an extension sizing to it lands inside the frame.
	assert.equal(vp.cols, l.widgetAbove.w - 2);
	assert.equal(vp.rows, l.widgetAbove.h - 2);
	assert.ok(vp.cols < cols, "narrower than the terminal: the tree pane takes its share");
});

test("widgetViewport tracks terminal width rather than a fixed number", () => {
	const narrow = widgetViewport(100, 40);
	const wide = widgetViewport(200, 40);
	assert.ok(narrow && wide);
	assert.ok(wide.cols > narrow.cols, "a wider terminal must offer a wider panel");
});

test("widgetViewport is null when the terminal is too small to lay out", () => {
	assert.equal(widgetViewport(40, 10), null);
});
