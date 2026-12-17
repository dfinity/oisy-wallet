import { COINGECKO_API_KEY, COINGECKO_API_URL } from '$env/rest/coingecko.env';
import { Currency } from '$lib/enums/currency';
import { simplePrice, simpleTokenPrice } from '$lib/rest/coingecko.rest';
import * as frontendApiKeysServices from '$lib/services/frontend-api-keys.services';

describe('coingecko.rest', () => {
	global.fetch = vi.fn();

	beforeEach(() => {
		vi.resetAllMocks();

		vi.spyOn(frontendApiKeysServices, 'frontendApiKey').mockResolvedValue(undefined);

		vi.mocked(fetch).mockResolvedValue(
			new Response(JSON.stringify({ bitcoin: { usd: 1 } }), {
				status: 200,
				headers: { 'Content-Type': 'application/json' }
			})
		);
	});

	describe('simplePrice', () => {
		it('joins a list of vs_currencies with commas', async () => {
			await simplePrice({
				ids: 'bitcoin',
				vs_currencies: [Currency.USD, Currency.EUR, Currency.GBP],
				include_24hr_change: true
			});

			expect(fetch).toHaveBeenCalledExactlyOnceWith(
				`${COINGECKO_API_URL}simple/price?ids=bitcoin&vs_currencies=usd,eur,gbp&include_24hr_change=true`,
				expect.anything()
			);
		});

		it('passes a comma-separated vs_currencies string unchanged', async () => {
			await simplePrice({ ids: 'bitcoin', vs_currencies: `${Currency.USD},${Currency.JPY}` });

			expect(fetch).toHaveBeenCalledExactlyOnceWith(
				`${COINGECKO_API_URL}simple/price?ids=bitcoin&vs_currencies=usd,jpy`,
				expect.anything()
			);
		});
	});

	afterEach(() => {
		vi.restoreAllMocks();
	});

	describe('API key', () => {
		it('sends the key the backend holds, with the built-in one as its fallback', async () => {
			const frontendApiKey = vi
				.spyOn(frontendApiKeysServices, 'frontendApiKey')
				.mockResolvedValue('BACKENDKEY');

			await simplePrice({ ids: 'bitcoin', vs_currencies: Currency.USD });

			expect(frontendApiKey).toHaveBeenCalledExactlyOnceWith({
				name: 'coingecko_api_key',
				fallback: COINGECKO_API_KEY
			});
			expect(fetch).toHaveBeenCalledExactlyOnceWith(expect.any(String), {
				headers: { 'x-cg-pro-api-key': 'BACKENDKEY' }
			});
		});

		it('reads the key for token prices too', async () => {
			vi.spyOn(frontendApiKeysServices, 'frontendApiKey').mockResolvedValue('BACKENDKEY');

			await simpleTokenPrice({
				id: 'ethereum',
				contract_addresses: '0x0',
				vs_currencies: Currency.USD
			});

			expect(fetch).toHaveBeenCalledExactlyOnceWith(expect.any(String), {
				headers: { 'x-cg-pro-api-key': 'BACKENDKEY' }
			});
		});

		it('sends no key header when there is no key', async () => {
			vi.spyOn(frontendApiKeysServices, 'frontendApiKey').mockResolvedValue(undefined);

			await simplePrice({ ids: 'bitcoin', vs_currencies: Currency.USD });

			expect(fetch).toHaveBeenCalledExactlyOnceWith(expect.any(String), { headers: {} });
		});
	});
});
