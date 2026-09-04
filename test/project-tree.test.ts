import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { ProjectTree } from "../src/ui/project-tree.js";

/** A small throwaway tree: root/{a/{deep/,one.ts},b/,top.ts}. */
function makeFixture(): string {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "turbo-tree-"));
	fs.mkdirSync(path.join(dir, "a", "deep"), { recursive: true });
	fs.mkdirSync(path.join(dir, "b"));
	fs.writeFileSync(path.join(dir, "top.ts"), "");
	fs.writeFileSync(path.join(dir, "a", "one.ts"), "");
	return dir;
}

/** Visible row labels, in order. */
function rows(tree: ProjectTree): string[] {
	const out: string[] = [];
	for (let i = 0; ; i++) {
		const before = tree.cursor;
		tree.cursor = i;
		const node = tree.selected;
		tree.cursor = before;
		if (!node) break;
		out.push(node.name);
	}
	return out;
}

/** Expand the directory named `name` by walking the cursor onto it. */
function expand(tree: ProjectTree, name: string): void {
	const idx = rows(tree).indexOf(name);
	assert.ok(idx >= 0, `no row named ${name}`);
	tree.cursor = idx;
	tree.handleKey("enter");
}

test("setGitStatus keeps expanded folders open", () => {
	const dir = makeFixture();
	try {
		const tree = new ProjectTree(dir);
		tree.reload();
		expand(tree, "a");
		assert.ok(rows(tree).includes("one.ts"), "precondition: 'a' is open");

		// The 10s git poll used to reload() here, collapsing the whole tree.
		tree.setGitStatus(["top.ts"]);

		assert.ok(rows(tree).includes("one.ts"), "'a' must still be open after a git poll");
		assert.ok(rows(tree).includes("deep"), "nested children survive too");
	} finally {
		fs.rmSync(dir, { recursive: true, force: true });
	}
});

test("refresh keeps nested expansion and the selected row", () => {
	const dir = makeFixture();
	try {
		const tree = new ProjectTree(dir);
		tree.reload();
		expand(tree, "a");
		expand(tree, "deep");
		const selectedIdx = rows(tree).indexOf("one.ts");
		tree.cursor = selectedIdx;

		tree.refresh();

		assert.ok(rows(tree).includes("deep"), "nested folder stays expanded");
		assert.equal(tree.selected?.name, "one.ts", "selection follows the file, not the index");
	} finally {
		fs.rmSync(dir, { recursive: true, force: true });
	}
});

test("refresh picks up a file the agent just created", () => {
	const dir = makeFixture();
	try {
		const tree = new ProjectTree(dir);
		tree.reload();
		expand(tree, "a");
		assert.equal(rows(tree).includes("two.ts"), false);

		// Rescanning is the whole point of the poll; it must not be lost.
		fs.writeFileSync(path.join(dir, "a", "two.ts"), "");
		tree.refresh();

		assert.ok(rows(tree).includes("two.ts"), "new file appears without collapsing");
		assert.ok(rows(tree).includes("one.ts"), "and the folder is still open");
	} finally {
		fs.rmSync(dir, { recursive: true, force: true });
	}
});

test("refresh copes with an expanded folder that was deleted", () => {
	const dir = makeFixture();
	try {
		const tree = new ProjectTree(dir);
		tree.reload();
		expand(tree, "b");
		fs.rmSync(path.join(dir, "b"), { recursive: true, force: true });

		tree.refresh();

		assert.equal(rows(tree).includes("b"), false, "the gone folder is simply absent");
		assert.ok(rows(tree).includes("top.ts"), "the rest of the tree is intact");
	} finally {
		fs.rmSync(dir, { recursive: true, force: true });
	}
});

test("reload still performs a hard collapse", () => {
	const dir = makeFixture();
	try {
		const tree = new ProjectTree(dir);
		tree.reload();
		expand(tree, "a");
		assert.ok(rows(tree).includes("one.ts"));

		tree.reload();

		assert.equal(rows(tree).includes("one.ts"), false, "reload is the deliberate reset");
	} finally {
		fs.rmSync(dir, { recursive: true, force: true });
	}
});

test("setGitStatus skips the rescan when nothing changed, and rescans when it did", () => {
	const dir = makeFixture();
	try {
		const tree = new ProjectTree(dir);
		tree.reload();
		expand(tree, "a");
		tree.setGitStatus(["top.ts"]);

		fs.writeFileSync(path.join(dir, "a", "two.ts"), "");
		// Same dirty set: the timer poll must not walk every open folder again.
		tree.setGitStatus(["top.ts"]);
		assert.equal(rows(tree).includes("two.ts"), false);

		// A new file always changes git status, which is what triggers the rescan.
		tree.setGitStatus(["top.ts", "a/two.ts"]);
		assert.ok(rows(tree).includes("two.ts"));
		assert.ok(rows(tree).includes("one.ts"), "and 'a' is still open");
	} finally {
		fs.rmSync(dir, { recursive: true, force: true });
	}
});
