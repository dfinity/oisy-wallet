<script lang="ts">
	import { isNullish, nonNullish } from '@dfinity/utils';
	import ConvertAmountExchange from '$lib/components/convert/ConvertAmountExchange.svelte';
	import NetworkWithLogo from '$lib/components/networks/NetworkWithLogo.svelte';
	import SendData from '$lib/components/send/SendData.svelte';
	import SendDataSpender from '$lib/components/send/SendDataSpender.svelte';
	import ContentWithToolbar from '$lib/components/ui/ContentWithToolbar.svelte';
	import MessageBox from '$lib/components/ui/MessageBox.svelte';
	import Tabs from '$lib/components/ui/Tabs.svelte';
	import WalletConnectActions from '$lib/components/wallet-connect/WalletConnectActions.svelte';
	import WalletConnectData from '$lib/components/wallet-connect/WalletConnectData.svelte';
	import WalletConnectModalValue from '$lib/components/wallet-connect/WalletConnectModalValue.svelte';
	import WalletConnectScamWarning from '$lib/components/wallet-connect/WalletConnectScamWarning.svelte';
	import { MAX_TIMER_DELAY_MILLIS, ZERO } from '$lib/constants/app.constants';
	import { exchanges } from '$lib/derived/exchange.derived';
	import { i18n } from '$lib/stores/i18n.store';
	import type { Token } from '$lib/types/token';
	import { absBigInt, maxBigInt } from '$lib/utils/bigint.utils';
	import { formatToken, shortenWithMiddleEllipsis } from '$lib/utils/format.utils';
	import SolInstructionsList from '$sol/components/transactions/SolInstructionsList.svelte';
	import SolAddressActions from '$sol/components/wallet-connect/SolAddressActions.svelte';
	import SolWalletConnectDurableNonce from '$sol/components/wallet-connect/SolWalletConnectDurableNonce.svelte';
	import SolWalletConnectSimulationPreview from '$sol/components/wallet-connect/SolWalletConnectSimulationPreview.svelte';
	import SolWalletConnectTransferParties from '$sol/components/wallet-connect/SolWalletConnectTransferParties.svelte';
	import SolWalletConnectUnreadPrograms from '$sol/components/wallet-connect/SolWalletConnectUnreadPrograms.svelte';
	import {
		SOLANA_LAMPORTS_PER_SIGNATURE,
		SOLANA_PRIORITIZATION_FEE_BASELINE_FLOOR_USD,
		SOLANA_PRIORITIZATION_FEE_NOTICE_MULTIPLIER,
		SOLANA_PRIORITIZATION_FEE_WARNING_MULTIPLIER
	} from '$sol/constants/sol.constants';
	import { splTokens } from '$sol/derived/spl.derived';
	import { splScaledUiAmountStore } from '$sol/stores/spl-scaled-ui-amount.store';
	import { splTokenMetadataStore } from '$sol/stores/spl-token-metadata.store';
	import type { SolInstructionSummary } from '$sol/types/sol-instruction-summary';
	import type {
		SolSimulationPreview,
		SolSimulationResult,
		SolUnreadProgram
	} from '$sol/types/sol-simulation';
	import type { SolTransferParties } from '$sol/types/sol-transaction';
	import type { SolTransactionSummary } from '$sol/types/sol-transaction-summary';
	import { mapNetworkIdToNetwork } from '$sol/utils/network.utils';
	import { solMessageMatchesSimulation } from '$sol/utils/sol-message-summary.utils';
	import {
		toDisplayedSolInstructions,
		toDisplayedSolSimulationPreview,
		toDisplayedSplAmount
	} from '$sol/utils/sol-scaled-ui-amount-display.utils';
	import { solTokenSymbol, solUnknownTokenAddresses } from '$sol/utils/sol-token-name.utils';
	import {
		flattenInstructions,
		formatSolTransactionSummary,
		solAppAccountCost,
		solAtaFee
	} from '$sol/utils/sol-transaction-summary.utils';

	interface Props {
		destination: string;
		source: string;
		application: string;
		data?: string;
		token: Token;
		// Native token of the network the request targets. Fees are always paid in SOL, even
		// when the transaction itself moves an SPL token.
		feeToken: Token;
		prioritizationFee?: bigint;
		prioritizationFeeEstimate?: bigint;
		// How many signatures the message requires, which the base fee is charged on once each. Every
		// message carries at least its fee payer's, so that is what the review assumes until the
		// decode settles.
		requiredSignatures?: number;
		// Whether the user's wallet pays the base and priority fees, which it does not when the message
		// names another account to pay them, as a dApp sponsoring the request does. Until the decode
		// says otherwise it is taken to, as the review has always assumed.
		walletPaysFees?: boolean;
		isApproval?: boolean;
		// Whether the message cannot be stated faithfully, which is what the signing flow refuses on.
		ambiguous?: boolean;
		// Whether the decode has settled. Until it has, nothing here is an answer yet - the balance
		// changes in particular would read as unavailable rather than as not asked for.
		decoded?: boolean;
		unreviewed?: boolean;
		// What a simulation says this message would do to the user's own accounts. Absent whenever
		// the simulation could not be obtained, in which case the review shows what it always has.
		preview?: SolSimulationPreview;
		// The scaled UI amount of each mint the request creates, from the run: the network has no
		// account of such a mint until the request runs.
		createdMints?: SolSimulationResult['createdMints'];
		// What the simulated run does, instruction by instruction. The rent of the accounts it opens
		// is the only part the fee block reads; rendering the list itself comes separately.
		instructions?: SolInstructionSummary[];
		// Whether that list came from a simulated run rather than from the message itself. The two
		// say different things: a run reveals the calls made inside other programs, a message
		// states only its own.
		simulatedInstructions?: boolean;
		// What the message says it moves, read from its own instructions. Stated to the user only
		// when the simulated run agrees with it.
		messageSummary?: SolTransactionSummary;
		// Who the transaction spends from, derived from the transfer instructions it contains. Where
		// the value ends up is left to the simulated balance changes. Absent until the decode settles.
		parties?: SolTransferParties;
		// Whether a close in that list pays an account's balance to an address that is not the
		// user's wallet. Read from the list rather than the message, which cannot see a close made
		// inside another program.
		closesPayOthers?: boolean;
		// Whether the request asks OISY to send a message that names another account to pay its fee.
		// A send goes out with the wallet as the fee payer, which is not the transaction reviewed here,
		// so the signing flow refuses it.
		feePaidByOthers?: boolean;
		// Whether the request grants an allowance and no simulated run came back to state how much
		// the spender may spend. The signing flow refuses it.
		approvalWithoutSimulation?: boolean;
		// Whether the message carries an instruction OISY cannot read that no simulated run described:
		// none came back, or the one that did left that instruction unaccounted for. The signing flow
		// refuses it.
		unreviewedNotDescribed?: boolean;
		// The programs the simulated run calls from inside another program's instruction that OISY
		// does not know. What such a call does to funds the user holds in an application is in
		// neither the balance changes nor the operations, so the review names them and asks the user
		// to confirm; the confirmation is bound back to the caller, which holds the button on it.
		unreadPrograms?: SolUnreadProgram[];
		unreadProgramsAcknowledged?: boolean;
		// Whether the request asks OISY to sign, without sending it, a message whose lifetime is a
		// durable nonce: once signed, the application can send it at any time. The review says so and
		// asks the user to confirm; the confirmation is bound back to the caller, which holds the
		// button on it.
		durableNonce?: boolean;
		durableNonceAcknowledged?: boolean;
		// WalletConnect's Verify API flags the requesting site as a scam: the review says so and
		// offers Reject only.
		flaggedAsScam?: boolean;
		approveDisabled?: boolean;
		onApprove: () => void;
		onReject: () => void;
	}

	let {
		destination,
		source,
		application,
		data,
		token,
		feeToken,
		prioritizationFee,
		prioritizationFeeEstimate,
		requiredSignatures = 1,
		walletPaysFees = true,
		isApproval = false,
		ambiguous = false,
		decoded = false,
		unreviewed = false,
		preview,
		createdMints,
		instructions,
		simulatedInstructions = false,
		messageSummary,
		parties,
		closesPayOthers = false,
		feePaidByOthers = false,
		approvalWithoutSimulation = false,
		unreviewedNotDescribed = false,
		unreadPrograms = [],
		unreadProgramsAcknowledged = $bindable(false),
		durableNonce = false,
		durableNonceAcknowledged = $bindable(false),
		flaggedAsScam = false,
		approveDisabled = false,
		onApprove,
		onReject
	}: Props = $props();

	let activeTab = $state('summary');

	// The confirmations the unread programs and a durable nonce ask for hold the button, and only the
	// button: the notices read `approveDisabled` as whether the request can be acted on at all, which
	// it can.
	let approveHeld = $derived(
		approveDisabled ||
			(unreadPrograms.length > 0 && !unreadProgramsAcknowledged) ||
			(durableNonce && !durableNonceAcknowledged)
	);

	// What the token accounts cost this message: the rent of the ones it opens, less what the ones
	// it closes hand back. Charged like a fee and part of neither the base nor the bid, so it is
	// stated as its own line rather than folded into either.
	let ataFee = $derived(solAtaFee({ instructions: instructions ?? [], userAddress: source }));

	// What the message pays to open accounts for applications. A line of its own rather than part of
	// the rent above: the user can always close a token account and get its rent back, while an
	// application's account returns its rent only if the application chooses to.
	let appAccountCost = $derived(solAppAccountCost({ instructions: instructions ?? [] }));

	let feeExchangeRate = $derived($exchanges?.[feeToken.id]?.usd);

	// The amounts of a mint with a scaled UI amount, as the review shows them. Only shown: every check
	// here and before reads the raw amounts the run states.
	let solanaNetwork = $derived(mapNetworkIdToNetwork(feeToken.network.id));

	// A scheduled multiplier changes what a created mint's amounts state at its effective time. The
	// store notifies its readers then, but holds none of these, so the review counts the switches
	// itself and states the amounts again at each.
	let createdMintSwitches = $state(0);

	$effect(() => {
		const now = Date.now();

		const timers = Object.values(createdMints ?? {})
			.filter(nonNullish)
			.filter(({ multiplier, newMultiplier }) => newMultiplier !== multiplier)
			.map(({ newMultiplierEffectiveTimestamp }) => newMultiplierEffectiveTimestamp * 1000 - now)
			.filter((delay) => delay > 0 && delay <= MAX_TIMER_DELAY_MILLIS)
			.map((delay) => setTimeout(() => (createdMintSwitches += 1), delay));

		return () => timers.forEach((timer) => clearTimeout(timer));
	});

	let scaledUiAmounts = $derived.by(() => {
		// Read for its changes alone: each one states the amounts again.
		void createdMintSwitches;

		return nonNullish(solanaNetwork)
			? { ...$splScaledUiAmountStore[solanaNetwork], ...createdMints }
			: undefined;
	});

	let displayedPreview = $derived(
		nonNullish(preview) ? toDisplayedSolSimulationPreview({ preview, scaledUiAmounts }) : undefined
	);

	let displayedInstructions = $derived(
		nonNullish(instructions)
			? toDisplayedSolInstructions({ instructions, scaledUiAmounts })
			: undefined
	);

	// Charged for every signature the message requires rather than once per message, so a message a
	// dApp co-signs pays it twice.
	let baseFee = $derived(SOLANA_LAMPORTS_PER_SIGNATURE * BigInt(requiredSignatures));

	// What the transaction costs the user beyond what it moves: every line of the fee section the
	// wallet pays. The simulated SOL balance carries all of it and the message states none of it, so
	// it is the room the comparison of the two allows. A request the dApp sponsors leaves the base and
	// priority fees out: the user's balance pays neither, so allowing for them would make room for an
	// outflow nothing explains.
	let costs = $derived(
		(walletPaysFees ? baseFee + (prioritizationFee ?? ZERO) : ZERO) + ataFee + appAccountCost
	);

	// The message read on its own says a plain send, receive or swap, and the run agrees that this
	// is all it does. Anything less than agreement is left unsaid: a confident sentence over a
	// transaction that does something else is worse than no sentence at all.
	let statedSummary = $derived(
		nonNullish(messageSummary) &&
			nonNullish(preview) &&
			solMessageMatchesSimulation({ summary: messageSummary, preview, costs })
			? messageSummary
			: undefined
	);

	// The programs the run went through, in the order it reached them and each named once. The
	// message names none of them itself: a routed swap performs every call inside another program.
	//
	// Only the programs that moved something. An instruction the wallet could not read names its
	// program too, and most transactions carry a couple that change nothing the user holds, so
	// counting those here would bury the program that did the work among its housekeeping. A token
	// batch's heading names the token program, which runs the batch rather than doing the trade.
	let venues = $derived([
		...new Set(
			flattenInstructions(instructions ?? [])
				.filter(({ kind }) => kind !== 'unknown' && kind !== 'batch')
				.map(({ program }) => program)
				.filter(nonNullish)
		)
	]);

	// The mints this line names, so an unnamed one is numbered against the others it stands with.
	let summaryTokenAddresses = $derived(
		solUnknownTokenAddresses({
			tokenAddresses: [statedSummary?.spent, statedSummary?.received].map(
				(change) => change?.tokenAddress
			),
			tokens: $splTokens,
			networkId: token.network.id,
			metadata: $splTokenMetadataStore
		})
	);

	// Whether a run took place at all, which the preview alone does not say: it is omitted when the
	// run changed nothing the user owns, and the parties come back whole either way. Shared so the
	// caveat and the answer below can never disagree about whether anything was simulated.
	let simulationObtained = $derived(nonNullish(preview) || parties?.partial === false);

	let summaryText = $derived(
		nonNullish(statedSummary)
			? formatSolTransactionSummary({
					summary: statedSummary,
					i18n: $i18n,
					symbolOf: (tokenAddress) =>
						solTokenSymbol({
							tokenAddress,
							tokens: $splTokens,
							networkId: token.network.id,
							metadata: $splTokenMetadataStore,
							unknownTokenAddresses: summaryTokenAddresses,
							unknownTokenLabel: $i18n.transaction.text.unknown_token,
							unknownTokenNamedLabel: $i18n.transaction.text.unknown_token_named,
							nativeSymbol: feeToken.symbol
						}),
					amountOf: ({ delta, decimals, tokenAddress }) =>
						formatToken({
							value: absBigInt(
								toDisplayedSplAmount({ amount: delta, tokenAddress, scaledUiAmounts })
							),
							unitName: decimals ?? feeToken.decimals,
							displayDecimals: decimals ?? feeToken.decimals
						})
				})
			: undefined
	);

	let prioritizationFeeFloor = $derived(
		nonNullish(feeExchangeRate) && feeExchangeRate > 0
			? BigInt(
					Math.ceil(
						(SOLANA_PRIORITIZATION_FEE_BASELINE_FLOOR_USD / feeExchangeRate) *
							10 ** feeToken.decimals
					)
				)
			: undefined
	);

	// Whichever of the two arms is available carries the baseline on its own: an unknown exchange
	// rate leaves the network estimate, a failed estimate leaves the floor. With neither there is
	// nothing to call the fee unusual against, so the review shows it and says nothing about it.
	let prioritizationFeeBaseline = $derived(
		maxBigInt(prioritizationFeeFloor, prioritizationFeeEstimate)
	);

	let comparablePrioritizationFee = $derived(
		nonNullish(prioritizationFee) && nonNullish(prioritizationFeeBaseline)
			? { fee: prioritizationFee, baseline: prioritizationFeeBaseline }
			: undefined
	);

	let highPrioritizationFee = $derived(
		nonNullish(comparablePrioritizationFee) &&
			comparablePrioritizationFee.fee >=
				comparablePrioritizationFee.baseline * SOLANA_PRIORITIZATION_FEE_WARNING_MULTIPLIER
	);

	let dappPrioritizationFee = $derived(
		!highPrioritizationFee &&
			nonNullish(comparablePrioritizationFee) &&
			comparablePrioritizationFee.fee >=
				comparablePrioritizationFee.baseline * SOLANA_PRIORITIZATION_FEE_NOTICE_MULTIPLIER
	);
