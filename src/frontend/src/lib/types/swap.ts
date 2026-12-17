import type { BtcAddress, OptionBtcAddress } from '$btc/types/address';
import type { UtxosFee } from '$btc/types/btc-send';
import type { SwapAmountsReply } from '$declarations/kong_backend/kong_backend.did';
import type { EthAddress, OptionEthAddress } from '$eth/types/address';
import type { ErcFungibleToken } from '$eth/types/erc-fungible';
import type { Erc20Token } from '$eth/types/erc20';
import type { EthereumNetwork } from '$eth/types/network';
import type { ProgressStep } from '$eth/types/send';
import type { LedgerCanisterIdText } from '$icp/types/canister';
import type { IcToken } from '$icp/types/ic-token';
import type { IcTokenToggleable } from '$icp/types/ic-token-toggleable';
import type { ProgressStepsSwap } from '$lib/enums/progress-steps';
import type { Address, OptionAddress } from '$lib/types/address';
import type { NearIntentsQuoteResponse } from '$lib/types/near-intents';
import type { OisyTradeQuote, OisyTradeSwapDetails } from '$lib/types/oisy-trade-swap';
import type { RiftQuote } from '$lib/types/rift';
import type { Amount, OptionAmount } from '$lib/types/send';
import type { Token } from '$lib/types/token';
import type { RequiredTransactionFeeData } from '$lib/types/transaction';
import type { OptionSolAddress, SolAddress } from '$sol/types/address';
import type { OptionXrpAddress, XrpAddress } from '$xrp/types/address';
import type { XrpNetworkType } from '$xrp/types/network';
import type { XrpBalance } from '$xrp/types/xrp-balance';
import type { BitcoinNetwork } from '@icp-sdk/canisters/ckbtc';
import type { Identity } from '@icp-sdk/core/agent';
import type { LiFiStep, QuoteRequestFromAmount } from '@lifi/sdk';
import type { DeltaPrice, OptimalRate, QuoteParams } from '@velora-dex/sdk';

export type SwapSelectTokenType = 'source' | 'destination';

export type DisplayUnit = 'token' | 'usd';

export type SwapTokenCategory = 'icp' | 'evm' | 'sol' | 'btc' | 'xrp';

// Per category, either the destination ids a provider can reach or `'any'`: a provider that
// reaches every token of that category it has a route for, with no list of its own.
export type SwapCategorizedTokenIds = Partial<Record<SwapTokenCategory, Set<string> | 'any'>>;

export type FindProviderSourceTokens = (params: {
	key: SwapProvider;
	category: SwapTokenCategory;
}) => Set<string> | undefined;

export interface SwapDestinationsContext {
	sourceToken: Token;
	supportedSourceTokens: Set<string> | undefined;
	findProviderSourceTokens: FindProviderSourceTokens;
}

export type GetSupportedDestinationsFn = (
	ctx: SwapDestinationsContext
) => SwapCategorizedTokenIds | undefined;

export enum SwapProvider {
	ICP_SWAP = 'icpSwap',
	KONG_SWAP = 'kongSwap',
	VELORA = 'velora',
	NEAR_INTENTS = 'nearIntents',
	ONE_SEC = 'oneSec',
	CHAIN_FUSION = 'chainFusion',
	OISY_TRADE = 'oisyTrade',
	LIFI = 'lifi',
	RIFT = 'rift'
}

export enum VeloraSwapTypes {
	DELTA = 'delta',
	MARKET = 'market'
}

