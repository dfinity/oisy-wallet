import { ZERO } from '$lib/constants/app.constants';
import type { Quote, Snapshot } from 'menese-shielded-icp';

export const mockPrivateIcpSnapshot = (overrides: Partial<Snapshot> = {}): Snapshot => ({
	privateE8s: 250_000_000n,
	publicE8s: 1_000_000_000n,
	noteCount: 3,
	incoming: [],
	pendingSent: [],
	received: [],
	registered: true,
	...overrides
});

export const mockPrivateIcpQuote = (overrides: Partial<Quote> = {}): Quote => ({
	possible: true,
	reason: null,
	privateFeesE8s: ZERO,
	publicFeesE8s: 20_000n,
	claimable: false,
	steps: ['prove', 'approve', 'submit', 'confirm'],
	...overrides
});