</script>

{#snippet feeValue({ kind, feeAmount }: { kind: string; feeAmount: bigint })}
	{@const formattedFee = formatToken({
		value: feeAmount,
		unitName: feeToken.decimals,
		displayDecimals: feeToken.decimals
	})}

	<div class="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
		<span class="text-tertiary">{kind}</span>

		<span>{`${formattedFee} ${feeToken.symbol}`}</span>

		<div class="text-tertiary">
			<ConvertAmountExchange amount={formattedFee} exchangeRate={feeExchangeRate} />
		</div>
	</div>
{/snippet}

<ContentWithToolbar>
	{#if flaggedAsScam}
		<WalletConnectScamWarning />
	{/if}

	<!-- One notice, whichever fits, and the refusal comes first: a message the signing flow will not
	     sign makes every caveat below it moot, since they qualify a review nobody is going to act
	     on. It is the only notice here that is an error rather than a warning, because it describes
	     what the wallet has already decided rather than something for the user to weigh.
	     A message OISY could not decode is a warning once a simulated run described it, and
	     says the review is simulated only when a simulation was in fact obtained, since one can
	     fail; without such a run it is refused. A message that decoded but does not reduce to a send, a receive or a swap the run
	     agrees with is the case the user has to read the detail for, so it says so; it names the
	     simulated changes, so it waits for a run to exist and for the decode to settle, and the
	     absence of a run has a warning of its own. A message that does reduce still shows
	     simulated figures, which is a caveat and no more. -->
	<!-- A close that pays somebody else is asked about first, because the instruction mapper
	     refuses one the message states and so marks the request ambiguous as well: the two would
	     both be true of the commonest case, and the general sentence would be shown for the
	     specific thing that is wrong with it. -->
	<!-- A send another account is named to pay for is asked about before either: it goes out with
	     the wallet as the fee payer, so everything else here was read from a transaction other than
	     the one OISY would sign. -->
	<!-- Above the caveats, because it is the one notice that asks something of the user: approving
	     waits for the confirmation it carries. A refusal hides it, since there is nothing left to
	     confirm on a request OISY will not sign. -->
	{#if !feePaidByOthers && !ambiguous && !closesPayOthers && !unreviewedNotDescribed && unreadPrograms.length > 0}
		<SolWalletConnectUnreadPrograms
			network={token.network}
			programs={unreadPrograms}
			bind:acknowledged={unreadProgramsAcknowledged}
		/>
	{/if}

	<!-- Asks something of the user too, on the same terms, and is hidden by a refusal for the same
	     reason. -->
	{#if !feePaidByOthers && !ambiguous && !closesPayOthers && !approvalWithoutSimulation && !unreviewedNotDescribed && !flaggedAsScam && durableNonce}
		<SolWalletConnectDurableNonce bind:acknowledged={durableNonceAcknowledged} />
	{/if}

	{#if feePaidByOthers}
		<!-- A live region for the same reason as the refusals below: it is why Approve stays
		     unusable. -->
		<div role="alert">
			<MessageBox level="error">{$i18n.wallet_connect.text.fee_paid_by_others}</MessageBox>
		</div>
	{:else if closesPayOthers}
		<!-- `role="alert"` because this arrives only once the decode settles, and it is the reason
		     the Approve button never becomes usable: without a live region a screen-reader user is
		     left on a button that will not proceed and never hears why. The same reasoning as the
		     destination-tag error, and applied here rather than inside `MessageBox`, which every
		     other notice on this screen also uses. -->
		<div role="alert">
			<MessageBox level="error">{$i18n.wallet_connect.text.close_pays_others}</MessageBox>
		</div>
	{:else if ambiguous}
		<!-- Same live region, same reason: it is why Approve stays unusable. -->
		<div role="alert">
			<MessageBox level="error">{$i18n.wallet_connect.text.cannot_be_shown}</MessageBox>
		</div>
	{:else if approvalWithoutSimulation}
		<!-- Same live region, same reason. -->
		<div role="alert">
			<MessageBox level="error">{$i18n.wallet_connect.text.approval_without_simulation}</MessageBox>
		</div>
	{:else if unreviewedNotDescribed}
		<!-- Same live region, same reason. Worded as the signing flow's refusal is, which tells a run
		     that never came back from one that left the instruction unaccounted for. -->
		<div role="alert">
			<MessageBox level="error">
				{simulatedInstructions
					? $i18n.wallet_connect.text.unreviewed_not_described_by_simulation
					: $i18n.wallet_connect.text.unreviewed_without_simulation}
			</MessageBox>
		</div>
	{:else if unreviewed}
		<MessageBox level="warning">
			{nonNullish(preview)
				? $i18n.wallet_connect.text.unreviewed_instructions_simulated
				: $i18n.wallet_connect.text.unreviewed_instructions}
		</MessageBox>
	{:else if nonNullish(preview) && !approveDisabled && isNullish(statedSummary)}
		<MessageBox level="warning">{$i18n.wallet_connect.text.multiple_operations}</MessageBox>
	{:else if simulationObtained}
		<MessageBox level="info">{$i18n.wallet_connect.text.simulated_review}</MessageBox>
	{/if}

	<!-- Everything below qualifies a review that is going to be acted on. None of it applies to a
	     message the wallet has already decided it will not sign, and the partial-parties notice is
	     actively wrong there: it tells the user which lists to read on a request that is refused. -->
	{#if !feePaidByOthers && !ambiguous && !closesPayOthers && !approvalWithoutSimulation && !unreviewedNotDescribed}
		<!-- An authority change moves no funds at all, so a diff of amounts alone would describe the
		     theft as nothing happening. It is named first among the fund warnings for that reason. -->
		{#if nonNullish(preview) && preview.controlChanges.length > 0}
			<MessageBox level="warning">{$i18n.wallet_connect.text.simulation_control_change}</MessageBox>
		{/if}

		<!-- Stated whenever the parties were derived from top-level instructions alone, not only when
		     something visibly failed: an empty list on a transaction that clearly spends something is
		     the single most dangerous thing this review can show. -->
		{#if parties?.partial === true}
			<MessageBox level="warning">{$i18n.wallet_connect.text.transfer_parties_partial}</MessageBox>
		{/if}

		{#if dappPrioritizationFee}
			<MessageBox level="info">{$i18n.wallet_connect.text.dapp_prioritization_fee}</MessageBox>
		{:else if highPrioritizationFee}
			<MessageBox level="warning">{$i18n.wallet_connect.text.high_prioritization_fee}</MessageBox>
		{/if}
	{/if}

	<!-- What the message itself says it does, in one line, before the rows that say it in detail.
	     Stated as plain text and not as a heading: it is a reading of the transaction, and the
	     figures under it are what the user checks it against. -->
	{#if nonNullish(summaryText)}
		<p class="my-4 text-primary" data-tid="message-summary">{summaryText}</p>
	{/if}

	<!-- What the transaction does, and separately what it is made of. The operations are the
	     material a user checks the summary against, not part of the summary: on a routed swap they
	     are a dozen lines, and above the amounts they bury the one figure that matters. -->
	<Tabs
		contentStyleClass="mt-4"
		tabs={[
			{ label: $i18n.transaction.text.tab_summary, id: 'summary' },
			{ label: $i18n.wallet_connect.text.tab_operations, id: 'operations' }
		]}
		bind:activeTab
	>
		{#if activeTab === 'summary'}
			<!-- The review names no recipient of its own: a single destination had to pick one winner out
	     of a swap, and where the value ends up is what the simulated balance changes describe. An
	     approval is the exception, since its delegate is not a recipient and keeps its own row. -->
			<!-- The signer is the connected account and never varies between the requests of a session, so
	     here it costs a row without saying anything about the message in front of the user. The
	     Ethereum review keeps the row, which is why this is opted out rather than removed. -->
			<SendData
				{application}
				destination={null}
				showAmount={false}
				showBalance={false}
				showSigner={false}
				{source}
				{token}
			>
				{#if isApproval}
					<SendDataSpender spender={destination}>
						{#snippet actions()}
							<SolAddressActions address={destination} network={token.network} />
						{/snippet}
					</SendDataSpender>
				{/if}

				{#if nonNullish(parties)}
					<SolWalletConnectTransferParties network={token.network} {parties} userAddress={source} />
				{/if}

				<!-- What the transaction would do to the user's own accounts, and the one section that must
				     be here whether or not there is an answer. An absent section is indistinguishable
				     from a transaction that moves nothing, which is the most dangerous thing this review
				     could imply; the label says which of the two this is, and the missing answer is
				     stated rather than left as a gap. -->
				{#if nonNullish(displayedPreview)}
					<SolWalletConnectSimulationPreview {feeToken} preview={displayedPreview} />
				{:else if decoded}
					<WalletConnectModalValue
						label={simulationObtained
							? $i18n.wallet_connect.text.simulated_changes
							: $i18n.wallet_connect.text.balance_changes}
						ref="balance-changes"
					>
						{#if simulationObtained}
							<!-- A run happened and reported nothing of the user's changing. That is an answer,
							     and a different one from having no answer at all. -->
							<span>{$i18n.wallet_connect.text.balance_changes_none}</span>
						{:else}
							<!-- `role="alert"` for the same reason the refusal above carries one: it arrives
							     once the decode settles, and a reader already past this point would not
							     otherwise hear that the balance changes could not be determined. -->
							<div role="alert">
								<MessageBox level="error">
									{$i18n.wallet_connect.text.balance_changes_unknown}
								</MessageBox>
							</div>
						{/if}
					</WalletConnectModalValue>
				{/if}

				<!-- Where the transaction would run. A program is the closest thing a Solana message has to
			     a recipient, and it is the one party the user can look up before signing, so each is
			     listed with the actions to copy it or open it. -->
				{#if venues.length > 0}
					<WalletConnectModalValue label={$i18n.transaction.text.swap_on} ref="venues">
						<div class="flex flex-col gap-1">
							{#each venues as venue (venue)}
								<span class="flex items-center gap-1" data-tid="venue">
									{shortenWithMiddleEllipsis({ text: venue })}

									<SolAddressActions address={venue} network={token.network} />
								</span>
							{/each}
						</div>
					</WalletConnectModalValue>
				{/if}

				<!-- One heading, and under it what the transaction actually charges: the base fee its
		     signatures cost, what it bids on top, and the rent of any account it opens. Three headings
		     read as three unrelated costs. -->
				<WalletConnectModalValue label={$i18n.fee.text.fee} ref="fee">
					<div class="flex flex-col gap-1">
						<div data-tid="network-fee">
							{@render feeValue({
								kind: $i18n.fee.text.base_kind,
								feeAmount: baseFee
							})}
						</div>

						{#if nonNullish(prioritizationFee)}
							<div data-tid="prioritization-fee">
								{@render feeValue({
									kind: $i18n.fee.text.prioritization_kind,
									feeAmount: prioritizationFee
								})}
							</div>
						{/if}

						{#if ataFee > ZERO}
							<div data-tid="ata-fee">
								{@render feeValue({ kind: $i18n.fee.text.ata_kind, feeAmount: ataFee })}
							</div>
						{/if}

						{#if appAccountCost > ZERO}
							<div data-tid="app-account-fee">
								{@render feeValue({
									kind: $i18n.fee.text.app_account_kind,
									feeAmount: appAccountCost
								})}
							</div>
						{/if}
					</div>
				</WalletConnectModalValue>

				<!-- TODO: add checks for insufficient funds if and when we are able to correctly parse the amount -->

				{#snippet sourceNetwork()}
					<WalletConnectModalValue label={$i18n.send.text.network} ref="network">
						<NetworkWithLogo network={token.network} />
					</WalletConnectModalValue>
				{/snippet}
			</SendData>
		{:else}
			<!-- What the transaction is made of, shown here rather than left to the base64, which nobody
			     can read. A simulated run reveals the calls made inside other programs, which the
			     message states none of, so the heading says which of the two this is. -->
			{#if nonNullish(displayedInstructions) && displayedInstructions.length > 0}
				<WalletConnectModalValue
					label={simulatedInstructions
						? $i18n.wallet_connect.text.simulated_instructions
						: $i18n.transaction.text.tab_instructions}
					ref="contained-instructions"
				>
					<!-- The simulated deltas carry the decimals of a mint the wallet does not list,
					     which an unchecked transfer does not state and the list would otherwise read
					     raw. -->
					<SolInstructionsList
						instructions={displayedInstructions}
						netChanges={displayedPreview?.tokenDeltas}
						{token}
						userAddress={source}
					/>
				</WalletConnectModalValue>
			{/if}

			<WalletConnectData {data} label={$i18n.wallet_connect.text.base64_data} />
		{/if}
	</Tabs>

	{#snippet toolbar()}
		<WalletConnectActions
			approve={!flaggedAsScam}
			approveDisabled={approveHeld}
			{onApprove}
			{onReject}
		/>
	{/snippet}
</ContentWithToolbar>
