import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computeLayout } from '../src/utils/layout.js';
import { WindowManager, type WindowId, type DesktopWindow } from '../src/ui/window-manager.js';

test('WindowManager initial state conforms to contract', () => {
	const wm = new WindowManager();
	assert.equal(wm.activeId, 'input');
	assert.equal(wm.zoomedId, null);
	assert.equal(wm.mode, 'tile');

	const wins = wm.windows;
	assert.equal(wins.length, 3);
	assert.deepEqual(wins.map((w) => w.id), ['tree', 'agent', 'input']);
	for (const w of wins) {
		assert.equal(w.visible, true);
		assert.ok(w.rect.w > 0 && w.rect.h > 0);
	}
});

test('updateLayout first call tiles, and tiled mode follows input height', () => {
	const wm = new WindowManager();
	const l1 = computeLayout(100, 30, 3)!;
	wm.updateLayout(l1);

	assert.equal(wm.mode, 'tile');
	assert.deepEqual(wm.get('tree').rect, l1.projectPane);
	assert.deepEqual(wm.get('agent').rect, l1.agentPane);
	assert.deepEqual(wm.get('input').rect, l1.inputLine);

	// Change input height
	const l2 = computeLayout(100, 30, 7)!;
	wm.updateLayout(l2);

	assert.equal(wm.get('input').rect.h, 7);
	assert.deepEqual(wm.get('input').rect, l2.inputLine);
	assert.deepEqual(wm.get('agent').rect, l2.agentPane);
	assert.deepEqual(wm.get('tree').rect, l2.projectPane);
});

test('focus raises window to top of z-order and sets activeId', () => {
	const wm = new WindowManager();
	const l = computeLayout(80, 24)!;
	wm.updateLayout(l);

	wm.focus('tree');
	assert.equal(wm.activeId, 'tree');
	assert.deepEqual(wm.windows.map((w) => w.id), ['agent', 'input', 'tree']);

	wm.focus('agent');
	assert.equal(wm.activeId, 'agent');
	assert.deepEqual(wm.windows.map((w) => w.id), ['input', 'tree', 'agent']);
});

test('next cycles through visible windows in input -> agent -> tree -> input order', () => {
	const wm = new WindowManager();
	const l = computeLayout(80, 24)!;
	wm.updateLayout(l);

	assert.equal(wm.activeId, 'input');

	const next1 = wm.next();
	assert.equal(next1, 'agent');
	assert.equal(wm.activeId, 'agent');

	const next2 = wm.next();
	assert.equal(next2, 'tree');
	assert.equal(wm.activeId, 'tree');

	const next3 = wm.next();
	assert.equal(next3, 'input');
	assert.equal(wm.activeId, 'input');
});

test('next skips hidden windows', () => {
	const wm = new WindowManager();
	const l = computeLayout(80, 24)!;
	wm.updateLayout(l);

	wm.hide('agent');
	assert.equal(wm.activeId, 'input');

	// Skipping hidden agent: input -> tree
	const next1 = wm.next();
	assert.equal(next1, 'tree');
	assert.equal(wm.activeId, 'tree');

	// tree -> input
	const next2 = wm.next();
	assert.equal(next2, 'input');
	assert.equal(wm.activeId, 'input');
});

test('hide on active window chooses next visible window', () => {
	const wm = new WindowManager();
	const l = computeLayout(80, 24)!;
	wm.updateLayout(l);

	assert.equal(wm.activeId, 'input');
	wm.hide('input');

	// Next visible in cycle after input is agent
	assert.equal(wm.activeId, 'agent');
	assert.equal(wm.get('input').visible, false);
	assert.deepEqual(wm.windows.map((w) => w.id), ['tree', 'agent']);

	wm.hide('agent');
	assert.equal(wm.activeId, 'tree');
	assert.deepEqual(wm.windows.map((w) => w.id), ['tree']);

	// Can hide all
	wm.hide('tree');
	assert.deepEqual(wm.windows, []);
	assert.equal(wm.activeId, 'tree'); // preserves last active
});

