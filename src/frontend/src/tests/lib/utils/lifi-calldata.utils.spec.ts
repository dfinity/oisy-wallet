import type * as lifiEnv from '$env/rest/lifi.env';
import {
	LIFI_ACROSS_V4_ABI,
	LIFI_APPROVE_TO_ONLY_SELECTOR,
	LIFI_FEE_FORWARDER_ABI,
	LIFI_GENERIC_SWAP_ABI,
	LIFI_NEAR_INTENTS_ABI,
	LIFI_NON_EVM_ADDRESS
} from '$eth/constants/lifi.constants';
import { ZERO_ETH_ADDRESS } from '$lib/constants/app.constants';
import { LifiQuoteRejectedError } from '$lib/types/errors';
import {
	assertLifiCalldata,
	isLifiRouteExecutable,
	lifiCalldataSwapTargets
} from '$lib/utils/lifi-calldata.utils';
import { SYSTEM_PROGRAM_ADDRESS } from '$sol/constants/sol.constants';
import { mockLifiBtcLayerswapQuote, mockLifiBtcNearQuote } from '$tests/mocks/lifi-btc.mock';
import {
	mockLifiCalldataAcrossEvm,
	mockLifiCalldataNearEvm,
	mockLifiCalldataNearSolana,
	mockLifiCalldataSameChain,
	mockLifiCalldataSolanaUser,
	mockLifiCalldataUser,
	type LifiCalldataFixture
} from '$tests/mocks/lifi-calldata.mock';
import { mockLifiQuote } from '$tests/mocks/lifi.mock';
import { assertNonNullish } from '@dfinity/utils';
import {
	ChainId,
	type CrossStep,
	type LiFiStep,
	type ProtocolStep,
	type Step,
	type SwapStep
} from '@lifi/sdk';
import { Interface, type ParamType, type Result } from 'ethers/abi';
import { zeroPadValue } from 'ethers/utils';

type Struct = Record<string, unknown>;

// No bridge is admitted from Bitcoin yet; LayerSwap stands in for the first.
vi.mock('$env/rest/lifi.env', async (importOriginal) => {
	const original = await importOriginal<typeof lifiEnv>();
	const { BTC_MAINNET_NETWORK_ID } = await import('$env/networks/networks.btc.env');

	return {
		...original,
		LIFI_ALLOWED_BRIDGES: {
			...original.LIFI_ALLOWED_BRIDGES,
			[BTC_MAINNET_NETWORK_ID]: ['layerswap']
		}
	};
});

