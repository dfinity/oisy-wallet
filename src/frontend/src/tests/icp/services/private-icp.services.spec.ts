import {
	claimPrivateIcpPayment,
	clearIdbPrivateIcp,
	enablePrivateIcp,
	loadPrivateIcp,
	makeIcpPrivate,
	moveIcpOutOfPrivate,
	quotePrivateIcp,
	quotePrivateIcpPayment,
	sendIcpPrivately,
	takeBackPrivateIcpPayment,
	toProgressStep
} from '$icp/services/private-icp.services';
import { privateIcpStore } from '$icp/stores/private-icp.store';
import { ZERO } from '$lib/constants/app.constants';
import { ProgressStepsPrivateIcp } from '$lib/enums/progress-steps';
import { mockIdentity, mockPrincipal2, mockPrincipalText } from '$tests/mocks/identity.mock';
import type { Identity } from '@icp-sdk/core/agent';
import type { OnProgress, Snapshot } from 'menese-shielded-icp';
import { get } from 'svelte/store';

const engine = vi.hoisted(() => ({
	created: [] as { identity: unknown; keysBase: string }[],
	failNextOpen: false,
	instances: [] as unknown[]
}));

const snapshotOf = (privateE8s: bigint): Snapshot => ({
	privateE8s,
	publicE8s: 500_000_000n,
	noteCount: 2,
	incoming: [],
	pendingSent: [],
	received: [],
	registered: true
});

vi.mock('menese-shielded-icp', () => {
	class PrivateEngine {
		snapshot = snapshotOf(ZERO);
		fees = { sendE8s: 10_000_000n, moveOutBps: 30, ledgerE8s: 10_000n };
		keysCached = false;
		open = vi.fn(() => {
			if (engine.failNextOpen) {
				engine.failNextOpen = false;
				return Promise.reject(new Error('directory unreachable'));
			}
			return Promise.resolve();
		});
		sync = vi.fn(() => {
			this.snapshot = snapshotOf(100_000_000n);
			return Promise.resolve(this.snapshot);
		});
		quote = vi.fn(() =>
			Promise.resolve({
				possible: true,
				reason: null,
				privateFeesE8s: 10_000_000n,
				publicFeesE8s: ZERO,
				claimable: false,
				steps: ['prove', 'submit', 'confirm']
			})
		);
		enable = vi.fn(() => Promise.resolve());
		close = vi.fn();
		private act = ({ onProgress }: { onProgress: OnProgress }) => {
			onProgress({ step: 'prove', fraction: 0.4 });
			onProgress({ step: 'submit', fraction: 0.8 });
			this.snapshot = snapshotOf(50_000_000n);
			return Promise.resolve();
		};
		makePrivate = vi.fn(this.act);
		moveOut = vi.fn(this.act);
		claim = vi.fn(this.act);
		takeBack = vi.fn(this.act);
		sendPrivately = vi.fn(async (args: { onProgress: OnProgress }) => {
			await this.act(args);
			return { claimable: false, reference: '48213-0-7' };
		});
		constructor({ identity, network }: { identity: unknown; network: { keysBase: string } }) {
			engine.created.push({ identity, keysBase: network.keysBase });
			engine.instances.push(this);
		}
	}
	return { PrivateEngine, mainnet: ({ keysBase }: { keysBase: string }) => ({ keysBase }) };
});
vi.mock('menese-shielded-icp/workers/prover?worker', () => ({ default: class {} }));
vi.mock('menese-shielded-icp/workers/claim-scan?worker', () => ({ default: class {} }));
vi.mock('menese-shielded-icp/wasm/prover.wasm?url', () => ({ default: '/prover.wasm' }));
vi.mock('menese-shielded-icp/wasm/claim-scan.wasm?url', () => ({ default: '/claim-scan.wasm' }));
const clearLocalData = vi.hoisted(() => vi.fn(() => Promise.resolve()));
vi.mock('menese-shielded-icp/local-data', () => ({ clearLocalData }));

interface MockEngine {
	open: ReturnType<typeof vi.fn>;
	sync: ReturnType<typeof vi.fn>;
	quote: ReturnType<typeof vi.fn>;
	close: ReturnType<typeof vi.fn>;
	makePrivate: ReturnType<typeof vi.fn>;
	sendPrivately: ReturnType<typeof vi.fn>;
	claim: ReturnType<typeof vi.fn>;
	takeBack: ReturnType<typeof vi.fn>;
	moveOut: ReturnType<typeof vi.fn>;
	enable: ReturnType<typeof vi.fn>;
	fees: { sendE8s: bigint };
	keysCached: boolean;
}
const instance = (index: number): MockEngine => engine.instances[index] as MockEngine;