export enum SwapErrorCodes {
	WITHDRAW_FAILED = 'withdraw_failed',
	DEPOSIT_FAILED = 'deposit_error',
	SWAP_FAILED_WITHDRAW_SUCCESS = 'swap_failed_withdraw_success',
	SWAP_SUCCESS_WITHDRAW_FAILED = 'swap_success_withdraw_failed',
	SWAP_FAILED_2ND_WITHDRAW_SUCCESS = 'swap_failed_2nd_withdraw_success',
	SWAP_FAILED_WITHDRAW_FAILED = 'swap_failed_withdraw_failed',
	ICP_SWAP_WITHDRAW_SUCCESS = 'ICPSwap_withdraw_success',
	ICP_SWAP_WITHDRAW_FAILED = 'ICPSwap_withdraw_failed',
	NEAR_INTENTS_QUOTE_UNVERIFIED = 'near_intents_quote_unverified',
	NEAR_INTENTS_QUOTE_EXPIRED = 'near_intents_quote_expired',
	NEAR_INTENTS_QUOTE_SLIPPAGE = 'near_intents_quote_slippage',
	NEAR_INTENTS_QUOTE_DEPOSIT_MEMO = 'near_intents_quote_deposit_memo'
}
export interface ProviderFee {
	fee: bigint;
	token: Token;
}

export interface ICPSwapResult {
	receiveAmount: bigint;
}

/** Reports participation in pricing, including cached quotes and local calculations.
 * Not a promise of a fresh network request or of an available offer.
 */
export interface SwapQuoteObserver {
	onProviderParticipating?: (provider: SwapProvider) => void;
}

export interface FetchSwapAmountsParams extends SwapQuoteObserver {
	identity: Identity;
	sourceToken: Token;
	destinationToken: Token;
	amount: string | number;
	tokens: Token[];
	slippage: string | number;
	isSourceTokenIcrc2?: boolean;
	userEthAddress: OptionEthAddress;
	userSolAddress: OptionSolAddress;
	// The user's own Bitcoin address. Unlike the other two it is needed to *quote*, not
	// only to execute: a BTC → ckBTC offer's fee comes from selecting the user's UTXOs.
	userBtcAddress: OptionBtcAddress;
	// The user's own XRP mainnet address: the refund address of a swap from XRP, and the
	// payout address of a swap toward it.
	userXrpAddress: OptionXrpAddress;
}

export type Slippage = string | number;

export type SwapSlippageStatus = 'valid' | 'warning' | 'invalid';

/**
 * A provider's minimum swap amount, which is not always denominated in the token
 * being swapped.
 *
 * NEAR Intents enforces two unrelated minimums: a per-route bridge minimum, quoted in
 * the source token's smallest unit, and a per-chain limit quoted in fiat. The fiat one
 * cannot be converted to token units for display without inventing precision the
 * constraint does not have, so the denomination travels with the value.
 */
export type SwapAmountMinimum = { type: 'token'; value: bigint } | { type: 'usd'; value: number };

/**
 * The reason no offer could be quoted, when a provider named one.
 *
 * `minimum` is the provider's minimum, when the provider communicated it.
 *
 * `intermediateToken` is the token OISY lists that a provider routes the pair through in a shape
 * OISY cannot verify: the user can make the swap as two separate swaps through it.
 *
 * `icp-swap-pool-paused`: ICPSwap's pool for the pair takes no swaps: it is paused, or in
 * withdraw-only mode.
 *
 * `oisy-trade-minimum`: OISY Trade would offer from `minAmount` up, a minimum set by the book's
 * current price and the pair's lot size rather than by the pair alone.
 */
export type SwapQuoteError =
	| {
			type: 'amount-too-low';
			minimum?: SwapAmountMinimum;
	  }
	| {
			type: 'two-swaps';
			intermediateToken: Token;
			provider: SwapProvider;
	  }
	| {
			type: 'icp-swap-pool-paused';
	  }
	| {
			type: 'oisy-trade-minimum';
			minAmount: bigint;
	  };

