import { NFLXX_DECIMALS, NFLXX_TOKEN } from '$env/tokens/tokens-spl/tokens.nflxx.env';
import { USDC_DECIMALS, USDC_TOKEN } from '$env/tokens/tokens-spl/tokens.usdc.env';
import { SOLANA_TOKEN } from '$env/tokens/tokens.sol.env';
import { ckSolDepositAddressesStore, ckSolMinterAddressStore } from '$icp/stores/cksol.store';
import { EIGHT_DECIMALS } from '$lib/constants/app.constants';
import { authStore } from '$lib/stores/auth.store';
import { modalStore } from '$lib/stores/modal.store';
import { formatToken, shortenWithMiddleEllipsis } from '$lib/utils/format.utils';
import { replacePlaceholders } from '$lib/utils/i18n.utils';
import { getTokenDisplaySymbol } from '$lib/utils/token.utils';
import * as solanaApi from '$sol/api/solana.api';
import SolTransaction from '$sol/components/transactions/SolTransaction.svelte';
import { fetchSolTransactionsForSignature } from '$sol/services/sol-transactions.services';
import * as splScaledUiAmountServices from '$sol/services/spl-scaled-ui-amount.services';
import * as splTokenMetadataServices from '$sol/services/spl-token-metadata.services';
import { splDefaultTokensStore } from '$sol/stores/spl-default-tokens.store';
import { splScaledUiAmountStore } from '$sol/stores/spl-scaled-ui-amount.store';
import { splTokenMetadataStore } from '$sol/stores/spl-token-metadata.store';
import { SolanaNetworks } from '$sol/types/network';
import type { SolInstructionSummary } from '$sol/types/sol-instruction-summary';
import type { SolTransactionUi } from '$sol/types/sol-transaction';
import type { SolNetBalanceChange } from '$sol/types/sol-transaction-summary';
import { deriveSolTransactionSummary } from '$sol/utils/sol-transaction-summary.utils';
import en from '$tests/mocks/i18n.mock';
import { mockIdentity } from '$tests/mocks/identity.mock';
import { mockSolSignatureResponse } from '$tests/mocks/sol-signatures.mock';
import {
	createMockSolTransactionsUi,
	createMockSolTransferToOwnAccountDetail,
	mockSolTransactionDetail
} from '$tests/mocks/sol-transactions.mock';
import {
	mockAtaAddress,
	mockSolAddress,
	mockSolAddress2,
	mockSolAddress3,
	mockSplAddress
} from '$tests/mocks/sol.mock';
import { assertNonNullish } from '@dfinity/utils';
import { fireEvent, render } from '@testing-library/svelte';
import { get } from 'svelte/store';

