import { DosColor, packAttr, THEME } from "../theme/turbo-pascal.js";
import { centerRect, type Rect } from "../utils/layout.js";
import type { Screen } from "./screen.js";

/**
 * Modal multi-line text editor, styled as a Turbo Pascal 7.0 edit window.
 *
 * Backs the Pi extension UI `editor` method, which prefills content and expects
 * the edited text back. Enter inserts a newline (this is a multi-line editor),
 * so F2 accepts and Esc cancels - matching the Turbo Pascal save/abandon keys.
 */
export class EditorDialog {
	rect: Rect;
	lines: string[];
	/** Cursor line index into `lines`. */
	row = 0;
	/** Cursor column, in characters, within the current line. */
	col = 0;
	private scrollY = 0;
	private scrollX = 0;

	constructor(cols: number, rows: number, readonly title: string, prefill = "") {
		const w = Math.min(76, Math.max(44, cols - 6));
		const h = Math.min(20, Math.max(10, rows - 4));
		this.rect = centerRect(cols, rows, w, h);
		this.lines = prefill.split("\n");
		if (this.lines.length === 0) this.lines = [""];
		this.row = this.lines.length - 1;
		this.col = this.lines[this.row]!.length;
		// Scroll to the cursor now, or a prefill taller than the frame renders
		// with the cursor outside the visible area.
		this.clampScroll();
	}

	/** Editable area size, excluding frame and hint row. */
	get viewW(): number {
		return Math.max(1, this.rect.w - 5);
	}

	get viewH(): number {
		return Math.max(1, this.rect.h - 4);
	}

	private line(): string {
		return this.lines[this.row] ?? "";
	}

	private clampScroll(): void {
		if (this.row < this.scrollY) this.scrollY = this.row;
		if (this.row > this.scrollY + this.viewH - 1) this.scrollY = this.row - this.viewH + 1;
		this.scrollY = Math.max(0, Math.min(this.scrollY, Math.max(0, this.lines.length - this.viewH)));

		if (this.col < this.scrollX) this.scrollX = this.col;
		if (this.col > this.scrollX + this.viewW - 1) this.scrollX = this.col - this.viewW + 1;
		this.scrollX = Math.max(0, this.scrollX);
	}

	insert(ch: string): void {
		const l = this.line();
		this.lines[this.row] = l.slice(0, this.col) + ch + l.slice(this.col);
		this.col += ch.length;
		this.clampScroll();
	}

	newline(): void {
		const l = this.line();
		const before = l.slice(0, this.col);
		const after = l.slice(this.col);
		this.lines.splice(this.row, 1, before, after);
		this.row++;
		this.col = 0;
		this.clampScroll();
	}

	backspace(): void {
		if (this.col > 0) {
			const l = this.line();
			this.lines[this.row] = l.slice(0, this.col - 1) + l.slice(this.col);
			this.col--;
		} else if (this.row > 0) {
			const prev = this.lines[this.row - 1]!;
			const cur = this.line();
			this.col = prev.length;
			this.lines[this.row - 1] = prev + cur;
			this.lines.splice(this.row, 1);
			this.row--;
		}
		this.clampScroll();
	}

	delete(): void {
		const l = this.line();
		if (this.col < l.length) {
			this.lines[this.row] = l.slice(0, this.col) + l.slice(this.col + 1);
		} else if (this.row < this.lines.length - 1) {
			this.lines[this.row] = l + this.lines[this.row + 1]!;
			this.lines.splice(this.row + 1, 1);
		}
		this.clampScroll();
	}

	left(): void {
		if (this.col > 0) {
			this.col--;
		} else if (this.row > 0) {
			this.row--;
			this.col = this.line().length;
		}
		this.clampScroll();
	}

	right(): void {
		if (this.col < this.line().length) {
			this.col++;
		} else if (this.row < this.lines.length - 1) {
			this.row++;
			this.col = 0;
		}
		this.clampScroll();
	}

	up(): void {
		if (this.row > 0) {
			this.row--;
			this.col = Math.min(this.col, this.line().length);
		}
		this.clampScroll();
	}

	down(): void {
		if (this.row < this.lines.length - 1) {
			this.row++;
			this.col = Math.min(this.col, this.line().length);
		}
		this.clampScroll();
	}

	pageUp(): void {
		this.row = Math.max(0, this.row - this.viewH);
		this.col = Math.min(this.col, this.line().length);
		this.clampScroll();
	}

	pageDown(): void {
		this.row = Math.min(this.lines.length - 1, this.row + this.viewH);
		this.col = Math.min(this.col, this.line().length);
		this.clampScroll();
	}

	home(): void {
		this.col = 0;
		this.clampScroll();
	}

	end(): void {
		this.col = this.line().length;
		this.clampScroll();
	}

	/** Move the cursor to a clicked screen cell, if it lands in the text area. */
	clickAt(x: number, y: number): boolean {
		const areaX = this.rect.x + 2;
		const areaY = this.rect.y + 1;
		const row = y - areaY;
		if (row < 0 || row >= this.viewH) return false;
		const idx = this.scrollY + row;
		if (idx >= this.lines.length) return false;
		this.row = idx;
		this.col = Math.max(0, Math.min(this.lines[idx]!.length, this.scrollX + (x - areaX)));
		this.clampScroll();
		return true;
	}

	/** The edited text. Unlike PromptDialog this preserves whitespace verbatim. */
	value(): string {
		return this.lines.join("\n");
	}

	render(screen: Screen): { cursorX: number; cursorY: number } {
		const { x, y, w, h } = this.rect;
		const frameAttr = packAttr({ fg: DosColor.WHITE, bg: DosColor.LIGHTGRAY });
		const bgAttr = packAttr(THEME.dialogText);
		const shadowAttr = packAttr(THEME.shadow);
		const textAttr = packAttr({ fg: DosColor.YELLOW, bg: DosColor.BLUE });

		screen.shadow(x, y, w, h, shadowAttr);
		screen.fill(x, y, w, h, bgAttr);
		screen.boxDouble(x, y, w, h, frameAttr, this.title, frameAttr, { closeBox: true });

		const areaX = x + 2;
		const areaY = y + 1;
		screen.fill(areaX, areaY, this.viewW, this.viewH, textAttr);

		for (let row = 0; row < this.viewH; row++) {
			const idx = this.scrollY + row;
			if (idx >= this.lines.length) break;
			const visible = this.lines[idx]!.slice(this.scrollX, this.scrollX + this.viewW);
			screen.textClipped(areaX, areaY + row, visible, this.viewW, textAttr);
		}

		if (this.lines.length > this.viewH) {
			screen.scrollbarV(
				x + w - 2,
				areaY,
				this.viewH,
				this.lines.length,
				this.viewH,
				this.scrollY,
				packAttr(THEME.windowScrollTrack),
				packAttr(THEME.windowScrollThumb),
				packAttr(THEME.windowScrollArrow),
			);
		}

		const pos = `${this.row + 1}:${this.col + 1}`;
		const hint = `F2 OK   Esc Cancel   ${pos}`;
		screen.textClipped(x + 2, y + h - 2, hint, w - 4, bgAttr);

		return {
			cursorX: areaX + (this.col - this.scrollX),
			cursorY: areaY + (this.row - this.scrollY),
		};
	}
}