test('focus reopens hidden window', () => {
	const wm = new WindowManager();
	const l = computeLayout(80, 24)!;
	wm.updateLayout(l);

	wm.hide('tree');
	assert.equal(wm.get('tree').visible, false);

	wm.focus('tree');
	assert.equal(wm.get('tree').visible, true);
	assert.equal(wm.activeId, 'tree');
	assert.deepEqual(wm.windows.map((w) => w.id), ['agent', 'input', 'tree']);
});

test('tile and cascade reopen hidden windows and clear zoom', () => {
	const wm = new WindowManager();
	const l = computeLayout(80, 24)!;
	wm.updateLayout(l);

	wm.hide('agent');
	wm.hide('tree');
	wm.toggleZoom('input');
	assert.equal(wm.zoomedId, 'input');

	wm.tile();
	assert.equal(wm.mode, 'tile');
	assert.equal(wm.zoomedId, null);
	assert.equal(wm.windows.length, 3);
	assert.equal(wm.get('agent').visible, true);
	assert.equal(wm.get('tree').visible, true);

	wm.hide('input');
	wm.toggleZoom('agent');
	assert.equal(wm.zoomedId, 'agent');

	wm.cascade();
	assert.equal(wm.mode, 'cascade');
	assert.equal(wm.zoomedId, null);
	assert.equal(wm.windows.length, 3);
	assert.equal(wm.get('input').visible, true);
});

test('cascade arranges windows staggered within desktop', () => {
	const wm = new WindowManager();
	const l = computeLayout(80, 24)!;
	wm.updateLayout(l);

	wm.cascade();
	assert.equal(wm.mode, 'cascade');

	const wins = wm.windows;
	assert.equal(wins.length, 3);

	// Each window should be staggered and fit in desktop
	for (let i = 0; i < wins.length; i++) {
		const r = wins[i].rect;
		assert.ok(r.x >= l.desktop.x);
		assert.ok(r.y >= l.desktop.y);
		assert.ok(r.x + r.w <= l.desktop.x + l.desktop.w);
		assert.ok(r.y + r.h <= l.desktop.y + l.desktop.h);
		assert.ok(r.w >= 16);
		assert.ok(r.h >= (wins[i].id === 'input' ? 3 : 5));

		if (i > 0) {
			assert.ok(wins[i].rect.x > wins[i - 1].rect.x);
			assert.ok(wins[i].rect.y > wins[i - 1].rect.y);
		}
	}
});

test('toggleZoom zooms to desktop and restores original rect', () => {
	const wm = new WindowManager();
	const l = computeLayout(80, 24)!;
	wm.updateLayout(l);

	const originalAgentRect = { ...wm.get('agent').rect };
	wm.toggleZoom('agent');

	assert.equal(wm.zoomedId, 'agent');
	assert.equal(wm.activeId, 'agent');
	assert.deepEqual(wm.get('agent').rect, l.desktop);

	// Toggling again restores original rect
	wm.toggleZoom('agent');
	assert.equal(wm.zoomedId, null);
	assert.deepEqual(wm.get('agent').rect, originalAgentRect);
});

test('move sets integer coords, clamps to desktop, clears zoom, sets mode free', () => {
	const wm = new WindowManager();
	const l = computeLayout(80, 24)!;
	wm.updateLayout(l);

	wm.toggleZoom('input');
	assert.equal(wm.zoomedId, 'input');

	// input has w=58, h=3. Desktop has x=0, y=1, w=80, h=22.
	// maxX = 0 + 80 - 58 = 22. maxY = 1 + 22 - 3 = 20.
	wm.move('input', 10.4, 5.7);
	assert.equal(wm.zoomedId, null);
	assert.equal(wm.mode, 'free');

	const r = wm.get('input').rect;
	assert.equal(r.x, 10);
	assert.equal(r.y, 6);

	// Clamping out of bounds
	wm.move('input', -50, -50);
	const r2 = wm.get('input').rect;
	assert.equal(r2.x, l.desktop.x);
	assert.equal(r2.y, l.desktop.y);

	wm.move('input', 500, 500);
	const r3 = wm.get('input').rect;
	assert.equal(r3.x, l.desktop.x + l.desktop.w - r3.w);
	assert.equal(r3.y, l.desktop.y + l.desktop.h - r3.h);
});