describe('lifi-calldata.utils', () => {
	const diamond = '0x1231DEB6f5749EF6cE6943a275A1D3E7486F4EaE';

	// From the fixtures' own calldata: LI.FI's fee collector, and the DEX of the same-chain route.
	const feeCollector = '0xCE40449B773a3E6E5e769ADb4e567179d4828cbd';
	const dexRouter = '0xC87De04e2EC1F4282dFF2933A2D58199f688fC3d';
	const baseUsdc = '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913';
	const ethereumUsdc = '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48';
	const elsewhere = '0x000000000000000000000000000000000000bEEF';

	// Across pays a native coin out as its SpokePool's wrapped native (`wrappedNativeToken()`, read on
	// chain 2026-10-20), and NEAR Intents names any native coin, EVM or Solana, with this sentinel.
	const arbitrumWeth = '0x82aF49447D8a07e3bd95BD0d56f35241523fBab1';
	const baseWeth = '0x4200000000000000000000000000000000000006';
	const polygonWpol = '0x0d500B1d8E8eF31E21C99d1Db9A6444d3ADf1270';
	const nearNative = '0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE';

	const padded = (address: string): string => zeroPadValue(address.toLowerCase(), 32);

	// When the Across fixture was quoted: its `quoteTimestamp`. Its fill deadline is 9,171 s later.
	const nowSeconds = 1_792_412_903n;

	const assertFixture = ({
		fixture: { request, toAmountMin, quote },
		approvedTokenAddresses = []
	}: {
		fixture: LifiCalldataFixture;
		approvedTokenAddresses?: string[];
	}) =>
		assertLifiCalldata({
			quote,
			request,
			diamond,
			displayedToAmountMin: toAmountMin,
			approvedTokenAddresses,
			nowSeconds
		});

	const dataOf = ({ quote }: LifiCalldataFixture): string => {
		const data = quote.transactionRequest?.data;

		assertNonNullish(data);

		return data;
	};

	const withData = ({ fixture, data }: { fixture: LifiCalldataFixture; data: string }) => ({
		...fixture,
		quote: { transactionRequest: { ...fixture.quote.transactionRequest, data } } as LiFiStep
	});

	// The decoded arguments as plain values, typed by the function's own parameters, so that they
	// encode back byte for byte.
	const toPlain = ({ value, type }: { value: unknown; type: ParamType }): unknown => {
		if (type.isTuple()) {
			return Object.fromEntries(
				type.components.map((component, index) => [
					component.name,
					toPlain({ value: (value as Result)[index], type: component })
				])
			);
		}

		if (type.isArray()) {
			return [...(value as Result)].map((item) =>
				toPlain({ value: item, type: type.arrayChildren })
			);
		}

		return value;
	};

	// Re-encodes a fixture after a change to its decoded arguments, so that each refusal is tested on
	// otherwise genuine LI.FI calldata.
	const withArgs = ({
		fixture,
		abi,
		change
	}: {
		fixture: LifiCalldataFixture;
		abi: string[];
		change: (args: unknown[]) => void;
	}): LifiCalldataFixture => {
		const facet = new Interface(abi);
		const call = facet.parseTransaction({ data: dataOf(fixture) });

		assertNonNullish(call);

		const args = call.fragment.inputs.map((type, index) =>
			toPlain({ value: call.args[index], type })
		);

		change(args);

		return withData({ fixture, data: facet.encodeFunctionData(call.fragment, args) });
	};

	const bridgeArgs = (args: unknown[]) => ({
		bridgeData: args[0] as Struct,
		steps: args[1] as Struct[],
		facetData: args[2] as Struct
	});

	const genericArgs = (args: unknown[]) => ({ steps: args[5] as Struct[] });

	const stepAt = ({ steps, index }: { steps: Struct[]; index: number }): Struct => {
		const step = steps[index];

		assertNonNullish(step);

		return step;
	};

	const feeForwarder = new Interface(LIFI_FEE_FORWARDER_ABI);

	// Re-encodes a step's fee forwarding call after a change to its decoded arguments: the last one is
	// the list of `(recipient, amount)` distributions.
	const changeFee = ({ step, change }: { step: Struct; change: (args: unknown[]) => void }) => {
		const call = feeForwarder.parseTransaction({ data: step.callData as string });

		assertNonNullish(call);

		const args = call.fragment.inputs.map((type, index) =>
			toPlain({ value: call.args[index], type })
		);

		change(args);

		step.callData = feeForwarder.encodeFunctionData(call.fragment, args);
	};

	const distributionsOf = (args: unknown[]) => args.at(-1) as Struct[];

	const expectRejected = (fixture: LifiCalldataFixture) =>
		expect(() => assertFixture({ fixture })).toThrow(LifiQuoteRejectedError);

	const expectAccepted = (fixture: LifiCalldataFixture) =>
		expect(() => assertFixture({ fixture })).not.toThrow();

	describe('real LI.FI calldata', () => {
		it('should accept a same-chain swap, returning its fee collection and DEX calls', () => {
			expect(assertFixture({ fixture: mockLifiCalldataSameChain })).toEqual([
				{ contract: feeCollector, selector: '0x0e8ae67f' },
				{ contract: dexRouter, selector: '0x3f0bde25' }
			]);
		});

		it.each([
			{ route: 'Across, EVM → EVM', fixture: mockLifiCalldataAcrossEvm },
			{ route: 'NEAR Intents, EVM → EVM', fixture: mockLifiCalldataNearEvm },
			{ route: 'NEAR Intents, EVM → Solana', fixture: mockLifiCalldataNearSolana }
		])(
			'should accept a bridge route ($route), returning its fee collection call',
			({ fixture }) => {
				expect(assertFixture({ fixture })).toEqual([
					{ contract: feeCollector, selector: '0x332d746b' }
				]);
			}
		);
	});

	describe('pinned functions', () => {
		// The selectors each pinned Diamond's `DiamondLoupe.facetAddress` resolved to the facet on
		// 2026-10-19. A struct typed wrongly in an ABI would change its selector, and decode real
		// calldata wrongly; this pins the functions without a calldata fixture too.
		it.each([
			{
				facet: 'GenericSwapFacetV3',
				abi: LIFI_GENERIC_SWAP_ABI,
				selectors: [
					'0x2c57e884',
					'0x4666fc80',
					'0x5fd9ae2e',
					'0x733214a3',
					'0x736eac0b',
					'0xaf7060fd'
				]
			},
			{ facet: 'AcrossFacetV4', abi: LIFI_ACROSS_V4_ABI, selectors: ['0x1794958f', '0xa1f1ce43'] },
			{
				facet: 'NEARIntentsFacet',
				abi: LIFI_NEAR_INTENTS_ABI,
				selectors: ['0x02631b09', '0x4698f032']
			}
		])(
			'should decode exactly the $facet functions registered on the Diamonds',
			({ abi, selectors }) => {
				const pinned: string[] = [];

				new Interface(abi).forEachFunction(({ selector }) => pinned.push(selector));

				expect(pinned.sort()).toEqual(selectors);
			}
		);

		// The two the real routes call, and the share function LI.FI deployed beside them, to refuse it.
		it('should decode exactly the fee forwarding functions LI.FI deployed', () => {
			const pinned: string[] = [];

			feeForwarder.forEachFunction(({ selector }) => pinned.push(selector));

			expect(pinned.sort()).toEqual(['0x0e8ae67f', '0x332d746b', '0x39db035e']);
		});

		it('should refuse calldata that is missing or too short to name a function', () => {
			expectRejected(withData({ fixture: mockLifiCalldataSameChain, data: '0x' }));
			expectRejected(withData({ fixture: mockLifiCalldataSameChain, data: '0x1234' }));
		});

		it('should refuse a same-chain route calling a bridge function', () => {
			expectRejected({ ...mockLifiCalldataAcrossEvm, request: mockLifiCalldataSameChain.request });
		});

		it('should refuse a cross-chain route calling a same-chain swap function', () => {
			expectRejected({ ...mockLifiCalldataSameChain, request: mockLifiCalldataAcrossEvm.request });
		});

		it('should refuse a function outside the pinned ones, such as the unregistered V1 swap', () => {
			const data = dataOf(mockLifiCalldataSameChain);

			expectRejected(
				withData({ fixture: mockLifiCalldataSameChain, data: `0x4630a0d8${data.slice(10)}` })
			);
		});

		it('should refuse a bridge the request did not allow', () => {
			expectRejected({
				...mockLifiCalldataNearEvm,
				request: { ...mockLifiCalldataNearEvm.request, allowBridges: ['across'] }
			});
		});

		it('should refuse a bridge that has no decoder, whatever the request allowed', () => {
			expectRejected({
				...mockLifiCalldataNearEvm,
				request: { ...mockLifiCalldataNearEvm.request, allowBridges: ['mayan'] }
			});
		});

		it('should refuse calldata that does not decode as the function its selector names', () => {
			const data = dataOf(mockLifiCalldataAcrossEvm);

			expectRejected(
				withData({ fixture: mockLifiCalldataAcrossEvm, data: data.slice(0, data.length / 2) })
			);
		});
	});

	describe('same-chain swap', () => {
		const change = (changeArgs: (args: unknown[]) => void) =>
			withArgs({
				fixture: mockLifiCalldataSameChain,
				abi: LIFI_GENERIC_SWAP_ABI,
				change: changeArgs
			});

		it('should refuse a swap that pays someone else', () => {
			expectRejected(
				change((args) => {
					args[3] = elsewhere;
				})
			);
		});

		it('should refuse an on-chain minimum below the one displayed', () => {
			expect(() =>
				assertLifiCalldata({
					quote: mockLifiCalldataSameChain.quote,
					request: mockLifiCalldataSameChain.request,
					diamond,
					displayedToAmountMin: mockLifiCalldataSameChain.toAmountMin + 1n,
					approvedTokenAddresses: [],
					nowSeconds
				})
			).toThrow(LifiQuoteRejectedError);
		});

		it('should refuse a swap that ends in another token', () => {
			expectRejected(
				change((args) => {
					const { steps } = genericArgs(args);
					const last = steps.at(-1);

					assertNonNullish(last);

					last.receivingAssetId = elsewhere;
				})
			);
		});

		// The six functions share one layout, so only the name tells their native input and output.
		describe('function direction', () => {
			// The fixture's arguments, encoded as the function `name`. With `wethSource`, the route
			// swaps Base WETH instead of native ETH, behind LI.FI's ERC-20 fee forwarding.
			const via = ({
				name,
				wethSource = false
			}: {
				name: string;
				wethSource?: boolean;
			}): LifiCalldataFixture => {
				const facet = new Interface(LIFI_GENERIC_SWAP_ABI);
				const call = facet.parseTransaction({ data: dataOf(mockLifiCalldataSameChain) });

				assertNonNullish(call);

				const args = call.fragment.inputs.map((type, index) =>
					toPlain({ value: call.args[index], type })
				);

				if (wethSource) {
					const fee = stepAt({ steps: genericArgs(args).steps, index: 0 });
					const nativeFee = feeForwarder.parseTransaction({ data: fee.callData as string });

					assertNonNullish(nativeFee);

					const [distributions] = nativeFee.fragment.inputs.map((type, index) =>
						toPlain({ value: nativeFee.args[index], type })
					);

					fee.callData = feeForwarder.encodeFunctionData('forwardERC20Fees', [
						baseWeth,
						distributions
					]);

					for (const step of genericArgs(args).steps) {
						step.sendingAssetId = baseWeth;
					}

					fee.receivingAssetId = baseWeth;
				}

				const fixture = withData({
					fixture: mockLifiCalldataSameChain,
					data: facet.encodeFunctionData(name, args)
				});

				return wethSource
					? { ...fixture, request: { ...fixture.request, fromToken: baseWeth } }
					: fixture;
			};

			it.each([
				{ route: 'ETH → USDC', name: 'swapTokensMultipleV3NativeToERC20', wethSource: false },
				{ route: 'WETH → USDC', name: 'swapTokensMultipleV3ERC20ToERC20', wethSource: true }
			])('should accept $route through $name', ({ name, wethSource }) => {
				expectAccepted(via({ name, wethSource }));
			});

			// The same arguments under another selector, with every other check still passing.
			it.each(['swapTokensMultipleV3ERC20ToNative', 'swapTokensMultipleV3ERC20ToERC20'])(
				'should refuse ETH → USDC through %s',
				(name) => {
					expectRejected(via({ name }));
				}
			);

			// It would pay out the Diamond's native balance and leave the user's USDC in the Diamond.
			it('should refuse WETH → USDC through a function paying a native output', () => {
				expectRejected(via({ name: 'swapTokensMultipleV3ERC20ToNative', wethSource: true }));
			});

			it('should refuse WETH → USDC through a function taking a native input', () => {
				expectRejected(via({ name: 'swapTokensMultipleV3NativeToERC20', wethSource: true }));
			});
		});
	});

	describe('swap steps', () => {
		const change = (changeArgs: (args: unknown[]) => void) =>
			withArgs({
				fixture: mockLifiCalldataAcrossEvm,
				abi: LIFI_ACROSS_V4_ABI,
				change: changeArgs
			});

		const firstStep = (args: unknown[]): Struct => {
			const [first] = bridgeArgs(args).steps;

			assertNonNullish(first);

			return first;
		};

		it.each([
			{
				case: 'does not deposit',
				change: (step: Struct) => {
					step.requiresDeposit = false;
				}
			},
			{
				case: 'deposits another token',
				change: (step: Struct) => {
					step.sendingAssetId = elsewhere;
				}
			},
			{
				case: 'deposits another amount',
				change: (step: Struct) => {
					step.fromAmount = 1n;
				}
			}
		])('should refuse a first swap that $case', ({ change: changeStep }) => {
			expectRejected(change((args) => changeStep(firstStep(args))));
		});

		it('should refuse a later swap that pulls another deposit', () => {
			expectRejected(
				change((args) => {
					bridgeArgs(args).steps.push({ ...firstStep(args), requiresDeposit: true });
				})
			);
		});

		it.each([
			{
				case: 'calls the Diamond',
				change: (step: Struct) => {
					step.callTo = diamond;
				}
			},
			{
				case: 'approves the Diamond',
				change: (step: Struct) => {
					step.approveTo = diamond;
				}
			},
			{
				case: 'calls the source token',
				change: (step: Struct) => {
					step.callTo = baseUsdc;
				}
			}
		])('should refuse a swap that $case', ({ change: changeStep }) => {
			expectRejected(change((args) => changeStep(firstStep(args))));
		});

		it('should refuse a swap that calls a token the user holds', () => {
			expect(() =>
				assertFixture({
					fixture: mockLifiCalldataAcrossEvm,
					approvedTokenAddresses: [feeCollector]
				})
			).toThrow(LifiQuoteRejectedError);
		});

		it('should refuse a swap that makes no call', () => {
			expectRejected(
				change((args) => {
					firstStep(args).callData = '0x';
				})
			);
		});

		it('should look up an approval target other than the call target as approve-only', () => {
			const fixture = change((args) => {
				firstStep(args).approveTo = elsewhere;
			});

			expect(assertFixture({ fixture })).toEqual([
				{ contract: feeCollector, selector: '0x332d746b' },
				{ contract: elsewhere, selector: LIFI_APPROVE_TO_ONLY_SELECTOR }
			]);
		});

		it('should not look up an approval for a native sending asset, which is not approved', () => {
			const fixture = withArgs({
				fixture: mockLifiCalldataSameChain,
				abi: LIFI_GENERIC_SWAP_ABI,
				change: (args) => {
					const [first] = genericArgs(args).steps;

					assertNonNullish(first);

					first.approveTo = elsewhere;
				}
			});

			expect(assertFixture({ fixture })).not.toContainEqual(
				expect.objectContaining({ contract: elsewhere })
			);
		});
	});

	// Every real route forwards exactly LI.FI's 25 bps, as its first swap.
	describe('fee forwarding', () => {
		const changeAcross = (changeArgs: (args: unknown[]) => void) =>
			withArgs({
				fixture: mockLifiCalldataAcrossEvm,
				abi: LIFI_ACROSS_V4_ABI,
				change: changeArgs
			});

		const changeAcrossFee = (changeFeeArgs: (args: unknown[]) => void) =>
			changeAcross((args) =>
				changeFee({
					step: stepAt({ steps: bridgeArgs(args).steps, index: 0 }),
					change: changeFeeArgs
				})
			);

		it("should refuse a single unit more than LI.FI's fee, even in a distribution of its own", () => {
			expectRejected(
				changeAcrossFee((args) => {
					distributionsOf(args).push({ recipient: elsewhere, amount: 1n });
				})
			);
		});

		it("should refuse LI.FI's fee forwarded twice, each within it", () => {
			expectRejected(
				changeAcross((args) => {
					const { steps } = bridgeArgs(args);

					steps.push({ ...stepAt({ steps, index: 0 }), requiresDeposit: false });
				})
			);
		});

		describe('rounded down, as LI.FI rounds it', () => {
			// LI.FI quoted 50.000001 USDC with a fee of 0.125 USDC (2026-10-19).
			const withFeeOnUnevenAmount = (fee: bigint): LifiCalldataFixture => {
				const amount = 50_000_001n;
				const fixture = changeAcross((args) => {
					const step = stepAt({ steps: bridgeArgs(args).steps, index: 0 });

					step.fromAmount = amount;

					changeFee({
						step,
						change: (feeArgs) => {
							feeArgs[1] = [{ recipient: feeCollector, amount: fee }];
						}
					});
				});

				return { ...fixture, request: { ...fixture.request, fromAmount: amount.toString() } };
			};

			it("should accept LI.FI's fee rounded down", () => {
				expectAccepted(withFeeOnUnevenAmount(125_000n));
			});

			it("should refuse LI.FI's fee rounded up", () => {
				expectRejected(withFeeOnUnevenAmount(125_001n));
			});
		});

		// The deposit stays bound and the bridge's computed minimum stays above the one displayed, so
		// only the fee's own arguments give it away.
		it('should refuse most of the deposit forwarded elsewhere, with the bridge left the rest', () => {
			expectRejected(
				changeAcross((args) => {
					const { bridgeData, steps, facetData } = bridgeArgs(args);

					changeFee({
						step: stepAt({ steps, index: 0 }),
						change: (feeArgs) => {
							feeArgs[1] = [{ recipient: elsewhere, amount: 49_000_000n }];
						}
					});

					bridgeData.minAmount = 1_000_000n;
					facetData.outputAmountMultiplier = 10n ** 20n;
				})
			);
		});

		it('should refuse a fee taken in another token', () => {
			expectRejected(
				changeAcrossFee((args) => {
					args[0] = elsewhere;
				})
			);
		});

		it("should refuse a native fee above LI.FI's", () => {
			expectRejected(
				withArgs({
					fixture: mockLifiCalldataSameChain,
					abi: LIFI_GENERIC_SWAP_ABI,
					change: (args) =>
						changeFee({
							step: stepAt({ steps: genericArgs(args).steps, index: 0 }),
							change: (feeArgs) => {
								const [distribution] = distributionsOf(feeArgs);

								assertNonNullish(distribution);

								distribution.amount = (distribution.amount as bigint) + 1n;
							}
						})
				})
			);
		});

		describe('as shares of the balance', () => {
			// Out of 1e18: most of the deposit, and no more than LI.FI's 0.25 %.
			it.each([
				{ size: 'most of the deposit', share: 999_000_000_000_000_000n },
				{ size: "within LI.FI's fee", share: 2_500_000_000_000_000n }
			])('should refuse a fee forwarded as a share of $size', ({ share }) => {
				const fixture = withArgs({
					fixture: mockLifiCalldataSameChain,
					abi: LIFI_GENERIC_SWAP_ABI,
					change: (args) => {
						stepAt({ steps: genericArgs(args).steps, index: 0 }).callData =
							feeForwarder.encodeFunctionData('forwardERC20FeesShares', [
								baseWeth,
								[{ recipient: elsewhere, share }]
							]);
					}
				});

				expect(() => assertFixture({ fixture })).toThrow(
					"LI.FI's fee is forwarded as shares of a balance"
				);
			});
		});

		it('should refuse a fee step that does not pass the source token through', () => {
			expectRejected(
				withArgs({
					fixture: mockLifiCalldataSameChain,
					abi: LIFI_GENERIC_SWAP_ABI,
					change: (args) => {
						stepAt({ steps: genericArgs(args).steps, index: 0 }).receivingAssetId = elsewhere;
					}
				})
			);
		});

		it('should refuse a fee forwarding call that does not decode', () => {
			expectRejected(
				changeAcross((args) => {
					stepAt({ steps: bridgeArgs(args).steps, index: 0 }).callData = '0x332d746b1234';
				})
			);
		});
	});

	describe('bridge', () => {
		const changeAcross = (changeArgs: (args: unknown[]) => void) =>
			withArgs({
				fixture: mockLifiCalldataAcrossEvm,
				abi: LIFI_ACROSS_V4_ABI,
				change: changeArgs
			});

		const changeNear = ({
			fixture,
			change
		}: {
			fixture: LifiCalldataFixture;
			change: (args: unknown[]) => void;
		}) => withArgs({ fixture, abi: LIFI_NEAR_INTENTS_ABI, change });

		it.each([
			{
				case: 'makes a destination call',
				change: (data: Struct) => {
					data.hasDestinationCall = true;
				}
			},
			{
				case: 'claims no source swaps while calling the swap-and-bridge function',
				change: (data: Struct) => {
					data.hasSourceSwaps = false;
				}
			},
			{
				case: 'goes to another chain',
				change: (data: Struct) => {
					data.destinationChainId = 1n;
				}
			},
			{
				case: 'pays someone else',
				change: (data: Struct) => {
					data.receiver = elsewhere;
				}
			}
		])('should refuse bridge data that $case', ({ change }) => {
			expectRejected(changeAcross((args) => change(bridgeArgs(args).bridgeData)));
		});

		it.each([
			{
				field: 'receiverAddress',
				change: (data: Struct) => {
					data.receiverAddress = `0x${'11'.repeat(32)}`;
				}
			},
			{
				field: 'refundAddress',
				change: (data: Struct) => {
					data.refundAddress = `0x${'11'.repeat(32)}`;
				}
			}
		])("should refuse Across data whose $field is not the user's", ({ change }) => {
			expectRejected(changeAcross((args) => change(bridgeArgs(args).facetData)));
		});

		it('should refuse NEAR Intents data that refunds someone else', () => {
			expectRejected(
				changeNear({
					fixture: mockLifiCalldataNearEvm,
					change: (args) => {
						bridgeArgs(args).facetData.refundRecipient = elsewhere;
					}
				})
			);
		});

		// For an EVM destination the facet signs over `bridgeData.receiver` and does not read it.
		it("should not bind NEAR Intents' non-EVM receiver for an EVM destination", () => {
			const fixture = changeNear({
				fixture: mockLifiCalldataNearEvm,
				change: (args) => {
					bridgeArgs(args).facetData.nonEVMReceiver = `0x${'11'.repeat(32)}`;
				}
			});

			expect(() => assertFixture({ fixture })).not.toThrow();
		});

		describe('to Solana', () => {
			it("should refuse a non-EVM receiver that is not the user's Solana key", () => {
				expectRejected(
					changeNear({
						fixture: mockLifiCalldataNearSolana,
						change: (args) => {
							bridgeArgs(args).facetData.nonEVMReceiver = `0x${'11'.repeat(32)}`;
						}
					})
				);
			});

			it('should refuse bridge data that names an EVM receiver instead of the non-EVM sentinel', () => {
				expectRejected(
					changeNear({
						fixture: mockLifiCalldataNearSolana,
						change: (args) => {
							bridgeArgs(args).bridgeData.receiver = mockLifiCalldataUser;
						}
					})
				);
			});

			it('should refuse a request whose recipient is not a Solana address', () => {
				expectRejected({
					...mockLifiCalldataNearSolana,
					request: { ...mockLifiCalldataNearSolana.request, toAddress: 'not-a-solana-address' }
				});
			});

			it('should read the sentinel as LI.FI declares it', () => {
				expect(LIFI_NON_EVM_ADDRESS).toBe('0x11f111f111f111F111f111f111F111f111f111F1');
			});
		});

		describe('source swaps', () => {
			// A DEX swap after the fee forwarding, passing the bridged token through.
			const dexSwap = (token: string): Struct => ({
				callTo: dexRouter,
				approveTo: dexRouter,
				sendingAssetId: token,
				receivingAssetId: token,
				fromAmount: 1n,
				callData: `0x3f0bde25${'00'.repeat(32)}`,
				requiresDeposit: false
			});

			it('should refuse a DEX swap before Across, whose minimum it could undercut', () => {
				expectRejected(
					changeAcross((args) => {
						bridgeArgs(args).steps.push(dexSwap(baseUsdc));
					})
				);
			});

			// NEAR Intents' minimum is signed by LI.FI's backend, together with the amount the swaps
			// must produce.
			it('should accept a DEX swap before NEAR Intents, returning its call', () => {
				const fixture = changeNear({
					fixture: mockLifiCalldataNearEvm,
					change: (args) => {
						bridgeArgs(args).steps.push(dexSwap(ethereumUsdc));
					}
				});

				expect(assertFixture({ fixture })).toEqual([
					{ contract: feeCollector, selector: '0x332d746b' },
					{ contract: dexRouter, selector: '0x3f0bde25' }
				]);
			});

			it('should refuse a bridge that sends another token than the swaps produce', () => {
				expectRejected(
					changeNear({
						fixture: mockLifiCalldataNearEvm,
						change: (args) => {
							bridgeArgs(args).bridgeData.sendingAssetId = elsewhere;
						}
					})
				);
			});

			it('should refuse Across data that sends another token than the bridged one', () => {
				expectRejected(
					changeAcross((args) => {
						bridgeArgs(args).facetData.sendingAssetId = padded(elsewhere);
					})
				);
			});
		});

		describe('payout', () => {
			it.each([
				{ route: 'Across, EVM → EVM', fixture: mockLifiCalldataAcrossEvm },
				{ route: 'NEAR Intents, EVM → EVM', fixture: mockLifiCalldataNearEvm },
				{ route: 'NEAR Intents, EVM → Solana', fixture: mockLifiCalldataNearSolana }
			])('should refuse a minimum output below the one displayed ($route)', ({ fixture }) => {
				expect(() =>
					assertLifiCalldata({
						quote: fixture.quote,
						request: fixture.request,
						diamond,
						displayedToAmountMin: fixture.toAmountMin + 1n,
						approvedTokenAddresses: [],
						nowSeconds
					})
				).toThrow(LifiQuoteRejectedError);
			});

			it('should refuse Across paying out another token', () => {
				expectRejected(
					changeAcross((args) => {
						bridgeArgs(args).facetData.receivingAssetId = padded(elsewhere);
					})
				);
			});

			it.each([
				{
					case: 'a bridged amount',
					change: ({ bridgeData }: ReturnType<typeof bridgeArgs>) => {
						bridgeData.minAmount = 1_000_000n;
					}
				},
				{
					case: 'a multiplier',
					change: ({ facetData }: ReturnType<typeof bridgeArgs>) => {
						facetData.outputAmountMultiplier =
							(facetData.outputAmountMultiplier as bigint) - 10n ** 15n;
					}
				}
			])('should refuse Across with $case too low to pay the displayed minimum', ({ change }) => {
				expectRejected(changeAcross((args) => change(bridgeArgs(args))));
			});

			// After source swaps the facet pays what the swaps produce times the multiplier instead.
			it("should not read Across's output amount after source swaps", () => {
				expectAccepted(
					changeAcross((args) => {
						bridgeArgs(args).facetData.outputAmount = 1n;
					})
				);
			});

			it.each([
				{
					route: 'EVM → EVM',
					fixture: mockLifiCalldataNearEvm,
					change: (facetData: Struct) => {
						facetData.destinationAsset = padded(elsewhere);
					}
				},
				{
					route: 'EVM → Solana',
					fixture: mockLifiCalldataNearSolana,
					change: (facetData: Struct) => {
						facetData.destinationAsset = `0x${'11'.repeat(32)}`;
					}
				},
				{
					route: 'EVM → EVM, lower minimum',
					fixture: mockLifiCalldataNearEvm,
					change: (facetData: Struct) => {
						facetData.minAmountOut = mockLifiCalldataNearEvm.toAmountMin - 1n;
					}
				}
			])(
				'should refuse NEAR Intents paying out less or another asset ($route)',
				({ fixture, change }) => {
					expectRejected(
						changeNear({ fixture, change: (args) => change(bridgeArgs(args).facetData) })
					);
				}
			);

			describe('native coin', () => {
				const toNative = ({
					fixture,
					abi,
					toChain = Number(fixture.request.toChain),
					toToken,
					receivingAsset
				}: {
					fixture: LifiCalldataFixture;
					abi: string[];
					toChain?: number;
					toToken: string;
					receivingAsset: { field: string; value: string };
				}): LifiCalldataFixture => ({
					...withArgs({
						fixture,
						abi,
						change: (args) => {
							const { bridgeData, facetData } = bridgeArgs(args);

							bridgeData.destinationChainId = BigInt(toChain);
							facetData[receivingAsset.field] = receivingAsset.value;
						}
					}),
					request: { ...fixture.request, toChain, toToken }
				});

				it.each([
					{ coin: 'ETH on Arbitrum', toChain: ChainId.ARB, wrappedNative: arbitrumWeth },
					{ coin: 'POL on Polygon', toChain: ChainId.POL, wrappedNative: polygonWpol }
				])(
					'should accept Across paying native $coin out as its SpokePool wrapped native',
					({ toChain, wrappedNative }) => {
						expectAccepted(
							toNative({
								fixture: mockLifiCalldataAcrossEvm,
								abi: LIFI_ACROSS_V4_ABI,
								toChain,
								toToken: ZERO_ETH_ADDRESS,
								receivingAsset: { field: 'receivingAssetId', value: padded(wrappedNative) }
							})
						);
					}
				);

				it.each([
					{ case: 'as itself', toChain: ChainId.ARB, value: padded(ZERO_ETH_ADDRESS) },
					{ case: 'to a chain without one pinned', toChain: ChainId.OPT, value: padded(elsewhere) }
				])('should refuse Across paying a native coin out $case', ({ toChain, value }) => {
					expectRejected(
						toNative({
							fixture: mockLifiCalldataAcrossEvm,
							abi: LIFI_ACROSS_V4_ABI,
							toChain,
							toToken: ZERO_ETH_ADDRESS,
							receivingAsset: { field: 'receivingAssetId', value }
						})
					);
				});

				// The SpokePool unwraps it for a wallet recipient: the calldata of a native ETH payout,
				// which would pay ETH for a WETH request.
				it('should refuse Across paying the wrapped native out as a token', () => {
					expectRejected(
						toNative({
							fixture: mockLifiCalldataAcrossEvm,
							abi: LIFI_ACROSS_V4_ABI,
							toToken: arbitrumWeth,
							receivingAsset: { field: 'receivingAssetId', value: padded(arbitrumWeth) }
						})
					);
				});

				it('should refuse any token through Across to a chain without its wrapped native pinned', () => {
					expectRejected(
						toNative({
							fixture: mockLifiCalldataAcrossEvm,
							abi: LIFI_ACROSS_V4_ABI,
							toChain: ChainId.OPT,
							toToken: elsewhere,
							receivingAsset: { field: 'receivingAssetId', value: padded(elsewhere) }
						})
					);
				});

				it.each([
					{ route: 'native ETH', fixture: mockLifiCalldataNearEvm, toToken: ZERO_ETH_ADDRESS },
					{
						route: 'native SOL',
						fixture: mockLifiCalldataNearSolana,
						toToken: SYSTEM_PROGRAM_ADDRESS
					}
				])(
					'should accept NEAR Intents paying $route out under its sentinel',
					({ fixture, toToken }) => {
						expectAccepted(
							toNative({
								fixture,
								abi: LIFI_NEAR_INTENTS_ABI,
								toToken,
								receivingAsset: { field: 'destinationAsset', value: padded(nearNative) }
							})
						);
					}
				);
			});

			describe('Across to Solana', () => {
				// The NEAR Intents fixture's own data names the Solana user and USDC's mint as 32 bytes.
				const nearSolanaData = (): Struct => {
					const call = new Interface(LIFI_NEAR_INTENTS_ABI).parseTransaction({
						data: dataOf(mockLifiCalldataNearSolana)
					});

					assertNonNullish(call);

					return (call.args[2] as Result).toObject();
				};

				// The Across fixture sent to the Solana user instead, paying out `receivingAssetId`.
				const toSolana = ({
					toToken,
					receivingAssetId
				}: {
					toToken: string;
					receivingAssetId: unknown;
				}): LifiCalldataFixture => ({
					...changeAcross((args) => {
						const { bridgeData, facetData } = bridgeArgs(args);

						bridgeData.destinationChainId = BigInt(ChainId.SOL);
						bridgeData.receiver = LIFI_NON_EVM_ADDRESS;
						facetData.receiverAddress = nearSolanaData().nonEVMReceiver;
						facetData.receivingAssetId = receivingAssetId;
					}),
					request: {
						...mockLifiCalldataAcrossEvm.request,
						toChain: ChainId.SOL,
						toToken,
						toAddress: mockLifiCalldataSolanaUser
					}
				});

				it('should accept an SPL token named by its mint', () => {
					expectAccepted(
						toSolana({
							toToken: mockLifiCalldataNearSolana.request.toToken,
							receivingAssetId: nearSolanaData().destinationAsset
						})
					);
				});

				// Across has no wrapped native to name native SOL by, so not even the System Program's own
				// key (32 zero bytes) passes for it.
				it('should refuse native SOL', () => {
					expectRejected(
						toSolana({ toToken: SYSTEM_PROGRAM_ADDRESS, receivingAssetId: `0x${'00'.repeat(32)}` })
					);
				});
			});
		});

		// Every live LI.FI Across quote leaves the fill to any relayer, with a deadline 2.5 h ahead.
		describe('Across fill', () => {
			const withFill = (fill: Struct) =>
				changeAcross((args) => {
					Object.assign(bridgeArgs(args).facetData, fill);
				});

			it('should refuse a fill reserved to one relayer', () => {
				expectRejected(withFill({ exclusiveRelayer: padded(elsewhere), exclusivityParameter: 60 }));
			});

			// The SpokePool reserves nothing unless both are set.
			it.each([
				{
					case: 'a relayer without exclusivity',
					fill: { exclusiveRelayer: padded(elsewhere), exclusivityParameter: 0 }
				},
				{
					case: 'exclusivity without a relayer',
					fill: { exclusiveRelayer: `0x${'00'.repeat(32)}`, exclusivityParameter: 60 }
				}
			])('should accept $case', ({ fill }) => {
				expectAccepted(withFill(fill));
			});

			it('should accept a fill deadline up to 3 h ahead', () => {
				expectAccepted(withFill({ fillDeadline: nowSeconds + 3n * 60n * 60n }));
			});

			// The SpokePools accept up to 6 h, which would keep an unfilled deposit from its refund.
			it('should refuse a fill deadline further ahead', () => {
				expectRejected(withFill({ fillDeadline: nowSeconds + 3n * 60n * 60n + 1n }));
			});
		});

		describe('without source swaps', () => {
			// The bridge-only function, built from the Across fixture's own bridge and facet data.
			const startBridge = ({
				change = () => undefined
			}: {
				change?: (params: { bridgeData: Struct; acrossData: Struct }) => void;
			} = {}): LifiCalldataFixture => {
				const facet = new Interface(LIFI_ACROSS_V4_ABI);
				const call = facet.parseTransaction({ data: dataOf(mockLifiCalldataAcrossEvm) });

				assertNonNullish(call);

				const [plainBridgeData, , plainAcrossData] = call.fragment.inputs.map((type, index) =>
					toPlain({ value: call.args[index], type })
				);

				const bridgeData = {
					...(plainBridgeData as Struct),
					hasSourceSwaps: false,
					minAmount: BigInt(mockLifiCalldataAcrossEvm.request.fromAmount)
				};
				const acrossData = plainAcrossData as Struct;

				change({ bridgeData, acrossData });

				return withData({
					fixture: mockLifiCalldataAcrossEvm,
					data: facet.encodeFunctionData('startBridgeTokensViaAcrossV4', [bridgeData, acrossData])
				});
			};

			it('should accept the source token and amount bridged directly, with no swap calls', () => {
				expect(assertFixture({ fixture: startBridge() })).toEqual([]);
			});

			it('should refuse another amount', () => {
				expectRejected(
					startBridge({
						change: ({ bridgeData }) => {
							bridgeData.minAmount = 1n;
						}
					})
				);
			});

			// Without source swaps the facet pays exactly its output amount.
			it('should refuse an Across output amount below the displayed minimum', () => {
				expectRejected(
					startBridge({
						change: ({ acrossData }) => {
							acrossData.outputAmount = mockLifiCalldataAcrossEvm.toAmountMin - 1n;
						}
					})
				);
			});

			// The facet sends a native coin as its own wrapped native, whatever its data names.
			it("should not read Across's own sending token for a native source", () => {
				const fixture = startBridge({
					change: ({ bridgeData, acrossData }) => {
						bridgeData.sendingAssetId = ZERO_ETH_ADDRESS;
						acrossData.sendingAssetId = padded(baseWeth);
					}
				});

				expectAccepted({
					...fixture,
					request: { ...fixture.request, fromToken: ZERO_ETH_ADDRESS }
				});
			});
		});
	});

	describe('isLifiRouteExecutable', () => {
		// One branch per step type, so that each literal narrows to its own member of `Step`.
		const step = (
			step:
				| Pick<SwapStep, 'type' | 'tool'>
				| Pick<CrossStep, 'type' | 'tool'>
				| Pick<ProtocolStep, 'type' | 'tool'>
		): Step =>
			step.type === 'swap'
				? { ...mockLifiQuote, ...step }
				: step.type === 'cross'
					? { ...mockLifiQuote, ...step }
					: { ...mockLifiQuote, ...step };

		const feeCollection = step({ type: 'protocol', tool: 'feeCollection' });
		const dexSwap = step({ type: 'swap', tool: 'nordstern' });
		const across = step({ type: 'cross', tool: 'across' });
		const near = step({ type: 'cross', tool: 'near' });

		const routeOf = (includedSteps: Step[]): LiFiStep => ({
			...mockLifiQuote,
			includedSteps
		});

		it.each([
			{ route: 'a same-chain swap', steps: [feeCollection, dexSwap] },
			{ route: 'Across behind the fee collection', steps: [feeCollection, across] },
			{ route: 'NEAR Intents behind a DEX swap', steps: [feeCollection, dexSwap, near] }
		])('should accept $route', ({ steps }) => {
			expect(isLifiRouteExecutable(routeOf(steps))).toBeTruthy();
		});

		it.each([
			{ route: 'Across behind a DEX swap', steps: [feeCollection, dexSwap, across] },
			{ route: 'a swap after the bridge', steps: [feeCollection, near, dexSwap] },
			{ route: 'a second bridge', steps: [feeCollection, near, across] },
			{
				route: 'a bridge the binding has no entry for',
				steps: [feeCollection, step({ type: 'cross', tool: 'relay' })]
			},
			{
				route: 'a key the table only inherits',
				steps: [feeCollection, step({ type: 'cross', tool: 'constructor' })]
			}
		])('should refuse $route', ({ steps }) => {
			expect(isLifiRouteExecutable(routeOf(steps))).toBeFalsy();
		});

		describe('from Bitcoin', () => {
			const layerswap = step({ type: 'cross', tool: 'layerswap' });

			const btcRouteOf = (includedSteps: Step[]): LiFiStep => ({
				...mockLifiBtcLayerswapQuote,
				includedSteps
			});

			it('should accept a live route through an admitted bridge without an EVM facet', () => {
				expect(isLifiRouteExecutable(mockLifiBtcLayerswapQuote)).toBeTruthy();
			});

			it('should refuse a live route through a bridge not admitted from Bitcoin', () => {
				expect(isLifiRouteExecutable(mockLifiBtcNearQuote)).toBeFalsy();
			});

			it.each([
				{ route: 'no bridge', steps: [feeCollection] },
				{ route: 'a swap before the bridge', steps: [feeCollection, dexSwap, layerswap] },
				{ route: 'a swap after the bridge', steps: [feeCollection, layerswap, dexSwap] },
				{ route: 'a second bridge', steps: [feeCollection, layerswap, layerswap] }
			])('should refuse $route', ({ steps }) => {
				expect(isLifiRouteExecutable(btcRouteOf(steps))).toBeFalsy();
			});
		});
	});

	describe('lifiCalldataSwapTargets', () => {
		const lowerCased = (addresses: string[]) => addresses.map((address) => address.toLowerCase());

		const targetsOf = ({ quote, request }: LifiCalldataFixture) =>
			lowerCased(lifiCalldataSwapTargets({ quote, request }));

		it("should list every swap's call target, as the binding returns them", () => {
			expect(targetsOf(mockLifiCalldataSameChain)).toEqual(
				expect.arrayContaining(lowerCased([feeCollector, dexRouter]))
			);
		});

		// The binding refuses an approved token there too, although it returns no call for it.
		it('should list an approval target of a native sending asset', () => {
			const fixture = withArgs({
				fixture: mockLifiCalldataSameChain,
				abi: LIFI_GENERIC_SWAP_ABI,
				change: (args) => {
					const [first] = genericArgs(args).steps;

					assertNonNullish(first);

					first.approveTo = elsewhere;
				}
			});

			expect(targetsOf(fixture)).toContain(elsewhere.toLowerCase());
		});

		it("should list a bridge route's swaps before the bridge", () => {
			expect(targetsOf(mockLifiCalldataAcrossEvm)).toContain(feeCollector.toLowerCase());
		});

		it('should list none for calldata that does not decode, which the binding refuses', () => {
			const fixture = withData({ fixture: mockLifiCalldataSameChain, data: '0xdeadbeef' });

			expect(targetsOf(fixture)).toEqual([]);

			expectRejected(fixture);
		});

		it('should list none without calldata', () => {
			expect(
				lifiCalldataSwapTargets({
					quote: {} as LiFiStep,
					request: mockLifiCalldataSameChain.request
				})
			).toEqual([]);
		});
	});
});
