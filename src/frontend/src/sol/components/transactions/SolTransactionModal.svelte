<script lang="ts">
	import { isNullish, nonNullish } from '@dfinity/utils';
	import { SOLANA_TOKEN } from '$env/tokens/tokens.sol.env';
	import { ckSolConversionAddresses } from '$icp/derived/cksol.derived';
	import List from '$lib/components/common/List.svelte';
	import ListItem from '$lib/components/common/ListItem.svelte';
	import ModalHero from '$lib/components/common/ModalHero.svelte';
	import NetworkWithLogo from '$lib/components/networks/NetworkWithLogo.svelte';
	import TokenLogo from '$lib/components/tokens/TokenLogo.svelte';
	import TransactionContactCard from '$lib/components/transactions/TransactionContactCard.svelte';
	import AddressActions from '$lib/components/ui/AddressActions.svelte';
	import ButtonCloseModal from '$lib/components/ui/ButtonCloseModal.svelte';
	import ContentWithToolbar from '$lib/components/ui/ContentWithToolbar.svelte';
	import Modal from '$lib/components/ui/Modal.svelte';
	import Tabs from '$lib/components/ui/Tabs.svelte';
	import { ZERO } from '$lib/constants/app.constants';
	import {
		solAddressDevnet,
		solAddressLocal,
		solAddressMainnet
	} from '$lib/derived/address.derived';
	import { currentLanguage } from '$lib/derived/i18n.derived';
	import { i18n } from '$lib/stores/i18n.store';
	import { modalStore, type OpenTransactionParams } from '$lib/stores/modal.store';
	import type { OptionToken } from '$lib/types/token';
	import type { AnyTransactionUi } from '$lib/types/transaction-ui';
	import { absBigInt } from '$lib/utils/bigint.utils';
	import {
		formatSecondsToDate,
		formatToken,
		shortenWithMiddleEllipsis
	} from '$lib/utils/format.utils';
	import { replacePlaceholders } from '$lib/utils/i18n.utils';
	import {
		isNetworkIdSOLDevnet,
		isNetworkIdSOLLocal,
		isNetworkSolana
	} from '$lib/utils/network.utils';
	import SolInstructionsList from '$sol/components/transactions/SolInstructionsList.svelte';
	import { splTokens } from '$sol/derived/spl.derived';
	import { splScaledUiAmountStore } from '$sol/stores/spl-scaled-ui-amount.store';
	import { splTokenMetadataStore } from '$sol/stores/spl-token-metadata.store';
	import type { SolTransactionUi } from '$sol/types/sol-transaction';
	import type { SolNetBalanceChange } from '$sol/types/sol-transaction-summary';
	import { mapNetworkIdToNetwork } from '$sol/utils/network.utils';
	import { solAccountExplorerUrl } from '$sol/utils/sol-explorer.utils';
	import { toDisplayedSolTransaction } from '$sol/utils/sol-scaled-ui-amount-display.utils';
	import { solTokenSymbol, solUnknownTokenAddresses } from '$sol/utils/sol-token-name.utils';
	import {
		formatSolCkSolConversion,
		formatSolTransactionSummary,
		isSolSwapRoute,
		solAtaFee
	} from '$sol/utils/sol-transaction-summary.utils';
	import { findSplToken, isTokenSpl } from '$sol/utils/spl.utils';

	interface Props {
		transaction: SolTransactionUi;
		token: OptionToken;
	}

	const { transaction, token }: Props = $props();

	let activeTab = $state('summary');

	// What the details show: the record with each amount of a mint with a scaled UI amount in its
	// scaled terms, as the row shows it. Scaled here rather than when the modal opens, so that it
	// follows the multiplier while it is open.
	let solanaNetwork = $derived(
		nonNullish(token) ? mapNetworkIdToNetwork(token.network.id) : undefined
	);

	let displayedTransaction = $derived(
		toDisplayedSolTransaction({
			transaction,
			tokenAddress: nonNullish(token) && isTokenSpl(token) ? token.address : undefined,
			scaledUiAmounts: nonNullish(solanaNetwork)
				? $splScaledUiAmountStore[solanaNetwork]
				: undefined
		})
	);

	let {
		from: fromAddress,
		fromOwner,
		value,
		timestamp,
		signature: id,
		blockNumber,
		to: toAddress,
		toOwner,
		type,
		status,
		fee,
		summary,
		netChanges,
		instructions
	} = $derived(displayedTransaction);

	const splToken = (tokenAddress: string) =>
		nonNullish(token)
			? findSplToken({
					tokens: $splTokens,
					tokenAddress,
					networkId: token.network.id
				})
			: undefined;

	// The mints this modal mentions, so a placeholder is numbered against the others beside it and
	// against the same list the instruction tab counts off.
	let unknownTokenAddresses = $derived(
		solUnknownTokenAddresses({
			tokenAddresses: (netChanges ?? []).map(({ tokenAddress }) => tokenAddress),
			tokens: $splTokens,
			networkId: token?.network.id ?? SOLANA_TOKEN.network.id,
			metadata: $splTokenMetadataStore
		})
	);

	const symbolOf = (tokenAddress: string | undefined): string =>
		solTokenSymbol({
			tokenAddress,
			tokens: $splTokens,
			networkId: token?.network.id ?? SOLANA_TOKEN.network.id,
			metadata: $splTokenMetadataStore,
			unknownTokenAddresses,
			unknownTokenLabel: $i18n.transaction.text.unknown_token,
			unknownTokenNamedLabel: $i18n.transaction.text.unknown_token_named,
			nativeSymbol: SOLANA_TOKEN.symbol
		});

	const decimalsOf = (change: SolNetBalanceChange): number =>
		change.decimals ??
		(isNullish(change.tokenAddress)
			? SOLANA_TOKEN.decimals
			: (splToken(change.tokenAddress)?.decimals ?? 0));

	// The bare figure. The sentence appends the symbol itself, and the hero title pairs it with
	// one below.
	const figureOf = (change: SolNetBalanceChange): string => {
		const decimals = decimalsOf(change);

		return formatToken({
			value: absBigInt(change.delta),
			unitName: decimals,
			displayDecimals: decimals
		});
	};

	// The same sentence the rows carry, so a transaction reads identically wherever it is met.
	// The figure below it is the detail this view exists for. Records without a summary keep the
	// old rendering.
	let kindLabel = $derived(
		nonNullish(summary)
			? (formatSolCkSolConversion({
					summary,
					networkId: token?.network.id,
					...$ckSolConversionAddresses,
					i18n: $i18n
				}) ??
					formatSolTransactionSummary({
						summary,
						i18n: $i18n,
						symbolOf,
						amountOf: figureOf
					}))
			: undefined
	);

	const heroAmount = (change: SolNetBalanceChange): string =>
		`${figureOf(change)} ${symbolOf(change.tokenAddress)}`;

	// The token the transaction is about, which is not always the token whose page opened the
	// modal: a USD1 send opened from the SOL page is still a USD1 send, and showing the SOL logo
	// over it would describe the page rather than the transaction.
	let subjectToken = $derived(
		(() => {
			const change = summary?.spent ?? summary?.received;

			if (isNullish(change) || isNullish(change.tokenAddress)) {
				return isNullish(change) ? token : SOLANA_TOKEN;
			}

			return (
				findSplToken({
					tokens: $splTokens,
					tokenAddress: change.tokenAddress,
					networkId: token?.network.id ?? SOLANA_TOKEN.network.id
				}) ?? token
			);
		})()
	);

	// The rent the transaction paid to open token accounts, net of what the ones it closed handed
	// back, stated apart like the send form does: it is not part of the fee, and folded into a
	// delta it reads as value lost to the transfer.
	// Which of the user's Solana addresses this transaction belongs to. They differ per network -
	// the derivation path is the network - so a close is only theirs when it names the address of
	// the network the transaction ran on.
	let userAddress = $derived(
		isNetworkIdSOLDevnet(token?.network.id)
			? $solAddressDevnet
			: isNetworkIdSOLLocal(token?.network.id)
				? $solAddressLocal
				: $solAddressMainnet
	);

	let ataFee = $derived(solAtaFee({ instructions: instructions ?? [], userAddress }));

	// The venue of a routed swap: the program its legs ran through. Not any instruction the wallet
	// could not read, which has its lines gathered under it the same way whatever they do.
	let routeProgram = $derived(
		summary?.kind === 'swap' ? instructions?.find(isSolSwapRoute)?.program : undefined
	);

	let from = $derived<SolTransactionUi['from'] | SolTransactionUi['fromOwner'] | undefined>(
		fromOwner ?? fromAddress
	);
	let to = $derived<SolTransactionUi['to'] | SolTransactionUi['toOwner'] | undefined>(
		toOwner ?? toAddress
	);

	let explorerUrl: string | undefined = $derived(
		isNetworkSolana(token?.network) ? token.network.explorerUrl : undefined
	);

	let txExplorerUrl: string | undefined = $derived(
		nonNullish(explorerUrl) ? replacePlaceholders(explorerUrl, { $args: `tx/${id}/` }) : undefined
	);

	let toExplorerUrl: string | undefined = $derived(
		nonNullish(explorerUrl)
			? replacePlaceholders(explorerUrl, { $args: `account/${to}/` })
			: undefined
	);

	let fromExplorerUrl: string | undefined = $derived(
		nonNullish(explorerUrl)
			? replacePlaceholders(explorerUrl, { $args: `account/${from}/` })
			: undefined
	);

	let toAtaExplorerUrl: string | undefined = $derived(
		nonNullish(explorerUrl)
			? replacePlaceholders(explorerUrl, { $args: `account/${toAddress}/` })
			: undefined
	);

	let fromAtaExplorerUrl: string | undefined = $derived(
		nonNullish(explorerUrl)
			? replacePlaceholders(explorerUrl, { $args: `account/${fromAddress}/` })
			: undefined
	);

	const onSaveAddressComplete = (data: OpenTransactionParams<AnyTransactionUi>) => {
		modalStore.openSolTransaction({
			id: Symbol(),
			data: data as OpenTransactionParams<SolTransactionUi>
		});
	};
