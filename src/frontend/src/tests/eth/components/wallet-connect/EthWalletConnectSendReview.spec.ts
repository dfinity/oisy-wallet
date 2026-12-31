import { BASE_NETWORK } from '$env/networks/networks-evm/networks.evm.base.env';
import { ETHEREUM_NETWORK } from '$env/networks/networks.eth.env';
import { ICP_NETWORK } from '$env/networks/networks.icp.env';
import { USDC_SYMBOL, USDC_TOKEN } from '$env/tokens/tokens-erc20/tokens.usdc.env';
import { USDT_TOKEN } from '$env/tokens/tokens-erc20/tokens.usdt.env';
import { EURC_TOKEN as BASE_EURC_TOKEN } from '$env/tokens/tokens-evm/tokens-base/tokens-erc20/tokens.eurc.env';
import { USDC_TOKEN as BASE_USDC_TOKEN } from '$env/tokens/tokens-evm/tokens-base/tokens-erc20/tokens.usdc.env';
import { BASE_ETH_TOKEN } from '$env/tokens/tokens-evm/tokens-base/tokens.eth.env';
import { ETHEREUM_TOKEN } from '$env/tokens/tokens.eth.env';
import EthWalletConnectSendReview from '$eth/components/wallet-connect/EthWalletConnectSendReview.svelte';
import { CKETH_ABI } from '$eth/constants/cketh.constants';
import { ERC_SET_APPROVAL_FOR_ALL_HASH } from '$eth/constants/erc.constants';
import {
	ERC20_APPROVE_HASH,
	ERC20_DECREASE_ALLOWANCE_HASH,
	ERC20_INCREASE_ALLOWANCE_HASH,
	ERC20_TRANSFER_HASH
} from '$eth/constants/erc20.constants';
import { ETH_BASE_FEE } from '$eth/constants/eth.constants';
import { MULTICALL_HASH } from '$eth/constants/multicall.constants';
import { UNISWAP_COMMANDS, UNISWAP_RECIPIENT_ROUTER } from '$eth/constants/uniswap.constants';
import { loadErc20ScaledUiAmount } from '$eth/services/erc20-scaled-ui-amount.services';
import { loadUnlistedErc20TokenData } from '$eth/services/erc20-unlisted.services';
import { isErc721Approval } from '$eth/services/erc721.services';
import { erc20CustomTokensStore } from '$eth/stores/erc20-custom-tokens.store';
import { erc20DefaultTokensStore } from '$eth/stores/erc20-default-tokens.store';
import { erc20ScaledUiAmountStore } from '$eth/stores/erc20-scaled-ui-amount.store';
import {
	ETH_FEE_CONTEXT_KEY,
	initEthFeeContext,
	initEthFeeStore,
	type EthFeeStore
} from '$eth/stores/eth-fee.store';
import type { EthFeePriorities } from '$eth/types/fee';
import type { WalletConnectEthCall } from '$eth/types/wallet-connect';
import {
	classifyWalletConnectEthCall,
	classifyWalletConnectEthSendTransaction
} from '$eth/utils/wallet-connect.utils';
import {
	EIGHT_DECIMALS,
	MAX_UINT_256,
	WALLET_TIMER_INTERVAL_MILLIS,
	ZERO
} from '$lib/constants/app.constants';
import {
	CONVERT_AMOUNT_EXCHANGE_VALUE,
	ETH_FEE_PRIORITY,
	ETH_FEE_PRIORITY_OPTION
} from '$lib/constants/test-ids.constants';
import { EthFeePriority as Priority } from '$lib/enums/eth-fee-priority';
import { loadLiquidiumInflowPool } from '$lib/services/liquidium.services';
import { ethAddressStore } from '$lib/stores/address.store';
import { screensStore } from '$lib/stores/screens.store';
import { SEND_CONTEXT_KEY, initSendContext } from '$lib/stores/send.store';
import { formatSecondsToDate, formatToken } from '$lib/utils/format.utils';
import { replacePlaceholders } from '$lib/utils/i18n.utils';
import { mockAuthStore } from '$tests/mocks/auth.mock';
import {
	encodeCkDepositErc20,
	encodeCkDepositEth,
	mockCkDepositHelperContractAddress,
	mockCkDepositSubaccount
} from '$tests/mocks/ck-deposit.mock';
import { mockCkMinterInfo } from '$tests/mocks/ck-minter.mock';
import en from '$tests/mocks/i18n.mock';
import { mockPrincipal } from '$tests/mocks/identity.mock';
import {
	mockLiquidiumSupplySubaccount,
	mockLiquidiumUsdtPoolId
} from '$tests/mocks/liquidium-inflow.mock';
import {
	encodeUniswapCommand,
	encodeUniswapEurcToUsdc,
	encodeUniswapExecute,
	encodeUniswapPermit,
	encodeUniswapSweep,
	encodeUniswapV3Swap,
	mockUniswapRouter,
	mockUniswapWallet
} from '$tests/mocks/uniswap.mock';
import { isNullish, toNullable } from '@dfinity/utils';
import { encodePrincipalToEthAddress } from '@icp-sdk/canisters/cketh';
import { encodeIcrcAccount } from '@icp-sdk/canisters/ledger/icrc';
import { Principal } from '@icp-sdk/core/principal';
import type { Pool } from '@liquidium/client';
import { fireEvent, render, waitFor, within } from '@testing-library/svelte';
import { AbiCoder, Interface } from 'ethers/abi';
import { flushSync } from 'svelte';
import { writable } from 'svelte/store';

vi.mock('$eth/services/erc20-scaled-ui-amount.services', async (importOriginal) => ({
	...(await importOriginal()),
	loadErc20ScaledUiAmount: vi.fn()
}));

vi.mock('$eth/services/erc20-unlisted.services', () => ({
	loadUnlistedErc20TokenData: vi.fn()
}));

vi.mock('$eth/services/erc721.services', () => ({
	isErc721Approval: vi.fn()
}));

vi.mock('$lib/services/liquidium.services', () => ({
	loadLiquidiumInflowPool: vi.fn()
}));