export type SwapMappedResult =
	| {
			provider: SwapProvider.ICP_SWAP;
			receiveAmount: bigint;
			receiveOutMinimum: bigint;
			swapDetails: ICPSwapResult;
			type?: string;
	  }
	| {
			provider: SwapProvider.KONG_SWAP;
			receiveAmount: bigint;
			slippage: number;
			route: string[];
			liquidityFees: ProviderFee[];
			networkFee?: ProviderFee;
			swapDetails: SwapAmountsReply;
			type?: string;
	  }
	| {
			provider: SwapProvider.VELORA;
			receiveAmount: bigint;
			receiveOutMinimum?: bigint;
			swapDetails: DeltaPrice;
			type: VeloraSwapTypes.DELTA;
	  }
	| {
			provider: SwapProvider.VELORA;
			receiveAmount: bigint;
			receiveOutMinimum?: bigint;
			swapDetails: OptimalRate;
			type: VeloraSwapTypes.MARKET;
	  }
	| {
			provider: SwapProvider.NEAR_INTENTS;
			receiveAmount: bigint;
			receiveOutMinimum?: bigint;
			swapDetails: NearIntentsQuoteResponse;
			type?: string;
	  }
	| {
			provider: SwapProvider.ONE_SEC;
			receiveAmount: bigint;
			receiveOutMinimum?: bigint;
			swapDetails: OneSecSwapDetails;
			type?: string;
	  }
	| {
			provider: SwapProvider.CHAIN_FUSION;
			receiveAmount: bigint;
			swapDetails: ChainFusionSwapDetails;
			type?: string;
	  }
	| {
			provider: SwapProvider.OISY_TRADE;
			receiveAmount: bigint;
			// No `receiveOutMinimum`: a fill-or-kill order has no slippage semantics —
			// it fills at the submitted price or is killed — so the slippage control
			// must not affect this offer.
			swapDetails: OisyTradeSwapDetails;
			type?: string;
	  }
	| {
			provider: SwapProvider.LIFI;
			receiveAmount: bigint;
			receiveOutMinimum: bigint;
			// The whole quote: its estimate carries the duration, fees and route tool the
			// provider sheet shows.
			swapDetails: LiFiStep;
			// The request the quote answers, which execution re-quotes with: it may differ from the
			// one built for the form's inputs (see `fetchLifiSwapQuote`).
			request: QuoteRequestFromAmount;
			// A Solana-source quote's LI.FI ceiling, read off its own transaction: its network fee, with
			// headroom for the re-quote execution signs, plus the rent of the accounts it creates, in
			// lamports. What the form and the review budget beyond the amount, and execution holds the
			// re-quote's own ceiling to. An EVM source's is priced in the form from the quote's gas.
			solFeeCeiling?: bigint;
			// A BTC-source quote's own UTXO selection, priced for its outputs over the spendable UTXOs:
			// `outputVSizes` are those of LI.FI's deposit, memo and fee, without the change. What the
			// form budgets, the review shows and execution pays.
			btcSelection?: { utxosFee: UtxosFee; outputVSizes: number[] };
			type?: string;
	  }
	| {
			provider: SwapProvider.RIFT;
			// Rift's estimate, `estimated_amount_out`. No `receiveOutMinimum`: Rift executes at
			// whatever price it finds once the deposit arrives, so the slippage control must not
			// affect this offer.
			receiveAmount: bigint;
			// The whole quote, which execution orders from.
			swapDetails: RiftQuote;
			type?: string;
	  };

interface KongQuoteParams {
	swap: SwapAmountsReply;
	tokens: Token[];
}

interface IcpQuoteParams {
	swap: ICPSwapResult;
	slippage: Slippage;
	destToken: IcToken;
}

interface SwapQuoteParams extends SwapQuoteObserver {
	identity: Identity;
	sourceToken: IcToken;
	destinationToken: IcToken;
	sourceAmount: bigint;
}
interface BaseSwapProvider<T extends SwapProvider, QuoteResult, QuoteMapParams> {
	key: T;
	getQuote: (params: SwapQuoteParams) => Promise<QuoteResult>;
	mapQuoteResult: (params: QuoteMapParams) => SwapMappedResult;
	isEnabled: boolean;
	getSupportedTokens?: (params: { identity: Identity }) => Promise<Set<string>>;
	getSupportedDestinations: GetSupportedDestinationsFn;
}

type KongSwapProvider = BaseSwapProvider<SwapProvider.KONG_SWAP, SwapAmountsReply, KongQuoteParams>;

type IcpSwapProvider = BaseSwapProvider<SwapProvider.ICP_SWAP, ICPSwapResult, IcpQuoteParams>;

