import { USDC_TOKEN } from '$env/tokens/tokens-spl/tokens.usdc.env';
import { SOLANA_TOKEN } from '$env/tokens/tokens.sol.env';
import { ZERO } from '$lib/constants/app.constants';
import * as solanaApi from '$sol/api/solana.api';
import {
	SOLANA_MAX_MULTIPLE_ACCOUNTS,
	SPL_SCALED_UI_AMOUNT_MAX_AGE_MILLIS,
	TOKEN_2022_PROGRAM_ADDRESS
} from '$sol/constants/sol.constants';
import {
	isSplScaledUiAmountToken,
	loadSplScaledUiAmounts,
	toSplRawAmount,
	toSplScaledAmount,
	toStoredSplScaledAmount
} from '$sol/services/spl-scaled-ui-amount.services';
import { splScaledUiAmountStore } from '$sol/stores/spl-scaled-ui-amount.store';
import type { SolAddress } from '$sol/types/address';
import { SolanaNetworks } from '$sol/types/network';
import type { SolanaParsedAccountInfo } from '$sol/types/sol-rpc';
import type { SplToken } from '$sol/types/spl';
import { mockBase64Account, mockParsedMintAccount } from '$tests/mocks/sol-rpc.mock';
import { assertNonNullish } from '@dfinity/utils';
import { getAddressDecoder } from '@solana/kit';
import { get } from 'svelte/store';
import type { MockInstance } from 'vitest';

