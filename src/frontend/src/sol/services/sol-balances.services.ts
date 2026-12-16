import { ZERO } from '$lib/constants/app.constants';
import { getMultipleAccountsInfoWithContext } from '$sol/api/solana.api';
import {
	SOLANA_MAX_MULTIPLE_ACCOUNTS,
	TOKEN_2022_PROGRAM_ADDRESS
} from '$sol/constants/sol.constants';
import { calculateAssociatedTokenAddress } from '$sol/services/spl-accounts.services';
import type { SolAddress } from '$sol/types/address';
import type { SolanaNetworkType } from '$sol/types/network';
import type { SolNetworkBalances } from '$sol/types/sol-balance';
import type { SolanaParsedAccountInfo } from '$sol/types/sol-rpc';
import type { SplScaledUiAmountRead, SplToken, SplTokenAddress } from '$sol/types/spl';
import { parseTokenAccountState } from '$sol/utils/sol-simulation.utils';
import {
	parseScaledUiAmountConfig,
	scaledUiAmountMultiplier,
	toScaledUiAmount
} from '$sol/utils/spl-scaled-ui-amount.utils';
import { isNullish } from '@dfinity/utils';

// Each account with the slot its request was read at.
const loadAccountsInfo = async ({
	addresses,
	network
}: {
	addresses: SolAddress[];
	network: SolanaNetworkType;
}): Promise<{ account: SolanaParsedAccountInfo; slot: bigint }[]> => {
	const chunks: SolAddress[][] = [];

	for (let i = 0; i < addresses.length; i += SOLANA_MAX_MULTIPLE_ACCOUNTS) {
		chunks.push(addresses.slice(i, i + SOLANA_MAX_MULTIPLE_ACCOUNTS));
	}

	const results = await Promise.all(
		chunks.map((chunk) => getMultipleAccountsInfoWithContext({ addresses: chunk, network }))
	);

	return results.flatMap(({ slot, value }) => value.map((account) => ({ account, slot })));
};

/**
 * Loads the SOL balance of a wallet and the balance of each given SPL token in one
 * `getMultipleAccounts` round (one call per 100 accounts), instead of one `getBalance` plus up to
 * three calls per token.
 *
 * Each token's associated token account is derived with the token's own program, so Token-2022
 * accounts are found and parsed like legacy ones.
 *
 * A Token-2022 mint can scale what its accounts hold, as the tokenized stocks do: one raw unit is
 * then worth the mint's multiplier in the token's own terms. Its account is read in the same round,
 * and its balance is the scaled one, the amount every other wallet shows for it.
 */
export const loadSolNetworkBalances = async ({
	address,
	network,
	tokens
}: {
	address: SolAddress;
	network: SolanaNetworkType;
	tokens: Pick<SplToken, 'address' | 'owner'>[];
}): Promise<SolNetworkBalances> => {
	const ataAddresses = await Promise.all(
		tokens.map(({ address: tokenAddress, owner: tokenOwnerAddress }) =>
			calculateAssociatedTokenAddress({ owner: address, tokenAddress, tokenOwnerAddress })
		)
	);

	const mints = tokens
		.filter(({ owner }) => owner === TOKEN_2022_PROGRAM_ADDRESS)
		.map(({ address: tokenAddress }) => tokenAddress);

	const [walletRead, ...reads] = await loadAccountsInfo({
		addresses: [address, ...ataAddresses, ...mints],
		network
	});

	const wallet = walletRead?.account;

	const ataAccounts = reads.slice(0, ataAddresses.length).map(({ account }) => account);

	// `null` for a mint that does not scale. A mint that cannot be read has no entry: without its
	// multiplier, a balance of it cannot be stated either way.
	const scales = mints.reduce<Map<SplTokenAddress, SplScaledUiAmountRead>>((acc, mint, index) => {
		const read = reads[ataAddresses.length + index];

		if (isNullish(read) || isNullish(read.account)) {
			return acc;
		}

		try {
			acc.set(mint, { config: parseScaledUiAmountConfig(read.account) ?? null, slot: read.slot });
		} catch (_: unknown) {
			// Left out, as an account that cannot be read is.
		}

		return acc;
	}, new Map());

	// The raw amount of each Token-2022 balance, scaled or not, for the UI to state again with what it
	// keeps: a later read of the mint can bring a multiplier this one did not see.
	const rawAmounts: Partial<Record<SplTokenAddress, bigint>> = {};

	const spl = tokens.reduce<Partial<Record<SplTokenAddress, bigint>>>(
		(acc, { address: tokenAddress, owner: tokenOwnerAddress }, index) => {
			const account = ataAccounts[index];

			// A null account is the RPC saying the ATA was never created (or was closed): the user
			// holds none of the token.
			if (account === null) {
				acc[tokenAddress] = ZERO;
				return acc;
			}

			// Only an account of this token's own program is a token account of it: at the same
			// address, a legacy account must not be read as Token-2022 or the other way round.
			const tokenAccount =
				isNullish(account) || account.owner !== tokenOwnerAddress
					? undefined
					: parseTokenAccountState(account);

			// An account that exists but is not a token account of this mint has no balance we can
			// read. Reporting zero would erase a balance the user may well hold, so the token is left
			// out and the caller keeps whatever it last knew.
			if (isNullish(tokenAccount) || tokenAccount.tokenAddress !== tokenAddress) {
				return acc;
			}

			// The address is the wallet's ATA, but `SetAuthority` can hand the account to someone
			// else. What it holds is then theirs, and the wallet holds none of it.
			if (tokenAccount.owner !== address) {
				acc[tokenAddress] = ZERO;
				return acc;
			}

			if (tokenOwnerAddress !== TOKEN_2022_PROGRAM_ADDRESS) {
				acc[tokenAddress] = tokenAccount.amount;
				return acc;
			}

			const scale = scales.get(tokenAddress);

			if (isNullish(scale)) {
				return acc;
			}

			const { config } = scale;

			rawAmounts[tokenAddress] = tokenAccount.amount;

			if (isNullish(config)) {
				acc[tokenAddress] = tokenAccount.amount;
				return acc;
			}

			acc[tokenAddress] = toScaledUiAmount({
				amount: tokenAccount.amount,
				multiplier: scaledUiAmountMultiplier({ config }),
				decimals: config.decimals
			});

			return acc;
		},
		{}
	);

	// Every read, `null` included, so that the UI drops a multiplier the mint no longer has.
	const scaledUiAmounts = [...scales.entries()].reduce<
		Partial<Record<SplTokenAddress, SplScaledUiAmountRead>>
	>((acc, [mint, read]) => ({ ...acc, [mint]: read }), {});

	// A wallet that never received anything has no account on chain.
	return {
		sol: isNullish(wallet) ? ZERO : BigInt(wallet.lamports),
		spl,
		...(Object.keys(scaledUiAmounts).length > 0 && { scaledUiAmounts }),
		...(Object.keys(rawAmounts).length > 0 && { rawAmounts })
	};
};
