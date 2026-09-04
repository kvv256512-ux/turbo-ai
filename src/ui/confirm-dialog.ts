import { DosColor, packAttr, THEME } from "../theme/turbo-pascal.js";
import { centerRect, type Rect } from "../utils/layout.js";
import type { Screen } from "./screen.js";

/** Wrap a message into lines no wider than `w`, breaking on spaces where possible. */
function wrap(message: string, w: number): string[] {
	const out: string[] = [];
	for (const paragraph of message.split("\n")) {
		if (paragraph.length === 0) {
			out.push("");
			continue;
		}
		let line = "";
		for (const word of paragraph.split(" ")) {
			if (line.length === 0) {
				line = word;
			} else if (line.length + 1 + word.length <= w) {
				line += ` ${word}`;
			} else {
				out.push(line);
				line = word;
			}
		}
		if (line.length > 0) out.push(line);
	}
	return out;
}

/**
 * Modal Yes/No confirmation dialog, styled as a Turbo Pascal 7.0 message box.
 *
 * Serves the Pi extension UI `confirm` method, which expects `confirmed: true`
 * or `confirmed: false` (Escape cancels instead, which is a distinct outcome).
 */
export class ConfirmDialog {
	rect: Rect;
	/** true = Yes selected, false = No selected. Defaults to No, the safe choice. */
	confirmed = false;
	private lines: string[];

	constructor(cols: number, rows: number, readonly title: string, message: string) {
		const w = Math.min(60, Math.max(38, cols - 6));
		// The box may grow to the screen; what still does not fit is said so,
		// never silently dropped - the user is about to answer this question.
		const maxLines = Math.max(1, rows - 2 - 7);
		const all = wrap(message, w - 6);
		this.lines = all.length > maxLines ? [...all.slice(0, maxLines - 1), `... (${all.length - maxLines + 1} more lines)`] : all;
		const h = Math.min(rows - 2, 7 + this.lines.length);
		this.rect = centerRect(cols, rows, w, h);
	}

	toggle(): void {
		this.confirmed = !this.confirmed;
	}

	select(yes: boolean): void {
		this.confirmed = yes;
	}

	/** Button hit-boxes, so mouse handling and rendering never drift apart. */
	buttons(): { yesX: number; noX: number; y: number; yesW: number; noW: number } {
		const { x, y, w, h } = this.rect;
		const yesLabel = "   Yes    ";
		const noLabel = "    No    ";
		const total = yesLabel.length + 3 + noLabel.length;
		const yesX = x + Math.floor((w - total) / 2);
		return {
			yesX,
			noX: yesX + yesLabel.length + 3,
			y: y + h - 3,
			yesW: yesLabel.length,
			noW: noLabel.length,
		};
	}

	render(screen: Screen): void {
		const { x, y, w, h } = this.rect;
		const frameAttr = packAttr({ fg: DosColor.WHITE, bg: DosColor.LIGHTGRAY });
		const bgAttr = packAttr(THEME.dialogText);
		const shadowAttr = packAttr(THEME.shadow);

		screen.shadow(x, y, w, h, shadowAttr);
		screen.fill(x, y, w, h, bgAttr);
		screen.boxDouble(x, y, w, h, frameAttr, this.title, frameAttr, { closeBox: true });

		for (let i = 0; i < this.lines.length; i++) {
			screen.textClipped(x + 3, y + 2 + i, this.lines[i]!, w - 6, bgAttr);
		}

		const btn = this.buttons();
		const activeAttr = packAttr(THEME.dialogButtonActive);
		const idleAttr = packAttr(THEME.dialogButton);
		const btnShadowAttr = packAttr({ fg: DosColor.BLACK, bg: DosColor.LIGHTGRAY });

		const draw = (bx: number, label: string, active: boolean) => {
			screen.text(bx, btn.y, label, active ? activeAttr : idleAttr);
			screen.setCell(bx + label.length, btn.y, "▄", btnShadowAttr);
			for (let cx = bx + 1; cx <= bx + label.length; cx++) {
				screen.setCell(cx, btn.y + 1, "▀", btnShadowAttr);
			}
		};

		draw(btn.yesX, "   Yes    ", this.confirmed);
		draw(btn.noX, "    No    ", !this.confirmed);
	}
}