</script>

<Modal onClose={modalStore.close}>
	{#snippet title()}{$i18n.transaction.text.details}{/snippet}

	<ContentWithToolbar>
		<ModalHero variant={(summary?.kind ?? type) === 'receive' ? 'success' : 'default'}>
			{#snippet logo()}
				{#if nonNullish(subjectToken)}
					<TokenLogo badge={{ type: 'network' }} data={subjectToken} logoSize="lg" />
				{/if}
			{/snippet}
			{#snippet subtitle()}
				{#if nonNullish(kindLabel)}
					<span>{kindLabel}</span>
				{:else}
					<span class="capitalize">{type}</span>
				{/if}
			{/snippet}
			{#snippet title()}
				{#if summary?.kind === 'swap' && nonNullish(summary.spent) && nonNullish(summary.received)}
					<output>{`${heroAmount(summary.spent)} → ${heroAmount(summary.received)}`}</output>
				{:else if nonNullish(summary) && nonNullish(summary.spent ?? summary.received)}
					{@const change = summary.spent ?? summary.received}
					{#if nonNullish(change)}
						<output class:text-success-primary={summary.kind === 'receive'}>
							{`${summary.kind === 'receive' ? '+' : ''}${heroAmount(change)}`}
						</output>
					{/if}
				{:else if nonNullish(token) && nonNullish(value) && isNullish(summary)}
					<output class:text-success-primary={type === 'receive'}>
						{formatToken({
							value,
							unitName: token.decimals,
							displayDecimals: token.decimals,
							showPlusSign: type === 'receive'
						})}
						{token.symbol}
					</output>
				{:else}
					&ZeroWidthSpace;
				{/if}
			{/snippet}
		</ModalHero>

		<Tabs
			styleClass="mt-4"
			tabs={[
				{ label: $i18n.transaction.text.tab_summary, id: 'summary' },
				{ label: $i18n.transaction.text.tab_balance_changes, id: 'changes' },
				{ label: $i18n.transaction.text.tab_instructions, id: 'instructions' }
			]}
			bind:activeTab
		>
			{#if activeTab === 'summary'}
				<!-- The card names a counterparty, which only a send or a receive has: a swap's other
				     side is a program, and offering to save your own wallet as a contact says nothing. -->
				{#if nonNullish(toAddress) && nonNullish(fromAddress) && (isNullish(summary) || ['send', 'receive'].includes(summary.kind))}
					<TransactionContactCard
						{from}
						{fromExplorerUrl}
						{onSaveAddressComplete}
						{to}
						{toExplorerUrl}
						type={type === 'receive' ? 'receive' : 'send'}
					/>
				{/if}

				<List styleClass="mt-5">
					{#if nonNullish(token?.network)}
						<ListItem>
							<span>
								{$i18n.networks.network}
							</span>

							<NetworkWithLogo network={token.network} />
						</ListItem>
					{/if}

					{#if nonNullish(routeProgram)}
						<ListItem>
							<span>{$i18n.transaction.text.interacted_with}</span>
							<output class="flex max-w-[50%] flex-row">
								<output>{shortenWithMiddleEllipsis({ text: routeProgram })}</output>
								<AddressActions
									copyAddress={routeProgram}
									copyAddressText={$i18n.wallet.text.address_copied}
									externalLink={solAccountExplorerUrl({
										network: token?.network,
										address: routeProgram
									})}
									externalLinkAriaLabel={$i18n.wallet_connect.alt.open_address_block_explorer}
								/>
							</output>
						</ListItem>
					{/if}

					{#if type === 'receive' && nonNullish(from) && nonNullish(fromAddress) && from !== fromAddress}
						<ListItem>
							<span>{$i18n.transaction.text.from_ata}</span>
							<output class="flex max-w-[50%] flex-row">
								<output>{shortenWithMiddleEllipsis({ text: fromAddress })}</output>

								<AddressActions
									copyAddress={fromAddress}
									copyAddressText={$i18n.transaction.text.from_ata_copied}
									externalLink={fromAtaExplorerUrl}
									externalLinkAriaLabel={$i18n.transaction.alt.open_to_block_explorer}
								/>
							</output>
						</ListItem>
					{/if}
					{#if type === 'send' && nonNullish(to) && nonNullish(toAddress) && to !== toAddress}
						<ListItem>
							<span>{$i18n.transaction.text.to_ata}</span>
							<output class="flex max-w-[50%] flex-row">
								<output>{shortenWithMiddleEllipsis({ text: toAddress })}</output>
								<AddressActions
									copyAddress={toAddress}
									copyAddressText={$i18n.transaction.text.to_ata_copied}
									externalLink={toAtaExplorerUrl}
									externalLinkAriaLabel={$i18n.transaction.alt.open_from_block_explorer}
								/>
							</output>
						</ListItem>
					{/if}

					{#if nonNullish(id)}
						<ListItem>
							<span>
								{$i18n.transaction.text.signature}
							</span>

							<span>
								<output>{shortenWithMiddleEllipsis({ text: id })}</output>
								<AddressActions
									copyAddress={id}
									copyAddressText={replacePlaceholders($i18n.transaction.text.signature_copied, {
										$signature: id
									})}
									externalLink={txExplorerUrl}
									externalLinkAriaLabel={$i18n.transaction.alt.open_block_explorer}
								/>
							</span>
						</ListItem>
					{/if}

					{#if nonNullish(blockNumber)}
						<ListItem>
							<span>
								{$i18n.transaction.text.block}
							</span>

							<output>{blockNumber}</output>
						</ListItem>
					{/if}

					{#if nonNullish(status)}
						<ListItem>
							<span>
								{$i18n.transaction.text.status}
							</span>
							<span>
								{`${$i18n.transaction.status[status]}`}
							</span>
						</ListItem>
					{/if}

					{#if nonNullish(timestamp)}
						<ListItem>
							<span>
								{$i18n.transaction.text.timestamp}
							</span>

							<output
								>{formatSecondsToDate({
									seconds: Number(timestamp),
									language: $currentLanguage
								})}</output
							>
						</ListItem>
					{/if}
					<!-- What it cost, among what it was: another row of the same table, as the EVM
					     modals do it, rather than a second table set apart from the first. -->
					{#if nonNullish(fee) && fee > ZERO}
						<ListItem>
							<span>{$i18n.fee.text.fee}</span>
							<output data-tid="transaction-fee">
								{`${formatToken({ value: fee, unitName: SOLANA_TOKEN.decimals, displayDecimals: SOLANA_TOKEN.decimals })} ${SOLANA_TOKEN.symbol}`}
							</output>
						</ListItem>
					{/if}

					{#if ataFee > ZERO}
						<ListItem>
							<span>{$i18n.fee.text.ata_fee}</span>
							<output data-tid="transaction-ata-fee">
								{`${formatToken({ value: ataFee, unitName: SOLANA_TOKEN.decimals, displayDecimals: SOLANA_TOKEN.decimals })} ${SOLANA_TOKEN.symbol}`}
							</output>
						</ListItem>
					{/if}
				</List>
			{:else if activeTab === 'changes'}
				{#if nonNullish(netChanges)}
					<div class="flex flex-col gap-1" data-tid="sol-balance-changes">
						{#each netChanges as change, i (i)}
							<span class:text-success-primary={change.delta > ZERO}>
								{`${change.delta > ZERO ? '+' : '-'}${formatToken({
									value: change.delta > ZERO ? change.delta : -change.delta,
									unitName: decimalsOf(change),
									displayDecimals: decimalsOf(change)
								})} ${symbolOf(change.tokenAddress)}`}
							</span>
						{:else}
							<span class="text-tertiary">{$i18n.transaction.text.no_balance_changes}</span>
						{/each}
					</div>
				{:else}
					<span class="text-tertiary">{$i18n.transaction.text.tab_unavailable}</span>
				{/if}
			{:else if nonNullish(token)}
				<SolInstructionsList instructions={instructions ?? []} {netChanges} {token} {userAddress} />
			{/if}
		</Tabs>

		{#snippet toolbar()}
			<ButtonCloseModal />
		{/snippet}
	</ContentWithToolbar>
</Modal>