const otherIdentity = { getPrincipal: () => mockPrincipal2 } as unknown as Identity;

describe('private-icp.services', () => {
	beforeEach(async () => {
		await clearIdbPrivateIcp();
		engine.created.length = 0;
		engine.instances.length = 0;
		engine.failNextOpen = false;
		clearLocalData.mockClear();
	});

	describe('loadPrivateIcp', () => {
		it('opens one engine per principal and reuses it', async () => {
			await loadPrivateIcp({ identity: mockIdentity });
			await loadPrivateIcp({ identity: mockIdentity });

			expect(engine.created).toHaveLength(1);
			expect(instance(0).open).toHaveBeenCalledOnce();
			expect(instance(0).sync).toHaveBeenCalledTimes(2);
		});

		it('passes the identity and the configured keys location to the engine', async () => {
			await loadPrivateIcp({ identity: mockIdentity });

			expect(engine.created[0]).toEqual({ identity: mockIdentity, keysBase: '/zk-keys' });
		});

		it('opens a separate engine for another principal', async () => {
			await loadPrivateIcp({ identity: mockIdentity });
			await loadPrivateIcp({ identity: otherIdentity });

			expect(engine.created).toHaveLength(2);
		});

		it('keeps the snapshot by principal', async () => {
			const snapshot = await loadPrivateIcp({ identity: mockIdentity });

			expect(snapshot.privateE8s).toBe(100_000_000n);
			expect(get(privateIcpStore)[mockPrincipalText]?.privateE8s).toBe(100_000_000n);
		});

		it('opens again after a failed open', async () => {
			engine.failNextOpen = true;

			await expect(loadPrivateIcp({ identity: mockIdentity })).rejects.toThrow(
				'directory unreachable'
			);

			await loadPrivateIcp({ identity: mockIdentity });

			expect(engine.created).toHaveLength(2);
			expect(instance(1).open).toHaveBeenCalledOnce();
		});
	});

	describe('quotePrivateIcp', () => {
		it('asks the engine with the kind, amount and recipient', async () => {
			const quote = await quotePrivateIcp({
				identity: mockIdentity,
				kind: 'send',
				amount: 20_000_000n,
				to: mockPrincipalText
			});

			expect(instance(0).quote).toHaveBeenCalledWith({
				kind: 'send',
				amountE8s: 20_000_000n,
				to: mockPrincipalText
			});
			expect(quote.privateFeesE8s).toBe(10_000_000n);
		});
	});

	describe('quotePrivateIcpPayment', () => {
		it("costs the ledger's transfer fee, and lists the proof keys while this device has none", async () => {
			const quote = await quotePrivateIcpPayment({ identity: mockIdentity });

			expect(quote).toEqual({
				possible: true,
				reason: null,
				privateFeesE8s: 10_000_000n,
				publicFeesE8s: ZERO,
				claimable: false,
				steps: ['keys', 'prove', 'submit', 'confirm']
			});
			expect(instance(0).quote).not.toHaveBeenCalled();
		});

		it('follows the fee the ledger sets', async () => {
			await loadPrivateIcp({ identity: mockIdentity });
			instance(0).fees.sendE8s = 20_000_000n;

			const quote = await quotePrivateIcpPayment({ identity: mockIdentity });

			expect(quote.privateFeesE8s).toBe(20_000_000n);
		});

		it('leaves out the proof keys once they are loaded', async () => {
			await loadPrivateIcp({ identity: mockIdentity });
			instance(0).keysCached = true;

			const quote = await quotePrivateIcpPayment({ identity: mockIdentity });

			expect(quote.steps).toEqual(['prove', 'submit', 'confirm']);
		});
	});

	describe('actions', () => {
		const actions = [
			{
				name: 'makeIcpPrivate',
				run: (progress: (s: ProgressStepsPrivateIcp) => void) =>
					makeIcpPrivate({ identity: mockIdentity, amount: 30_000_000n, progress }),
				method: 'makePrivate' as const,
				args: { amountE8s: 30_000_000n }
			},
			{
				name: 'sendIcpPrivately',
				run: (progress: (s: ProgressStepsPrivateIcp) => void) =>
					sendIcpPrivately({
						identity: mockIdentity,
						to: mockPrincipalText,
						amount: 20_000_000n,
						progress
					}),
				method: 'sendPrivately' as const,
				args: { to: mockPrincipalText, amountE8s: 20_000_000n }
			},
			{
				name: 'claimPrivateIcpPayment',
				run: (progress: (s: ProgressStepsPrivateIcp) => void) =>
					claimPrivateIcpPayment({ identity: mockIdentity, paymentId: 'otk', progress }),
				method: 'claim' as const,
				args: { paymentId: 'otk' }
			},
			{
				name: 'takeBackPrivateIcpPayment',
				run: (progress: (s: ProgressStepsPrivateIcp) => void) =>
					takeBackPrivateIcpPayment({ identity: mockIdentity, paymentId: 'otk', progress }),
				method: 'takeBack' as const,
				args: { paymentId: 'otk' }
			},
			{
				name: 'moveIcpOutOfPrivate',
				run: (progress: (s: ProgressStepsPrivateIcp) => void) =>
					moveIcpOutOfPrivate({ identity: mockIdentity, amount: 10_000_000n, progress }),
				method: 'moveOut' as const,
				args: { amountE8s: 10_000_000n }
			}
		];

		it.each(actions)('$name calls the engine with its arguments', async ({ run, method, args }) => {
			await run(() => {});

			expect(instance(0)[method]).toHaveBeenCalledWith(expect.objectContaining(args));
		});

		it.each(actions)('$name reports the engine steps as progress steps', async ({ run }) => {
			const steps: ProgressStepsPrivateIcp[] = [];

			await run((step) => steps.push(step));

			expect(steps).toEqual([
				ProgressStepsPrivateIcp.INITIALIZATION,
				ProgressStepsPrivateIcp.PROVE,
				ProgressStepsPrivateIcp.SUBMIT
			]);
		});

		it.each(actions)('$name keeps the snapshot after the action', async ({ run }) => {
			await run(() => {});

			expect(get(privateIcpStore)[mockPrincipalText]?.privateE8s).toBe(50_000_000n);
		});

		it('keeps the snapshot and passes the error on when the engine refuses', async () => {
			await loadPrivateIcp({ identity: mockIdentity });
			instance(0).moveOut.mockRejectedValueOnce(
				new Error('The ledger refused moving out (REJECT:x). Nothing was moved.')
			);

			await expect(
				moveIcpOutOfPrivate({ identity: mockIdentity, amount: 1n, progress: () => {} })
			).rejects.toThrow('Nothing was moved.');
			expect(get(privateIcpStore)[mockPrincipalText]?.privateE8s).toBe(100_000_000n);
		});

		it('returns the payment reference of a send', async () => {
			const result = await sendIcpPrivately({
				identity: mockIdentity,
				to: mockPrincipalText,
				amount: 1n,
				progress: () => {}
			});

			expect(result).toEqual({ claimable: false, reference: '48213-0-7' });
		});
	});

	describe('enablePrivateIcp', () => {
		it('files the private address through the engine', async () => {
			await enablePrivateIcp({ identity: mockIdentity });

			expect(instance(0).enable).toHaveBeenCalledOnce();
		});
	});

	describe('toProgressStep', () => {
		it('maps every engine step', () => {
			expect(
				(['keys', 'prepare', 'approve', 'prove', 'submit', 'confirm'] as const).map(toProgressStep)
			).toEqual([
				ProgressStepsPrivateIcp.KEYS,
				ProgressStepsPrivateIcp.PREPARE,
				ProgressStepsPrivateIcp.APPROVE,
				ProgressStepsPrivateIcp.PROVE,
				ProgressStepsPrivateIcp.SUBMIT,
				ProgressStepsPrivateIcp.CONFIRM
			]);
		});
	});

	describe('clearIdbPrivateIcp', () => {
		it('closes open engines, forgets the snapshots and deletes the local data', async () => {
			await loadPrivateIcp({ identity: mockIdentity });

			await clearIdbPrivateIcp();

			expect(instance(0).close).toHaveBeenCalledOnce();
			expect(get(privateIcpStore)).toEqual({});
			expect(clearLocalData).toHaveBeenCalledOnce();
		});

		it('opens a new engine after clearing', async () => {
			await loadPrivateIcp({ identity: mockIdentity });
			await clearIdbPrivateIcp();
			await loadPrivateIcp({ identity: mockIdentity });

			expect(engine.created).toHaveLength(2);
		});
	});
});