test('resize clamps to desktop and min dimensions, clears zoom, sets mode free', () => {
	const wm = new WindowManager();
	const l = computeLayout(80, 24)!;
	wm.updateLayout(l);

	wm.toggleZoom('input');
	wm.resize('input', 10, 1); // Below min dimensions: min width 16, min height 3 for input
	assert.equal(wm.zoomedId, null);
	assert.equal(wm.mode, 'free');

	const rInput = wm.get('input').rect;
	assert.equal(rInput.w, 16);
	assert.equal(rInput.h, 3);

	// Agent has min height 5
	wm.resize('agent', 5, 2);
	const rAgent = wm.get('agent').rect;
	assert.equal(rAgent.w, 16);
	assert.equal(rAgent.h, 5);

	// Clamp to desktop bounds
	wm.resize('agent', 200, 200);
	const rAgentMax = wm.get('agent').rect;
	assert.equal(rAgentMax.w, l.desktop.w);
	assert.equal(rAgentMax.h, l.desktop.h);
	assert.ok(rAgentMax.x >= l.desktop.x && rAgentMax.x + rAgentMax.w <= l.desktop.x + l.desktop.w);
	assert.ok(rAgentMax.y >= l.desktop.y && rAgentMax.y + rAgentMax.h <= l.desktop.y + l.desktop.h);
});

test('hitTest returns topmost visible window containing point', () => {
	const wm = new WindowManager();
	const l = computeLayout(80, 24)!;
	wm.updateLayout(l);

	// In tiled layout: tree is on left, agent is top right, input is bottom right
	const treePoint = { x: l.projectPane.x + 2, y: l.projectPane.y + 2 };
	const agentPoint = { x: l.agentPane.x + 2, y: l.agentPane.y + 2 };
	const inputPoint = { x: l.inputLine.x + 2, y: l.inputLine.y + 1 };

	assert.equal(wm.hitTest(treePoint.x, treePoint.y), 'tree');
	assert.equal(wm.hitTest(agentPoint.x, agentPoint.y), 'agent');
	assert.equal(wm.hitTest(inputPoint.x, inputPoint.y), 'input');

	// Outside desktop (e.g. menu bar row 0 or key bar row 23)
	assert.equal(wm.hitTest(10, 0), null);
	assert.equal(wm.hitTest(10, 23), null);

	// Overlapping windows in free mode: topmost wins
	wm.move('tree', 10, 5);
	wm.resize('tree', 30, 10);
	wm.move('agent', 20, 8);
	wm.resize('agent', 30, 10);

	// Agent is on top of tree
	wm.focus('agent');
	assert.equal(wm.hitTest(25, 9), 'agent');

	// Focus tree to bring it to top
	wm.focus('tree');
	assert.equal(wm.hitTest(25, 9), 'tree');

	// Hidden window is not hit
	wm.hide('tree');
	assert.equal(wm.hitTest(25, 9), 'agent');
});

test('floating input edits in free mode do not reset geometry', () => {
	const wm = new WindowManager();
	const l1 = computeLayout(80, 24, 3)!;
	wm.updateLayout(l1);

	// Move input to custom position
	wm.move('input', 15, 8);
	wm.resize('input', 30, 6);
	const customRect = { ...wm.get('input').rect };
	assert.equal(wm.mode, 'free');

	// Input height changes (prompt edit) without terminal resize
	const l2 = computeLayout(80, 24, 8)!;
	wm.updateLayout(l2);

	// Geometry should be preserved!
	assert.deepEqual(wm.get('input').rect, customRect);
	assert.equal(wm.mode, 'free');
});

test('terminal resize clamps windows in free mode', () => {
	const wm = new WindowManager();
	const l1 = computeLayout(120, 40)!;
	wm.updateLayout(l1);

	wm.move('agent', 80, 25);
	wm.resize('agent', 35, 12);
	assert.equal(wm.mode, 'free');

	// Terminal shrinks to 80x24
	const l2 = computeLayout(80, 24)!;
	wm.updateLayout(l2);

	const r = wm.get('agent').rect;
	assert.ok(r.x >= l2.desktop.x);
	assert.ok(r.y >= l2.desktop.y);
	assert.ok(r.x + r.w <= l2.desktop.x + l2.desktop.w);
	assert.ok(r.y + r.h <= l2.desktop.y + l2.desktop.h);
});