// `getQuote` may resolve to `undefined` — an unorderable amount or an unpaired
// token is a non-offer, not an error — so `fetchSwapAmountsICP` maps only when a
// quote actually came back.
type OisyTradeSwapProvider = BaseSwapProvider<
	SwapProvider.OISY_TRADE,
	OisyTradeQuote | undefined,
	{ quote: OisyTradeQuote }
>;

export type SwapProviderConfig = KongSwapProvider | IcpSwapProvider | OisyTradeSwapProvider;

export interface EvmSwapProviderConfig {
	key: SwapProvider;
	getQuote: (params: EvmQuoteParams) => Promise<SwapMappedResult | undefined>;
	isEnabled: boolean;
	getSupportedTokens?: () => Promise<Set<string>>;
	getSupportedDestinations: GetSupportedDestinationsFn;
}

export interface SolSwapProviderConfig {
	key: SwapProvider;
	getQuote: (params: NearIntentsQuoteParams) => Promise<SwapMappedResult | undefined>;
	isEnabled: boolean;
	getSupportedTokens?: () => Promise<Set<string>>;
	getSupportedDestinations: GetSupportedDestinationsFn;
}

export interface XrpSwapProviderConfig {
	key: SwapProvider;
	getQuote: (params: NearIntentsQuoteParams) => Promise<SwapMappedResult | undefined>;
	isEnabled: boolean;
	getSupportedTokens?: () => Promise<Set<string>>;
	getSupportedDestinations: GetSupportedDestinationsFn;
}

export interface SwapParams {
	identity: Identity;
	progress: (step: ProgressStepsSwap) => void;
	sourceToken: IcTokenToggleable;
	destinationToken: IcTokenToggleable;
	swapAmount: Amount;
	receiveAmount: bigint;
	slippageValue: Amount;
	sourceTokenFee: bigint;
	isSourceTokenIcrc2: boolean;
	setFailedProgressStep?: (step: ProgressStepsSwap) => void;
	tryToWithdraw?: boolean;
	withdrawDestinationTokens?: boolean;
}

export interface IcpSwapWithdrawParams {
	identity: Identity;
	canisterId: string;
	tokenId: string;
	amount: bigint;
	fee: bigint;
	sourceToken: IcTokenToggleable;
	destinationToken: IcTokenToggleable;
	setFailedProgressStep?: (step: ProgressStepsSwap) => void;
}

export interface IcpSwapManualWithdrawParams {
	identity: Identity;
	withdrawDestinationTokens: boolean;
	canisterId: string;
	sourceToken: IcTokenToggleable;
	destinationToken: IcTokenToggleable;
	setFailedProgressStep?: (step: ProgressStepsSwap) => void;
}

export interface IcpSwapWithdrawResponse {
	code: SwapErrorCodes;
	message?: string;
	variant?: 'error' | 'warning' | 'info';
	swapSucceded?: boolean;
}

export interface FormatSlippageParams {
	slippageValue: OptionAmount;
	receiveAmount: bigint;
	decimals: number;
}

/**
 * Quote payload of either Velora execution mode. The two shapes are mutually exclusive —
 * `DeltaPrice.partner` is an object while `OptimalRate.partner` is a string — so this is a
 * union discriminated by `VeloraSwapTypes`, never an intersection.
 */
export type VeloraSwapDetails = DeltaPrice | OptimalRate;

export interface GetQuoteParams extends QuoteParams<'all' | 'market'> {
	destChainId?: number;
}

export interface EvmQuoteParams extends SwapQuoteObserver {
	sourceToken: Erc20Token;
	destinationToken: Erc20Token | IcToken;
	amount: bigint;
	userAddress: OptionEthAddress;
	// The user's address on the destination chain, for cross-chain providers that pay out
	// there. Absent, such providers fall back to `userAddress`.
	recipientAddress?: string;
	slippage: Slippage;
}

export interface NearIntentsQuoteParams extends SwapQuoteObserver {
	sourceToken: Token;
	destinationToken: Token;
	amount: bigint;
	userAddress: OptionAddress<Address>;
	recipientAddress?: string;
	slippage: Slippage;
}

