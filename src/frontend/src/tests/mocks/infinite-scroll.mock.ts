export const IntersectionObserverPassive = vi.fn();
IntersectionObserverPassive.mockReturnValue({
	observe: () => null,
	unobserve: () => null,
	disconnect: () => null
});

export class IntersectionObserverActive implements IntersectionObserver {
	public readonly root: Element | Document | null = null;
	public readonly rootMargin: string = '';
	public readonly thresholds: ReadonlyArray<number> = [];
	public takeRecords: () => IntersectionObserverEntry[] = () => [];

	constructor(
		private callback: (
			entries: IntersectionObserverEntry[],
			observer: IntersectionObserver
		) => void,
		private options?: IntersectionObserverInit
	) {}

	observe(element: HTMLElement) {
		this.callback(
			[
				{
					isIntersecting: true,
					target: element
				} as unknown as IntersectionObserverEntry
			],
			this
		);
	}
	disconnect = () => null;
	unobserve = () => null;
}

/**
 * Fires the callback once per `(observer instance, target)` pair, then stays
 * silent. Matches the spec's initial-state notification.
 */
export class IntersectionObserverOnce implements IntersectionObserver {
	public readonly root: Element | Document | null = null;
	public readonly rootMargin: string = '';
	public readonly thresholds: ReadonlyArray<number> = [];
	public takeRecords: () => IntersectionObserverEntry[] = () => [];

	private observed = new WeakSet<Element>();

	constructor(
		private callback: (
			entries: IntersectionObserverEntry[],
			observer: IntersectionObserver
		) => void,
		private options?: IntersectionObserverInit
	) {}

	observe(element: HTMLElement) {
		if (this.observed.has(element)) {
			return;
		}

		this.observed.add(element);

		this.callback(
			[
				{
					isIntersecting: true,
					target: element
				} as unknown as IntersectionObserverEntry
			],
			this
		);
	}

	unobserve(element: Element) {
		this.observed.delete(element);
	}

	disconnect() {
		this.observed = new WeakSet<Element>();
	}
}

export const INTERSECTION_OBSERVER_ACTIVE_INTERVAL = 5000;

export class IntersectionObserverActiveInterval implements IntersectionObserver {
	public readonly root: Element | Document | null = null;
	public readonly rootMargin: string = '';
	public readonly thresholds: ReadonlyArray<number> = [];
	public takeRecords: () => IntersectionObserverEntry[] = () => [];

	constructor(
		private callback: (
			entries: IntersectionObserverEntry[],
			observer: IntersectionObserver
		) => void,
		private options?: IntersectionObserverInit
	) {}

	observe(element: HTMLElement) {
		let isIntersecting = false;

		// Immediately call once
		this.callback(
			[
				{
					isIntersecting,
					target: element
				} as unknown as IntersectionObserverEntry
			],
			this
		);

		// Start toggling every 5 seconds
		setInterval(() => {
			isIntersecting = !isIntersecting;

			this.callback(
				[
					{
						isIntersecting,
						target: element
					} as unknown as IntersectionObserverEntry
				],
				this
			);
		}, INTERSECTION_OBSERVER_ACTIVE_INTERVAL);
	}
	disconnect = () => null;
	unobserve = () => null;
}

const intersectingEntry = (target: Element): IntersectionObserverEntry => {
	const rect = target.getBoundingClientRect();

	return {
		boundingClientRect: rect,
		intersectionRatio: 1,
		intersectionRect: rect,
		isIntersecting: true,
		rootBounds: null,
		target,
		time: performance.now()
	};
};

/**
 * Reports the end of the list once on `observe`, as a browser does for the initial state, and again
 * only when a test calls `enterView`, as a browser does once the user scrolls it back into view. A
 * disconnected observer hears nothing, so a list that disables its scroll stops being asked.
 */
export class IntersectionObserverManual implements IntersectionObserver {
	private static observers = new Set<IntersectionObserverManual>();

	public readonly root: Element | Document | null = null;
	public readonly rootMargin: string = '';
	public readonly thresholds: ReadonlyArray<number> = [];
	public takeRecords: () => IntersectionObserverEntry[] = () => [];

	private targets = new Set<Element>();

	constructor(private callback: IntersectionObserverCallback) {}

	static enterView = () =>
		IntersectionObserverManual.observers.forEach((observer) =>
			observer.report([...observer.targets])
		);

	observe(element: Element) {
		IntersectionObserverManual.observers.add(this);

		this.targets.add(element);

		this.report([element]);
	}

	unobserve(element: Element) {
		this.targets.delete(element);
	}

	disconnect() {
		this.targets.clear();

		IntersectionObserverManual.observers.delete(this);
	}

	private report(targets: Element[]) {
		if (targets.length === 0) {
			return;
		}

		this.callback(targets.map(intersectingEntry), this);
	}
}

/**
 * Calls back once on `observe`, in a later task as a browser does, and not again while the end of the
 * list stays in view. The doubles above call back within `observe`, so a component reading state in
 * its callback makes that state a dependency of the effect that observed, and observes again on its
 * own whenever it changes, which a browser never does.
 */
export class IntersectionObserverDeferred implements IntersectionObserver {
	public readonly root: Element | Document | null = null;
	public readonly rootMargin: string = '';
	public readonly thresholds: ReadonlyArray<number> = [];
	public takeRecords: () => IntersectionObserverEntry[] = () => [];

	private targets = new Set<Element>();

	constructor(private callback: IntersectionObserverCallback) {}

	observe(element: Element) {
		this.targets.add(element);

		setTimeout(() => {
			if (this.targets.has(element)) {
				this.callback([intersectingEntry(element)], this);
			}
		});
	}

	unobserve(element: Element) {
		this.targets.delete(element);
	}

	disconnect() {
		this.targets.clear();
	}
}
