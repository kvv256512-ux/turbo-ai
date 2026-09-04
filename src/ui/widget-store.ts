export type WidgetPlacement = "aboveEditor" | "belowEditor";

interface StoredWidget {
	lines: string[];
	placement: WidgetPlacement;
}

/**
 * Pinned extension widgets, keyed as Pi's `setWidget` keys them.
 *
 * An extension may pin several at once - KyloCode uses one for its status
 * panel and a second for the live activity block - so these concatenate in the
 * order the keys first appeared. That ordering is what puts a long-lived panel
 * above a block that comes and goes, rather than letting the transient one
 * jump above it each time it reappears.
 */
export class WidgetStore {
	private widgets = new Map<string, StoredWidget>();

	/** Number of widgets currently pinned. */
	get size(): number {
		return this.widgets.size;
	}

	/**
	 * Set a widget's lines, or clear it.
	 *
	 * Per the RPC contract an absent or empty line array clears the key. A key
	 * that is re-set keeps its original position so the panel does not reorder
	 * itself on every refresh.
	 */
	set(key: string, lines: string[] | undefined, placement: WidgetPlacement): void {
		if (!lines || lines.length === 0) {
			this.widgets.delete(key);
			return;
		}
		this.widgets.set(key, { lines, placement });
	}

	clear(): void {
		this.widgets.clear();
	}

	/** Flattened lines for one placement, in insertion order. */
	linesFor(placement: WidgetPlacement): string[] {
		const out: string[] = [];
		for (const widget of this.widgets.values()) {
			if (widget.placement === placement) out.push(...widget.lines);
		}
		return out;
	}
}
