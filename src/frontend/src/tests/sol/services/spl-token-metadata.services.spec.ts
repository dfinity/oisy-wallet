import * as solanaApi from '$sol/api/solana.api';
import { SOLANA_MAX_MULTIPLE_ACCOUNTS } from '$sol/constants/sol.constants';
import { loadSplTokenMetadata } from '$sol/services/spl-token-metadata.services';
import { splTokenMetadataStore } from '$sol/stores/spl-token-metadata.store';
import { SolanaNetworks } from '$sol/types/network';
import type { SplTokenAddress } from '$sol/types/spl';
import { get } from 'svelte/store';
import type { MockInstance } from 'vitest';

describe('spl-token-metadata.services', () => {
	const network = SolanaNetworks.mainnet;

	const mints: SplTokenAddress[] = Array.from(
		{ length: SOLANA_MAX_MULTIPLE_ACCOUNTS + 1 },
		(_, index) => `Mint${index}`
	);

	const firstRequest = mints.slice(0, SOLANA_MAX_MULTIPLE_ACCOUNTS);
	const secondRequest = mints.slice(SOLANA_MAX_MULTIPLE_ACCOUNTS);

	const metadataOf = (address: SplTokenAddress) => ({ name: `Token ${address}`, symbol: address });

	let spyGetSplTokenMetadata: MockInstance<typeof solanaApi.getSplTokenMetadata>;

	beforeEach(() => {
		vi.clearAllMocks();

		splTokenMetadataStore.reset();

		spyGetSplTokenMetadata = vi
			.spyOn(solanaApi, 'getSplTokenMetadata')
			.mockImplementation(({ addresses }) =>
				Promise.resolve(
					Object.fromEntries(addresses.map((address) => [address, metadataOf(address)]))
				)
			);
	});

	describe('loadSplTokenMetadata', () => {
		it('should read more than 100 mints in requests of at most 100', async () => {
			await loadSplTokenMetadata({ tokenAddresses: mints, network });

			expect(spyGetSplTokenMetadata).toHaveBeenCalledTimes(2);
			expect(spyGetSplTokenMetadata).toHaveBeenNthCalledWith(1, {
				addresses: firstRequest,
				network
			});
			expect(spyGetSplTokenMetadata).toHaveBeenNthCalledWith(2, {
				addresses: secondRequest,
				network
			});

			mints.forEach((mint) =>
				expect(get(splTokenMetadataStore)[network]?.[mint]).toStrictEqual(metadataOf(mint))
			);
		});

		it('should keep the names a request read when another one fails', async () => {
			spyGetSplTokenMetadata.mockRejectedValueOnce(new Error('RPC unavailable'));

			await loadSplTokenMetadata({ tokenAddresses: mints, network });

			const read = get(splTokenMetadataStore)[network] ?? {};

			firstRequest.forEach((mint) => expect(read).not.toHaveProperty(mint));
			secondRequest.forEach((mint) => expect(read[mint]).toStrictEqual(metadataOf(mint)));

			expect(console.warn).toHaveBeenCalledOnce();
		});
	});
});
