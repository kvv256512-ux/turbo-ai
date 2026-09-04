import { DosColor, packAttr, THEME } from "../theme/turbo-pascal.js";
import { centerRect, type Rect } from "../utils/layout.js";
import type { Screen } from "./screen.js";

/**
 * Generic scrollable single-choice list, styled as a Turbo Pascal 7.0 list box.
 *
 * `ModelSelector` and `SessionSelector` are bound to their own item types; this
 * one takes plain strings and backs the Pi extension UI `select` method.
 */
export class ListDialog {
	rect: Rect;
	index = 0;
	private scroll = 0;

	constructor(
		cols: number,
		rows: number,
		readonly title: string,
		readonly options: string[],
	) {
		const widest = options.reduce((m, o) => Math.max(m, o.length), 0);
		const w = Math.min(Math.max(40, cols - 6), Math.max(40, widest + 10));
		const h = Math.min(Math.max(9, options.length + 5), Math.max(9, rows - 4));
		this.rect = centerRect(cols, rows, w, h);
	}

	/** Number of option rows visible at once. */
	get visibleRows(): number {
		return Math.max(1, this.rect.h - 4);
	}

	private clampScroll(): void {
		if (this.index < this.scroll) this.scroll = this.index;
		const last = this.scroll + this.visibleRows - 1;
		if (this.index > last) this.scroll = this.index - this.visibleRows + 1;
		const maxScroll = Math.max(0, this.options.length - this.visibleRows);
		this.scroll = Math.max(0, Math.min(this.scroll, maxScroll));
	}

	get scrollOffset(): number {
		return this.scroll;
	}

	up(): void {
		if (this.options.length === 0) return;
		this.index = (this.index - 1 + this.options.length) % this.options.length;
		this.clampScroll();
	}

	down(): void {
		if (this.options.length === 0) return;
		this.index = (this.index + 1) % this.options.length;
		this.clampScroll();
	}

	pageUp(): void {
		this.index = Math.max(0, this.index - this.visibleRows);
		this.clampScroll();
	}

	pageDown(): void {
		this.index = Math.min(this.options.length - 1, this.index + this.visibleRows);
		this.clampScroll();
	}

	home(): void {
		this.index = 0;
		this.clampScroll();
	}

	end(): void {
		this.index = Math.max(0, this.options.length - 1);
		this.clampScroll();
	}

	/** Move selection to the option rendered at screen row `y`, if any. */
	selectAtY(y: number): boolean {
		const row = y - (this.rect.y + 2);
		if (row < 0 || row >= this.visibleRows) return false;
		const idx = this.scroll + row;
		if (idx < 0 || idx >= this.options.length) return false;
		this.index = idx;
		return true;
	}

	/** The selected option, or undefined when the list is empty. */
	value(): string | undefined {
		return this.options[this.index];
	}

	render(screen: Screen): void {
		const { x, y, w, h } = this.rect;
		const frameAttr = packAttr({ fg: DosColor.WHITE, bg: DosColor.LIGHTGRAY });
		const bgAttr = packAttr(THEME.dialogText);
		const shadowAttr = packAttr(THEME.shadow);
		const itemAttr = packAttr({ fg: DosColor.BLACK, bg: DosColor.CYAN });
		const selAttr = packAttr({ fg: DosColor.WHITE, bg: DosColor.BLUE });

		screen.shadow(x, y, w, h, shadowAttr);
		screen.fill(x, y, w, h, bgAttr);
		screen.boxDouble(x, y, w, h, frameAttr, this.title, frameAttr, { closeBox: true });

		const listX = x + 2;
		const listY = y + 2;
		const listW = w - 5;
		screen.fill(listX, listY, listW, this.visibleRows, itemAttr);

		for (let row = 0; row < this.visibleRows; row++) {
			const idx = this.scroll + row;
			if (idx >= this.options.length) break;
			const attr = idx === this.index ? selAttr : itemAttr;
			screen.fill(listX, listY + row, listW, 1, attr);
			screen.textClipped(listX + 1, listY + row, this.options[idx]!, listW - 1, attr);
		}

		if (this.options.length > this.visibleRows) {
			screen.scrollbarV(
				x + w - 2,
				listY,
				this.visibleRows,
				this.options.length,
				this.visibleRows,
				this.scroll,
				packAttr(THEME.windowScrollTrack),
				packAttr(THEME.windowScrollThumb),
				packAttr(THEME.windowScrollArrow),
			);
		}

		const hint = "↑↓ Select   Enter OK   Esc Cancel";
		screen.textClipped(x + 2, y + h - 2, hint, w - 4, bgAttr);
	}
}
