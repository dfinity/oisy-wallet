import { sendBtc } from '$btc/services/btc-send.services';
import { BtcBroadcastUnconfirmedError } from '$btc/types/btc-send';
import { ETHEREUM_NETWORK } from '$env/networks/networks.eth.env';
import { BASE_ETH_TOKEN } from '$env/tokens/tokens-evm/tokens-base/tokens.eth.env';
import { BNB_MAINNET_TOKEN } from '$env/tokens/tokens-evm/tokens-bsc/tokens.bnb.env';
import { BTC_MAINNET_TOKEN, BTC_TESTNET_TOKEN } from '$env/tokens/tokens.btc.env';
import { ETHEREUM_TOKEN } from '$env/tokens/tokens.eth.env';
import { SOLANA_TOKEN } from '$env/tokens/tokens.sol.env';
import { send as sendEvm } from '$eth/services/send.services';
import type { Erc20Token } from '$eth/types/erc20';
import type * as ethErrorUtils from '$eth/utils/eth-error.utils';
import { isDefinitiveTransactionRefusal } from '$eth/utils/eth-error.utils';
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
	fetchRiftEvmSwap,
	fetchRiftEvmSwapQuote,
	resetRiftQuoteCache,
	riftBtcSupportedDestinations,
	riftBtcSupportedTokens,
	riftEvmSupportedDestinations
} from '$lib/services/rift-swap.services';
import { isScaledUiAmountToken } from '$lib/services/scaled-ui-amount.services';
import { enableSwapDestinationToken } from '$lib/services/swap.services';
import { RiftApiError, RiftSwapRefusedError, type RiftSwapRefusal } from '$lib/types/errors';
import type { RiftOrder, RiftQuote } from '$lib/types/rift';
import {
	SwapProvider,
	type BtcQuoteParams,
	type EvmQuoteParams,
	type SwapRiftBtcParams,
	type SwapRiftEvmParams
} from '$lib/types/swap';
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

vi.mock('$eth/services/send.services', () => ({
	send: vi.fn()
}));

vi.mock('$eth/utils/eth-error.utils', async (importOriginal) => ({
	...(await importOriginal<typeof ethErrorUtils>()),
	isDefinitiveTransactionRefusal: vi.fn()
}));

