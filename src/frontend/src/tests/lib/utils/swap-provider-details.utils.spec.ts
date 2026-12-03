import { SwapProvider } from '$lib/types/swap';
import { findSwapProvider } from '$lib/utils/swap-provider-details.utils';

describe('swap-provider-details.utils', () => {
	describe('findSwapProvider', () => {
		it('returns Velora provider details when given SwapProvider.VELORA', () => {
			const result = findSwapProvider(SwapProvider.VELORA);

			expect(result).include({
				id: 'velora',
				website: 'https://app.velora.xyz/',
				logo: '/images/dapps/velora-logo.svg'
			});
		});

		it('returns Velora provider details when given the string VELORA', () => {
			const result = findSwapProvider('VELORA');

			expect(result).include({
				id: 'velora',
				website: 'https://app.velora.xyz/',
				logo: '/images/dapps/velora-logo.svg'
			});
		});

		it('returns Kongswap provider details when given kongswap', () => {
			const result = findSwapProvider(SwapProvider.KONG_SWAP);

			expect(result).include({
				id: 'kongswap',
				logo: '/images/dapps/kong-swap-logo.svg',
				website: 'https://www.kongswap.io/'
			});
		});

		it('returns ICPSWAP provider details when given icpSwap', () => {
			const result = findSwapProvider(SwapProvider.ICP_SWAP);

			expect(result).include({
				id: 'icpswap',
				website: 'https://icpswap.com',
				logo: '/images/dapps/icp-swap-logo.svg'
			});
		});

		it('should return undefined if dapp is not found', () => {
			const result = findSwapProvider('test');

			expect(result).toBeUndefined();
		});
	});
});