export interface GetWithdrawableTokenParams {
	tokenAddress: string;
	sourceToken: IcTokenToggleable;
	destinationToken: IcTokenToggleable;
}

export interface OneSecSwapDetails {
	transferFeeInUnits: bigint;
	protocolFeeInPercent: number;
}

export type ChainFusionFee = ProviderFee & {
	labelPath: string;
	/**
	 * Whether the fee comes out of the converted amount, reducing what the user receives.
	 *
	 * It decides two things at once: the receive amount, and where the fee is disclosed. A
	 * deducted fee is already visible as the gap between the pay and receive amounts, so it is
	 * stated in the provider sheet; a fee paid on top is itemized and totaled in the form's fee
	 * section — see `chainFusionProviderDetailsFees` / `chainFusionFeeSectionFees`.
	 *
	 * The test is what the minter actually takes out of the amount it credits or pays out,
	 * which is not the same as what the Convert flow displays — a real BTC → ckBTC
	 * conversion showed Convert quoting 1:1 while the minter withheld its KYT fee. So:
	 * - **Flagged:** the ckBTC KYT fee on a BTC → ckBTC deposit, and the Bitcoin network +
	 *   minter fee on a ckBTC → BTC withdrawal (`IcTokenFees`'s `totalDestinationTokenFee`).
	 *   Not the KYT fee on a withdrawal: finalized withdrawals pay out exactly
	 *   `amount - bitcoin_fee - minter_fee`.
	 * - **Not flagged:** a ck ledger fee, because `approve(amount)` debits `amount + fee`
	 *   while the minter moves the full `amount`.
	 * - **Not flagged:** the BTC network fee of a deposit — UTXO selection covers it out of
	 *   the transaction's change, not out of the deposited amount.
	 * - **Not flagged:** the Ethereum gas of a ckETH withdrawal, although the minter does
	 *   deduct it. The estimate is a doubled, mostly-reimbursed ceiling, so quoting it as a
	 *   deduction would under-report what lands by more than it over-reports.
	 */
	deductedFromAmount?: boolean;
};

export interface ChainFusionSwapDetails {
	// Charged in the source token, in source-token units. Whether an entry also comes out
	// of the converted amount is `deductedFromAmount`'s job, not this list's — a ck ledger
	// fee belongs here yet is paid on top of the amount.
	sourceFees: ChainFusionFee[];
	// Charged in a third token the user must hold (ckETH for ckERC20 → ERC20; native
	// ETH gas is already handled by the EVM wizard's fee context).
	externalFees: ChainFusionFee[];
	// Minter-enforced floor, in source-token units, when the direction has one.
	minimumAmount?: bigint;
	// Whether the minter info the quote read was certified, set only by the directions
	// that consult it (ckETH → ETH). Mirrors Convert's `minter-info-not-certified` gate:
	// an uncertified read blocks Review until the certified update lands.
	minterInfoCertified?: boolean;
	// SOL → ckSOL only: the deposit address and the automatic deposit fee the offer was priced
	// with, which the minter's `watch_deposit_address` answer has to match before any SOL moves.
	solDeposit?: { address: SolAddress; automaticDepositFee: bigint };
}

/**
 * One ck conversion pair: a ck ledger and the native token it is backed by.
 *
 * Resolved from the curated ck token environment rather than from a runtime token
 * list, because a provider's `getSupportedTokens` is invoked with no arguments and
 * `getSupportedDestinations` only ever sees the source token. The 1Sec analogue is
 * `DEFAULT_CONFIG.tokens`.
 */
export interface ChainFusionPair {
	ckLedgerCanisterId: LedgerCanisterIdText;
	twinToken: Token;
}

