import { sendBtc } from '$btc/services/btc-send.services';
import { BtcBroadcastUnconfirmedError } from '$btc/types/btc-send';
import { BNB_MAINNET_TOKEN } from '$env/tokens/tokens-evm/tokens-bsc/tokens.bnb.env';
import { BTC_MAINNET_TOKEN, BTC_TESTNET_TOKEN } from '$env/tokens/tokens.btc.env';
import { ETHEREUM_TOKEN } from '$env/tokens/tokens.eth.env';
import { SOLANA_TOKEN } from '$env/tokens/tokens.sol.env';
import type { Erc20Token } from '$eth/types/erc20';
import { CanisterInternalError } from '$lib/canisters/errors';
import { SignerCanisterPaymentError } from '$lib/canisters/signer.errors';
import { ZERO } from '$lib/constants/app.constants';
import { RIFT_QUOTE_REFRESH_INTERVAL_MS } from '$lib/constants/swap.constants';
import { ProgressStepsSwap } from '$lib/enums/progress-steps';
import { getRiftOrder, postRiftOrder, postRiftQuote } from '$lib/rest/rift.rest';
import {
	createActiveUserTransaction,
	deleteUnbroadcastActiveUserTransaction,
	updateActiveUserTransaction
} from '$lib/services/active-user-transactions.services';
import {
	fetchRiftBtcSwap,
	fetchRiftBtcSwapQuote,
	resetRiftQuoteCache,
	riftBtcSupportedDestinations,
	riftBtcSupportedTokens
} from '$lib/services/rift-swap.services';
import { enableSwapDestinationToken } from '$lib/services/swap.services';
import { RiftApiError, RiftSwapRefusedError, type RiftSwapRefusal } from '$lib/types/errors';
import type { RiftOrder, RiftQuote } from '$lib/types/rift';
import { SwapProvider, type BtcQuoteParams, type SwapRiftBtcParams } from '$lib/types/swap';
import type { Token } from '$lib/types/token';
import { toRiftExternalRefsMap } from '$lib/utils/rift-active-tx.utils';
import { resolveSwapTokenLookup } from '$lib/utils/swap-tokens-filter.utils';
import { mockRiftActiveUserTransaction } from '$tests/mocks/active-user-transactions.mock';
import { mockBtcAddress, mockUtxosFee } from '$tests/mocks/btc.mock';
import { mockValidErc20Token } from '$tests/mocks/erc20-tokens.mock';
import { mockEthAddress } from '$tests/mocks/eth.mock';
import { mockIdentity } from '$tests/mocks/identity.mock';
import {
	mockRiftOrder,
	mockRiftOrderRefundAddress,
	mockRiftOrderToAddress,
	mockRiftQuote,
	mockRiftQuoteRequest
} from '$tests/mocks/rift.mock';

vi.mock('$lib/rest/rift.rest', () => ({
	postRiftQuote: vi.fn(),
	postRiftOrder: vi.fn(),
	getRiftOrder: vi.fn()
}));

vi.mock('$btc/services/btc-send.services', () => ({
	sendBtc: vi.fn()
}));

vi.mock('$lib/services/active-user-transactions.services', () => ({
	createActiveUserTransaction: vi.fn(),
	deleteUnbroadcastActiveUserTransaction: vi.fn(),
	updateActiveUserTransaction: vi.fn()
}));

vi.mock('$lib/services/swap.services', () => ({
	enableSwapDestinationToken: vi.fn()
}));

const USDC_ETHEREUM: Erc20Token = {
	...mockValidErc20Token,
	address: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48'
};

