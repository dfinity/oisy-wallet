import {
	JsonTransactionsTextSchema,
	PostMessageDataResponseSchema
} from '$lib/schema/post-message.schema';
import type { SplTokenMetadata } from '$sol/stores/spl-token-metadata.store';
import type { SolNetworkBalances } from '$sol/types/sol-balance';
import type { SolUnreadableTransaction } from '$sol/types/sol-transaction';
import type { SplScaledUiAmountRead, SplTokenAddress } from '$sol/types/spl';
import * as z from 'zod';

const SolPostMessageWalletDataSchema = z.object({
	// Every balance of the network: token ids cannot cross the worker boundary, so SPL balances are
	// keyed by mint.
	balances: z.custom<SolNetworkBalances>(),
	// `SolResolvedTransaction[]`: each record with the sources whose history returned it.
	newTransactions: JsonTransactionsTextSchema,
	// The scaled UI amounts the worker read for the mints `newTransactions` mention, `null` for a mint
	// without one, each with its slot. The worker's store is its own, so the UI holds them only once
	// they are posted.
	transactionsScaledUiAmounts: z
		.custom<Partial<Record<SplTokenAddress, SplScaledUiAmountRead>>>()
		.optional(),
	// The names the worker read for the same mints, an empty one for a mint that carries none, kept
	// apart from the UI's the same way.
	transactionsTokenMetadata: z
		.custom<Partial<Record<SplTokenAddress, SplTokenMetadata>>>()
		.optional(),
	// The new signatures whose transaction the RPC refused to return, left out of `newTransactions`.
	unreadableTransactions: z.array(z.custom<SolUnreadableTransaction>()).optional(),
	// Set when the balances were read but the history was not: the message carries no word on the
	// transactions, not an empty page of them.
	transactionsUnavailable: z.boolean().optional()
});

export const SolPostMessageDataResponseWalletSchema = PostMessageDataResponseSchema.extend({
	wallet: SolPostMessageWalletDataSchema
});
