<script lang="ts">
	import { nonNullish } from '@dfinity/utils';
	import EthTokenModal from '$eth/components/tokens/EthTokenModal.svelte';
	import EthTransactionModal from '$eth/components/transactions/EthTransactionModal.svelte';
	import EthTransactionsScroll from '$eth/components/transactions/EthTransactionsScroll.svelte';
	import EthTransactionsSkeletons from '$eth/components/transactions/EthTransactionsSkeletons.svelte';
	import { sortedEthTransactions } from '$eth/derived/eth-transactions.derived';
	import { nativeEthereumTokenId } from '$eth/derived/token.derived';
	import type { EthTransactionUi } from '$eth/types/eth-transaction';
	import { mapEthTransactionUi } from '$eth/utils/transactions.utils';
	import { ckEthMinterInfoStore } from '$icp-eth/stores/cketh.store';
	import { toCkMinterInfoAddresses } from '$icp-eth/utils/cketh.utils';
	import HiddenMicroTransactionsInfoBox from '$lib/components/transactions/HiddenMicroTransactionsInfoBox.svelte';
	import TransactionsDateGroup from '$lib/components/transactions/TransactionsDateGroup.svelte';
	import TransactionsPlaceholder from '$lib/components/transactions/TransactionsPlaceholder.svelte';
	import Header from '$lib/components/ui/Header.svelte';
	import { TRANSACTIONS_DATE_GROUP_PREFIX } from '$lib/constants/test-ids.constants';
	import { ethAddress } from '$lib/derived/address.derived';
	import { exchanges } from '$lib/derived/exchange.derived';
	import {
		modalEthTransaction,
		modalEthToken,
		modalEthTokenData
	} from '$lib/derived/modal.derived';
	import { tokenWithFallback } from '$lib/derived/token.derived';
	import { hideMicroTransactions } from '$lib/derived/user-profile.derived';
	import { i18n } from '$lib/stores/i18n.store';
	import { modalStore } from '$lib/stores/modal.store';
	import { groupTransactionsByDate, mapTransactionModalData } from '$lib/utils/transaction.utils';
	import { filterReceivedMicroTransactions } from '$lib/utils/transactions.utils';

	let ckMinterInfoAddresses = $derived(
		toCkMinterInfoAddresses($ckEthMinterInfoStore?.[$nativeEthereumTokenId])
	);

	let sortedTransactionsUi = $derived(
		$sortedEthTransactions.map(({ data: transaction }) =>
			mapEthTransactionUi({
				transaction,
				ckMinterInfoAddresses,
				ethAddress: $ethAddress
			})
		)
	);

	let { transaction: selectedTransaction, token: selectedToken } = $derived(
		mapTransactionModalData<EthTransactionUi>({
			$modalOpen: $modalEthTransaction,
			$modalStore
		})
	);

	let token = $derived($tokenWithFallback);

	let mappedTransactions = $derived(
		sortedTransactionsUi.map((transaction) => ({
			component: 'ethereum' as const,
			transaction,
			token
		}))
	);

	let filteredTransactions = $derived(
		$hideMicroTransactions
			? filterReceivedMicroTransactions({ transactions: mappedTransactions, exchanges: $exchanges })
			: mappedTransactions
	);

	let groupedTransactions = $derived(
		nonNullish(sortedTransactionsUi) ? groupTransactionsByDate(filteredTransactions) : undefined
	);
</script>

<Header>{$i18n.transactions.text.title}</Header>

<HiddenMicroTransactionsInfoBox />

<EthTransactionsSkeletons>
	<!-- Mounted over an empty list too, so that it pages further back: the newest transactions can
		all be ones that failed, which the list leaves out. -->
	<EthTransactionsScroll {token}>
		{#if nonNullish(groupedTransactions) && Object.values(groupedTransactions).length > 0}
			{#each Object.entries(groupedTransactions) as [formattedDate, transactions], index (formattedDate)}
				<TransactionsDateGroup
					{formattedDate}
					testId={`${TRANSACTIONS_DATE_GROUP_PREFIX}-eth-${index}`}
					{transactions}
				/>
			{/each}
		{/if}
	</EthTransactionsScroll>

	{#if filteredTransactions.length === 0}
		<TransactionsPlaceholder />
	{/if}
</EthTransactionsSkeletons>

{#if $modalEthTransaction && nonNullish(selectedTransaction)}
	<EthTransactionModal token={selectedToken} transaction={selectedTransaction} />
{:else if $modalEthToken}
	<EthTokenModal fromRoute={$modalEthTokenData} />
{/if}
