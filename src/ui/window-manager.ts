import { clamp, computeLayout, isInRect, type Layout, type Rect } from '../utils/layout.js';

export type WindowId = 'tree' | 'agent' | 'input';

export interface DesktopWindow {
	id: WindowId;
	rect: Rect;
	visible: boolean;
}

const CYCLE_ORDER: readonly WindowId[] = ['input', 'agent', 'tree'] as const;

interface InternalWindowState {
	id: WindowId;
	rect: Rect;
	visible: boolean;
}

export class WindowManager {
	private _windows: Map<WindowId, InternalWindowState>;
	private _zOrder: WindowId[];
	private _activeId: WindowId;
	private _zoomedId: WindowId | null = null;
	private _mode: 'tile' | 'cascade' | 'free' = 'tile';
	private _lastLayout: Layout;
	private _initialized = false;

	constructor() {
		const defaultLayout = computeLayout(80, 24)!;
		this._lastLayout = defaultLayout;

		this._windows = new Map<WindowId, InternalWindowState>([
			['tree', { id: 'tree', rect: { ...defaultLayout.projectPane }, visible: true }],
			['agent', { id: 'agent', rect: { ...defaultLayout.agentPane }, visible: true }],
			['input', { id: 'input', rect: { ...defaultLayout.inputLine }, visible: true }],
		]);

		// Z-order: bottom to top
		this._zOrder = ['tree', 'agent', 'input'];
		this._activeId = 'input';
	}

	updateLayout(layout: Layout): void {
		const prevLayout = this._lastLayout;
		this._lastLayout = layout;

		if (!this._initialized) {
			this._initialized = true;
			this.tile();
			return;
		}

		if (this._mode === 'tile') {
			// Tiled mode follows input height and layout panes
			const tree = this._windows.get('tree')!;
			const agent = this._windows.get('agent')!;
			const input = this._windows.get('input')!;
			tree.rect = { ...layout.projectPane };
			agent.rect = { ...layout.agentPane };
			input.rect = { ...layout.inputLine };
			return;
		}

		// Mode is 'cascade' or 'free':
		// Floating input edits must not reset window geometry.
		// Terminal resize fits visible windows to desktop.
		const terminalResized =
			!prevLayout ||
			prevLayout.cols !== layout.cols ||
			prevLayout.rows !== layout.rows ||
			prevLayout.desktop.x !== layout.desktop.x ||
			prevLayout.desktop.y !== layout.desktop.y ||
			prevLayout.desktop.w !== layout.desktop.w ||
			prevLayout.desktop.h !== layout.desktop.h;

		if (terminalResized) {
			const desktop = layout.desktop;
			for (const win of this._windows.values()) {
				const minW = Math.min(16, desktop.w);
				const minH = Math.min(win.id === 'input' ? 3 : 5, desktop.h);
				win.rect.w = clamp(win.rect.w, minW, desktop.w);
				win.rect.h = clamp(win.rect.h, minH, desktop.h);
				win.rect.x = clamp(win.rect.x, desktop.x, Math.max(desktop.x, desktop.x + desktop.w - win.rect.w));
				win.rect.y = clamp(win.rect.y, desktop.y, Math.max(desktop.y, desktop.y + desktop.h - win.rect.h));
			}
		}
	}

	get(id: WindowId): DesktopWindow {
		const win = this._windows.get(id);
		if (!win) {
			throw new Error(`Unknown window id: ${id}`);
		}
		const rect = this._zoomedId === id ? { ...this._lastLayout.desktop } : { ...win.rect };
		return {
			id: win.id,
			rect,
			visible: win.visible,
		};
	}

	get windows(): readonly DesktopWindow[] {
		// Visible only, bottom to top
		const result: DesktopWindow[] = [];
		for (const id of this._zOrder) {
			const win = this._windows.get(id)!;
			if (win.visible) {
				result.push(this.get(id));
			}
		}
		return result;
	}

	get activeId(): WindowId {
		return this._activeId;
	}

	get zoomedId(): WindowId | null {
		return this._zoomedId;
	}

	get mode(): 'tile' | 'cascade' | 'free' {
		return this._mode;
	}

	focus(id: WindowId): void {
		const win = this._windows.get(id);
		if (!win) return;
		win.visible = true;

		const idx = this._zOrder.indexOf(id);
		if (idx !== -1) {
			this._zOrder.splice(idx, 1);
		}
		this._zOrder.push(id);
		this._activeId = id;
	}