describe('EthWalletConnectSendReview', () => {
	const RECIPIENT = '0x96329840d29ab4ac4A324cA0B01F64EAE7aA7a6a';
	const UNKNOWN_CONTRACT = '0xcA11bde05977b3631167028862bE2a173976CA11';

	// 1 gwei per gas unit, so a gas limit renders as a max fee of that many gwei.
	const MAX_FEE_PER_GAS = 1_000_000_000n;

	const encodeCall = ({ selector, to, value }: { selector: string; to: string; value: bigint }) =>
		`${selector}${AbiCoder.defaultAbiCoder().encode(['address', 'uint256'], [to, value]).slice(2)}`;

	const encodeSetApprovalForAll = ({
		operator,
		approved
	}: {
		operator: string;
		approved: boolean;
	}) =>
		`${ERC_SET_APPROVAL_FOR_ALL_HASH}${AbiCoder.defaultAbiCoder()
			.encode(['address', 'bool'], [operator, approved])
			.slice(2)}`;

	const initFeeStore = (gas: bigint): EthFeeStore => {
		const feeStore = initEthFeeStore();

		feeStore.setFee({
			maxFeePerGas: MAX_FEE_PER_GAS,
			maxPriorityFeePerGas: 100_000_000n,
			gas
		});

		return feeStore;
	};

	// What OISY resolves for an ordinary contract interaction, above the 200_000 gas baseline floor.
	const estimatedGas = 250_000n;

	const contextWithFee = (feeStore: EthFeeStore) =>
		new Map<symbol, unknown>([
			[SEND_CONTEXT_KEY, initSendContext({ token: ETHEREUM_TOKEN })],
			[
				ETH_FEE_CONTEXT_KEY,
				initEthFeeContext({
					feeStore,
					feeDecimalsStore: writable(ETHEREUM_TOKEN.decimals),
					feeSymbolStore: writable(ETHEREUM_TOKEN.symbol),
					feeTokenIdStore: writable(ETHEREUM_TOKEN.id),
					feeExchangeRateStore: writable(undefined)
				})
			]
		]);

	const mockContext = contextWithFee(initFeeStore(estimatedGas));

	const props = {
		amount: ZERO,
		application: 'https://dapp.example',
		// The classifier is what decides which review the request gets, so every case below routes
		// through it rather than asserting a branch the production code might never reach.
		call: classifyWalletConnectEthCall(undefined),
		sourceNetwork: ETHEREUM_NETWORK,
		onApprove: vi.fn(),
		onReject: vi.fn()
	};

	const warningTestId = 'wallet-connect-unverifiable-erc20-warning';
	const unlistedTestId = 'wallet-connect-unlisted-erc20-warning';

	beforeEach(() => {
		vi.clearAllMocks();

		erc20DefaultTokensStore.reset();
		erc20CustomTokensStore.resetAll();

		erc20DefaultTokensStore.add(USDC_TOKEN);
		erc20CustomTokensStore.setAll([{ data: { ...USDC_TOKEN, enabled: true }, certified: false }]);

		// A contract that answers nothing, unless a case says otherwise.
		vi.mocked(loadUnlistedErc20TokenData).mockResolvedValue(undefined);

		// Every approval reads as one of an amount, unless a case says otherwise.
		vi.mocked(isErc721Approval).mockResolvedValue(false);

		// Every token reads as one without a scaled UI amount, unless a case says otherwise.
		erc20ScaledUiAmountStore.reset();
		vi.mocked(loadErc20ScaledUiAmount).mockImplementation(({ token }) => {
			erc20ScaledUiAmountStore.set({ tokenId: token.id, multiplier: null });

			return Promise.resolve(undefined);
		});
	});

	it('should render the token, the decoded recipient and the decoded amount of an ERC20 transfer', () => {
		const data = encodeCall({ selector: ERC20_TRANSFER_HASH, to: RECIPIENT, value: 1_500_000n });

		const { getByText, queryByTestId, getByRole } = render(EthWalletConnectSendReview, {
			props: {
				...props,
				call: classifyWalletConnectEthCall(data),
				data,
				destination: USDC_TOKEN.address
			},
			context: mockContext
		});

		expect(getByText(`1.5 ${USDC_SYMBOL}`)).toBeInTheDocument();
		expect(getByText(RECIPIENT)).toBeInTheDocument();

		expect(queryByTestId(warningTestId)).not.toBeInTheDocument();
		expect(getByRole('button', { name: en.core.text.approve })).not.toBeDisabled();
	});

	// The signer is the wallet the request was sent to, which the user opened to read this. It says
	// nothing about the request and takes a row from the facts that do.
	it('should not render the signer row', () => {
		const { queryByText, container } = render(EthWalletConnectSendReview, {
			props: {
				...props,
				destination: UNKNOWN_CONTRACT
			},
			context: mockContext
		});

		expect(queryByText(en.wallet_connect.text.signer)).not.toBeInTheDocument();
		expect(container.querySelector('#signer')).toBeNull();
	});

	it('should never summarize an ERC20 transfer as a native zero-value send', () => {
		const data = encodeCall({ selector: ERC20_TRANSFER_HASH, to: RECIPIENT, value: 1_500_000n });

		const { queryByText } = render(EthWalletConnectSendReview, {
			props: {
				...props,
				call: classifyWalletConnectEthCall(data),
				data,
				destination: USDC_TOKEN.address
			},
			context: mockContext
		});

		expect(queryByText(`0 ${ETHEREUM_TOKEN.symbol}`)).not.toBeInTheDocument();
		expect(queryByText(USDC_TOKEN.address)).not.toBeInTheDocument();
	});

	// The classifier decides whether the review enters its ERC20 branch at all, so it is wired in
	// here rather than assumed: a selector that differs only in casing is the same call to the same
	// contract, and used to leave every protection below dormant.
	it.each([ERC20_TRANSFER_HASH, ERC20_TRANSFER_HASH.toUpperCase().replace('0X', '0x')])(
		'should describe a transfer sent with selector %s',
		(selector) => {
			const data = encodeCall({ selector, to: RECIPIENT, value: 1_500_000n });

			const { getByText, queryByText, queryByTestId, getByRole } = render(
				EthWalletConnectSendReview,
				{
					props: {
						...props,
						data,
						destination: USDC_TOKEN.address,
						call: classifyWalletConnectEthCall(data)
					},
					context: mockContext
				}
			);

			expect(getByText(`1.5 ${USDC_SYMBOL}`)).toBeInTheDocument();
			expect(getByText(RECIPIENT)).toBeInTheDocument();

			// The shape the report described: a token transfer wearing a native zero-value send.
			expect(queryByText(`0 ${ETHEREUM_TOKEN.symbol}`)).not.toBeInTheDocument();

			expect(queryByTestId(warningTestId)).not.toBeInTheDocument();
			expect(getByRole('button', { name: en.core.text.approve })).not.toBeDisabled();
		}
	);

	it('should warn and disable approval for a mixed-case transfer whose arguments do not decode', () => {
		const data = `${ERC20_TRANSFER_HASH.toUpperCase().replace('0X', '0x')}deadbeef`;

		const { getByTestId, getByRole } = render(EthWalletConnectSendReview, {
			props: {
				...props,
				data,
				destination: USDC_TOKEN.address,
				call: classifyWalletConnectEthCall(data)
			},
			context: mockContext
		});

		expect(getByTestId(warningTestId)).toBeInTheDocument();
		expect(getByRole('button', { name: en.core.text.approve })).toBeDisabled();
	});

	it('should warn and disable approval for an ERC20 transfer of an unlisted token whose contract does not answer', async () => {
		const data = encodeCall({ selector: ERC20_TRANSFER_HASH, to: RECIPIENT, value: 1_500_000n });

		const { findByTestId, getByRole, getByText } = render(EthWalletConnectSendReview, {
			props: {
				...props,
				call: classifyWalletConnectEthCall(data),
				data,
				destination: UNKNOWN_CONTRACT
			},
			context: mockContext
		});

		await expect(findByTestId(warningTestId)).resolves.toBeInTheDocument();
		expect(getByText(en.send.error.unable_to_retrieve_amount)).toBeInTheDocument();
		expect(getByRole('button', { name: en.core.text.approve })).toBeDisabled();
	});

	describe('a listed token with a scaled UI amount', () => {
		const renderTransfer = () => {
			const data = encodeCall({ selector: ERC20_TRANSFER_HASH, to: RECIPIENT, value: 1_500_000n });

			return render(EthWalletConnectSendReview, {
				props: {
					...props,
					call: classifyWalletConnectEthCall(data),
					data,
					destination: USDC_TOKEN.address
				},
				context: mockContext
			});
		};

		const renderUnlimitedApproval = () => {
			const data = encodeCall({ selector: ERC20_APPROVE_HASH, to: RECIPIENT, value: MAX_UINT_256 });

			return render(EthWalletConnectSendReview, {
				props: {
					...props,
					call: classifyWalletConnectEthCall(data),
					data,
					destination: USDC_TOKEN.address
				},
				context: mockContext
			});
		};

		const fourfold = 4_000_000_000_000_000_000n;

		it('should state the amount in its scaled terms, as its balance is', () => {
			erc20ScaledUiAmountStore.set({ tokenId: USDC_TOKEN.id, multiplier: fourfold });

			const { getByText, queryByText, getByRole } = renderTransfer();

			expect(getByText(`6 ${USDC_SYMBOL}`)).toBeInTheDocument();
			expect(queryByText(`1.5 ${USDC_SYMBOL}`)).not.toBeInTheDocument();
			expect(getByRole('button', { name: en.core.text.approve })).not.toBeDisabled();
			expect(loadErc20ScaledUiAmount).not.toHaveBeenCalled();
		});

		it('should keep an approval of the largest amount unlimited', async () => {
			erc20ScaledUiAmountStore.set({ tokenId: USDC_TOKEN.id, multiplier: fourfold });

			const { findByText } = renderUnlimitedApproval();

			await expect(findByText(`Unlimited ${USDC_SYMBOL}`)).resolves.toBeInTheDocument();
		});

		it('should state a finite approval that scales to the largest amount as a quantity', async () => {
			// At one and a half, (2^257 - 2) / 3 raw scales to exactly 2^256 - 1.
			erc20ScaledUiAmountStore.set({
				tokenId: USDC_TOKEN.id,
				multiplier: 1_500_000_000_000_000_000n
			});

			const data = encodeCall({
				selector: ERC20_APPROVE_HASH,
				to: RECIPIENT,
				value: (2n ** 257n - 2n) / 3n
			});

			const { findByText, queryByText } = render(EthWalletConnectSendReview, {
				props: {
					...props,
					call: classifyWalletConnectEthCall(data),
					data,
					destination: USDC_TOKEN.address
				},
				context: mockContext
			});

			await expect(
				findByText(
					`${formatToken({ value: MAX_UINT_256, unitName: USDC_TOKEN.decimals, displayDecimals: EIGHT_DECIMALS })} ${USDC_SYMBOL}`
				)
			).resolves.toBeInTheDocument();
			expect(queryByText(`Unlimited ${USDC_SYMBOL}`)).not.toBeInTheDocument();
		});

		it('should state a transfer of the largest amount in its scaled terms, as a quantity', () => {
			erc20ScaledUiAmountStore.set({ tokenId: USDC_TOKEN.id, multiplier: fourfold });

			const data = encodeCall({
				selector: ERC20_TRANSFER_HASH,
				to: RECIPIENT,
				value: MAX_UINT_256
			});

			const { getByText, queryByText } = render(EthWalletConnectSendReview, {
				props: {
					...props,
					call: classifyWalletConnectEthCall(data),
					data,
					destination: USDC_TOKEN.address
				},
				context: mockContext
			});

			const stated = (value: bigint) =>
				`${formatToken({ value, unitName: USDC_TOKEN.decimals, displayDecimals: EIGHT_DECIMALS })} ${USDC_SYMBOL}`;

			expect(getByText(stated(MAX_UINT_256 * 4n))).toBeInTheDocument();
			expect(queryByText(stated(MAX_UINT_256))).not.toBeInTheDocument();
			expect(queryByText(`Unlimited ${USDC_SYMBOL}`)).not.toBeInTheDocument();
		});

		it('should read a token not read yet, and hold approval until it is', () => {
			vi.mocked(loadErc20ScaledUiAmount).mockReturnValue(new Promise(() => {}));

			const { getByTestId, queryByText, getByRole } = renderTransfer();

			expect(loadErc20ScaledUiAmount).toHaveBeenCalledExactlyOnceWith({
				token: expect.objectContaining({ address: USDC_TOKEN.address })
			});
			expect(getByTestId('wallet-connect-scaled-ui-amount-loading')).toBeInTheDocument();
			expect(queryByText(`1.5 ${USDC_SYMBOL}`)).not.toBeInTheDocument();
			expect(getByRole('button', { name: en.core.text.approve })).toBeDisabled();
		});

		it('should read a token once while its read is pending, whatever else the store takes', () => {
			vi.mocked(loadErc20ScaledUiAmount).mockReturnValue(new Promise(() => {}));

			renderTransfer();

			// A balance load reads other tokens meanwhile.
			erc20ScaledUiAmountStore.set({ tokenId: USDT_TOKEN.id, multiplier: null });
			flushSync();
			erc20ScaledUiAmountStore.set({ tokenId: USDT_TOKEN.id, multiplier: null });
			flushSync();

			expect(loadErc20ScaledUiAmount).toHaveBeenCalledOnce();
		});

		it('should warn and disable approval when the token cannot be read', async () => {
			vi.mocked(loadErc20ScaledUiAmount).mockRejectedValue(new Error('no multiplier'));

			const { findByTestId, getByRole } = renderTransfer();

			await expect(findByTestId(warningTestId)).resolves.toBeInTheDocument();
			expect(getByRole('button', { name: en.core.text.approve })).toBeDisabled();
		});

		it('should state the amount and allow approval once a later read succeeds', async () => {
			vi.mocked(loadErc20ScaledUiAmount).mockRejectedValue(new Error('no multiplier'));

			const { findByTestId, queryByTestId, getByText, getByRole } = renderTransfer();

			await expect(findByTestId(warningTestId)).resolves.toBeInTheDocument();

			// A balance load reads the token in the meantime.
			erc20ScaledUiAmountStore.set({ tokenId: USDC_TOKEN.id, multiplier: fourfold });

			await waitFor(() => expect(queryByTestId(warningTestId)).not.toBeInTheDocument());

			expect(getByText(`6 ${USDC_SYMBOL}`)).toBeInTheDocument();
			expect(getByRole('button', { name: en.core.text.approve })).not.toBeDisabled();
		});

		describe('a multiplier read longer ago than the balance refresh interval', () => {
			const readLongAgo = () =>
				erc20ScaledUiAmountStore.set({
					tokenId: USDC_TOKEN.id,
					multiplier: fourfold,
					readAt: Date.now() - WALLET_TIMER_INTERVAL_MILLIS
				});

			const readAgainAs = (multiplier: bigint) =>
				vi.mocked(loadErc20ScaledUiAmount).mockImplementation(({ token }) => {
					erc20ScaledUiAmountStore.set({ tokenId: token.id, multiplier });

					return Promise.resolve(multiplier);
				});

			it('should read the token again, and hold approval until it is', () => {
				readLongAgo();
				vi.mocked(loadErc20ScaledUiAmount).mockReturnValue(new Promise(() => {}));

				const { getByTestId, queryByText, getByRole } = renderTransfer();

				expect(loadErc20ScaledUiAmount).toHaveBeenCalledExactlyOnceWith({
					token: expect.objectContaining({ address: USDC_TOKEN.address })
				});
				expect(getByTestId('wallet-connect-scaled-ui-amount-loading')).toBeInTheDocument();
				expect(queryByText(`6 ${USDC_SYMBOL}`)).not.toBeInTheDocument();
				expect(getByRole('button', { name: en.core.text.approve })).toBeDisabled();
			});

			it('should state the amount with the multiplier read again', async () => {
				readLongAgo();
				readAgainAs(2n * fourfold);

				const { findByText, getByRole } = renderTransfer();

				await expect(findByText(`12 ${USDC_SYMBOL}`)).resolves.toBeInTheDocument();
				expect(getByRole('button', { name: en.core.text.approve })).not.toBeDisabled();
			});

			it('should state the amount once the read finds the multiplier unchanged', async () => {
				readLongAgo();
				readAgainAs(fourfold);

				const { findByText, getByRole } = renderTransfer();

				await expect(findByText(`6 ${USDC_SYMBOL}`)).resolves.toBeInTheDocument();
				expect(getByRole('button', { name: en.core.text.approve })).not.toBeDisabled();
			});

			it('should warn and disable approval when the token cannot be read again', async () => {
				readLongAgo();
				vi.mocked(loadErc20ScaledUiAmount).mockRejectedValue(new Error('no multiplier'));

				const { findByTestId, queryByText, getByRole } = renderTransfer();

				await expect(findByTestId(warningTestId)).resolves.toBeInTheDocument();
				expect(queryByText(`6 ${USDC_SYMBOL}`)).not.toBeInTheDocument();
				expect(getByRole('button', { name: en.core.text.approve })).toBeDisabled();
			});

			it('should warn and disable approval when the read answers only after the interval', async () => {
				vi.mocked(loadErc20ScaledUiAmount).mockImplementation(async ({ token }) => {
					await Promise.resolve();

					erc20ScaledUiAmountStore.set({
						tokenId: token.id,
						multiplier: fourfold,
						readAt: Date.now() - WALLET_TIMER_INTERVAL_MILLIS
					});

					return fourfold;
				});

				const { findByTestId, queryByTestId, queryByText, getByRole } = renderTransfer();

				await expect(findByTestId(warningTestId)).resolves.toBeInTheDocument();
				expect(queryByTestId('wallet-connect-scaled-ui-amount-loading')).not.toBeInTheDocument();
				expect(queryByText(`6 ${USDC_SYMBOL}`)).not.toBeInTheDocument();
				expect(getByRole('button', { name: en.core.text.approve })).toBeDisabled();
				expect(loadErc20ScaledUiAmount).toHaveBeenCalledOnce();
			});

			it('should recover once a balance load reads the token again, the multiplier unchanged', async () => {
				readLongAgo();
				vi.mocked(loadErc20ScaledUiAmount).mockRejectedValue(new Error('no multiplier'));

				const { findByTestId, queryByTestId, getByText, getByRole } = renderTransfer();

				await expect(findByTestId(warningTestId)).resolves.toBeInTheDocument();

				erc20ScaledUiAmountStore.set({ tokenId: USDC_TOKEN.id, multiplier: fourfold });

				await waitFor(() => expect(queryByTestId(warningTestId)).not.toBeInTheDocument());

				expect(getByText(`6 ${USDC_SYMBOL}`)).toBeInTheDocument();
				expect(getByRole('button', { name: en.core.text.approve })).not.toBeDisabled();
			});

			it('should recover once its own retry finds the multiplier unchanged', async () => {
				readLongAgo();
				readAgainAs(fourfold);
				vi.mocked(loadErc20ScaledUiAmount).mockRejectedValueOnce(new Error('no multiplier'));

				const { findByTestId, queryByTestId, getByText, getByRole } = renderTransfer();

				await expect(findByTestId(warningTestId)).resolves.toBeInTheDocument();

				// Another token is read, and the review reads the old multiplier again.
				erc20ScaledUiAmountStore.set({ tokenId: USDT_TOKEN.id, multiplier: null });

				await waitFor(() => expect(queryByTestId(warningTestId)).not.toBeInTheDocument());

				expect(loadErc20ScaledUiAmount).toHaveBeenCalledTimes(2);
				expect(getByText(`6 ${USDC_SYMBOL}`)).toBeInTheDocument();
				expect(getByRole('button', { name: en.core.text.approve })).not.toBeDisabled();
			});
		});
	});

	describe('a token OISY does not list', () => {
		const PAXG_ADDRESS = '0x45804880De22913dAFE09f4980848ECE6EcbAf78';

		const renderUnlisted = ({ selector, value }: { selector: string; value: bigint }) => {
			const data = encodeCall({ selector, to: RECIPIENT, value });

			return render(EthWalletConnectSendReview, {
				props: {
					...props,
					call: classifyWalletConnectEthCall(data),
					data,
					destination: PAXG_ADDRESS
				},
				context: mockContext
			});
		};

		beforeEach(() => {
			vi.mocked(loadUnlistedErc20TokenData).mockResolvedValue({
				decimals: 18,
				symbol: 'PAXG',
				balance: 3_000_000_000_000_000_000n
			});
		});

		it('should read the token from its own contract on the network of the request', async () => {
			const { findByTestId } = renderUnlisted({
				selector: ERC20_APPROVE_HASH,
				value: 2_000_000_000_000_000_000n
			});

			await findByTestId(unlistedTestId);

			expect(loadUnlistedErc20TokenData).toHaveBeenCalledExactlyOnceWith({
				address: PAXG_ADDRESS,
				networkId: ETHEREUM_NETWORK.id,
				owner: undefined
			});
		});

		it('should state an approval in the contract decimals, name the token and enable approval', async () => {
			const { findByText, getByText, getByTestId, queryByTestId, getByRole } = renderUnlisted({
				selector: ERC20_APPROVE_HASH,
				value: 2_000_000_000_000_000_000n
			});

			await expect(findByText('2 Unknown token (PAXG)')).resolves.toBeInTheDocument();
			expect(getByText('3 Unknown token (PAXG)')).toBeInTheDocument();
			expect(getByText(en.wallet_connect.text.spender)).toBeInTheDocument();

			expect(getByTestId(unlistedTestId)).toHaveTextContent(
				en.wallet_connect.text.unlisted_erc20_request
			);
			expect(queryByTestId(warningTestId)).not.toBeInTheDocument();
			expect(getByRole('button', { name: en.core.text.approve })).not.toBeDisabled();
		});

		it('should show the token address with its controls in place of the destination', async () => {
			const { findByText, container, queryByText, getByRole } = renderUnlisted({
				selector: ERC20_APPROVE_HASH,
				value: 2_000_000_000_000_000_000n
			});

			await expect(findByText(PAXG_ADDRESS)).resolves.toBeInTheDocument();
			expect(container.querySelector('#token-address')).not.toBeNull();
			expect(container.querySelector('#destination')).toBeNull();
			expect(queryByText(en.send.text.destination)).not.toBeInTheDocument();

			expect(
				getByRole('link', { name: en.tokens.alt.open_token_address_block_explorer })
			).toHaveAttribute('href', `${ETHEREUM_NETWORK.explorerUrl}/token/${PAXG_ADDRESS}`);
		});

		it('should call an approval of the largest amount unlimited', async () => {
			const { findByText } = renderUnlisted({ selector: ERC20_APPROVE_HASH, value: MAX_UINT_256 });

			await expect(findByText('Unlimited Unknown token (PAXG)')).resolves.toBeInTheDocument();
		});

		// An approval of zero is a revocation, so a nonzero one must not round to it.
		it('should state an approval below eight decimals as less than the smallest step, not as zero', async () => {
			const { findByText, queryByText, getByRole } = renderUnlisted({
				selector: ERC20_APPROVE_HASH,
				value: 1_000_000_000n
			});

			await expect(findByText('< 0.00000001 Unknown token (PAXG)')).resolves.toBeInTheDocument();
			expect(queryByText('0 Unknown token (PAXG)')).not.toBeInTheDocument();
			expect(getByRole('button', { name: en.core.text.approve })).not.toBeDisabled();
		});

		it('should state a transfer of a token with a scaled UI amount in its scaled terms', async () => {
			vi.mocked(loadUnlistedErc20TokenData).mockResolvedValue({
				decimals: 18,
				symbol: 'PAXG',
				balance: 12_000_000_000_000_000_000n,
				multiplier: 4_000_000_000_000_000_000n
			});

			const { findByText, queryByText } = renderUnlisted({
				selector: ERC20_TRANSFER_HASH,
				value: 1_500_000_000_000_000_000n
			});

			await expect(findByText('6 Unknown token (PAXG)')).resolves.toBeInTheDocument();
			expect(queryByText('1.5 Unknown token (PAXG)')).not.toBeInTheDocument();
		});

		it('should keep an unlimited approval of a token with a scaled UI amount unlimited', async () => {
			vi.mocked(loadUnlistedErc20TokenData).mockResolvedValue({
				decimals: 18,
				symbol: 'PAXG',
				multiplier: 4_000_000_000_000_000_000n
			});

			const { findByText } = renderUnlisted({ selector: ERC20_APPROVE_HASH, value: MAX_UINT_256 });

			await expect(findByText('Unlimited Unknown token (PAXG)')).resolves.toBeInTheDocument();
		});

		it('should state a transfer to its recipient, with the token address in a row of its own', async () => {
			const { findByText, getByText, container, getByRole } = renderUnlisted({
				selector: ERC20_TRANSFER_HASH,
				value: 1_500_000_000_000_000_000n
			});

			await expect(findByText('1.5 Unknown token (PAXG)')).resolves.toBeInTheDocument();
			expect(getByText(RECIPIENT)).toBeInTheDocument();
			expect(container.querySelector('#token-address')).toHaveTextContent(PAXG_ADDRESS);
			expect(getByRole('button', { name: en.core.text.approve })).not.toBeDisabled();
		});

		// Anybody can deploy a contract that calls itself after a token OISY lists.
		it('should never let the symbol a contract reports stand on its own', async () => {
			vi.mocked(loadUnlistedErc20TokenData).mockResolvedValue({ decimals: 6, symbol: USDC_SYMBOL });

			const { findByText, queryByText } = renderUnlisted({
				selector: ERC20_APPROVE_HASH,
				value: 2_000_000n
			});

			await expect(findByText(`2 Unknown token (${USDC_SYMBOL})`)).resolves.toBeInTheDocument();
			expect(queryByText(`2 ${USDC_SYMBOL}`)).not.toBeInTheDocument();
		});

		it('should name a token whose contract reports no visible symbol with the bare placeholder', async () => {
			vi.mocked(loadUnlistedErc20TokenData).mockResolvedValue({ decimals: 18, symbol: '\u200B' });

			const { findByText } = renderUnlisted({
				selector: ERC20_APPROVE_HASH,
				value: 2_000_000_000_000_000_000n
			});

			await expect(
				findByText(`2 ${en.transaction.text.unknown_token}`)
			).resolves.toBeInTheDocument();
		});

		it('should leave the balance out rather than show zero when the contract did not report it', async () => {
			vi.mocked(loadUnlistedErc20TokenData).mockResolvedValue({ decimals: 18, symbol: 'PAXG' });

			const { findByText, container } = renderUnlisted({
				selector: ERC20_APPROVE_HASH,
				value: 2_000_000_000_000_000_000n
			});

			await findByText('2 Unknown token (PAXG)');

			expect(container.querySelector('#balance')).toBeNull();
		});

		it('should show a spinner and hold approval while the contract is read', () => {
			vi.mocked(loadUnlistedErc20TokenData).mockReturnValue(new Promise(() => {}));

			const { getByTestId, queryByTestId, getByRole } = renderUnlisted({
				selector: ERC20_APPROVE_HASH,
				value: 2_000_000_000_000_000_000n
			});

			expect(getByTestId('wallet-connect-unlisted-erc20-loading')).toBeInTheDocument();
			expect(queryByTestId(warningTestId)).not.toBeInTheDocument();
			expect(queryByTestId(unlistedTestId)).not.toBeInTheDocument();
			expect(getByRole('button', { name: en.core.text.approve })).toBeDisabled();
			expect(getByRole('button', { name: en.core.text.reject })).not.toBeDisabled();
		});

		it('should fall back to the review it cannot state when the read throws', async () => {
			vi.mocked(loadUnlistedErc20TokenData).mockRejectedValue(new Error('unexpected'));

			const { findByTestId, getByRole } = renderUnlisted({
				selector: ERC20_APPROVE_HASH,
				value: 2_000_000_000_000_000_000n
			});

			await expect(findByTestId(warningTestId)).resolves.toBeInTheDocument();
			expect(getByRole('button', { name: en.core.text.approve })).toBeDisabled();
		});

		it('should not read anything for a token OISY lists', () => {
			const data = encodeCall({ selector: ERC20_APPROVE_HASH, to: RECIPIENT, value: 2_000_000n });

			render(EthWalletConnectSendReview, {
				props: {
					...props,
					call: classifyWalletConnectEthCall(data),
					data,
					destination: USDC_TOKEN.address
				},
				context: mockContext
			});

			expect(loadUnlistedErc20TokenData).not.toHaveBeenCalled();
		});

		it('should not read anything for calldata that does not decode', () => {
			const data = `${ERC20_APPROVE_HASH}deadbeef`;

			render(EthWalletConnectSendReview, {
				props: {
					...props,
					call: classifyWalletConnectEthCall(data),
					data,
					destination: PAXG_ADDRESS
				},
				context: mockContext
			});

			expect(loadUnlistedErc20TokenData).not.toHaveBeenCalled();
		});
	});

	it('should warn and disable approval for an ERC20 transfer with undecodable calldata', () => {
		const { getByTestId, getByRole } = render(EthWalletConnectSendReview, {
			props: {
				...props,
				call: classifyWalletConnectEthCall(`${ERC20_TRANSFER_HASH}deadbeef`),
				data: `${ERC20_TRANSFER_HASH}deadbeef`,
				destination: USDC_TOKEN.address
			},
			context: mockContext
		});

		expect(getByTestId(warningTestId)).toBeInTheDocument();
		expect(getByRole('button', { name: en.core.text.approve })).toBeDisabled();
	});

	it('should keep rendering the token, the spender and the amount of an ERC20 approve', async () => {
		const data = encodeCall({ selector: ERC20_APPROVE_HASH, to: RECIPIENT, value: 2_000_000n });

		const { findByText, getByText, queryByTestId, getByRole } = render(EthWalletConnectSendReview, {
			props: {
				...props,
				call: classifyWalletConnectEthCall(data),
				data,
				destination: USDC_TOKEN.address
			},
			context: mockContext
		});

		await expect(findByText(`2 ${USDC_SYMBOL}`)).resolves.toBeInTheDocument();
		expect(getByText(en.wallet_connect.text.spender)).toBeInTheDocument();

		expect(queryByTestId(warningTestId)).not.toBeInTheDocument();
		expect(getByRole('button', { name: en.core.text.approve })).not.toBeDisabled();
	});

	// `approve` is the same call on an NFT collection, and a contract can be both a token and a
	// collection. On one, the amount can name an NFT, which the approval then hands over whole.
	describe('an approval whose amount names an NFT', () => {
		const loadingTestId = 'wallet-connect-nft-approval-loading';

		const renderApproval = ({
			destination = USDC_TOKEN.address,
			value = 1n
		}: { destination?: string; value?: bigint } = {}) => {
			const data = encodeCall({ selector: ERC20_APPROVE_HASH, to: RECIPIENT, value });

			return render(EthWalletConnectSendReview, {
				props: {
					...props,
					call: classifyWalletConnectEthCall(data),
					data,
					destination
				},
				context: mockContext
			});
		};

		it('should ask the contract whether the amount names one of its NFTs', async () => {
			const { getByRole } = renderApproval({ value: 2_000_000n });

			await waitFor(() =>
				expect(getByRole('button', { name: en.core.text.approve })).not.toBeDisabled()
			);

			expect(isErc721Approval).toHaveBeenCalledExactlyOnceWith({
				networkId: ETHEREUM_NETWORK.id,
				address: USDC_TOKEN.address,
				tokenId: 2_000_000n
			});
		});

		it('should hold approval until the contract answers', () => {
			vi.mocked(isErc721Approval).mockReturnValue(new Promise(() => {}));

			const { getByTestId, queryByTestId, getByRole } = renderApproval();

			expect(getByTestId(loadingTestId)).toBeInTheDocument();
			expect(queryByTestId(warningTestId)).not.toBeInTheDocument();
			expect(getByRole('button', { name: en.core.text.approve })).toBeDisabled();
		});

		it('should not state an amount and disable approval for a listed token', async () => {
			vi.mocked(isErc721Approval).mockResolvedValue(true);

			const { findByTestId, getByText, queryByTestId, getByRole } = renderApproval();

			await expect(findByTestId(warningTestId)).resolves.toBeInTheDocument();
			expect(queryByTestId(loadingTestId)).not.toBeInTheDocument();
			expect(getByText(en.send.error.unable_to_retrieve_amount)).toBeInTheDocument();
			expect(getByRole('button', { name: en.core.text.approve })).toBeDisabled();
		});

		it('should not state an amount and disable approval for a token OISY does not list', async () => {
			vi.mocked(loadUnlistedErc20TokenData).mockResolvedValue({
				decimals: 18,
				symbol: 'HYBRID',
				balance: 1_000_000_000_000_000_000n
			});
			vi.mocked(isErc721Approval).mockResolvedValue(true);

			const { findByTestId, getByText, getByRole } = renderApproval({
				destination: UNKNOWN_CONTRACT
			});

			await expect(findByTestId(warningTestId)).resolves.toBeInTheDocument();
			expect(getByText(en.send.error.unable_to_retrieve_amount)).toBeInTheDocument();
			expect(getByRole('button', { name: en.core.text.approve })).toBeDisabled();

			expect(isErc721Approval).toHaveBeenCalledExactlyOnceWith({
				networkId: ETHEREUM_NETWORK.id,
				address: UNKNOWN_CONTRACT,
				tokenId: 1n
			});
		});

		it('should disable approval when the contract could not be asked', async () => {
			vi.mocked(isErc721Approval).mockRejectedValue(new Error('timeout'));

			const { findByTestId, getByText, getByRole } = renderApproval();

			await expect(findByTestId(warningTestId)).resolves.toBeInTheDocument();
			expect(getByText(en.send.error.unable_to_retrieve_amount)).toBeInTheDocument();
			expect(getByRole('button', { name: en.core.text.approve })).toBeDisabled();
		});

		it.each([ERC20_TRANSFER_HASH, ERC20_INCREASE_ALLOWANCE_HASH, ERC20_DECREASE_ALLOWANCE_HASH])(
			'should not ask for selector %s',
			(selector) => {
				const data = encodeCall({ selector, to: RECIPIENT, value: 1n });

				const { queryByTestId } = render(EthWalletConnectSendReview, {
					props: {
						...props,
						call: classifyWalletConnectEthCall(data),
						data,
						destination: USDC_TOKEN.address
					},
					context: mockContext
				});

				expect(queryByTestId(loadingTestId)).not.toBeInTheDocument();
				expect(isErc721Approval).not.toHaveBeenCalled();
			}
		);
	});

	describe('setApprovalForAll', () => {
		const OPERATOR = '0x1F98431c8aD98523631AE4a59f267346ea31F984';
		const COLLECTION = '0xBC4CA0EdA7647A8aB7C2061c2E118A18a936f13D';

		const grantTestId = 'wallet-connect-approval-for-all';
		const unverifiableTestId = 'wallet-connect-unverifiable-approval-for-all-warning';

		const renderSetApprovalForAll = ({ data, amount = ZERO }: { data: string; amount?: bigint }) =>
			render(EthWalletConnectSendReview, {
				props: {
					...props,
					amount,
					call: classifyWalletConnectEthCall(data),
					data,
					destination: COLLECTION
				},
				context: mockContext
			});

		it('should never summarize an operator grant as a native zero-value send', () => {
			const { queryByText } = renderSetApprovalForAll({
				data: encodeSetApprovalForAll({ operator: OPERATOR, approved: true })
			});

			expect(queryByText(`0 ${ETHEREUM_TOKEN.symbol}`)).not.toBeInTheDocument();
			expect(queryByText(en.core.text.amount)).not.toBeInTheDocument();
			expect(queryByText(en.send.text.balance)).not.toBeInTheDocument();
		});

		it('should render the operator, the collection and what the grant authorizes', () => {
			const { getByText, getByTestId, getByRole } = renderSetApprovalForAll({
				data: encodeSetApprovalForAll({ operator: OPERATOR, approved: true })
			});

			expect(getByText(en.wallet_connect.text.operator)).toBeInTheDocument();
			expect(getByText(OPERATOR)).toBeInTheDocument();
			expect(getByText(COLLECTION)).toBeInTheDocument();

			expect(getByTestId(grantTestId)).toHaveTextContent(
				en.wallet_connect.text.approval_for_all_grant
			);

			expect(getByRole('button', { name: en.core.text.approve })).not.toBeDisabled();
		});

		it('should describe a revocation as a revocation rather than as a grant', () => {
			const { getByTestId } = renderSetApprovalForAll({
				data: encodeSetApprovalForAll({ operator: OPERATOR, approved: false })
			});

			expect(getByTestId(grantTestId)).toHaveTextContent(
				en.wallet_connect.text.approval_for_all_revoke
			);
		});

		it('should still show native value the grant carries alongside it', () => {
			const { getByText } = renderSetApprovalForAll({
				data: encodeSetApprovalForAll({ operator: OPERATOR, approved: true }),
				amount: 1_000_000_000_000_000_000n
			});

			expect(getByText(`1 ${ETHEREUM_TOKEN.symbol}`)).toBeInTheDocument();
		});

		it('should warn and disable approval when the operator cannot be decoded', () => {
			const { getByTestId, queryByTestId, getByRole } = renderSetApprovalForAll({
				data: `${ERC_SET_APPROVAL_FOR_ALL_HASH}deadbeef`
			});

			expect(getByTestId(unverifiableTestId)).toBeInTheDocument();
			expect(queryByTestId(grantTestId)).not.toBeInTheDocument();

			expect(getByRole('button', { name: en.core.text.approve })).toBeDisabled();
		});
	});

	describe('increaseAllowance / decreaseAllowance', () => {
		const SPENDER = '0x1F98431c8aD98523631AE4a59f267346ea31F984';

		const deltaTestId = 'wallet-connect-allowance-delta';

		const renderAllowanceDelta = ({
			selector,
			value,
			destination = USDC_TOKEN.address
		}: {
			selector: string;
			value: bigint;
			destination?: string;
		}) => {
			const data = encodeCall({ selector, to: SPENDER, value });

			return render(EthWalletConnectSendReview, {
				props: { ...props, call: classifyWalletConnectEthCall(data), data, destination },
				context: mockContext
			});
		};

		// The report: `increaseAllowance` was recognised by nothing, so the review described a
		// zero-value send of ETH to the token contract while the calldata granted an allowance.
		it('should never summarize an allowance increase as a native zero-value send', () => {
			const { queryByText, getByText } = renderAllowanceDelta({
				selector: ERC20_INCREASE_ALLOWANCE_HASH,
				value: MAX_UINT_256
			});

			expect(queryByText(`0 ${ETHEREUM_TOKEN.symbol}`)).not.toBeInTheDocument();
			expect(queryByText(USDC_TOKEN.address)).toBeInTheDocument();
			expect(getByText(en.wallet_connect.text.spender)).toBeInTheDocument();
			expect(getByText(SPENDER)).toBeInTheDocument();
		});

		it('should name the token and call an unlimited increase unlimited', () => {
			const { getByText, getByTestId } = renderAllowanceDelta({
				selector: ERC20_INCREASE_ALLOWANCE_HASH,
				value: MAX_UINT_256
			});

			expect(getByText(`Unlimited ${USDC_SYMBOL}`)).toBeInTheDocument();
			expect(getByTestId(deltaTestId)).toHaveTextContent(en.wallet_connect.text.allowance_increase);
		});

		it('should render the decoded delta of a bounded increase', () => {
			const { getByText } = renderAllowanceDelta({
				selector: ERC20_INCREASE_ALLOWANCE_HASH,
				value: 2_000_000n
			});

			expect(getByText(`2 ${USDC_SYMBOL}`)).toBeInTheDocument();
		});

		it('should describe a decrease as a decrease rather than as a grant', () => {
			const { getByTestId } = renderAllowanceDelta({
				selector: ERC20_DECREASE_ALLOWANCE_HASH,
				value: 2_000_000n
			});

			expect(getByTestId(deltaTestId)).toHaveTextContent(en.wallet_connect.text.allowance_decrease);
		});

		it('should warn and disable approval for an allowance delta on an unlisted token whose contract does not answer', async () => {
			const { findByTestId, getByRole } = renderAllowanceDelta({
				selector: ERC20_INCREASE_ALLOWANCE_HASH,
				value: MAX_UINT_256,
				destination: UNKNOWN_CONTRACT
			});

			await expect(findByTestId(warningTestId)).resolves.toBeInTheDocument();
			expect(getByRole('button', { name: en.core.text.approve })).toBeDisabled();
		});

		it('should state an unlimited increase on an unlisted token in the token the contract reports', async () => {
			vi.mocked(loadUnlistedErc20TokenData).mockResolvedValue({ decimals: 18, symbol: 'PAXG' });

			const { findByText, getByTestId, getByRole, queryByTestId } = renderAllowanceDelta({
				selector: ERC20_INCREASE_ALLOWANCE_HASH,
				value: MAX_UINT_256,
				destination: UNKNOWN_CONTRACT
			});

			await expect(findByText('Unlimited Unknown token (PAXG)')).resolves.toBeInTheDocument();

			// What the call authorizes is still stated, beside the notice about the token.
			expect(getByTestId(deltaTestId)).toHaveTextContent(en.wallet_connect.text.allowance_increase);
			expect(getByTestId(unlistedTestId)).toBeInTheDocument();
			expect(queryByTestId(warningTestId)).not.toBeInTheDocument();
			expect(getByRole('button', { name: en.core.text.approve })).not.toBeDisabled();
		});

		it('should state a decrease on an unlisted token in the token the contract reports', async () => {
			vi.mocked(loadUnlistedErc20TokenData).mockResolvedValue({ decimals: 18, symbol: 'PAXG' });

			const { findByText, getByTestId, getByRole, queryByTestId } = renderAllowanceDelta({
				selector: ERC20_DECREASE_ALLOWANCE_HASH,
				value: 2_000_000_000_000_000_000n,
				destination: UNKNOWN_CONTRACT
			});

			await expect(findByText('2 Unknown token (PAXG)')).resolves.toBeInTheDocument();

			expect(getByTestId(deltaTestId)).toHaveTextContent(en.wallet_connect.text.allowance_decrease);
			expect(getByTestId(unlistedTestId)).toBeInTheDocument();
			expect(queryByTestId(warningTestId)).not.toBeInTheDocument();
			expect(getByRole('button', { name: en.core.text.approve })).not.toBeDisabled();
		});

		it('should warn and disable approval when the spender cannot be decoded', () => {
			const data = `${ERC20_INCREASE_ALLOWANCE_HASH}deadbeef`;

			const { getByTestId, getByRole } = render(EthWalletConnectSendReview, {
				props: {
					...props,
					call: classifyWalletConnectEthCall(data),
					data,
					destination: USDC_TOKEN.address
				},
				context: mockContext
			});

			expect(getByTestId(warningTestId)).toBeInTheDocument();
			expect(getByRole('button', { name: en.core.text.approve })).toBeDisabled();
		});
	});

	describe('calldata OISY cannot read', () => {
		// Uniswap Permit2 `approve`, one of the selectors that would have been the next report.
		const PERMIT2_APPROVE_HASH = '0x87517c45';

		const unknownTestId = 'wallet-connect-unknown-call';

		const renderUnknownCall = ({ data, amount = ZERO }: { data: string; amount?: bigint }) =>
			render(EthWalletConnectSendReview, {
				props: {
					...props,
					amount,
					call: classifyWalletConnectEthCall(data),
					data,
					destination: UNKNOWN_CONTRACT
				},
				context: mockContext
			});

		// The whole point of the change: this must hold for every selector nobody has considered,
		// not only for the ones that have been reported.
		it('should never summarize an unreadable call as a native zero-value send', () => {
			const { queryByText, getByTestId } = renderUnknownCall({
				data: `${PERMIT2_APPROVE_HASH}deadbeef`
			});

			expect(queryByText(`0 ${ETHEREUM_TOKEN.symbol}`)).not.toBeInTheDocument();
			expect(queryByText(en.core.text.amount)).not.toBeInTheDocument();
			expect(queryByText(en.send.text.balance)).not.toBeInTheDocument();

			expect(getByTestId(unknownTestId)).toHaveTextContent(en.wallet_connect.text.unknown_call);
		});

		it('should name the function it could not decode', async () => {
			const { getByText, getByRole } = renderUnknownCall({
				data: `${PERMIT2_APPROVE_HASH}deadbeef`
			});

			await fireEvent.click(getByRole('button', { name: en.wallet_connect.text.tab_raw_data }));

			expect(getByText(en.wallet_connect.text.methods)).toBeInTheDocument();
			expect(getByText(PERMIT2_APPROVE_HASH)).toBeInTheDocument();
		});

		it('should treat calldata too short to carry a selector as unreadable, and name none', async () => {
			const { getByTestId, getByText, getByRole } = renderUnknownCall({ data: '0xab' });

			expect(getByTestId(unknownTestId)).toBeInTheDocument();

			await fireEvent.click(getByRole('button', { name: en.wallet_connect.text.tab_raw_data }));

			expect(getByText(en.wallet_connect.text.method_without_selector)).toBeInTheDocument();
		});

		// A batch names its own wrapper and nothing else, so the wrapper alone answers "what does
		// this call?" with a name that describes neither the approve nor the swap inside it.
		// Depth is what the list indents by, so a call two levels down must not sit at the same
		// indent as a direct member of the wrapper.
		it('should indent a batched call by how deep it actually sits', async () => {
			const inner = encodeCall({
				selector: ERC20_APPROVE_HASH,
				to: RECIPIENT,
				value: MAX_UINT_256
			});

			const nested = `${MULTICALL_HASH}${AbiCoder.defaultAbiCoder()
				.encode(['bytes[]'], [[inner]])
				.slice(2)}`;

			const data = `${MULTICALL_HASH}${AbiCoder.defaultAbiCoder()
				.encode(['bytes[]'], [[nested]])
				.slice(2)}`;

			const { getByRole, container } = renderUnknownCall({ data });

			await fireEvent.click(getByRole('button', { name: en.wallet_connect.text.tab_raw_data }));

			const indents = [...container.querySelectorAll('#methods li')].map(
				(li) => (li as HTMLElement).style.paddingLeft
			);

			expect(indents).toEqual(['0rem', '1rem', '2rem']);
		});

		it('should list the calls batched inside a multicall, not only the wrapper', async () => {
			const inner = [
				encodeCall({ selector: ERC20_APPROVE_HASH, to: RECIPIENT, value: MAX_UINT_256 }),
				encodeCall({ selector: PERMIT2_APPROVE_HASH, to: RECIPIENT, value: 1n })
			];

			const data = `${MULTICALL_HASH}${AbiCoder.defaultAbiCoder()
				.encode(['bytes[]'], [inner])
				.slice(2)}`;

			const { getByText, getByRole } = renderUnknownCall({ data });

			await fireEvent.click(getByRole('button', { name: en.wallet_connect.text.tab_raw_data }));

			expect(getByText(MULTICALL_HASH)).toBeInTheDocument();
			expect(getByText(ERC20_APPROVE_HASH)).toBeInTheDocument();
			expect(getByText(PERMIT2_APPROVE_HASH)).toBeInTheDocument();
		});

		it('should still show native value an unreadable call carries alongside it', () => {
			const { getByText } = renderUnknownCall({
				data: `${PERMIT2_APPROVE_HASH}deadbeef`,
				amount: 1_000_000_000_000_000_000n
			});

			expect(getByText(`1 ${ETHEREUM_TOKEN.symbol}`)).toBeInTheDocument();
		});

		// The notice states what OISY could not establish and leaves the decision with the user, once
		// they confirm they understand it. Blocking every selector OISY has never decoded would take
		// most dApps offline.
		it('should hold approval until the user confirms it', async () => {
			const { getByTestId, getByRole, getByLabelText } = renderUnknownCall({
				data: `${PERMIT2_APPROVE_HASH}deadbeef`
			});

			expect(getByTestId(unknownTestId)).toBeInTheDocument();
			expect(getByRole('button', { name: en.core.text.approve })).toBeDisabled();

			await fireEvent.click(getByLabelText(en.wallet_connect.text.unread_programs_acknowledge));

			expect(getByRole('button', { name: en.core.text.approve })).not.toBeDisabled();
		});

		// A warning the user has to go looking for is one they can miss. Every message box sits above
		// the tabs, so switching to the raw data does not take the warning off the screen.
		it('should keep the warning visible on both tabs', async () => {
			const { getByTestId, getByRole } = renderUnknownCall({
				data: `${PERMIT2_APPROVE_HASH}deadbeef`
			});

			expect(getByTestId(unknownTestId)).toBeInTheDocument();

			await fireEvent.click(getByRole('button', { name: en.wallet_connect.text.tab_raw_data }));

			expect(getByTestId(unknownTestId)).toBeInTheDocument();
		});

		it('should not warn about a request that carries no calldata at all', () => {
			const { queryByTestId, getByRole } = render(EthWalletConnectSendReview, {
				props: {
					...props,
					amount: 1_000_000_000_000_000_000n,
					call: classifyWalletConnectEthCall('0x'),
					data: '0x',
					destination: RECIPIENT
				},
				context: mockContext
			});

			expect(queryByTestId(unknownTestId)).not.toBeInTheDocument();
			expect(getByRole('button', { name: en.core.text.approve })).not.toBeDisabled();
		});
	});

	describe('Uniswap swaps', () => {
		const OTHER = '0x96329840d29ab4ac4A324cA0B01F64EAE7aA7a6a';

		const inAnHour = () => BigInt(Math.floor(Date.now() / 1000) + 60 * 60);

		const renderSwapWithValue = ({ data, value }: { data: string; value: bigint }) =>
			render(EthWalletConnectSendReview, {
				props: {
					...props,
					// The classifier the modal uses, so every case reaches the branch production reaches.
					call: classifyWalletConnectEthSendTransaction({
						to: mockUniswapRouter,
						data,
						networkId: BASE_NETWORK.id,
						minterInfo: undefined,
						principal: mockPrincipal,
						chainId: BASE_NETWORK.chainId,
						value,
						wallet: mockUniswapWallet,
						nativeToken: BASE_ETH_TOKEN,
						tokens: [BASE_EURC_TOKEN, BASE_USDC_TOKEN]
					}),
					data,
					destination: mockUniswapRouter,
					sourceNetwork: BASE_NETWORK
				},
				context: mockContext
			});

		const renderSwap = (data: string) => renderSwapWithValue({ data, value: ZERO });

		it('should state the amounts of a token with a scaled UI amount in its scaled terms', () => {
			erc20ScaledUiAmountStore.set({
				tokenId: BASE_USDC_TOKEN.id,
				multiplier: 2_000_000_000_000_000_000n
			});

			const { container } = renderSwap(encodeUniswapEurcToUsdc({ deadline: inAnHour() }));

			expect(container.querySelector('#swap-pay')).toHaveTextContent('1 EURC');
			expect(container.querySelector('#swap-receive')).toHaveTextContent('2.175614 USDC');
		});

		it('should state no amounts of the swap, only its fee, when a token cannot be read', async () => {
			vi.mocked(loadErc20ScaledUiAmount).mockRejectedValue(new Error('no multiplier'));

			const { findByTestId, getByRole, container } = renderSwap(
				encodeUniswapEurcToUsdc({ deadline: inAnHour() })
			);

			await expect(
				findByTestId('wallet-connect-unverifiable-erc20-warning')
			).resolves.toBeInTheDocument();

			expect(container.querySelector('#swap-pay')).not.toBeInTheDocument();
			expect(container.querySelector('#swap-receive')).not.toBeInTheDocument();
			expect(getByRole('group', { name: en.fee.text.fee })).toBeInTheDocument();
			expect(getByRole('button', { name: en.core.text.approve })).toBeDisabled();
		});

		it('should state what the swap pays, what it receives at least and until when', () => {
			const deadline = inAnHour();

			const { getByText, queryByTestId, getByRole, container } = renderSwap(
				encodeUniswapEurcToUsdc({ deadline })
			);

			expect(container.querySelector('#swap-pay')).toHaveTextContent('1 EURC');
			expect(getByText(en.wallet_connect.text.swap_pay_at_most)).toBeInTheDocument();
			expect(container.querySelector('#swap-receive')).toHaveTextContent('1.087807 USDC');
			expect(container.querySelector('#swap-deadline')).toHaveTextContent(
				formatSecondsToDate({ seconds: Number(deadline) })
			);
			expect(
				getByText(replacePlaceholders(en.wallet_connect.text.swap_router, { $version: '2.1.2' }))
			).toBeInTheDocument();

			expect(container.querySelector('#swap-recipient')).not.toBeInTheDocument();
			expect(queryByTestId('wallet-connect-unknown-call')).not.toBeInTheDocument();
			expect(queryByTestId('wallet-connect-swap-recipient')).not.toBeInTheDocument();
			expect(queryByTestId('wallet-connect-swap-no-minimum')).not.toBeInTheDocument();
			expect(queryByTestId('wallet-connect-swap-expired')).not.toBeInTheDocument();

			expect(getByRole('button', { name: en.core.text.approve })).not.toBeDisabled();
		});

		it('should name the recipient of tokens that go to another address, and say so', () => {
			const { getByTestId, container, getByRole } = renderSwap(
				encodeUniswapEurcToUsdc({ recipient: OTHER, deadline: inAnHour() })
			);

			expect(getByTestId('wallet-connect-swap-recipient')).toHaveTextContent(
				en.wallet_connect.text.swap_recipient_not_wallet
			);
			expect(container.querySelector('#swap-recipient')).toHaveTextContent(OTHER);
			expect(getByRole('button', { name: en.core.text.approve })).not.toBeDisabled();
		});

		it('should say so when the swap guarantees no minimum', () => {
			const { getByTestId, getByRole } = renderSwap(
				encodeUniswapEurcToUsdc({ amountOutMin: ZERO, deadline: inAnHour() })
			);

			expect(getByTestId('wallet-connect-swap-no-minimum')).toHaveTextContent(
				en.wallet_connect.text.swap_no_minimum
			);
			expect(getByRole('button', { name: en.core.text.approve })).not.toBeDisabled();
		});

		it('should say so when the swap has expired', () => {
			const { getByTestId, getByRole } = renderSwap(
				encodeUniswapEurcToUsdc({ deadline: BigInt(Math.floor(Date.now() / 1000) - 60) })
			);

			expect(getByTestId('wallet-connect-swap-expired')).toHaveTextContent(
				en.wallet_connect.text.swap_expired
			);
			expect(getByRole('button', { name: en.core.text.approve })).not.toBeDisabled();
		});

		it('should state a swap without a deadline as such', () => {
			const { container, queryByTestId } = renderSwap(encodeUniswapEurcToUsdc({ deadline: null }));

			expect(container.querySelector('#swap-deadline')).toHaveTextContent(
				en.wallet_connect.text.swap_no_deadline
			);
			expect(queryByTestId('wallet-connect-swap-expired')).not.toBeInTheDocument();
		});

		it('should state the most an exact-output swap pays', () => {
			const { container, getByText } = renderSwap(
				encodeUniswapExecute({
					commands: [
						encodeUniswapV3Swap({
							exactInput: false,
							amount: 1_087_807n,
							amountLimit: 1_010_000n
						})
					],
					deadline: inAnHour()
				})
			);

			expect(getByText(en.wallet_connect.text.swap_pay_at_most)).toBeInTheDocument();
			expect(container.querySelector('#swap-pay')).toHaveTextContent('1.01 EURC');
		});

		it('should state what the wallet transfers in to swap as what it pays', () => {
			const { container, getByText } = renderSwap(
				encodeUniswapExecute({
					commands: [
						encodeUniswapCommand({
							type: UNISWAP_COMMANDS.PERMIT2_TRANSFER_FROM,
							types: ['address', 'address', 'uint160'],
							values: [BASE_EURC_TOKEN.address, UNISWAP_RECIPIENT_ROUTER, 1_000_000n]
						}),
						encodeUniswapV3Swap({
							amount: 1_000_000n,
							amountLimit: 1_087_807n,
							payerIsUser: false
						})
					],
					deadline: inAnHour()
				})
			);

			expect(getByText(en.wallet_connect.text.swap_pay)).toBeInTheDocument();
			expect(container.querySelector('#swap-pay')).toHaveTextContent('1 EURC');
		});

		it('should state the allowance the swap grants, with when it ends', () => {
			const expiration = 1_795_682_829n;

			const { container } = renderSwap(
				encodeUniswapExecute({
					commands: [
						encodeUniswapPermit({ expiration }),
						encodeUniswapV3Swap({ amount: 1_000_000n, amountLimit: 1_087_807n })
					],
					deadline: inAnHour()
				})
			);

			expect(container.querySelector('#swap-allowance')).toHaveTextContent(
				replacePlaceholders(en.wallet_connect.text.swap_allowance_unlimited, {
					$symbol: 'EURC',
					$date: formatSecondsToDate({ seconds: Number(expiration) })
				})
			);
		});

		it('should state each fee the swap pays out, with who gets it', () => {
			const { container } = renderSwap(
				encodeUniswapExecute({
					commands: [
						encodeUniswapV3Swap({
							recipient: UNISWAP_RECIPIENT_ROUTER,
							amount: 1_000_000n,
							amountLimit: ZERO
						}),
						encodeUniswapCommand({
							type: UNISWAP_COMMANDS.PAY_PORTION,
							types: ['address', 'address', 'uint256'],
							values: [BASE_USDC_TOKEN.address, OTHER, 25n]
						}),
						encodeUniswapSweep({ amountMin: 1_080_000n })
					],
					deadline: inAnHour()
				})
			);

			const fee = container.querySelector('#swap-app-fee-0');

			expect(fee).toHaveTextContent(
				replacePlaceholders(en.wallet_connect.text.swap_app_fee_share, {
					$share: '0.25%',
					$symbol: 'USDC'
				})
			);
			expect(fee).toHaveTextContent(OTHER);
		});

		// As 0%, a share too small for the precision shown would read as no fee, though the router pays
		// it.
		it.each([
			{ portion: 400_000_000_000n, share: '< 0.0001%' },
			{ portion: 500_000_000_000n, share: '0.0001%' },
			{ portion: ZERO, share: '0%' }
		])('should state a share of $portion in 10^18 as $share', ({ portion, share }) => {
			const { container } = renderSwap(
				encodeUniswapExecute({
					commands: [
						encodeUniswapV3Swap({
							recipient: UNISWAP_RECIPIENT_ROUTER,
							amount: 1_000_000n,
							amountLimit: ZERO
						}),
						encodeUniswapCommand({
							type: UNISWAP_COMMANDS.PAY_PORTION_FULL_PRECISION,
							types: ['address', 'address', 'uint256'],
							values: [BASE_USDC_TOKEN.address, OTHER, portion]
						}),
						encodeUniswapSweep({ amountMin: 1_080_000n })
					],
					deadline: inAnHour()
				})
			);

			// The whole text: "0.0001%" is part of "< 0.0001%".
			expect(container.querySelector('#swap-app-fee-0 span')?.textContent).toBe(
				replacePlaceholders(en.wallet_connect.text.swap_app_fee_share, {
					$share: share,
					$symbol: 'USDC'
				})
			);
		});

		// Rounded to eight decimals, an 18-decimal amount could read as less than the wallet pays or as
		// more than the minimum the router enforces.
		describe('an 18-decimal amount', () => {
			const BASE_WETH = '0x4200000000000000000000000000000000000006';

			it('should state a payment in full', () => {
				const value = 1_000_000_004_999_999_999n;

				const { container } = renderSwapWithValue({
					data: encodeUniswapExecute({
						commands: [
							encodeUniswapCommand({
								type: UNISWAP_COMMANDS.WRAP_ETH,
								types: ['address', 'uint256'],
								values: [UNISWAP_RECIPIENT_ROUTER, value]
							}),
							encodeUniswapV3Swap({
								amount: value,
								amountLimit: 1_087_807n,
								tokens: [BASE_WETH, BASE_USDC_TOKEN.address],
								payerIsUser: false
							})
						],
						deadline: inAnHour()
					}),
					value
				});

				expect(container.querySelector('#swap-pay')).toHaveTextContent('1.000000004999999999 ETH');
			});

			it('should state a minimum in full', () => {
				const { container } = renderSwap(
					encodeUniswapExecute({
						commands: [
							encodeUniswapV3Swap({
								recipient: UNISWAP_RECIPIENT_ROUTER,
								amount: 1_000_000n,
								amountLimit: ZERO,
								tokens: [BASE_EURC_TOKEN.address, BASE_WETH]
							}),
							encodeUniswapCommand({
								type: UNISWAP_COMMANDS.UNWRAP_WETH,
								types: ['address', 'uint256'],
								values: [mockUniswapWallet, 1_000_000_005_000_000_000n]
							})
						],
						deadline: inAnHour()
					})
				);

				expect(container.querySelector('#swap-receive')).toHaveTextContent('1.000000005 ETH');
			});
		});

		// Rounded to four decimals, either would read as less than the router may spend or pays.
		it('should state a finite allowance in full', () => {
			const expiration = 1_795_682_829n;

			const { container } = renderSwap(
				encodeUniswapExecute({
					commands: [
						encodeUniswapPermit({ amount: 1_234_540n, expiration }),
						encodeUniswapV3Swap({ amount: 1_000_000n, amountLimit: 1_087_807n })
					],
					deadline: inAnHour()
				})
			);

			expect(container.querySelector('#swap-allowance')).toHaveTextContent(
				replacePlaceholders(en.wallet_connect.text.swap_allowance_amount, {
					$amount: '1.23454',
					$symbol: 'EURC',
					$date: formatSecondsToDate({ seconds: Number(expiration) })
				})
			);
		});

		it('should state a fee of a stated amount in full', () => {
			const { container } = renderSwap(
				encodeUniswapExecute({
					commands: [
						encodeUniswapV3Swap({
							recipient: UNISWAP_RECIPIENT_ROUTER,
							amount: 1_000_000n,
							amountLimit: ZERO
						}),
						encodeUniswapCommand({
							type: UNISWAP_COMMANDS.TRANSFER,
							types: ['address', 'address', 'uint256'],
							values: [BASE_USDC_TOKEN.address, OTHER, 12_000_049n]
						}),
						encodeUniswapSweep({ amountMin: 1_080_000n })
					],
					deadline: inAnHour()
				})
			);

			expect(container.querySelector('#swap-app-fee-0 span')?.textContent).toBe('12.000049 USDC');
		});
	});

	describe('ckETH helper contract deposits', () => {
		// The ckETH helper contract on Ethereum mainnet, as the minter returns it.
		const CKETH_HELPER = '0x7574eB42cA208A4f6960ECCAfDF186D627dCC175';

		const conversionTestId = 'wallet-connect-cketh-deposit';
		const refusedTestId = 'wallet-connect-cketh-deposit-refused';
		const unconfirmedTestId = 'wallet-connect-cketh-helper-unconfirmed';
		const unknownTestId = 'wallet-connect-unknown-call';

		const encodeDeposit = (principal: Principal): string =>
			new Interface(CKETH_ABI).encodeFunctionData('deposit', [
				encodePrincipalToEthAddress(principal)
			]);

		const minterInfo = {
			data: { ...mockCkMinterInfo, eth_helper_contract_address: toNullable(CKETH_HELPER) },
			certified: true
		};

		const renderDeposit = ({
			data,
			to = CKETH_HELPER,
			unconfirmed = false
		}: {
			data: string;
			to?: string;
			unconfirmed?: boolean;
		}) =>
			render(EthWalletConnectSendReview, {
				props: {
					...props,
					amount: 1_000_000_000_000_000_000n,
					// The classifier the modal uses, so every case reaches the branch production reaches.
					call: classifyWalletConnectEthSendTransaction({
						to,
						data,
						networkId: ETHEREUM_NETWORK.id,
						minterInfo: unconfirmed ? undefined : minterInfo,
						principal: mockPrincipal,
						chainId: ETHEREUM_NETWORK.chainId,
						value: 1_000_000_000_000_000_000n,
						wallet: mockUniswapWallet,
						nativeToken: ETHEREUM_TOKEN,
						tokens: []
					}),
					data,
					destination: to,
					targetNetwork: ICP_NETWORK
				},
				context: mockContext
			});

		it('should review a deposit to the principal of the user as a conversion to it', () => {
			const { getByTestId, queryByTestId, getByText, container, getByRole } = renderDeposit({
				data: encodeDeposit(mockPrincipal)
			});

			expect(getByTestId(conversionTestId)).toHaveTextContent(en.wallet_connect.text.cketh_deposit);
			expect(queryByTestId(unknownTestId)).not.toBeInTheDocument();
			expect(queryByTestId(refusedTestId)).not.toBeInTheDocument();

			expect(container.querySelector('#cketh-deposit-principal')).toHaveTextContent(
				mockPrincipal.toText()
			);
			expect(getByText(en.wallet_connect.text.cketh_deposit_principal)).toBeInTheDocument();

			expect(getByText(`1 ${ETHEREUM_TOKEN.symbol}`)).toBeInTheDocument();
			expect(container.querySelector('#destination-network')).toHaveTextContent(ICP_NETWORK.name);

			expect(getByRole('button', { name: en.core.text.approve })).not.toBeDisabled();
		});

		it.each([
			{
				kind: 'a deposit to another principal',
				data: encodeDeposit(Principal.fromText('ryjl3-tyaaa-aaaaa-aaaba-cai'))
			},
			{ kind: 'a deposit followed by more bytes', data: `${encodeDeposit(mockPrincipal)}00` },
			{ kind: 'calldata that is not a deposit', data: `${ERC20_TRANSFER_HASH}deadbeef` }
		])('should refuse $kind and disable approval', ({ data }) => {
			const { getByTestId, queryByTestId, container, getByRole } = renderDeposit({ data });

			expect(getByTestId(refusedTestId)).toHaveTextContent(
				en.wallet_connect.text.cketh_deposit_refused
			);
			expect(queryByTestId(conversionTestId)).not.toBeInTheDocument();
			expect(container.querySelector('#cketh-deposit-principal')).toBeNull();

			expect(getByRole('button', { name: en.core.text.approve })).toBeDisabled();
		});

		it.each([
			{ owner: 'the user', principal: mockPrincipal },
			{ owner: 'another principal', principal: Principal.fromText('ryjl3-tyaaa-aaaaa-aaaba-cai') }
		])(
			'should hold a deposit to $owner with approval disabled while the helper contract is not confirmed',
			({ principal }) => {
				const { getByTestId, queryByTestId, container, getByRole } = renderDeposit({
					data: encodeDeposit(principal),
					unconfirmed: true
				});

				expect(getByTestId(unconfirmedTestId)).toHaveTextContent(
					en.wallet_connect.text.cketh_helper_unconfirmed
				);
				expect(queryByTestId(conversionTestId)).not.toBeInTheDocument();
				expect(queryByTestId(refusedTestId)).not.toBeInTheDocument();
				expect(queryByTestId(unknownTestId)).not.toBeInTheDocument();
				expect(container.querySelector('#cketh-deposit-principal')).toBeNull();

				expect(getByRole('button', { name: en.core.text.approve })).toBeDisabled();
			}
		);

		it.each([CKETH_HELPER.toLowerCase(), `0x${CKETH_HELPER.slice(2).toUpperCase()}`])(
			'should recognise the helper contract addressed as %s',
			(to) => {
				const refused = renderDeposit({
					to,
					data: encodeDeposit(Principal.fromText('ryjl3-tyaaa-aaaaa-aaaba-cai'))
				});

				expect(refused.getByTestId(refusedTestId)).toBeInTheDocument();
				expect(refused.getByRole('button', { name: en.core.text.approve })).toBeDisabled();

				refused.unmount();

				const { getByTestId } = renderDeposit({ to, data: encodeDeposit(mockPrincipal) });

				expect(getByTestId(conversionTestId)).toBeInTheDocument();
			}
		);
	});

	describe('deposits to the ckETH minter helper that deposits to a subaccount', () => {
		const HELPER = mockCkDepositHelperContractAddress;

		const ownAccountTestId = 'wallet-connect-ck-deposit';
		const otherAccountTestId = 'wallet-connect-ck-deposit-other-account';
		const refusedTestId = 'wallet-connect-ck-deposit-refused';
		const unknownTestId = 'wallet-connect-unknown-call';

		const pool = Principal.fromText('hnnn4-iyaaa-aaaar-qb4bq-cai');

		const subaccount = mockCkDepositSubaccount;

		const minterInfo = {
			data: {
				...mockCkMinterInfo,
				deposit_with_subaccount_helper_contract_address: toNullable(HELPER),
				supported_ckerc20_tokens: toNullable([
					{
						erc20_contract_address: USDT_TOKEN.address,
						ledger_canister_id: Principal.fromText('cngnf-vqaaa-aaaar-qag4q-cai'),
						ckerc20_token_symbol: 'ckUSDT'
					}
				])
			},
			certified: true
		};

		const renderDeposit = ({
			data,
			value = ZERO,
			unconfirmed = false
		}: {
			data: string;
			value?: bigint;
			unconfirmed?: boolean;
		}) =>
			render(EthWalletConnectSendReview, {
				props: {
					...props,
					amount: value,
					// The classifier the modal uses, so every case reaches the branch production reaches.
					call: classifyWalletConnectEthSendTransaction({
						to: HELPER,
						data,
						networkId: ETHEREUM_NETWORK.id,
						minterInfo: unconfirmed ? undefined : minterInfo,
						principal: mockPrincipal,
						chainId: ETHEREUM_NETWORK.chainId,
						value,
						wallet: mockUniswapWallet,
						nativeToken: ETHEREUM_TOKEN,
						tokens: [USDT_TOKEN]
					}),
					data,
					destination: HELPER,
					targetNetwork: ICP_NETWORK
				},
				context: mockContext
			});

		it('should review a deposit to the account of the user as a conversion to it', () => {
			const { getByTestId, queryByTestId, getByText, container, getByRole } = renderDeposit({
				data: encodeCkDepositErc20({
					address: USDT_TOKEN.address,
					amount: 50_000_000n,
					owner: mockPrincipal
				})
			});

			expect(getByTestId(ownAccountTestId)).toHaveTextContent(
				replacePlaceholders(en.wallet_connect.text.ck_deposit, {
					$token: USDT_TOKEN.symbol,
					$ckToken: 'ckUSDT'
				})
			);
			expect(queryByTestId(otherAccountTestId)).not.toBeInTheDocument();
			expect(queryByTestId(unknownTestId)).not.toBeInTheDocument();

			expect(getByText(`50 ${USDT_TOKEN.symbol}`)).toBeInTheDocument();
			expect(container.querySelector('#ck-deposit-account')).toHaveTextContent(
				mockPrincipal.toText()
			);
			expect(
				getByText(
					replacePlaceholders(en.wallet_connect.text.ck_deposit_recipient, { $ckToken: 'ckUSDT' })
				)
			).toBeInTheDocument();
			expect(container.querySelector('#destination-network')).toHaveTextContent(ICP_NETWORK.name);

			expect(getByRole('button', { name: en.core.text.approve })).not.toBeDisabled();
		});

		it('should warn that a deposit to another account goes to an account OISY cannot verify', () => {
			const { getByTestId, queryByTestId, getByText, container, getByRole } = renderDeposit({
				data: encodeCkDepositErc20({
					address: USDT_TOKEN.address,
					amount: 50_000_000n,
					owner: pool,
					subaccount
				})
			});

			expect(getByTestId(otherAccountTestId)).toHaveTextContent(
				replacePlaceholders(en.wallet_connect.text.ck_deposit_other_account, {
					$token: USDT_TOKEN.symbol,
					$ckToken: 'ckUSDT'
				})
			);
			expect(queryByTestId(ownAccountTestId)).not.toBeInTheDocument();
			expect(queryByTestId(unknownTestId)).not.toBeInTheDocument();

			expect(getByText(`50 ${USDT_TOKEN.symbol}`)).toBeInTheDocument();
			expect(container.querySelector('#ck-deposit-account')).toHaveTextContent(
				encodeIcrcAccount({ owner: pool, subaccount })
			);

			// The account is long, so it can be copied whole, as wallets and explorers take it.
			expect(
				getByRole('button', {
					name: `${en.core.text.copy}: ${encodeIcrcAccount({ owner: pool, subaccount })}`
				})
			).toBeInTheDocument();

			// OISY signs it once the user approves, as it does a transfer to any address.
			expect(getByRole('button', { name: en.core.text.approve })).not.toBeDisabled();
		});

		it('should review a depositEth as the native value converted to ckETH', () => {
			const { getByTestId, getByText } = renderDeposit({
				data: encodeCkDepositEth({ owner: mockPrincipal }),
				value: 1_000_000_000_000_000_000n
			});

			expect(getByTestId(ownAccountTestId)).toHaveTextContent(
				replacePlaceholders(en.wallet_connect.text.ck_deposit, {
					$token: ETHEREUM_TOKEN.symbol,
					$ckToken: 'ckETH'
				})
			);
			expect(getByText(`1 ${ETHEREUM_TOKEN.symbol}`)).toBeInTheDocument();
		});

		// While held, OISY has not read the deposit, and the native value is all it knows: none, for a
		// token deposit. A zero there would read as the amount being sent.
		it('should hold a token deposit without stating a zero native amount', () => {
			const { getByTestId, queryByText, getByRole } = renderDeposit({
				data: encodeCkDepositErc20({
					address: USDT_TOKEN.address,
					amount: 50_000_000n,
					owner: mockPrincipal
				}),
				unconfirmed: true
			});

			expect(getByTestId('wallet-connect-cketh-helper-unconfirmed')).toBeInTheDocument();
			expect(queryByText(`0 ${ETHEREUM_TOKEN.symbol}`)).not.toBeInTheDocument();

			expect(getByRole('button', { name: en.core.text.approve })).toBeDisabled();
		});

		it('should still state the native value of a held deposit that sends some', () => {
			const { getByTestId, getByText } = renderDeposit({
				data: encodeCkDepositEth({ owner: mockPrincipal }),
				value: 1_000_000_000_000_000_000n,
				unconfirmed: true
			});

			expect(getByTestId('wallet-connect-cketh-helper-unconfirmed')).toBeInTheDocument();
			expect(getByText(`1 ${ETHEREUM_TOKEN.symbol}`)).toBeInTheDocument();
		});

		it('should refuse a deposit of a token the minter does not convert and disable approval', () => {
			const { getByTestId, queryByTestId, container, getByRole } = renderDeposit({
				data: encodeCkDepositErc20({
					address: USDC_TOKEN.address,
					amount: 50_000_000n,
					owner: mockPrincipal
				})
			});

			expect(getByTestId(refusedTestId)).toHaveTextContent(
				en.wallet_connect.text.ck_deposit_refused
			);
			expect(queryByTestId(ownAccountTestId)).not.toBeInTheDocument();
			expect(container.querySelector('#ck-deposit-account')).toBeNull();

			expect(getByRole('button', { name: en.core.text.approve })).toBeDisabled();
		});

		describe('a deposit to the account of the user on Liquidium', () => {
			const liquidiumTestId = 'wallet-connect-ck-deposit-liquidium';
			const loadingTestId = 'wallet-connect-liquidium-pool-loading';

			const pool = { id: mockLiquidiumUsdtPoolId, asset: 'USDT' } as Pool;

			const liquidiumDeposit = encodeCkDepositErc20({
				address: USDT_TOKEN.address,
				amount: 50_000_000n,
				owner: Principal.fromText(mockLiquidiumUsdtPoolId),
				subaccount: mockLiquidiumSupplySubaccount
			});

			beforeEach(() => {
				mockAuthStore();
				ethAddressStore.set({ certified: true, data: mockUniswapWallet });

				vi.mocked(loadLiquidiumInflowPool).mockResolvedValue(pool);
			});

			afterEach(() => {
				ethAddressStore.reset();
			});

			it('should name the Liquidium pool and say the deposit is for the account of the user', async () => {
				const { findByTestId, queryByTestId, container, getByRole } = renderDeposit({
					data: liquidiumDeposit
				});

				await expect(findByTestId(liquidiumTestId)).resolves.toHaveTextContent(
					replacePlaceholders(en.wallet_connect.text.ck_deposit_liquidium, {
						$token: USDT_TOKEN.symbol,
						$ckToken: 'ckUSDT'
					})
				);
				expect(queryByTestId(otherAccountTestId)).not.toBeInTheDocument();

				// The account the deposit goes to, and under it the pool OISY read it to be.
				const account = container.querySelector('#ck-deposit-account');

				expect(account).toHaveTextContent(
					encodeIcrcAccount({
						owner: Principal.fromText(mockLiquidiumUsdtPoolId),
						subaccount: mockLiquidiumSupplySubaccount
					})
				);
				expect(account).toHaveTextContent(
					replacePlaceholders(en.wallet_connect.text.ck_deposit_liquidium_pool, { $asset: 'USDT' })
				);

				// The row names the pool; the copy button still copies the account itself.
				expect(
					getByRole('button', {
						name: `${en.core.text.copy}: ${encodeIcrcAccount({
							owner: Principal.fromText(mockLiquidiumUsdtPoolId),
							subaccount: mockLiquidiumSupplySubaccount
						})}`
					})
				).toBeInTheDocument();

				expect(getByRole('button', { name: en.core.text.approve })).not.toBeDisabled();

				expect(loadLiquidiumInflowPool).toHaveBeenCalledExactlyOnceWith({
					identity: expect.anything(),
					ethAddress: mockUniswapWallet,
					owner: Principal.fromText(mockLiquidiumUsdtPoolId),
					subaccount: mockLiquidiumSupplySubaccount,
					ckTokenSymbol: 'ckUSDT'
				});
			});

			it('should hold approval behind a spinner while Liquidium is read', () => {
				vi.mocked(loadLiquidiumInflowPool).mockReturnValue(new Promise(() => {}));

				const { getByTestId, queryByTestId, getByRole } = renderDeposit({ data: liquidiumDeposit });

				expect(getByTestId(loadingTestId)).toBeInTheDocument();
				expect(queryByTestId(liquidiumTestId)).not.toBeInTheDocument();
				expect(queryByTestId(otherAccountTestId)).not.toBeInTheDocument();

				expect(getByRole('button', { name: en.core.text.approve })).toBeDisabled();
			});

			it.each([
				{
					kind: 'an account Liquidium does not credit to the user',
					read: () => vi.mocked(loadLiquidiumInflowPool).mockResolvedValue(undefined)
				},
				{
					kind: 'an account while Liquidium does not answer',
					read: () => vi.mocked(loadLiquidiumInflowPool).mockRejectedValue(new Error('unavailable'))
				}
			])('should warn about $kind as about any other account', async ({ read }) => {
				read();

				const { findByTestId, queryByTestId, container, getByRole } = renderDeposit({
					data: liquidiumDeposit
				});

				await expect(findByTestId(otherAccountTestId)).resolves.toBeInTheDocument();
				expect(queryByTestId(liquidiumTestId)).not.toBeInTheDocument();

				expect(container.querySelector('#ck-deposit-account')).toHaveTextContent(
					encodeIcrcAccount({
						owner: Principal.fromText(mockLiquidiumUsdtPoolId),
						subaccount: mockLiquidiumSupplySubaccount
					})
				);

				expect(getByRole('button', { name: en.core.text.approve })).not.toBeDisabled();
			});

			it('should not read Liquidium for a deposit to the default account of the user', async () => {
				const { getByTestId } = renderDeposit({
					data: encodeCkDepositErc20({
						address: USDT_TOKEN.address,
						amount: 50_000_000n,
						owner: mockPrincipal
					})
				});

				expect(getByTestId(ownAccountTestId)).toBeInTheDocument();

				await waitFor(() => {
					expect(loadLiquidiumInflowPool).not.toHaveBeenCalled();
				});
			});
		});
	});

	describe('transaction priority', () => {
		// No base fee, so each option prices at exactly its own tip times the gas limit. That keeps
		// the arithmetic below legible without depending on how a currency is formatted. The ceiling
		// has to clear every tip, or all three collapse onto it and stop being distinguishable.
		const CEILING_PER_GAS = 100_000_000_000n;

		const priorities: EthFeePriorities = {
			baseFeePerGas: ZERO,
			perPriority: {
				[Priority.SLOW]: { maxFeePerGas: CEILING_PER_GAS, maxPriorityFeePerGas: 1_000_000_000n },
				[Priority.STANDARD]: {
					maxFeePerGas: CEILING_PER_GAS,
					maxPriorityFeePerGas: 2_000_000_000n
				},
				[Priority.FAST]: { maxFeePerGas: CEILING_PER_GAS, maxPriorityFeePerGas: 4_000_000_000n }
			}
		};

		// The option rows quote fiat only, so without a rate they render empty and prove nothing.
		const exchangeRate = 2_000;

		const renderRow = ({
			requestedGas,
			gas = estimatedGas,
			call = props.call
		}: {
			requestedGas?: bigint;
			gas?: bigint;
			call?: WalletConnectEthCall;
		}) => {
			const feeStore = initEthFeeStore();

			// Mirror what `EthFeeContext` puts in the store once a tier is selected, so the fee row and
			// the option rows are pricing the same thing and can be compared.
			feeStore.setFee({
				...priorities.perPriority[Priority.STANDARD],
				baseFeePerGas: priorities.baseFeePerGas,
				gas
			});

			const feeContext = initEthFeeContext({
				feeStore,
				feeDecimalsStore: writable(ETHEREUM_TOKEN.decimals),
				feeSymbolStore: writable(ETHEREUM_TOKEN.symbol),
				feeTokenIdStore: writable(ETHEREUM_TOKEN.id),
				feeExchangeRateStore: writable(exchangeRate)
			});

			feeContext.feePrioritiesStore.set(priorities);

			return render(EthWalletConnectSendReview, {
				props: {
					...props,
					amount: 1_000_000_000_000_000_000n,
					call,
					destination: RECIPIENT,
					requestedGas
				},
				context: new Map<symbol, unknown>([
					[SEND_CONTEXT_KEY, initSendContext({ token: ETHEREUM_TOKEN })],
					[ETH_FEE_CONTEXT_KEY, feeContext]
				])
			});
		};

		// Two renders coexist in the document when a test compares them, so every query below is
		// scoped to its own render rather than to the shared body.
		const normalOptionFiat = ({ container }: ReturnType<typeof renderRow>): string => {
			const row = within(container)
				.getByTestId(`${ETH_FEE_PRIORITY_OPTION}-${Priority.STANDARD}`)
				.closest('label');

			expect(row).not.toBeNull();

			return within(row as HTMLLabelElement).getByTestId(CONVERT_AMOUNT_EXCHANGE_VALUE)
				.textContent as string;
		};

		beforeEach(() => {
			// Large screens expand the options in place, so they are in the DOM without opening a sheet.
			screensStore.set('lg');
		});

		it('should offer the choice when the network reports one', () => {
			const { getByTestId } = renderRow({});

			expect(getByTestId(ETH_FEE_PRIORITY)).toBeInTheDocument();
		});

		it('should price the options on the gas limit the dApp requested', () => {
			// Same limit, reached two different ways: once because the dApp asked for it, once because
			// it is what OISY resolved. Priced on the signed limit, both render the same amount.
			expect(normalOptionFiat(renderRow({ requestedGas: 2_000_000n }))).toBe(
				normalOptionFiat(renderRow({ gas: 2_000_000n }))
			);
		});

		it('should not price the options on the estimate when the request carries its own limit', () => {
			expect(normalOptionFiat(renderRow({ requestedGas: 2_000_000n }))).not.toBe(
				normalOptionFiat(renderRow({}))
			);
		});

		it('should quote the selected tier at the same amount as the fee row beneath it', () => {
			// The fee row prices the signed limit through `EthFeeDisplay`; the option prices it through
			// the priority row. A disagreement between the two is the bug this pairing exists to catch.
			const result = renderRow({ requestedGas: 2_000_000n });

			expect(
				within(result.container).getByText(`0.004 ${ETHEREUM_TOKEN.symbol}`)
			).toBeInTheDocument();

			// Every option quotes fiat inside its own label, so the one outside them all is the fee
			// row's. Matching on that rather than on a class keeps the test off the styling.
			const outsideAnOption = within(result.container)
				.getAllByTestId(CONVERT_AMOUNT_EXCHANGE_VALUE)
				.filter((element) => isNullish(element.closest('label')));

			expect(outsideAnOption).toHaveLength(1);

			expect(normalOptionFiat(result)).toBe(outsideAnOption[0].textContent);
		});

		it.each([
			{
				request: 'an approval',
				data: encodeCall({ selector: ERC20_APPROVE_HASH, to: RECIPIENT, value: MAX_UINT_256 })
			},
			{ request: 'a call it could not decode', data: `${MULTICALL_HASH}dead` }
		])('should offer the choice on $request, which pays gas like any other', ({ data }) => {
			const { getByTestId } = renderRow({ call: classifyWalletConnectEthCall(data) });

			expect(getByTestId(ETH_FEE_PRIORITY)).toBeInTheDocument();
		});
	});

	describe('maximum fee', () => {
		const noticeTestId = 'wallet-connect-dapp-gas-limit';
		const warningTestId = 'wallet-connect-high-gas-limit';

		const renderWithGas = ({
			requestedGas,
			gas = estimatedGas
		}: {
			requestedGas?: bigint;
			gas?: bigint;
		}) =>
			render(EthWalletConnectSendReview, {
				props: {
					...props,
					amount: 1_000_000_000_000_000_000n,
					destination: RECIPIENT,
					requestedGas
				},
				context: contextWithFee(initFeeStore(gas))
			});

		it('should price the maximum fee on the gas limit the dApp requested, not on the estimate', () => {
			const { getByRole, getByText, queryByText } = renderWithGas({ requestedGas: 2_000_000n });

			// The row says "Estimated" rather than repeating the "Fee" heading above it.
			expect(getByText(en.fee.text.estimated)).toBeInTheDocument();

			// By role, not by text: the heading has to actually name the group for a screen reader,
			// which a bare `label` pointing at a `div` would not do while still reading correctly.
			expect(getByRole('group', { name: en.fee.text.fee })).toBeInTheDocument();

			// 2_000_000 gas at 1 gwei, against the 250_000 gas OISY resolved for the same transaction
			expect(getByText(`0.002 ${ETHEREUM_TOKEN.symbol}`)).toBeInTheDocument();
			expect(queryByText(`0.00025 ${ETHEREUM_TOKEN.symbol}`)).not.toBeInTheDocument();
		});

		it('should price the maximum fee on the estimate when the request carries no gas limit', () => {
			const { getByText, queryByTestId } = renderWithGas({});

			expect(getByText(`0.00025 ${ETHEREUM_TOKEN.symbol}`)).toBeInTheDocument();

			expect(queryByTestId(noticeTestId)).not.toBeInTheDocument();
			expect(queryByTestId(warningTestId)).not.toBeInTheDocument();
		});

		it('should say nothing about a gas limit that merely pads the estimate', () => {
			const { queryByTestId } = renderWithGas({ requestedGas: 300_000n });

			expect(queryByTestId(noticeTestId)).not.toBeInTheDocument();
			expect(queryByTestId(warningTestId)).not.toBeInTheDocument();
		});

		it('should name the dApp as the author of a limit at three times the baseline', () => {
			const { getByTestId, queryByTestId } = renderWithGas({ requestedGas: 750_000n });

			expect(getByTestId(noticeTestId)).toBeInTheDocument();
			expect(queryByTestId(warningTestId)).not.toBeInTheDocument();
		});

		it('should stay below the notice tier just under three times the baseline', () => {
			const { queryByTestId } = renderWithGas({ requestedGas: 749_999n });

			expect(queryByTestId(noticeTestId)).not.toBeInTheDocument();
			expect(queryByTestId(warningTestId)).not.toBeInTheDocument();
		});

		it('should warn about a limit at ten times the baseline', () => {
			const { getByTestId, queryByTestId } = renderWithGas({ requestedGas: 2_500_000n });

			expect(getByTestId(warningTestId)).toBeInTheDocument();
			expect(queryByTestId(noticeTestId)).not.toBeInTheDocument();
		});

		it('should stay on the notice tier just under ten times the baseline', () => {
			const { getByTestId, queryByTestId } = renderWithGas({ requestedGas: 2_499_999n });

			expect(getByTestId(noticeTestId)).toBeInTheDocument();
			expect(queryByTestId(warningTestId)).not.toBeInTheDocument();
		});

		it('should take the floor as the baseline when the estimation fell back to the base fee', () => {
			// against the 21_000 gas fallback this ordinary contract limit would be fourteen times
			// over and warn; against the 200_000 gas floor it is an unremarkable one and a half
			const { queryByTestId } = renderWithGas({ requestedGas: 300_000n, gas: ETH_BASE_FEE });

			expect(queryByTestId(noticeTestId)).not.toBeInTheDocument();
			expect(queryByTestId(warningTestId)).not.toBeInTheDocument();
		});

		it('should warn about a balance draining limit hidden behind an ordinary transfer', () => {
			const { getByText, getByTestId } = renderWithGas({ requestedGas: 30_000_000n });

			expect(getByText(`1 ${ETHEREUM_TOKEN.symbol}`)).toBeInTheDocument();
			// 30_000_000 gas at 1 gwei, thirty times what the transfer itself moves in fees
			expect(getByText(`0.03 ${ETHEREUM_TOKEN.symbol}`)).toBeInTheDocument();
			expect(getByTestId(warningTestId)).toBeInTheDocument();
		});

		it('should show the fiat value of the maximum fee', () => {
			const { getByText } = render(EthWalletConnectSendReview, {
				props: {
					...props,
					destination: RECIPIENT,
					requestedGas: 2_000_000n
				},
				context: new Map<symbol, unknown>([
					[SEND_CONTEXT_KEY, initSendContext({ token: ETHEREUM_TOKEN })],
					[
						ETH_FEE_CONTEXT_KEY,
						initEthFeeContext({
							feeStore: initFeeStore(estimatedGas),
							feeDecimalsStore: writable(ETHEREUM_TOKEN.decimals),
							feeSymbolStore: writable(ETHEREUM_TOKEN.symbol),
							feeTokenIdStore: writable(ETHEREUM_TOKEN.id),
							feeExchangeRateStore: writable(2_000)
						})
					]
				])
			});

			expect(getByText('~$4.00')).toBeInTheDocument();
		});
	});

	describe('native value sent along with a token call', () => {
		const tokenCallWithValueTestId = 'wallet-connect-token-call-with-value';

		const noticeFor = (amount: string) =>
			replacePlaceholders(en.wallet_connect.text.token_call_with_value, {
				$amount: `${amount} ${ETHEREUM_TOKEN.symbol}`,
				$symbol: ETHEREUM_TOKEN.symbol
			});

		const renderTokenCall = ({
			selector,
			amount,
			destination = USDC_TOKEN.address
		}: {
			selector: string;
			amount: bigint;
			destination?: string;
		}) => {
			const data = encodeCall({ selector, to: RECIPIENT, value: 1_500_000n });

			return render(EthWalletConnectSendReview, {
				props: { ...props, amount, call: classifyWalletConnectEthCall(data), data, destination },
				context: mockContext
			});
		};

		const tokenCalls = [
			ERC20_TRANSFER_HASH,
			ERC20_APPROVE_HASH,
			ERC20_INCREASE_ALLOWANCE_HASH,
			ERC20_DECREASE_ALLOWANCE_HASH
		];

		it.each(tokenCalls)(
			'should state the native value and disable approval for selector %s',
			(selector) => {
				const { getByTestId, getByRole } = renderTokenCall({
					selector,
					amount: 5_000_000_000_000_000_000n
				});

				expect(getByTestId(tokenCallWithValueTestId)).toHaveTextContent(noticeFor('5'));
				expect(getByRole('button', { name: en.core.text.approve })).toBeDisabled();
			}
		);

		it.each(tokenCalls)(
			'should say nothing for selector %s carrying no native value',
			async (selector) => {
				const { queryByTestId, getByRole } = renderTokenCall({ selector, amount: ZERO });

				expect(queryByTestId(tokenCallWithValueTestId)).not.toBeInTheDocument();

				await waitFor(() =>
					expect(getByRole('button', { name: en.core.text.approve })).not.toBeDisabled()
				);
			}
		);

		it('should state an amount too small to display without rounding it to zero', () => {
			const { getByTestId } = renderTokenCall({ selector: ERC20_TRANSFER_HASH, amount: 1n });

			expect(getByTestId(tokenCallWithValueTestId)).toHaveTextContent(noticeFor('< 0.00000001'));
		});

		// The native value is the more specific reason, and the one that names an amount.
		it('should state the native value rather than the unknown token when both apply', () => {
			const { getByTestId, queryByTestId, getByRole } = renderTokenCall({
				selector: ERC20_TRANSFER_HASH,
				amount: 5_000_000_000_000_000_000n,
				destination: UNKNOWN_CONTRACT
			});

			expect(getByTestId(tokenCallWithValueTestId)).toBeInTheDocument();
			expect(queryByTestId(warningTestId)).not.toBeInTheDocument();
			expect(getByRole('button', { name: en.core.text.approve })).toBeDisabled();
		});

		it('should still refuse a token call with native value once the unlisted token is read', async () => {
			vi.mocked(loadUnlistedErc20TokenData).mockResolvedValue({ decimals: 18, symbol: 'PAXG' });

			const { getByTestId, queryByTestId, getByRole, findByText } = renderTokenCall({
				selector: ERC20_APPROVE_HASH,
				amount: 5_000_000_000_000_000_000n,
				destination: UNKNOWN_CONTRACT
			});

			await findByText(UNKNOWN_CONTRACT);

			expect(getByTestId(tokenCallWithValueTestId)).toBeInTheDocument();
			expect(queryByTestId(unlistedTestId)).not.toBeInTheDocument();
			expect(getByRole('button', { name: en.core.text.approve })).toBeDisabled();
		});
	});

	it('should keep rendering a genuine native send with its value and destination', () => {
		const { getByText, queryByTestId, getByRole } = render(EthWalletConnectSendReview, {
			props: {
				...props,
				amount: 1_000_000_000_000_000_000n,
				destination: RECIPIENT
			},
			context: mockContext
		});

		expect(getByText(`1 ${ETHEREUM_TOKEN.symbol}`)).toBeInTheDocument();
		expect(getByText(RECIPIENT)).toBeInTheDocument();

		expect(queryByTestId(warningTestId)).not.toBeInTheDocument();
		expect(getByRole('button', { name: en.core.text.approve })).not.toBeDisabled();
	});

	it('does not warn about a request Verify does not flag', () => {
		const { getByRole, queryByTestId } = render(EthWalletConnectSendReview, {
			props: { ...props, destination: RECIPIENT },
			context: mockContext
		});

		expect(queryByTestId('wallet-connect-scam-warning')).not.toBeInTheDocument();
		expect(getByRole('button', { name: en.core.text.approve })).toBeInTheDocument();
	});

	it('only offers to reject a request Verify flags as a scam, and says why', () => {
		const { getByRole, getByTestId, queryByRole } = render(EthWalletConnectSendReview, {
			props: { ...props, destination: RECIPIENT, flaggedAsScam: true },
			context: mockContext
		});

		expect(getByTestId('wallet-connect-scam-warning')).toBeInTheDocument();
		expect(queryByRole('button', { name: en.core.text.approve })).not.toBeInTheDocument();
		expect(getByRole('button', { name: en.core.text.reject })).toBeInTheDocument();
	});
});
