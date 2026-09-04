import type { UiDialogRequest } from "./events.js";

export interface UiResponsePayload {
	value?: string;
	confirmed?: boolean;
	cancelled?: boolean;
}

/**
 * Bookkeeping for Pi's blocking extension UI dialogs.
 *
 * Pi stops the agent until it receives an `extension_ui_response` for a request
 * id, and rejects a second response for the same id, so the whole protocol
 * hinges on answering every request exactly once. That invariant lives here,
 * away from the TTY-bound app, so it can be tested directly.
 *
 * The dispatcher owns no UI: the app supplies `send` and `show`, and calls back
 * in when the user answers.
 */
export class UiDispatcher {
	private queue: UiDialogRequest[] = [];
	private answered = new Set<string>();
	private timers = new Map<string, ReturnType<typeof setTimeout>>();
	private active: UiDialogRequest | null = null;

	constructor(
		/** Write a response to Pi. */
		private readonly send: (id: string, payload: UiResponsePayload) => void,
		/**
		 * Present a dialog, or null to clear the current one. Returning false for
		 * a request means the app cannot show a dialog right now (another overlay
		 * holds the slot); the request stays first in line until resume().
		 */
		private readonly show: (req: UiDialogRequest | null) => boolean,
	) {}

	/** The request currently on screen, if any. */
	get current(): UiDialogRequest | null {
		return this.active;
	}

	get pendingCount(): number {
		return this.queue.length + (this.active ? 1 : 0);
	}

	/** Accept a new request, showing it now or queueing it behind the current one. */
	enqueue(req: UiDialogRequest): void {
		if (this.answered.has(req.id)) return;
		this.queue.push(req);
		if (req.timeout !== undefined && req.timeout > 0) {
			// Pi auto-resolves when its own timeout expires, so drop ours to match
			// rather than leaving a dialog the agent has stopped waiting on.
			this.timers.set(
				req.id,
				setTimeout(() => this.expire(req.id), req.timeout),
			);
		}
		this.pump();
	}

	/** Answer the active request. Ignored if it was already answered. */
	answer(id: string, payload: UiResponsePayload): void {
		if (!this.respond(id, payload)) return;
		if (this.active?.id === id) {
			this.active = null;
			this.show(null);
			this.pump();
		}
	}

	/** Try again to show a deferred request, once the app has room for a dialog. */
	resume(): void {
		this.pump();
	}

	/** Cancel the active request, for any dismissal route (Esc, close box, click-away). */
	cancelActive(): void {
		if (this.active) this.answer(this.active.id, { cancelled: true });
	}

	/** Cancel everything outstanding, so a dead Pi never leaves dialogs stranded. */
	cancelAll(): void {
		const pending = [...(this.active ? [this.active] : []), ...this.queue];
		this.queue = [];
		this.active = null;
		for (const timer of this.timers.values()) clearTimeout(timer);
		this.timers.clear();
		for (const req of pending) this.respond(req.id, { cancelled: true });
		this.show(null);
	}

	/** Send a response at most once per id. Returns false if already answered. */
	private respond(id: string, payload: UiResponsePayload): boolean {
		if (this.answered.has(id)) return false;
		this.answered.add(id);
		const timer = this.timers.get(id);
		if (timer) {
			clearTimeout(timer);
			this.timers.delete(id);
		}
		this.send(id, payload);
		return true;
	}

	/**
	 * Drop a timed-out request. Pi has already resolved it on its side, so this
	 * marks it answered WITHOUT sending - a late response would be a duplicate.
	 */
	private expire(id: string): void {
		this.timers.delete(id);
		if (this.answered.has(id)) return;
		this.answered.add(id);
		this.queue = this.queue.filter((r) => r.id !== id);
		if (this.active?.id === id) {
			this.active = null;
			this.show(null);
			this.pump();
		}
	}

	/** Show the next unanswered request when nothing is on screen. */
	private pump(): void {
		if (this.active) return;
		let next = this.queue.shift();
		while (next && this.answered.has(next.id)) next = this.queue.shift();
		if (!next) return;
		this.active = next;
		if (!this.show(next)) {
			this.active = null;
			this.queue.unshift(next);
		}
	}
}