export interface OneSecIcpToEvmParams {
	identity: Identity;
	progress: (step: ProgressStepsSwap) => void;
	sourceToken: IcToken;
	destinationToken: Erc20Token;
	swapAmount: Amount;
	userEthAddress: EthAddress;
	setFailedProgressStep?: (step: ProgressStepsSwap) => void;
	/**
	 * FE-generated UUID. The swap lifecycle is mirrored to the backend's
	 * active-user-transactions store so the FE can resume polling across
	 * logout / tab close. Terminal-state side-effects (wallet refresh,
	 * telemetry) are wired off the AUT store, not via callbacks — they fire
	 * whether the swap settles in this session or after a refresh via the
	 * poller.
	 */
	swapId: string;
}

export interface OneSecEvmToIcpParams extends RequiredTransactionFeeData {
	identity: Identity;
	progress: (step: ProgressStepsSwap) => void;
	sourceToken: Erc20Token;
	destinationToken: IcToken;
	swapAmount: Amount;
	userEthAddress: EthAddress;
	setFailedProgressStep?: (step: ProgressStepsSwap) => void;
	/**
	 * FE-generated UUID. See {@link OneSecIcpToEvmParams.swapId}.
	 */
	swapId: string;
}

export interface IcpBridgeQuoteParams extends SwapQuoteObserver {
	sourceToken: Token;
	destinationToken: Token;
	amount: bigint;
	userEthAddress: OptionEthAddress;
	slippage: Slippage;
}

export interface IcpBridgeSwapProviderConfig {
	key: SwapProvider;
	getQuote: (params: IcpBridgeQuoteParams) => Promise<SwapMappedResult | undefined>;
	isEnabled: boolean;
	getSupportedTokens?: () => Promise<Set<string>>;
	getSupportedDestinations: GetSupportedDestinationsFn;
}

export interface BtcQuoteParams extends SwapQuoteObserver {
	sourceToken: Token;
	destinationToken: Token;
	amount: bigint;
	// The user's own Bitcoin address, the source of the UTXOs a deposit spends.
	userBtcAddress: BtcAddress;
	// The user's address on the destination chain. Chain Fusion ignores it (a BTC → ckBTC
	// deposit credits the user's own principal); cross-chain providers pay out to it.
	recipientAddress?: string;
	slippage: Slippage;
}

export interface BtcSwapProviderConfig {
	key: SwapProvider;
	getQuote: (params: BtcQuoteParams) => Promise<SwapMappedResult | undefined>;
	isEnabled: boolean;
	getSupportedTokens?: () => Promise<Set<string>>;
	getSupportedDestinations: GetSupportedDestinationsFn;
}

export interface SwapProvidersConfig {
	name: string;
	logo: string;
	website: string;
}

interface SwapVeloraParams extends RequiredTransactionFeeData {
	identity: Identity;
	progress: (step: ProgressStep) => void;
	sourceToken: ErcFungibleToken;
	destinationToken: ErcFungibleToken;
	swapAmount: Amount;
	receiveAmount: bigint;
	slippageValue: Amount;
	sourceNetwork: EthereumNetwork;
	userAddress: EthAddress;
	isGasless: boolean;
}

export interface SwapVeloraDeltaParams extends SwapVeloraParams {
	swapDetails: DeltaPrice;
}

export interface SwapVeloraMarketParams extends SwapVeloraParams {
	swapDetails: OptimalRate;
}

export interface SwapLifiEvmParams extends RequiredTransactionFeeData {
	identity: Identity;
	progress: (step: ProgressStep) => void;
	sourceToken: ErcFungibleToken;
	destinationToken: Token;
	swapAmount: Amount;
	sourceNetwork: EthereumNetwork;
	userAddress: EthAddress;
	offer: Extract<SwapMappedResult, { provider: SwapProvider.LIFI }>;
	// The swap transaction's network fee ceiling the user reviewed: the review cannot confirm until it
	// is known, since an ERC-20's approval is paid before execution compares against it. Execution
	// never signs one above it.
	reviewedFeeCeiling: bigint;
	// The total network fee the review showed, the approvals included: an ERC-20 source's balance
	// must cover it before the approval is paid.
	reviewedFee: bigint;
	// The ERC-20s OISY knows on the source network, enabled or not: those with an allowance to the
	// Diamond are what no call of the route may target (`lifiUserTokenAddresses`).
	userTokenAddresses: string[];
}

