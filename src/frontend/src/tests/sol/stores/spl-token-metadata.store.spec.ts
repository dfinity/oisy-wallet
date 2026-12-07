import { splTokenMetadataStore } from '$sol/stores/spl-token-metadata.store';
import { SolanaNetworks } from '$sol/types/network';
import { mockSolAddress, mockSplAddress } from '$tests/mocks/sol.mock';
import { get } from 'svelte/store';

describe('spl-token-metadata.store', () => {
	const network = SolanaNetworks.mainnet;
	const mint = mockSplAddress;

	const named = { name: 'Ping', symbol: 'PING' };

	// What the loader records for a mint that answered with nothing.
	const unnamed = { name: '', symbol: '' };

	const held = () => get(splTokenMetadataStore)[network]?.[mint];

	beforeEach(() => {
		splTokenMetadataStore.reset();
	});

	it('should keep a name against an empty entry for its mint', () => {
		splTokenMetadataStore.set({ network, metadata: { [mint]: named } });
		splTokenMetadataStore.set({ network, metadata: { [mint]: unnamed } });

		expect(held()).toStrictEqual(named);
	});

	it('should take a name over an empty entry', () => {
		splTokenMetadataStore.set({ network, metadata: { [mint]: unnamed } });
		splTokenMetadataStore.set({ network, metadata: { [mint]: named } });

		expect(held()).toStrictEqual(named);
	});

	it('should record an empty entry for a mint it holds nothing for', () => {
		splTokenMetadataStore.set({ network, metadata: { [mint]: unnamed } });

		expect(held()).toStrictEqual(unnamed);
	});

	it('should keep the other entries of a write that brings an empty one', () => {
		const other = { name: 'Other', symbol: 'OTHER' };

		splTokenMetadataStore.set({ network, metadata: { [mint]: named } });
		splTokenMetadataStore.set({ network, metadata: { [mint]: unnamed, [mockSolAddress]: other } });

		expect(held()).toStrictEqual(named);
		expect(get(splTokenMetadataStore)[network]?.[mockSolAddress]).toStrictEqual(other);
	});

	it('should take another name over the one it holds', () => {
		const renamed = { name: 'Pong', symbol: 'PONG' };

		splTokenMetadataStore.set({ network, metadata: { [mint]: named } });
		splTokenMetadataStore.set({ network, metadata: { [mint]: renamed } });

		expect(held()).toStrictEqual(renamed);
	});

	it('should keep a name on its own network only', () => {
		splTokenMetadataStore.set({ network, metadata: { [mint]: named } });
		splTokenMetadataStore.set({ network: SolanaNetworks.devnet, metadata: { [mint]: unnamed } });

		expect(held()).toStrictEqual(named);
		expect(get(splTokenMetadataStore)[SolanaNetworks.devnet]?.[mint]).toStrictEqual(unnamed);
	});
});