// Every token reads as one without a scaled UI amount, unless a case says otherwise.
vi.mock('$lib/services/scaled-ui-amount.services', async (importOriginal) => {
	const actual = await importOriginal();
	return {
		...(actual as Record<string, unknown>),
		isScaledUiAmountToken: vi.fn()
	};
});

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

		it('gives no offer, and asks Rift nothing, for a destination with a scaled UI amount', async () => {
			answer();

			vi.mocked(isScaledUiAmountToken).mockResolvedValueOnce(false).mockResolvedValueOnce(true);

			await expect(fetchRiftBtcSwapQuote(params())).resolves.toBeUndefined();

			expect(isScaledUiAmountToken).toHaveBeenNthCalledWith(2, USDC_ETHEREUM);
			expect(postRiftQuote).not.toHaveBeenCalled();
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

	describe('from an EVM network', () => {
		const usdc: Erc20Token = { ...USDC_ETHEREUM, decimals: 6 };

		// 100 USDC on Ethereum → BTC, paid out to the user's BTC address and refunded to their EVM one.
		const userEvmAddress = mockRiftOrderToAddress;
		const userBtcAddress = mockRiftOrderRefundAddress;
		const depositAddress = '0x2222222222222222222222222222222222222222';

		const evmQuote: RiftQuote = {
			...mockRiftQuote,
			from: 'evm:1.0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48',
			to: 'bitcoin.btc',
			amount_in: '100000000',
			estimated_amount_out: '150000'
		};

		const evmOrder: RiftOrder = {
			...mockRiftOrder,
			from: evmQuote.from,
			to: evmQuote.to,
			amount_in: evmQuote.amount_in,
			deposit_address: depositAddress,
			to_address: userBtcAddress,
			refund_address: userEvmAddress
		};

		describe('riftEvmSupportedDestinations', () => {
			const destinations = (sourceToken: Token) =>
				riftEvmSupportedDestinations({
					sourceToken,
					supportedSourceTokens: undefined,
					findProviderSourceTokens: () => undefined
				});

			it('reaches native BTC and every EVM token from a token Rift is asked about', () => {
				expect(destinations(usdc)).toEqual({
					btc: new Set([resolveSwapTokenLookup({ token: BTC_MAINNET_TOKEN })?.identifier]),
					evm: 'any'
				});
			});

			it.each([
				{ label: 'a token on BSC', token: BNB_MAINNET_TOKEN },
				{ label: 'BTC itself', token: BTC_MAINNET_TOKEN },
				{ label: 'SOL', token: SOLANA_TOKEN }
			])('reaches nothing from $label', ({ token }) => {
				expect(destinations(token)).toBeUndefined();
			});
		});

		describe('fetchRiftEvmSwapQuote', () => {
			const quoteParams = (overrides: Partial<EvmQuoteParams> = {}): EvmQuoteParams => ({
				sourceToken: usdc,
				destinationToken: BTC_MAINNET_TOKEN as Erc20Token,
				amount: 100_000_000n,
				userAddress: userEvmAddress,
				recipientAddress: userBtcAddress,
				slippage: 0.5,
				...overrides
			});

			beforeEach(() => {
				vi.clearAllMocks();
				resetRiftQuoteCache();
				vi.useFakeTimers();
				vi.setSystemTime(Date.parse(evmQuote.expires_at) - 5 * 60_000);
				vi.mocked(postRiftQuote).mockResolvedValue(evmQuote);
			});

			afterEach(() => {
				vi.useRealTimers();
			});

			it('asks for the token to native BTC and offers its estimate', async () => {
				await expect(fetchRiftEvmSwapQuote(quoteParams())).resolves.toStrictEqual({
					provider: SwapProvider.RIFT,
					receiveAmount: 150_000n,
					swapDetails: evmQuote
				});

				expect(postRiftQuote).toHaveBeenCalledExactlyOnceWith({
					...mockRiftQuoteRequest,
					from: evmQuote.from,
					to: 'bitcoin.btc',
					amount_in: '100000000'
				});
			});

			it('gives no offer, and asks Rift nothing, for a source with a scaled UI amount', async () => {
				vi.mocked(isScaledUiAmountToken).mockResolvedValueOnce(true);

				await expect(fetchRiftEvmSwapQuote(quoteParams())).resolves.toBeUndefined();

				expect(isScaledUiAmountToken).toHaveBeenCalledExactlyOnceWith(usdc);
				expect(postRiftQuote).not.toHaveBeenCalled();
			});

			it.each([
				{
					label: 'on the same network',
					destinationToken: ETHEREUM_TOKEN,
					to: 'evm:1.eth'
				},
				{
					label: 'on another network',
					destinationToken: BASE_ETH_TOKEN,
					to: 'evm:8453.eth'
				}
			])(
				'asks for the token to an EVM token $label and offers its estimate',
				async ({ destinationToken, to }) => {
					const quote: RiftQuote = { ...evmQuote, to, estimated_amount_out: '40000000000000000' };
					vi.mocked(postRiftQuote).mockResolvedValue(quote);

					await expect(
						fetchRiftEvmSwapQuote(
							quoteParams({
								destinationToken: destinationToken as Erc20Token,
								recipientAddress: userEvmAddress
							})
						)
					).resolves.toStrictEqual({
						provider: SwapProvider.RIFT,
						receiveAmount: 40_000_000_000_000_000n,
						swapDetails: quote
					});

					expect(postRiftQuote).toHaveBeenCalledExactlyOnceWith({
						...mockRiftQuoteRequest,
						from: evmQuote.from,
						to,
						amount_in: '100000000'
					});
				}
			);

			it.each([
				{ label: 'to the token itself', overrides: { destinationToken: usdc } },
				{
					label: 'to a token on BSC',
					overrides: { destinationToken: BNB_MAINNET_TOKEN as Erc20Token }
				},
				{
					label: 'from a token on BSC',
					overrides: { sourceToken: BNB_MAINNET_TOKEN as Erc20Token }
				},
				{
					label: 'from BTC',
					overrides: { sourceToken: BTC_MAINNET_TOKEN as Erc20Token }
				}
			])('does not ask Rift $label', async ({ overrides }) => {
				await expect(fetchRiftEvmSwapQuote(quoteParams(overrides))).resolves.toBeUndefined();

				expect(postRiftQuote).not.toHaveBeenCalled();
			});
		});

		describe('fetchRiftEvmSwap', () => {
			const HASH = `0x${'ef'.repeat(32)}`;

			const params = (overrides: Partial<SwapRiftEvmParams> = {}): SwapRiftEvmParams => ({
				identity: mockIdentity,
				progress: vi.fn(),
				sourceToken: usdc,
				destinationToken: BTC_MAINNET_TOKEN,
				swapAmount: 100,
				sourceNetwork: ETHEREUM_NETWORK,
				userAddress: userEvmAddress,
				recipientAddress: userBtcAddress,
				offer: { provider: SwapProvider.RIFT, receiveAmount: 150_000n, swapDetails: evmQuote },
				gas: 65_000n,
				maxFeePerGas: 20n,
				maxPriorityFeePerGas: 1n,
				...overrides
			});

			// Signs, runs the hook, then broadcasts: refused by `outcome` when given.
			const broadcast = ({ outcome }: { outcome?: unknown } = {}) =>
				vi.mocked(sendEvm).mockImplementation(async ({ beforeBroadcast }) => {
					await beforeBroadcast?.({ hash: HASH, nonce: 7 });

					if (outcome !== undefined) {
						throw outcome;
					}

					return { hash: HASH, nonce: 7 };
				});

			const rowId = () => vi.mocked(createActiveUserTransaction).mock.lastCall?.[0].id;

			beforeEach(() => {
				vi.clearAllMocks();
				resetRiftQuoteCache();
				vi.useFakeTimers();
				vi.setSystemTime(Date.parse(evmQuote.expires_at) - 5 * 60_000);

				vi.mocked(postRiftOrder).mockResolvedValue(evmOrder);
				vi.mocked(getRiftOrder).mockResolvedValue(evmOrder);
				vi.mocked(createActiveUserTransaction).mockResolvedValue(mockRiftActiveUserTransaction);
				vi.mocked(isDefinitiveTransactionRefusal).mockReturnValue(false);
				broadcast();
			});

			afterEach(() => {
				vi.useRealTimers();
			});

			it("orders the quote with the user's BTC payout and EVM refund, and pays exactly the quoted amount", async () => {
				await fetchRiftEvmSwap(params());

				expect(postRiftOrder).toHaveBeenCalledExactlyOnceWith({
					quote_id: evmQuote.id,
					to_address: userBtcAddress,
					refund_address: userEvmAddress
				});
				expect(sendEvm).toHaveBeenCalledExactlyOnceWith(
					expect.objectContaining({
						from: userEvmAddress,
						to: depositAddress,
						amount: 100_000_000n,
						token: usdc,
						sourceNetwork: ETHEREUM_NETWORK,
						gas: 65_000n,
						maxFeePerGas: 20n,
						maxPriorityFeePerGas: 1n
					})
				);
			});

			it("creates the row with the deposit's hash, nonce and chain, then reads the order once more", async () => {
				await fetchRiftEvmSwap(params());

				const [[{ externalRefs }]] = vi.mocked(createActiveUserTransaction).mock.calls;

				expect(toRiftExternalRefsMap(externalRefs)).toMatchObject({
					rift_order_id: evmOrder.id,
					rift_deposit_address: depositAddress,
					rift_deposit_tx: HASH,
					rift_deposit_nonce: '7',
					rift_deposit_chain_id: '1'
				});
				expect(getRiftOrder).toHaveBeenCalledExactlyOnceWith({
					orderId: evmOrder.id,
					urgent: true
				});
			});

			// Native BTC is always enabled, so for it the call changes nothing.
			it('enables the destination token once the deposit is out', async () => {
				await fetchRiftEvmSwap(params());

				expect(enableSwapDestinationToken).toHaveBeenCalledExactlyOnceWith({
					destinationToken: BTC_MAINNET_TOKEN,
					identity: mockIdentity
				});
				expect(vi.mocked(sendEvm).mock.invocationCallOrder[0]).toBeLessThan(
					vi.mocked(enableSwapDestinationToken).mock.invocationCallOrder[0]
				);
			});

			it("pays out an EVM token to the user's EVM address, refunds to it too, and enables the token", async () => {
				const evmToEvmQuote: RiftQuote = {
					...evmQuote,
					to: 'evm:8453.eth',
					estimated_amount_out: '40000000000000000'
				};
				const evmToEvmOrder: RiftOrder = {
					...evmOrder,
					to: evmToEvmQuote.to,
					to_address: userEvmAddress
				};
				vi.mocked(postRiftOrder).mockResolvedValue(evmToEvmOrder);
				vi.mocked(getRiftOrder).mockResolvedValue(evmToEvmOrder);

				await fetchRiftEvmSwap(
					params({
						destinationToken: BASE_ETH_TOKEN,
						recipientAddress: userEvmAddress,
						offer: {
							provider: SwapProvider.RIFT,
							receiveAmount: 40_000_000_000_000_000n,
							swapDetails: evmToEvmQuote
						}
					})
				);

				expect(postRiftOrder).toHaveBeenCalledExactlyOnceWith({
					quote_id: evmToEvmQuote.id,
					to_address: userEvmAddress,
					refund_address: userEvmAddress
				});
				expect(sendEvm).toHaveBeenCalledExactlyOnceWith(
					expect.objectContaining({
						from: userEvmAddress,
						to: depositAddress,
						amount: 100_000_000n
					})
				);
				expect(enableSwapDestinationToken).toHaveBeenCalledExactlyOnceWith({
					destinationToken: BASE_ETH_TOKEN,
					identity: mockIdentity
				});
			});

			it('stops on an order that refunds elsewhere, before anything is signed', async () => {
				vi.mocked(postRiftOrder).mockResolvedValue({
					...evmOrder,
					refund_address: '0x0000000000000000000000000000000000000001'
				});

				await expect(fetchRiftEvmSwap(params())).rejects.toMatchObject({
					reason: 'orderUnverified'
				});

				expect(sendEvm).not.toHaveBeenCalled();
				expect(enableSwapDestinationToken).not.toHaveBeenCalled();
			});

			it('deletes the row when the node refused the deposit outright', async () => {
				const err = new Error('insufficient funds');
				broadcast({ outcome: err });
				vi.mocked(isDefinitiveTransactionRefusal).mockReturnValue(true);

				await expect(fetchRiftEvmSwap(params())).rejects.toThrow(err);

				expect(deleteUnbroadcastActiveUserTransaction).toHaveBeenCalledExactlyOnceWith({
					identity: mockIdentity,
					id: rowId()
				});
				expect(enableSwapDestinationToken).not.toHaveBeenCalled();
			});

			// Signing again would read the next nonce and could pay twice.
			it('goes on as sent, keeping the row, when the deposit may have been relayed', async () => {
				broadcast({ outcome: new Error('timeout') });

				await expect(fetchRiftEvmSwap(params())).resolves.toBeUndefined();

				expect(deleteUnbroadcastActiveUserTransaction).not.toHaveBeenCalled();
				expect(enableSwapDestinationToken).toHaveBeenCalledOnce();
			});

			// Refused in the hook, after the row was created: the row goes, the refusal propagates, and the
			// deposit is never treated as sent.
			describe('right before the broadcast', () => {
				const expectStoppedWithRowDeleted = async (reason: RiftSwapRefusal) => {
					const progress = vi.fn();

					await expect(fetchRiftEvmSwap(params({ progress }))).rejects.toMatchObject({ reason });

					expect(deleteUnbroadcastActiveUserTransaction).toHaveBeenCalledExactlyOnceWith({
						identity: mockIdentity,
						id: rowId()
					});
					expect(progress).not.toHaveBeenCalledWith(ProgressStepsSwap.SWAP);
				};

				it('stops when the order has seen a deposit since', async () => {
					vi.mocked(getRiftOrder).mockResolvedValue({ ...evmOrder, status: 'funded' });

					await expectStoppedWithRowDeleted('orderInFlight');
				});

				it('stops when the order cannot be read again', async () => {
					vi.mocked(getRiftOrder).mockRejectedValue(
						new RiftApiError({ status: 503, message: 'no' })
					);

					await expectStoppedWithRowDeleted('orderRefused');
				});

				it('stops when the order passed its deadline during signing', async () => {
					vi.mocked(getRiftOrder).mockResolvedValue({
						...evmOrder,
						deposit_deadline: new Date(Date.now() - 1).toISOString()
					});

					await expectStoppedWithRowDeleted('quoteExpired');
				});
			});

			it('stops with nothing to delete when the order already has a row', async () => {
				vi.mocked(createActiveUserTransaction).mockRejectedValue({ AlreadyInFlight: null });

				await expect(fetchRiftEvmSwap(params())).rejects.toMatchObject({
					reason: 'orderInFlight'
				});

				expect(deleteUnbroadcastActiveUserTransaction).not.toHaveBeenCalled();
			});

			it('refuses an amount other than the quoted one, without ordering, and drops the quote', async () => {
				vi.mocked(postRiftQuote).mockResolvedValue(evmQuote);
				const quoteParams: EvmQuoteParams = {
					sourceToken: usdc,
					destinationToken: BTC_MAINNET_TOKEN as Erc20Token,
					amount: 100_000_000n,
					userAddress: userEvmAddress,
					recipientAddress: userBtcAddress,
					slippage: 0.5
				};

				await fetchRiftEvmSwapQuote(quoteParams);

				await expect(fetchRiftEvmSwap(params({ swapAmount: 99 }))).rejects.toThrow();

				expect(postRiftOrder).not.toHaveBeenCalled();

				await fetchRiftEvmSwapQuote(quoteParams);

				expect(postRiftQuote).toHaveBeenCalledTimes(2);
			});
		});
	});
});