export interface SwapLifiSolParams {
	identity: Identity;
	progress: (step: ProgressStep) => void;
	sourceToken: Token;
	destinationToken: Token;
	swapAmount: Amount;
	userAddress: SolAddress;
	offer: Extract<SwapMappedResult, { provider: SwapProvider.LIFI }>;
	// The LI.FI ceiling the user reviewed, in lamports: the transaction's network fee plus the rent of
	// the accounts it creates. Execution never signs one whose ceiling is above it.
	reviewedCeiling: bigint;
}

export interface SwapRiftEvmParams extends RequiredTransactionFeeData {
	identity: Identity;
	progress: (step: ProgressStep) => void;
	sourceToken: ErcFungibleToken;
	destinationToken: Token;
	swapAmount: Amount;
	sourceNetwork: EthereumNetwork;
	// The user's EVM address: the deposit's sender, and the order's refund address.
	userAddress: EthAddress;
	// The user's Bitcoin address, where Rift pays out.
	recipientAddress: BtcAddress;
	offer: Extract<SwapMappedResult, { provider: SwapProvider.RIFT }>;
}

export interface SwapRiftBtcParams {
	identity: Identity;
	progress: (step: ProgressStep) => void;
	sourceToken: Token;
	destinationToken: Token;
	swapAmount: Amount;
	// The user's Bitcoin address: the source of the inputs, where the change goes, and the order's
	// refund address.
	userAddress: BtcAddress;
	// The user's address on the destination chain, where Rift pays out.
	recipientAddress: EthAddress;
	network: BitcoinNetwork;
	offer: Extract<SwapMappedResult, { provider: SwapProvider.RIFT }>;
	// The selection and the fee the user reviewed, for the one plain transfer to the deposit address.
	utxosFee: UtxosFee;
}

export interface SwapLifiBtcParams {
	identity: Identity;
	progress: (step: ProgressStep) => void;
	sourceToken: Token;
	destinationToken: Token;
	swapAmount: Amount;
	// The user's Bitcoin address: LI.FI's `fromAddress`, the source of the inputs and where the change
	// goes.
	userAddress: BtcAddress;
	network: BitcoinNetwork;
	offer: Extract<SwapMappedResult, { provider: SwapProvider.LIFI }>;
	// The selection and the fee the user reviewed, priced for LI.FI's layout. Execution pays that fee,
	// plus any change below 1,000 sats, which goes to the miner, and refuses a re-quoted layout it no
	// longer prices.
	utxosFee: UtxosFee;
}

interface SwapNearIntentsParams {
	identity: Identity;
	progress: (step: ProgressStep) => void;
	sourceToken: Token;
	swapAmount: Amount;
	swapDetails: NearIntentsQuoteResponse;
	// The max slippage the review showed; the quote must have been requested with it.
	slippageValue: OptionAmount;
}

export interface SwapNearIntentsEvmParams
	extends SwapNearIntentsParams, RequiredTransactionFeeData {
	sourceToken: ErcFungibleToken;
	destinationToken: ErcFungibleToken;
	receiveAmount: bigint;
	sourceNetwork: EthereumNetwork;
	userAddress: EthAddress;
}

export interface SwapNearIntentsSolParams extends SwapNearIntentsParams {
	destinationToken: Token;
	userAddress: SolAddress;
}

export interface SwapNearIntentsXrpParams extends SwapNearIntentsParams {
	destinationToken: Token;
	// The user's own XRP address: the deposit is paid from it, and 1Click refunds to it.
	userAddress: XrpAddress;
	network: XrpNetworkType;
	// The transaction cost the user reviewed, in drops; `sendXrp` signs exactly this.
	fee: XrpBalance;
}

export interface SwapNearIntentsBtcParams extends SwapNearIntentsParams {
	destinationToken: Token;
	// The user's own Bitcoin address, the source of the UTXOs the deposit spends.
	userAddress: BtcAddress;
	network: BitcoinNetwork;
	utxosFee: UtxosFee;
}

export interface DeltaSwapResponse {
	delta: DeltaPrice;
}