describe('spl-scaled-ui-amount.services', () => {
	const network = SolanaNetworks.mainnet;

	// The store keeps what it read for the session, so every test reads mints of its own.
	let mints = 0;

	const newMint = (): SolAddress => {
		mints++;

		const bytes = new Uint8Array(32).fill(7);
		bytes[0] = mints % 256;
		bytes[1] = Math.floor(mints / 256);

		return getAddressDecoder().decode(bytes);
	};

	const mintAccount = (scaledUiAmountConfig?: Record<string, unknown>) =>
		mockParsedMintAccount({ scaledUiAmountConfig });

	const tenfold = { multiplier: '1', newMultiplier: '10', newMultiplierEffectiveTimestamp: 0 };

	const token2022 = (address: SolAddress): SplToken => ({
		...USDC_TOKEN,
		address,
		owner: TOKEN_2022_PROGRAM_ADDRESS
	});

	let accounts: Map<SolAddress, SolanaParsedAccountInfo>;
	let spyGetMultipleAccountsInfoWithContext: MockInstance<
		typeof solanaApi.getMultipleAccountsInfoWithContext
	>;

	// Each read a slot later than the one before, as the chain moves on.
	let slot = ZERO;

	beforeEach(() => {
		vi.clearAllMocks();

		accounts = new Map();

		spyGetMultipleAccountsInfoWithContext = vi
			.spyOn(solanaApi, 'getMultipleAccountsInfoWithContext')
			.mockImplementation(({ addresses }) => {
				slot++;

				return Promise.resolve({
					slot,
					value: addresses.map((address) => accounts.get(address) ?? null)
				});
			});
	});

	describe('loadSplScaledUiAmounts', () => {
		it('should keep the scaled UI amount of each mint, and null for a mint without one', async () => {
			const scaled = newMint();
			const plain = newMint();

			accounts.set(scaled, mintAccount(tenfold));
			accounts.set(plain, mintAccount());

			await loadSplScaledUiAmounts({ tokenAddresses: [scaled, plain], network });

			expect(get(splScaledUiAmountStore)[network]?.[scaled]).toStrictEqual({
				multiplier: 1,
				newMultiplier: 10,
				newMultiplierEffectiveTimestamp: 0,
				decimals: 6
			});
			expect(get(splScaledUiAmountStore)[network]?.[plain]).toBeNull();
		});

		it('should read only the mints it does not hold yet', async () => {
			const known = newMint();
			const unknown = newMint();

			accounts.set(known, mintAccount());
			accounts.set(unknown, mintAccount());

			await loadSplScaledUiAmounts({ tokenAddresses: [known], network });
			await loadSplScaledUiAmounts({ tokenAddresses: [known, unknown, unknown], network });

			expect(spyGetMultipleAccountsInfoWithContext).toHaveBeenCalledTimes(2);
			expect(spyGetMultipleAccountsInfoWithContext).toHaveBeenLastCalledWith({
				addresses: [unknown],
				network
			});
		});

		it('should reject for a mint the network does not return, keeping the mints it returned', async () => {
			const missing = newMint();
			const returned = newMint();

			accounts.set(returned, mintAccount());

			await expect(
				loadSplScaledUiAmounts({ tokenAddresses: [missing, returned], network })
			).rejects.toThrow(`The scaled UI amount of ${missing} could not be read.`);

			expect(get(splScaledUiAmountStore)[network]).not.toHaveProperty(missing);
			expect(get(splScaledUiAmountStore)[network]?.[returned]).toBeNull();
		});

		it('should reject for a mint the RPC did not parse, keeping no entry for it and the mints that parse', async () => {
			const unparsed = newMint();
			const parsed = newMint();

			accounts.set(unparsed, mockBase64Account);
			accounts.set(parsed, mintAccount(tenfold));

			await expect(
				loadSplScaledUiAmounts({ tokenAddresses: [unparsed, parsed], network })
			).rejects.toThrow(`The scaled UI amount of ${unparsed} could not be read.`);

			expect(get(splScaledUiAmountStore)[network]?.[unparsed]).toBeUndefined();
			expect(get(splScaledUiAmountStore)[network]?.[parsed]).toStrictEqual({
				multiplier: 1,
				newMultiplier: 10,
				newMultiplierEffectiveTimestamp: 0,
				decimals: 6
			});
		});

		it('should read more than 100 mints in chunks', async () => {
			const mints = Array.from({ length: SOLANA_MAX_MULTIPLE_ACCOUNTS + 1 }, newMint);

			mints.forEach((mint) => accounts.set(mint, mintAccount()));

			await loadSplScaledUiAmounts({ tokenAddresses: mints, network });

			expect(spyGetMultipleAccountsInfoWithContext).toHaveBeenCalledTimes(2);

			mints.forEach((mint) => expect(get(splScaledUiAmountStore)[network]?.[mint]).toBeNull());
		});

		it('should reject when the read fails', async () => {
			const mint = newMint();

			spyGetMultipleAccountsInfoWithContext.mockRejectedValueOnce(new Error('RPC unavailable'));

			await expect(loadSplScaledUiAmounts({ tokenAddresses: [mint], network })).rejects.toThrow(
				`The scaled UI amount of ${mint} could not be read.`
			);
		});

		it('should keep the mints of a request that answered when another one fails', async () => {
			const mints = Array.from({ length: SOLANA_MAX_MULTIPLE_ACCOUNTS + 1 }, newMint);

			mints.forEach((mint) => accounts.set(mint, mintAccount()));

			spyGetMultipleAccountsInfoWithContext.mockRejectedValueOnce(new Error('RPC unavailable'));

			await expect(loadSplScaledUiAmounts({ tokenAddresses: mints, network })).rejects.toThrow(
				'could not be read'
			);

			const [answered] = mints.slice(SOLANA_MAX_MULTIPLE_ACCOUNTS);

			assertNonNullish(answered);

			expect(get(splScaledUiAmountStore)[network]?.[answered]).toBeNull();

			mints
				.slice(0, SOLANA_MAX_MULTIPLE_ACCOUNTS)
				.forEach((mint) => expect(get(splScaledUiAmountStore)[network]).not.toHaveProperty(mint));
		});

		describe('as time passes', () => {
			beforeEach(() => {
				vi.useFakeTimers();
			});

			afterEach(() => {
				vi.useRealTimers();
			});

			it('should read a multiplier again once it is older than the max age', async () => {
				const scaled = newMint();

				accounts.set(scaled, mintAccount(tenfold));

				await loadSplScaledUiAmounts({ tokenAddresses: [scaled], network });

				vi.advanceTimersByTime(SPL_SCALED_UI_AMOUNT_MAX_AGE_MILLIS);

				accounts.set(
					scaled,
					mintAccount({ multiplier: '5', newMultiplier: '5', newMultiplierEffectiveTimestamp: 0 })
				);

				await loadSplScaledUiAmounts({ tokenAddresses: [scaled], network });

				expect(spyGetMultipleAccountsInfoWithContext).toHaveBeenCalledTimes(2);
				expect(get(splScaledUiAmountStore)[network]?.[scaled]).toStrictEqual({
					multiplier: 5,
					newMultiplier: 5,
					newMultiplierEffectiveTimestamp: 0,
					decimals: 6
				});
			});

			it('should read a multiplier again at once for a caller that allows it no age', async () => {
				const scaled = newMint();

				accounts.set(scaled, mintAccount(tenfold));

				await loadSplScaledUiAmounts({ tokenAddresses: [scaled], network });
				await loadSplScaledUiAmounts({ tokenAddresses: [scaled], network, maxAgeMillis: 0 });

				expect(spyGetMultipleAccountsInfoWithContext).toHaveBeenCalledTimes(2);
			});

			it('should keep a multiplier within the max age', async () => {
				const scaled = newMint();

				accounts.set(scaled, mintAccount(tenfold));

				await loadSplScaledUiAmounts({ tokenAddresses: [scaled], network });

				vi.advanceTimersByTime(SPL_SCALED_UI_AMOUNT_MAX_AGE_MILLIS - 1);

				await loadSplScaledUiAmounts({ tokenAddresses: [scaled], network });

				expect(spyGetMultipleAccountsInfoWithContext).toHaveBeenCalledOnce();
			});

			it('should read a mint without one again once it is older than the max age', async () => {
				const plain = newMint();

				accounts.set(plain, mintAccount());

				await loadSplScaledUiAmounts({ tokenAddresses: [plain], network });

				vi.advanceTimersByTime(SPL_SCALED_UI_AMOUNT_MAX_AGE_MILLIS);

				await loadSplScaledUiAmounts({ tokenAddresses: [plain], network });

				expect(spyGetMultipleAccountsInfoWithContext).toHaveBeenCalledTimes(2);
			});

			// Token-2022 lets a mint be removed at zero supply, and a new mint at its address can scale.
			it('should scale a mint created again with a multiplier on a read that allows no age', async () => {
				const recreated = newMint();

				accounts.set(recreated, mintAccount());

				await loadSplScaledUiAmounts({ tokenAddresses: [recreated], network });

				accounts.set(recreated, mintAccount(tenfold));

				await loadSplScaledUiAmounts({ tokenAddresses: [recreated], network, maxAgeMillis: 0 });

				expect(get(splScaledUiAmountStore)[network]?.[recreated]).toStrictEqual({
					multiplier: 1,
					newMultiplier: 10,
					newMultiplierEffectiveTimestamp: 0,
					decimals: 6
				});
			});

			it('should keep the read of the later slot when an older read is answered after it', async () => {
				const scaled = newMint();

				const fold = (multiplier: string) =>
					mintAccount({
						multiplier,
						newMultiplier: multiplier,
						newMultiplierEffectiveTimestamp: 0
					});

				let answerOlder: (() => void) | undefined;

				spyGetMultipleAccountsInfoWithContext
					.mockImplementationOnce(
						() =>
							new Promise((resolve) => {
								answerOlder = () => resolve({ slot: 100n, value: [fold('10')] });
							})
					)
					.mockResolvedValueOnce({ slot: 200n, value: [fold('20')] });

				// A read a quote abandoned at its deadline, and one sent after it that is answered first.
				const older = loadSplScaledUiAmounts({
					tokenAddresses: [scaled],
					network,
					maxAgeMillis: 0
				});

				await loadSplScaledUiAmounts({ tokenAddresses: [scaled], network, maxAgeMillis: 0 });

				const receivedAt = splScaledUiAmountStore.receivedAt({ network, address: scaled });

				vi.advanceTimersByTime(30_000);

				answerOlder?.();

				await older;

				expect(get(splScaledUiAmountStore)[network]?.[scaled]?.multiplier).toBe(20);
				expect(splScaledUiAmountStore.receivedAt({ network, address: scaled })).toBe(receivedAt);

				// Within the max age, a quote converts with what the store holds, without a read.
				await expect(
					toSplRawAmount({ token: token2022(scaled), amount: 20_000_000n })
				).resolves.toBe(1_000_000n);

				expect(spyGetMultipleAccountsInfoWithContext).toHaveBeenCalledTimes(2);
			});
		});
	});

	describe('toSplRawAmount', () => {
		it('should convert an amount of a token with a scaled UI amount', async () => {
			const mint = newMint();

			accounts.set(mint, mintAccount(tenfold));

			await expect(toSplRawAmount({ token: token2022(mint), amount: 1_000_000n })).resolves.toBe(
				100_000n
			);
		});

		it('should keep an amount of a Token-2022 mint without one', async () => {
			const mint = newMint();

			accounts.set(mint, mintAccount());

			await expect(toSplRawAmount({ token: token2022(mint), amount: 1_000_000n })).resolves.toBe(
				1_000_000n
			);
		});

		it('should keep an amount of any other token without reading anything', async () => {
			await expect(toSplRawAmount({ token: USDC_TOKEN, amount: 7n })).resolves.toBe(7n);
			await expect(toSplRawAmount({ token: SOLANA_TOKEN, amount: 7n })).resolves.toBe(7n);

			expect(spyGetMultipleAccountsInfoWithContext).not.toHaveBeenCalled();
		});

		it('should reject when the mint cannot be read', async () => {
			await expect(toSplRawAmount({ token: token2022(newMint()), amount: 7n })).rejects.toThrow();
		});

		it('should use the scaled UI amount the balances brought, without reading it again', async () => {
			const mint = newMint();

			splScaledUiAmountStore.set({
				network,
				reads: {
					[mint]: {
						config: {
							multiplier: 4,
							newMultiplier: 4,
							newMultiplierEffectiveTimestamp: 0,
							decimals: 6
						},
						slot: 1n
					}
				}
			});

			await expect(toSplRawAmount({ token: token2022(mint), amount: 400n })).resolves.toBe(100n);

			expect(spyGetMultipleAccountsInfoWithContext).not.toHaveBeenCalled();
		});
	});

	describe('toSplScaledAmount', () => {
		it('should state a raw amount of a token with a scaled UI amount in its scaled terms', async () => {
			const mint = newMint();

			accounts.set(mint, mintAccount(tenfold));

			await expect(toSplScaledAmount({ token: token2022(mint), amount: 100_000n })).resolves.toBe(
				1_000_000n
			);
		});

		it('should keep an amount of any other token', async () => {
			await expect(toSplScaledAmount({ token: USDC_TOKEN, amount: 7n })).resolves.toBe(7n);
		});
	});

	describe('toStoredSplScaledAmount', () => {
		it('should state an amount with the multiplier the store holds, without reading the mint', () => {
			const mint = newMint();

			splScaledUiAmountStore.set({
				network,
				reads: {
					[mint]: {
						config: {
							multiplier: 10,
							newMultiplier: 10,
							newMultiplierEffectiveTimestamp: 0,
							decimals: 6
						},
						slot: 1n
					}
				}
			});

			expect(toStoredSplScaledAmount({ token: token2022(mint), amount: 7n })).toBe(70n);

			expect(spyGetMultipleAccountsInfoWithContext).not.toHaveBeenCalled();
		});

		it('should keep an amount of a mint read without a scaled UI amount', () => {
			const mint = newMint();

			splScaledUiAmountStore.set({ network, reads: { [mint]: { config: null, slot: 1n } } });

			expect(toStoredSplScaledAmount({ token: token2022(mint), amount: 7n })).toBe(7n);
		});

		it('should give nothing for a Token-2022 mint the store does not hold', () => {
			expect(toStoredSplScaledAmount({ token: token2022(newMint()), amount: 7n })).toBeUndefined();

			expect(spyGetMultipleAccountsInfoWithContext).not.toHaveBeenCalled();
		});

		it('should keep an amount of any other token', () => {
			expect(toStoredSplScaledAmount({ token: USDC_TOKEN, amount: 7n })).toBe(7n);
		});
	});

	describe('isSplScaledUiAmountToken', () => {
		it('should tell a token with a scaled UI amount', async () => {
			const scaled = newMint();
			const plain = newMint();

			accounts.set(scaled, mintAccount(tenfold));
			accounts.set(plain, mintAccount());

			await expect(isSplScaledUiAmountToken(token2022(scaled))).resolves.toBeTruthy();
			await expect(isSplScaledUiAmountToken(token2022(plain))).resolves.toBeFalsy();
			await expect(isSplScaledUiAmountToken(USDC_TOKEN)).resolves.toBeFalsy();
		});
	});
});