	next(): WindowId {
		const currentIndex = CYCLE_ORDER.indexOf(this._activeId);
		for (let i = 1; i <= CYCLE_ORDER.length; i++) {
			const nextId = CYCLE_ORDER[(currentIndex + i) % CYCLE_ORDER.length]!;
			const win = this._windows.get(nextId);
			if (win && win.visible) {
				this.focus(nextId);
				return nextId;
			}
		}
		return this._activeId;
	}

	hide(id: WindowId): void {
		const win = this._windows.get(id);
		if (!win) return;
		win.visible = false;

		if (this._zoomedId === id) {
			this._zoomedId = null;
		}

		if (this._activeId === id) {
			const currentIndex = CYCLE_ORDER.indexOf(id);
			for (let i = 1; i < CYCLE_ORDER.length; i++) {
				const nextId = CYCLE_ORDER[(currentIndex + i) % CYCLE_ORDER.length]!;
				const candWin = this._windows.get(nextId);
				if (candWin && candWin.visible) {
					this.focus(nextId);
					return;
				}
			}
			// All windows hidden; keep activeId
		}
	}

	tile(): void {
		this._mode = 'tile';
		this._zoomedId = null;
		for (const win of this._windows.values()) {
			win.visible = true;
		}
		const layout = this._lastLayout;
		this._windows.get('tree')!.rect = { ...layout.projectPane };
		this._windows.get('agent')!.rect = { ...layout.agentPane };
		this._windows.get('input')!.rect = { ...layout.inputLine };
	}

	cascade(): void {
		this._mode = 'cascade';
		this._zoomedId = null;
		for (const win of this._windows.values()) {
			win.visible = true;
		}

		const desktop = this._lastLayout.desktop;
		const stepX = 2;
		const stepY = 1;
		const count = this._zOrder.length;
		const totalStepX = (count - 1) * stepX;
		const totalStepY = (count - 1) * stepY;

		const baseW = Math.max(16, desktop.w - totalStepX);
		const baseH = Math.max(5, desktop.h - totalStepY);

		for (let i = 0; i < this._zOrder.length; i++) {
			const id = this._zOrder[i]!;
			const win = this._windows.get(id)!;
			const minH = id === 'input' ? 3 : 5;
			const x = desktop.x + i * stepX;
			const y = desktop.y + i * stepY;
			const w = Math.min(baseW, desktop.x + desktop.w - x);
			const h = Math.max(minH, Math.min(baseH, desktop.y + desktop.h - y));
			win.rect = { x, y, w, h };
		}
	}

	toggleZoom(id: WindowId): void {
		const win = this._windows.get(id);
		if (!win) return;
		if (this._zoomedId === id) {
			this._zoomedId = null;
		} else {
			this._zoomedId = id;
		}
		this.focus(id);
	}

	hitTest(x: number, y: number): WindowId | null {
		// Topmost only (iterate zOrder in reverse: top to bottom)
		for (let i = this._zOrder.length - 1; i >= 0; i--) {
			const id = this._zOrder[i]!;
			const win = this._windows.get(id)!;
			if (!win.visible) continue;
			const rect = this._zoomedId === id ? this._lastLayout.desktop : win.rect;
			if (isInRect(x, y, rect)) {
				return id;
			}
		}
		return null;
	}

	move(id: WindowId, x: number, y: number): void {
		const win = this._windows.get(id);
		if (!win) return;

		this._zoomedId = null;
		this._mode = 'free';

		const ix = Math.round(x);
		const iy = Math.round(y);
		const desktop = this._lastLayout.desktop;

		const minX = desktop.x;
		const maxX = desktop.x + desktop.w - win.rect.w;
		win.rect.x = clamp(ix, minX, Math.max(minX, maxX));

		const minY = desktop.y;
		const maxY = desktop.y + desktop.h - win.rect.h;
		win.rect.y = clamp(iy, minY, Math.max(minY, maxY));
	}

	resize(id: WindowId, w: number, h: number): void {
		const win = this._windows.get(id);
		if (!win) return;

		this._zoomedId = null;
		this._mode = 'free';

		const iw = Math.round(w);
		const ih = Math.round(h);
		const desktop = this._lastLayout.desktop;

		const minW = 16;
		const minH = id === 'input' ? 3 : 5;

		const clampedW = clamp(iw, Math.min(minW, desktop.w), desktop.w);
		const clampedH = clamp(ih, Math.min(minH, desktop.h), desktop.h);

		// Clamp position so window stays within desktop
		win.rect.w = clampedW;
		win.rect.h = clampedH;
		win.rect.x = clamp(win.rect.x, desktop.x, Math.max(desktop.x, desktop.x + desktop.w - win.rect.w));
		win.rect.y = clamp(win.rect.y, desktop.y, Math.max(desktop.y, desktop.y + desktop.h - win.rect.h));
	}
}