describe('rift-swap.services', () => {
	describe('riftBtcSupportedTokens', () => {
		it('lists native BTC on mainnet only', async () => {
			await expect(riftBtcSupportedTokens()).resolves.toEqual(
				new Set([resolveSwapTokenLookup({ token: BTC_MAINNET_TOKEN })?.identifier])
			);
		});
	});

	describe('riftBtcSupportedDestinations', () => {
		const destinations = (sourceToken: Token) =>
			riftBtcSupportedDestinations({
				sourceToken,
				supportedSourceTokens: undefined,
				findProviderSourceTokens: () => undefined
			});

		it('reaches every EVM token from native BTC on mainnet', () => {
			expect(destinations(BTC_MAINNET_TOKEN)).toEqual({ evm: 'any' });
		});

		it.each([
			{ label: 'BTC on testnet', token: BTC_TESTNET_TOKEN },
			{ label: 'ETH', token: ETHEREUM_TOKEN }
		])('reaches nothing from $label', ({ token }) => {
			expect(destinations(token)).toBeUndefined();
		});
	});

	describe('fetchRiftBtcSwapQuote', () => {
		const params = (overrides: Partial<BtcQuoteParams> = {}): BtcQuoteParams => ({
			sourceToken: BTC_MAINNET_TOKEN,
			destinationToken: USDC_ETHEREUM,
			amount: 200_000n,
			userBtcAddress: mockBtcAddress,
			recipientAddress: mockEthAddress,
			slippage: 0.5,
			...overrides
		});

		const answer = (quote: RiftQuote = mockRiftQuote) =>
			vi.mocked(postRiftQuote).mockResolvedValue(quote);

		beforeEach(() => {
			vi.clearAllMocks();
			resetRiftQuoteCache();

			vi.useFakeTimers();
			// Five minutes before the live quote expires.
			vi.setSystemTime(Date.parse(mockRiftQuote.expires_at) - 5 * 60_000);
		});

		afterEach(() => {
			vi.useRealTimers();
		});

		it("asks for a raw, fast quote under OISY's integrator id and offers its estimate", async () => {
			answer();

			const offer = await fetchRiftBtcSwapQuote(params());

			expect(postRiftQuote).toHaveBeenCalledExactlyOnceWith(mockRiftQuoteRequest);
			expect(offer).toStrictEqual({
				provider: SwapProvider.RIFT,
				receiveAmount: 121_475_958n,
				swapDetails: mockRiftQuote
			});
		});

		// Rift executes at whatever price it finds once the deposit arrives.
		it('offers no minimum, whatever the slippage', async () => {
			answer();

			const offer = await fetchRiftBtcSwapQuote(params({ slippage: 3 }));

			expect(offer).not.toHaveProperty('receiveOutMinimum');
		});

		it('reports that Rift takes part', async () => {
			answer();
			const onProviderParticipating = vi.fn();

			await fetchRiftBtcSwapQuote(params({ onProviderParticipating }));

			expect(onProviderParticipating).toHaveBeenCalledExactlyOnceWith(SwapProvider.RIFT);
		});

		it.each([
			{ label: 'BTC to BTC', overrides: { destinationToken: BTC_MAINNET_TOKEN } },
			{ label: 'a token on BSC', overrides: { destinationToken: BNB_MAINNET_TOKEN } },
			{ label: 'SOL', overrides: { destinationToken: SOLANA_TOKEN } },
			{ label: 'BTC on testnet', overrides: { sourceToken: BTC_TESTNET_TOKEN } },
			{ label: 'an EVM source', overrides: { sourceToken: ETHEREUM_TOKEN } },
			{ label: 'a zero amount', overrides: { amount: ZERO } }
		])('does not ask Rift about $label', async ({ overrides }) => {
			const onProviderParticipating = vi.fn();

			await expect(
				fetchRiftBtcSwapQuote(params({ ...overrides, onProviderParticipating }))
			).resolves.toBeUndefined();

			expect(postRiftQuote).not.toHaveBeenCalled();
			expect(onProviderParticipating).not.toHaveBeenCalled();
		});

		it('offers nothing when Rift has no route', async () => {
			vi.mocked(postRiftQuote).mockRejectedValue(
				new RiftApiError({ status: 422, message: 'no route' })
			);

			await expect(fetchRiftBtcSwapQuote(params())).resolves.toBeUndefined();
		});

		it('offers nothing for a quote that does not answer the request', async () => {
			answer({ ...mockRiftQuote, amount_in: '100000' });

			await expect(fetchRiftBtcSwapQuote(params())).resolves.toBeUndefined();
		});

		describe('cadence', () => {
			it('answers unchanged inputs from the last quote until the refresh interval has passed', async () => {
				answer();

				await fetchRiftBtcSwapQuote(params());
				await vi.advanceTimersByTimeAsync(RIFT_QUOTE_REFRESH_INTERVAL_MS - 1);
				const cached = await fetchRiftBtcSwapQuote(params());

				expect(postRiftQuote).toHaveBeenCalledOnce();
				expect(cached?.receiveAmount).toBe(121_475_958n);

				await vi.advanceTimersByTimeAsync(1);
				await fetchRiftBtcSwapQuote(params());

				expect(postRiftQuote).toHaveBeenCalledTimes(2);
			});

			it('asks again at once when the inputs change', async () => {
				answer();

				await fetchRiftBtcSwapQuote(params());
				await fetchRiftBtcSwapQuote(params({ amount: 300_000n }));

				expect(postRiftQuote).toHaveBeenCalledTimes(2);
				expect(postRiftQuote).toHaveBeenLastCalledWith({
					...mockRiftQuoteRequest,
					amount_in: '300000'
				});
			});

			it('shares a request that has not been answered yet', async () => {
				const { promise, resolve } = Promise.withResolvers<RiftQuote>();
				vi.mocked(postRiftQuote).mockReturnValue(promise);

				const first = fetchRiftBtcSwapQuote(params());
				const second = fetchRiftBtcSwapQuote(params());

				resolve(mockRiftQuote);

				const offers = await Promise.all([first, second]);

				expect(postRiftQuote).toHaveBeenCalledOnce();
				expect(offers.map((offer) => offer?.receiveAmount)).toEqual([121_475_958n, 121_475_958n]);
			});

			it('keeps no offer for the interval too', async () => {
				vi.mocked(postRiftQuote).mockRejectedValue(
					new RiftApiError({ status: 422, message: 'no route' })
				);

				await fetchRiftBtcSwapQuote(params());
				await fetchRiftBtcSwapQuote(params());

				expect(postRiftQuote).toHaveBeenCalledOnce();
			});

			// The cache keeps the answer, and its checks run on every read.
			it('drops a kept quote once it has expired', async () => {
				answer({ ...mockRiftQuote, expires_at: new Date(Date.now() + 10_000).toISOString() });

				await expect(fetchRiftBtcSwapQuote(params())).resolves.toBeDefined();

				await vi.advanceTimersByTimeAsync(10_000);

				await expect(fetchRiftBtcSwapQuote(params())).resolves.toBeUndefined();
				expect(postRiftQuote).toHaveBeenCalledOnce();
			});
		});
	});

	describe('fetchRiftBtcSwap', () => {
		const TXID = 'cd'.repeat(32);

		const params = (overrides: Partial<SwapRiftBtcParams> = {}): SwapRiftBtcParams => ({
			identity: mockIdentity,
			progress: vi.fn(),
			sourceToken: BTC_MAINNET_TOKEN,
			destinationToken: USDC_ETHEREUM,
			swapAmount: 0.002,
			userAddress: mockRiftOrderRefundAddress,
			recipientAddress: mockRiftOrderToAddress,
			network: 'mainnet',
			offer: {
				provider: SwapProvider.RIFT,
				receiveAmount: 121_475_958n,
				swapDetails: mockRiftQuote
			},
			utxosFee: mockUtxosFee,
			...overrides
		});

		const order = (overrides: Partial<RiftOrder> = {}) =>
			vi.mocked(postRiftOrder).mockResolvedValue({ ...mockRiftOrder, ...overrides });

		const recheck = (overrides: Partial<RiftOrder> = {}) =>
			vi.mocked(getRiftOrder).mockResolvedValue({ ...mockRiftOrder, ...overrides });

		// Sends through the Chain Fusion Signer, which signs and broadcasts in one call: fails with
		// `outcome` before the broadcast when given, or with `afterBroadcast` in the bookkeeping after it.
		const send = ({
			outcome,
			afterBroadcast
		}: { outcome?: unknown; afterBroadcast?: unknown } = {}) =>
			vi.mocked(sendBtc).mockImplementation(async ({ onBroadcast }) => {
				if (outcome !== undefined) {
					throw outcome;
				}

				await onBroadcast?.({ txid: TXID });

				if (afterBroadcast !== undefined) {
					throw afterBroadcast;
				}

				return TXID;
			});

		const rowId = () => vi.mocked(createActiveUserTransaction).mock.lastCall?.[0].id;

		const expectRefused = async ({
			reason,
			overrides
		}: {
			reason: RiftSwapRefusal;
			overrides?: Partial<SwapRiftBtcParams>;
		}) => {
			const swap = fetchRiftBtcSwap(params(overrides));

			await expect(swap).rejects.toBeInstanceOf(RiftSwapRefusedError);
			await expect(swap).rejects.toMatchObject({ reason });
		};

		beforeEach(() => {
			vi.clearAllMocks();
			resetRiftQuoteCache();

			vi.useFakeTimers();
			// Five minutes before the reviewed quote expires.
			vi.setSystemTime(Date.parse(mockRiftQuote.expires_at) - 5 * 60_000);

			order();
			recheck();
			send();
			vi.mocked(createActiveUserTransaction).mockResolvedValue(mockRiftActiveUserTransaction);
			vi.mocked(updateActiveUserTransaction).mockResolvedValue(undefined);
		});

		afterEach(() => {
			vi.useRealTimers();
		});

		it("orders the reviewed quote with the user's own addresses, and pays exactly the quoted amount", async () => {
			await fetchRiftBtcSwap(params());

			expect(postRiftOrder).toHaveBeenCalledExactlyOnceWith({
				quote_id: mockRiftQuote.id,
				to_address: mockRiftOrderToAddress,
				refund_address: mockRiftOrderRefundAddress
			});
			expect(sendBtc).toHaveBeenCalledExactlyOnceWith(
				expect.objectContaining({
					source: mockRiftOrderRefundAddress,
					destination: mockRiftOrder.deposit_address,
					amount: 0.002,
					utxosFee: mockUtxosFee
				})
			);
		});

		it('creates the row and reads the order once more before sending, ahead of other requests', async () => {
			await fetchRiftBtcSwap(params());

			const [[{ data, externalRefs }]] = vi.mocked(createActiveUserTransaction).mock.calls;

			expect(data).toEqual({
				Rift: {
					source_token: { BtcNativeMainnet: null },
					dest_token: { Erc20: [USDC_ETHEREUM.address, 1n] },
					amount: 200_000n
				}
			});
			expect(toRiftExternalRefsMap(externalRefs)).toMatchObject({
				rift_order_id: mockRiftOrder.id,
				rift_deposit_address: mockRiftOrder.deposit_address
			});
			// The deposit's transaction does not exist yet.
			expect(toRiftExternalRefsMap(externalRefs)).not.toHaveProperty('rift_deposit_tx');
			expect(getRiftOrder).toHaveBeenCalledExactlyOnceWith({
				orderId: mockRiftOrder.id,
				urgent: true
			});

			const [created] = vi.mocked(createActiveUserTransaction).mock.invocationCallOrder;
			const [reread] = vi.mocked(getRiftOrder).mock.invocationCallOrder;
			const [sent] = vi.mocked(sendBtc).mock.invocationCallOrder;

			expect(created).toBeLessThan(reread);
			expect(reread).toBeLessThan(sent);
		});

		it("adds the deposit's txid to its row once broadcast, with the refs it was created with", async () => {
			await fetchRiftBtcSwap(params());

			const [[{ externalRefs: created }]] = vi.mocked(createActiveUserTransaction).mock.calls;

			expect(updateActiveUserTransaction).toHaveBeenCalledExactlyOnceWith({
				identity: mockIdentity,
				id: rowId(),
				externalRefs: expect.any(Array)
			});

			const [[{ externalRefs: updated }]] = vi.mocked(updateActiveUserTransaction).mock.calls;

			expect(toRiftExternalRefsMap(updated ?? [])).toEqual({
				...toRiftExternalRefsMap(created),
				rift_deposit_tx: TXID
			});
		});

		it('keeps the destination token visible and reports its progress', async () => {
			const progress = vi.fn();

			await fetchRiftBtcSwap(params({ progress }));

			expect(enableSwapDestinationToken).toHaveBeenCalledExactlyOnceWith({
				destinationToken: USDC_ETHEREUM,
				identity: mockIdentity
			});
			expect(progress.mock.calls.map(([step]) => step)).toEqual([
				ProgressStepsSwap.SIGN_TRANSFER,
				ProgressStepsSwap.SWAP,
				ProgressStepsSwap.UPDATE_UI
			]);
			expect(deleteUnbroadcastActiveUserTransaction).not.toHaveBeenCalled();
		});

		describe('before anything is signed', () => {
			afterEach(() => {
				expect(sendBtc).not.toHaveBeenCalled();
				expect(createActiveUserTransaction).not.toHaveBeenCalled();
			});

			it('stops on a quote that has expired, without ordering it', async () => {
				vi.setSystemTime(Date.parse(mockRiftQuote.expires_at));

				await expectRefused({ reason: 'quoteExpired' });

				expect(postRiftOrder).not.toHaveBeenCalled();
			});

			it.each([
				{ status: 410, reason: 'quoteExpired' as const },
				{ status: 403, reason: 'orderRefused' as const },
				{ status: 409, reason: 'orderRefused' as const },
				{ status: 503, reason: 'orderRefused' as const }
			])('stops when Rift answers the order with $status', async ({ status, reason }) => {
				vi.mocked(postRiftOrder).mockRejectedValue(new RiftApiError({ status, message: 'no' }));

				await expectRefused({ reason });
			});

			it.each([
				{ label: 'another amount', overrides: { amount_in: '200001' } },
				{ label: 'a deposit already seen', overrides: { deposit_tx: 'abc' } },
				{
					label: "the user's own address to deposit to",
					overrides: { deposit_address: mockRiftOrderRefundAddress }
				}
			])('stops on an order with $label', async ({ overrides }) => {
				order(overrides);

				await expectRefused({ reason: 'orderUnverified' });
			});

			it('refuses an amount other than the quoted one, without ordering', async () => {
				await expect(fetchRiftBtcSwap(params({ swapAmount: 0.003 }))).rejects.not.toBeInstanceOf(
					RiftSwapRefusedError
				);

				expect(postRiftOrder).not.toHaveBeenCalled();
			});
		});

		describe('right before the deposit is sent', () => {
			afterEach(() => {
				expect(sendBtc).not.toHaveBeenCalled();
			});

			it('stops when the order already has a row, and keeps that row', async () => {
				vi.mocked(createActiveUserTransaction).mockRejectedValue({ AlreadyInFlight: null });

				await expectRefused({ reason: 'orderInFlight' });

				expect(getRiftOrder).not.toHaveBeenCalled();
				expect(deleteUnbroadcastActiveUserTransaction).not.toHaveBeenCalled();
			});

			it('deletes a row it may have created when the backend gives no clear answer', async () => {
				vi.mocked(createActiveUserTransaction).mockRejectedValue(new Error('timeout'));

				await expect(fetchRiftBtcSwap(params())).rejects.toThrow('timeout');

				expect(deleteUnbroadcastActiveUserTransaction).toHaveBeenCalledExactlyOnceWith({
					identity: mockIdentity,
					id: rowId()
				});
			});

			it('deletes its row and stops when the order has seen a deposit since', async () => {
				recheck({ status: 'funded' });

				await expectRefused({ reason: 'orderInFlight' });

				expect(deleteUnbroadcastActiveUserTransaction).toHaveBeenCalledExactlyOnceWith({
					identity: mockIdentity,
					id: rowId()
				});
			});

			it('deletes its row and stops when the order passed its deadline since it was checked', async () => {
				recheck({ deposit_deadline: new Date(Date.now() - 1).toISOString() });

				await expectRefused({ reason: 'quoteExpired' });

				expect(deleteUnbroadcastActiveUserTransaction).toHaveBeenCalledExactlyOnceWith({
					identity: mockIdentity,
					id: rowId()
				});
			});

			it('deletes its row and stops when the order cannot be read again', async () => {
				vi.mocked(getRiftOrder).mockRejectedValue(new RiftApiError({ status: 503, message: 'no' }));

				await expectRefused({ reason: 'orderRefused' });

				expect(deleteUnbroadcastActiveUserTransaction).toHaveBeenCalledOnce();
			});
		});

		describe('when the send fails', () => {
			// What `btc_caller_send`'s errors map to: its payment, and its build, signing or the Bitcoin
			// canister's refusal. It answers with one only before the transaction was taken.
			it.each([
				{
					label: 'payment error',
					err: new SignerCanisterPaymentError({ UnsupportedPaymentType: null })
				},
				{ label: 'internal error', err: new CanisterInternalError('Error sending transaction') }
			])("deletes the row after the signer's $label, which sent nothing", async ({ err }) => {
				send({ outcome: err });

				await expect(fetchRiftBtcSwap(params())).rejects.toBe(err);

				expect(deleteUnbroadcastActiveUserTransaction).toHaveBeenCalledExactlyOnceWith({
					identity: mockIdentity,
					id: rowId()
				});
				expect(enableSwapDestinationToken).not.toHaveBeenCalled();
			});

			// A lost answer: the wizard must read it as an unclear broadcast, warn and close.
			it('keeps the row, enables the destination and fails as unconfirmed when the deposit may have gone out', async () => {
				const err = new Error('timeout');

				send({ outcome: err });

				const failure = await fetchRiftBtcSwap(params()).catch((e: unknown) => e);

				expect(failure).toBeInstanceOf(BtcBroadcastUnconfirmedError);
				expect((failure as BtcBroadcastUnconfirmedError).cause).toBe(err);
				expect(deleteUnbroadcastActiveUserTransaction).not.toHaveBeenCalled();
				expect(enableSwapDestinationToken).toHaveBeenCalledExactlyOnceWith({
					destinationToken: USDC_ETHEREUM,
					identity: mockIdentity
				});
			});

			it('keeps an unconfirmed broadcast as it is', async () => {
				const err = new BtcBroadcastUnconfirmedError({ cause: new Error('timeout') });

				send({ outcome: err });

				await expect(fetchRiftBtcSwap(params())).rejects.toBe(err);

				expect(deleteUnbroadcastActiveUserTransaction).not.toHaveBeenCalled();
			});

			// A canister error there is no refusal: the deposit is out.
			it('completes the swap when only the bookkeeping after the broadcast fails', async () => {
				vi.spyOn(console, 'error').mockImplementation(() => {});
				send({ afterBroadcast: new CanisterInternalError('add pending failed') });

				const progress = vi.fn();

				await expect(fetchRiftBtcSwap(params({ progress }))).resolves.toBeUndefined();

				expect(deleteUnbroadcastActiveUserTransaction).not.toHaveBeenCalled();
				expect(progress.mock.calls.map(([step]) => step)).toEqual([
					ProgressStepsSwap.SIGN_TRANSFER,
					ProgressStepsSwap.SWAP,
					ProgressStepsSwap.UPDATE_UI
				]);
			});

			it('completes the swap when the txid cannot be added to its row', async () => {
				vi.spyOn(console, 'error').mockImplementation(() => {});
				vi.mocked(updateActiveUserTransaction).mockRejectedValue(new Error('timeout'));

				await expect(fetchRiftBtcSwap(params())).resolves.toBeUndefined();

				expect(deleteUnbroadcastActiveUserTransaction).not.toHaveBeenCalled();
			});
		});

		describe('the reviewed quote', () => {
			const quoteParams: BtcQuoteParams = {
				sourceToken: BTC_MAINNET_TOKEN,
				destinationToken: USDC_ETHEREUM,
				amount: 200_000n,
				userBtcAddress: mockBtcAddress,
				recipientAddress: mockEthAddress,
				slippage: 0.5
			};

			beforeEach(() => {
				vi.mocked(postRiftQuote).mockResolvedValue(mockRiftQuote);
			});

			// A retry then orders a fresh quote rather than the same order again.
			it('is dropped after a failure', async () => {
				await fetchRiftBtcSwapQuote(quoteParams);

				recheck({ status: 'funded' });

				await expect(fetchRiftBtcSwap(params())).rejects.toThrow();

				await fetchRiftBtcSwapQuote(quoteParams);

				expect(postRiftQuote).toHaveBeenCalledTimes(2);
			});

			// Ordered again, it would return the same order, which the next swap could not pay.
			it('is dropped after a deposit, so a swap with the same inputs gets a fresh one', async () => {
				await fetchRiftBtcSwapQuote(quoteParams);

				await fetchRiftBtcSwap(params());

				await fetchRiftBtcSwapQuote(quoteParams);

				expect(postRiftQuote).toHaveBeenCalledTimes(2);
			});
		});
	});
});
