import { ETHEREUM_NETWORK_ID } from '$env/networks/networks.eth.env';
import { alchemyProviders, type AlchemyProvider } from '$eth/providers/alchemy.providers';
import { liquidiumClient } from '$lib/api/liquidium.api';
import { mockIdentity } from '$tests/mocks/identity.mock';
import type * as liquidiumSdk from '@liquidium/client';
import { LiquidiumClient } from '@liquidium/client';
import { mock } from 'vitest-mock-extended';

vi.mock('$eth/providers/alchemy.providers', () => ({
	alchemyProviders: vi.fn()
}));

vi.mock('@liquidium/client', async (importOriginal) => ({
	...(await importOriginal<typeof liquidiumSdk>()),
	LiquidiumClient: vi.fn()
}));

describe('liquidium.api', () => {
	describe('liquidiumClient', () => {
		const readContractClient = mock<AlchemyProvider['readContractClient']>();

		beforeEach(() => {
			vi.clearAllMocks();

			vi.mocked(alchemyProviders).mockReturnValue(mock<AlchemyProvider>({ readContractClient }));
		});

		it('should create the client with the identity, the Alchemy read client and the oisy partner id', () => {
			const client = liquidiumClient({ identity: mockIdentity });

			expect(client).toBeInstanceOf(LiquidiumClient);
			expect(alchemyProviders).toHaveBeenCalledExactlyOnceWith(ETHEREUM_NETWORK_ID);
			expect(LiquidiumClient).toHaveBeenCalledExactlyOnceWith({
				identity: mockIdentity,
				evmPublicClient: readContractClient,
				partner: 'oisy'
			});
		});

		it('should throw without an identity', () => {
			expect(() =>
				liquidiumClient({ identity: undefined, nullishIdentityErrorMessage: 'No identity' })
			).toThrow('No identity');

			expect(LiquidiumClient).not.toHaveBeenCalled();
		});
	});
});