describe('SolTransaction', () => {
	const [mockTrx] = createMockSolTransactionsUi(1);

	it('should render correct amount for send transactions', () => {
		const { container } = render(SolTransaction, {
			props: {
				transaction: { ...mockTrx, value: 123450000000000n, type: 'send' },
				token: SOLANA_TOKEN
			}
		});

		const amountElement = container.querySelector('div.leading-5>span.justify-end');

		assertNonNullish(amountElement);

		expect(amountElement.textContent).toBe(
			`${formatToken({
				value: -123450000000000n,
				displayDecimals: EIGHT_DECIMALS,
				unitName: SOLANA_TOKEN.decimals,
				showPlusSign: false
			})} ${getTokenDisplaySymbol(SOLANA_TOKEN)}`
		);
	});

	// One transaction produces a row per token it moved, and it is stored as a send or a receive
	// of one of the two sides. Badged by that alone, one half of a swap points out and the other
	// points in, which reads as two unrelated transfers.
	it('should badge both sides of a swap the same way', () => {
		const swap = {
			...mockTrx,
			summary: {
				kind: 'swap' as const,
				spent: { delta: -100n, tokenAddress: 'USDC', decimals: 6 },
				received: { delta: 7n, tokenAddress: 'RAY', decimals: 6 }
			}
		};

		const badgeOf = (type: 'send' | 'receive'): string => {
			const { container } = render(SolTransaction, {
				props: { transaction: { ...swap, type }, token: SOLANA_TOKEN, iconType: 'token' }
			});

			const badge = container.querySelector('[data-tid="icon-badge"]');

			assertNonNullish(badge);

			return badge.innerHTML;
		};

		const sent = badgeOf('send');

		expect(sent).not.toBe('');
		expect(badgeOf('receive')).toBe(sent);
	});

	// The glyph no longer matches the stored type, so a screen reader announcing that type would
	// call one half of the swap a send and the other a receive.
	it('should announce both sides of a swap as a swap', () => {
		const swap = {
			...mockTrx,
			summary: {
				kind: 'swap' as const,
				spent: { delta: -100n, tokenAddress: 'USDC', decimals: 6 },
				received: { delta: 7n, tokenAddress: 'RAY', decimals: 6 }
			}
		};

		const labelOf = (type: 'send' | 'receive'): string | null => {
			const { container } = render(SolTransaction, {
				props: { transaction: { ...swap, type }, token: SOLANA_TOKEN, iconType: 'token' }
			});

			return (
				container
					.querySelector('[data-tid="icon-badge"]')
					?.closest('[aria-label]')
					?.getAttribute('aria-label') ?? null
			);
		};

		expect(labelOf('send')).toBe(en.swap.text.swap);
		expect(labelOf('receive')).toBe(en.swap.text.swap);
	});

	describe('a swap into a token the wallet does not list', () => {
		beforeEach(() => {
			splTokenMetadataStore.set({
				network: SolanaNetworks.mainnet,
				metadata: { 'unlisted-mint': { name: 'Ping', symbol: 'PING' } }
			});
		});

		afterEach(() => {
			splTokenMetadataStore.reset();
		});

		// The symbol a mint carries is its creator's choice, so the row keeps it inside the
		// placeholder, where it cannot read as a token the wallet lists.
		it('should name the mint by the placeholder carrying its own symbol', () => {
			const { getByText } = render(SolTransaction, {
				props: {
					transaction: {
						...mockTrx,
						summary: {
							kind: 'swap' as const,
							spent: { delta: -100n },
							received: { delta: 7n, tokenAddress: 'unlisted-mint', decimals: 6 }
						}
					},
					token: SOLANA_TOKEN
				}
			});

			expect(
				getByText(
					replacePlaceholders(en.transaction.text.summary_swap, {
						$spent_symbol: SOLANA_TOKEN.symbol,
						$received_symbol: replacePlaceholders(en.transaction.text.unknown_token_named, {
							$symbol: 'PING'
						})
					})
				)
			).toBeInTheDocument();
		});
	});

	// Stefan: an unreduced transaction should read like a swap does, with the programs it ran
	// through underneath, rather than a bare word.
	describe('a transaction OISY could not reduce', () => {
		const interaction = {
			...mockTrx,
			summary: { kind: 'other' as const },
			instructions: [
				{ kind: 'route' as const, program: 'whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc' },
				{ kind: 'route' as const, program: 'JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4' },
				{ kind: 'route' as const, program: 'whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc' }
			]
		};

		it('should list every program it ran through, each once', () => {
			const { getByText, getAllByText } = render(SolTransaction, {
				props: { transaction: interaction, token: SOLANA_TOKEN }
			});

			expect(getByText(en.transaction.text.swap_on)).toBeInTheDocument();
			expect(
				getAllByText(
					shortenWithMiddleEllipsis({ text: 'whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc' })
				)
			).toHaveLength(1);
			expect(
				getByText(
					shortenWithMiddleEllipsis({ text: 'JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4' })
				)
			).toBeInTheDocument();
		});

		// A transfer names the other side of it, which is the thing a user checks. A self-transfer
		// has one too, the user's own other account, so it is a transfer in this respect and not
		// an interaction.
		it.each(['send', 'receive', 'self'] as const)(
			'should still name the counterparty of a %s',
			(kind) => {
				const { queryByText } = render(SolTransaction, {
					props: {
						transaction: { ...interaction, summary: { kind } },
						token: SOLANA_TOKEN
					}
				});

				expect(queryByText(en.transaction.text.swap_on)).not.toBeInTheDocument();
			}
		);
	});

	describe('where the cost of a transaction shows', () => {
		const swapIntoSol = {
			...mockTrx,
			type: 'receive' as const,
			fee: 1_270_000n,
			summary: {
				kind: 'swap' as const,
				spent: { delta: -123_000n, tokenAddress: 'USDC', decimals: 6 },
				received: { delta: 622_070n }
			},
			netChanges: [{ delta: 622_070n }, { delta: -123_000n, tokenAddress: 'USDC', decimals: 6 }]
		};

		const amountOf = (singleToken: boolean): string => {
			const { container } = render(SolTransaction, {
				props: { transaction: swapIntoSol, token: SOLANA_TOKEN, singleToken }
			});

			const amount = container.querySelector('div.leading-5>span.justify-end');

			assertNonNullish(amount);

			return amount.textContent ?? '';
		};

		// The fee here outweighs what the swap bought. Folded into the activity row it reads as a
		// loss, on the row whose sentence says SOL was received.
		it('should show what the swap moved, not the cost, in the activity', () => {
			expect(amountOf(false)).toContain('0.00062207');
			expect(amountOf(false)).not.toContain('-');
		});

		// The SOL page is where what the wallet spends on transactions becomes visible.
		it('should fold the fee in on the SOL page', () => {
			expect(amountOf(true)).toContain('-0.00064793');
		});

		// The case the whole rule exists for: sending an SPL token moves no SOL, but it still
		// costs some, and the SOL page is the only place that shows it.
		it('should show the fee alone for a transaction that moved no SOL', () => {
			const splSend = {
				...mockTrx,
				type: 'send' as const,
				fee: 5_000n,
				summary: {
					kind: 'send' as const,
					spent: { delta: -1_000_000n, tokenAddress: 'USDC', decimals: 6 }
				},
				netChanges: [{ delta: -1_000_000n, tokenAddress: 'USDC', decimals: 6 }]
			};

			const { container } = render(SolTransaction, {
				props: { transaction: splSend, token: SOLANA_TOKEN, singleToken: true }
			});

			const amount = container.querySelector('div.leading-5>span.justify-end');

			assertNonNullish(amount);

			expect(amount.textContent).toContain('-0.000005');
		});

		// A record cached before the redesign carries no summary and no net changes, only its own
		// signed value. Reading the SOL page off the net alone would report the fee as the whole
		// transaction.
		it('should keep a legacy amount on the SOL page, less the fee', () => {
			const legacy = {
				...mockTrx,
				type: 'send' as const,
				fee: 5_000n,
				value: 1_000_000n,
				summary: undefined,
				netChanges: undefined
			};

			const { container } = render(SolTransaction, {
				props: { transaction: legacy, token: SOLANA_TOKEN, singleToken: true }
			});

			const amount = container.querySelector('div.leading-5>span.justify-end');

			assertNonNullish(amount);

			expect(amount.textContent).toContain('-0.001005');
		});
	});

	// One record per signature is stored under every token whose history returned it, so the USDC
	// row of a swap must read its own net change, not the record's value (the SOL spent).
	describe('a SOL to USDC swap on the USDC row', () => {
		const netChanges: SolNetBalanceChange[] = [
			{ delta: -500_000_000n },
			{ tokenAddress: USDC_TOKEN.address, decimals: USDC_DECIMALS, delta: 75_000_000n }
		];

		const instructions: SolInstructionSummary[] = [
			{ kind: 'createTokenAccount', account: mockAtaAddress, rent: 2_039_280n },
			{ kind: 'wrap', amount: 500_000_000n },
			{ kind: 'unwrap', account: mockAtaAddress, returned: 502_039_280n }
		];

		const summary = deriveSolTransactionSummary({
			netChanges,
			instructions,
			userAddress: mockSolAddress
		});

		// Shaped as the service shapes a swap: typed by its outgoing half, valued by the SOL spent.
		const derived: SolTransactionUi = {
			...mockTrx,
			id: mockTrx.signature,
			value: 500_000_000n,
			type: 'send',
			from: mockSolAddress,
			to: mockSolAddress,
			fee: 5_000n,
			summary,
			netChanges,
			instructions
		};

		const usdcReceived = `${formatToken({
			value: 75_000_000n,
			displayDecimals: EIGHT_DECIMALS,
			unitName: USDC_DECIMALS,
			showPlusSign: true
		})} ${getTokenDisplaySymbol(USDC_TOKEN)}`;

		const amountOf = (transaction: SolTransactionUi): string => {
			const { container } = render(SolTransaction, {
				props: { transaction, token: USDC_TOKEN }
			});

			const amount = container.querySelector('div.leading-5>span.justify-end');

			assertNonNullish(amount);

			return amount.textContent ?? '';
		};

		it('should be a swap that spent the SOL', () => {
			expect(summary.kind).toBe('swap');
			expect(summary.spent?.delta).toBe(-500_000_000n);
		});

		it('should show the USDC received on the USDC row', () => {
			expect(amountOf(derived)).toBe(usdcReceived);
		});
	});

	describe('a SOL to NFLXx swap on the NFLXx row, whose mint scales its amounts', () => {
		const netChanges: SolNetBalanceChange[] = [
			{ delta: -500_000_000n },
			{ tokenAddress: NFLXX_TOKEN.address, decimals: NFLXX_DECIMALS, delta: 100_000_000n }
		];

		const transaction: SolTransactionUi = {
			...mockTrx,
			id: mockTrx.signature,
			type: 'send',
			fee: 5_000n,
			summary: {
				kind: 'swap',
				spent: { delta: -500_000_000n },
				received: netChanges[1]
			},
			netChanges
		};

		beforeEach(() => {
			modalStore.close();

			splScaledUiAmountStore.set({
				network: SolanaNetworks.mainnet,
				reads: {
					[NFLXX_TOKEN.address]: {
						config: {
							multiplier: 1,
							newMultiplier: 10,
							newMultiplierEffectiveTimestamp: 0,
							decimals: NFLXX_TOKEN.decimals
						},
						slot: 1n
					}
				}
			});
		});

		const renderRow = () => render(SolTransaction, { props: { transaction, token: NFLXX_TOKEN } });

		it('should show the NFLXx received in its scaled terms', () => {
			const { container } = renderRow();

			const amount = container.querySelector('div.leading-5>span.justify-end');

			assertNonNullish(amount);

			expect(amount.textContent).toBe(
				`${formatToken({
					value: 1_000_000_000n,
					displayDecimals: EIGHT_DECIMALS,
					unitName: NFLXX_DECIMALS,
					showPlusSign: true
				})} ${getTokenDisplaySymbol(NFLXX_TOKEN)}`
			);
		});

		// The details scale the record themselves, so that they follow the multiplier while open, and
		// a copy scaled here would be scaled twice.
		it('should open its details with the raw amounts', async () => {
			const { container } = renderRow();

			const row = container.querySelector('button');

			assertNonNullish(row);

			await fireEvent.click(row);

			const opened = get(modalStore)?.data as { transaction: SolTransactionUi } | undefined;

			expect(opened?.transaction.netChanges?.[1]?.delta).toBe(100_000_000n);
		});
	});

	it('should render correct amount for receive transactions', () => {
		const { container } = render(SolTransaction, {
			props: {
				transaction: { ...mockTrx, value: 123450000000000n, type: 'receive' },
				token: SOLANA_TOKEN
			}
		});

		const amountElement = container.querySelector('div.leading-5>span.justify-end');

		assertNonNullish(amountElement);

		expect(amountElement.textContent).toBe(
			`${formatToken({
				value: 123450000000000n,
				displayDecimals: EIGHT_DECIMALS,
				unitName: SOLANA_TOKEN.decimals,
				showPlusSign: true
			})} ${getTokenDisplaySymbol(SOLANA_TOKEN)}`
		);
	});

	// The asset never left, so the token it moved shows zero rather than the amount.
	it('should show a self-transfer with its amount and no balance change', () => {
		const { container, getByText } = render(SolTransaction, {
			props: {
				transaction: {
					...mockTrx,
					type: 'send',
					summary: {
						kind: 'self' as const,
						spent: { delta: -2_000_000_000n },
						counterparty: 'my-other-account'
					}
				},
				token: SOLANA_TOKEN
			}
		});

		expect(getByText('Self-transfer 2 SOL')).toBeInTheDocument();

		const amount = container.querySelector('div.leading-5>span.justify-end');

		expect(amount?.textContent).not.toContain('-2');
	});

	// An unchecked transfer states no decimals, and one to another account of the user's own moves
	// nothing on balance, so the row reads the record the service makes of it from the chain.
	describe('an unchecked transfer to another token account of the user', () => {
		const transferToOwnAccount = async ({
			mint,
			decimals
		}: {
			mint: string;
			decimals: number;
		}): Promise<SolTransactionUi> => {
			vi.spyOn(solanaApi, 'fetchTransactionDetailForSignature').mockResolvedValueOnce(
				createMockSolTransferToOwnAccountDetail({ mint, decimals, amount: 1_000_000_000n })
			);
			// Naming and scaling the record's mints asks the network, and neither changes the decimals
			// the amount is stated in.
			vi.spyOn(splTokenMetadataServices, 'loadSplTokenMetadata').mockResolvedValueOnce(undefined);
			vi.spyOn(splScaledUiAmountServices, 'loadSplScaledUiAmounts').mockResolvedValueOnce(
				undefined
			);

			const [transaction] = await fetchSolTransactionsForSignature({
				signature: { ...mockSolSignatureResponse(), signature: mockSolTransactionDetail.signature },
				network: 'mainnet',
				address: mockSolAddress
			});

			return transaction;
		};

		afterEach(() => {
			splDefaultTokensStore.reset();
		});

		it('should state the amount in the decimals of a listed token', async () => {
			splDefaultTokensStore.set([USDC_TOKEN]);

			const transaction = await transferToOwnAccount({
				mint: USDC_TOKEN.address,
				decimals: USDC_DECIMALS
			});

			const { getByText } = render(SolTransaction, {
				props: { transaction, token: USDC_TOKEN }
			});

			expect(getByText('Self-transfer 1000 USDC')).toBeInTheDocument();
		});

		it('should state the amount in the decimals of a token the wallet does not list', async () => {
			const transaction = await transferToOwnAccount({ mint: mockSplAddress, decimals: 6 });

			const { getByText } = render(SolTransaction, {
				props: { transaction, token: SOLANA_TOKEN }
			});

			expect(
				getByText(`Self-transfer 1000 ${en.transaction.text.unknown_token}`)
			).toBeInTheDocument();
		});

		// A mint declares its decimals in one byte, so the row states an amount in any of them.
		it.each([81, 255])(
			'should state the amount of a token with %d decimals in full',
			async (decimals) => {
				const transaction = await transferToOwnAccount({ mint: mockSplAddress, decimals });

				const { getByText } = render(SolTransaction, {
					props: { transaction, token: SOLANA_TOKEN }
				});

				expect(
					getByText(
						`Self-transfer 0.${'0'.repeat(decimals - 10)}1 ${en.transaction.text.unknown_token}`
					)
				).toBeInTheDocument();
			}
		);
	});

	describe('a transfer to self of a mint that scales its amounts', () => {
		beforeEach(() => {
			splScaledUiAmountStore.set({
				network: SolanaNetworks.mainnet,
				reads: {
					[NFLXX_TOKEN.address]: {
						config: {
							multiplier: 10,
							newMultiplier: 10,
							newMultiplierEffectiveTimestamp: 0,
							decimals: NFLXX_TOKEN.decimals
						},
						slot: 1n
					}
				}
			});
		});

		afterEach(() => {
			splScaledUiAmountStore.reset();
		});

		// An unchecked transfer states no decimals, and the scaled amount is in base units of the
		// mint's: 1 raw token, 10 in the scaled terms.
		it('should state its amount in the scaled terms of the mint', () => {
			const { getByText } = render(SolTransaction, {
				props: {
					transaction: {
						...mockTrx,
						type: 'send',
						summary: {
							kind: 'self' as const,
							spent: { tokenAddress: NFLXX_TOKEN.address, delta: -100_000_000n },
							counterparty: 'my-other-account'
						}
					},
					token: NFLXX_TOKEN
				}
			});

			expect(getByText(/^Self-transfer 10 /)).toBeInTheDocument();
		});
	});

	describe('the Solana legs of a ckSOL conversion', () => {
		const minterAddress = mockSolAddress2;
		const depositAddress = mockSolAddress3;

		const payout = (counterparty: string) => ({
			...mockTrx,
			type: 'receive' as const,
			summary: {
				kind: 'receive' as const,
				received: { delta: 1_000_000n },
				counterparty
			}
		});

		beforeEach(() => {
			authStore.setForTesting(mockIdentity);

			ckSolMinterAddressStore.set(minterAddress);
			ckSolDepositAddressesStore.set({ [mockIdentity.getPrincipal().toText()]: depositAddress });
		});

		afterEach(() => {
			ckSolMinterAddressStore.set(undefined);
			ckSolDepositAddressesStore.set({});
		});

		it('should name SOL from the minter a conversion from ckSOL', () => {
			const { getByText } = render(SolTransaction, {
				props: { transaction: payout(minterAddress), token: SOLANA_TOKEN }
			});

			expect(getByText('Converted from ckSOL')).toBeInTheDocument();
		});

		it('should name SOL sent to the deposit address a conversion to ckSOL', () => {
			const { getByText } = render(SolTransaction, {
				props: {
					transaction: {
						...mockTrx,
						type: 'send',
						summary: {
							kind: 'send' as const,
							spent: { delta: -20_000_000n },
							counterparty: depositAddress
						}
					},
					token: SOLANA_TOKEN
				}
			});

			expect(getByText('Converted to ckSOL')).toBeInTheDocument();
		});

		it('should keep SOL from any other address a receive', () => {
			const { getByText } = render(SolTransaction, {
				props: { transaction: payout(mockSolAddress), token: SOLANA_TOKEN }
			});

			expect(getByText(en.receive.text.receive)).toBeInTheDocument();
		});

		describe('the icon', () => {
			const iconLabelOf = (transaction: SolTransactionUi): string | null => {
				const { container } = render(SolTransaction, {
					props: { transaction, token: SOLANA_TOKEN, iconType: 'token' }
				});

				return (
					container
						.querySelector('[data-tid="icon-badge"]')
						?.closest('[aria-label]')
						?.getAttribute('aria-label') ?? null
				);
			};

			it('should draw both legs with the swap icon', () => {
				expect(iconLabelOf(payout(minterAddress))).toBe(en.convert.text.convert_button);
				expect(
					iconLabelOf({
						...mockTrx,
						type: 'send',
						summary: {
							kind: 'send' as const,
							spent: { delta: -20_000_000n },
							counterparty: depositAddress
						}
					})
				).toBe(en.convert.text.convert_button);
			});

			it('should keep the arrow of SOL from any other address', () => {
				expect(iconLabelOf(payout(mockSolAddress))).toBe('receive');
			});
		});
	});
});
