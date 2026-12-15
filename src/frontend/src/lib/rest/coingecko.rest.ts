import { COINGECKO_API_KEY, COINGECKO_API_URL } from '$env/rest/coingecko.env';
import { frontendApiKey } from '$lib/services/frontend-api-keys.services';
import type {
	CoingeckoResponse,
	CoingeckoSimpleParams,
	CoingeckoSimplePrice,
	CoingeckoSimplePriceParams,
	CoingeckoSimplePriceResponse,
	CoingeckoSimpleTokenPrice,
	CoingeckoSimpleTokenPriceParams,
	CoingeckoSimpleTokenPriceResponse
} from '$lib/types/coingecko';
import { nonNullish } from '@dfinity/utils';

/**
 * Get the current price of any cryptocurrencies in any other supported currencies that you need.
 *
 * Documentation:
 * - https://www.coingecko.com/api/documentation
 *
 */
export const simplePrice = ({
	ids,
	...rest
}: CoingeckoSimplePriceParams): Promise<CoingeckoSimplePriceResponse> =>
	fetchCoingecko<CoingeckoSimplePrice>({
		endpointPath: 'simple/price',
		queryParams: joinParams([
			`ids=${Array.isArray(ids) ? ids.join(',') : ids}`,
			joinSimpleParams(rest)
		])
	});

/**
 * Get the current price of tokens (using contract addresses) for a given platform in any other currency that you need.
 *
 * Documentation:
 * - https://www.coingecko.com/api/documentation
 *
 */
export const simpleTokenPrice = ({
	id,
	contract_addresses,
	...rest
}: CoingeckoSimpleTokenPriceParams): Promise<CoingeckoSimpleTokenPriceResponse> =>
	fetchCoingecko<CoingeckoSimpleTokenPrice>({
		endpointPath: `simple/token_price/${id}`,
		queryParams: joinParams([
			`contract_addresses=${
				Array.isArray(contract_addresses) ? contract_addresses.join(',') : contract_addresses
			}`,
			joinSimpleParams(rest)
		])
	});

const fetchCoingecko = async <T extends CoingeckoSimplePrice | CoingeckoSimpleTokenPrice>({
	endpointPath,
	queryParams
}: {
	endpointPath: string;
	queryParams: string;
}): Promise<CoingeckoResponse<T>> => {
	// The key the backend holds, so that it can be rotated without a release, or the one built into
	// the frontend while the backend has none.
	const apiKey = await frontendApiKey({ name: 'coingecko_api_key', fallback: COINGECKO_API_KEY });

	const response = await fetch(`${COINGECKO_API_URL}${endpointPath}?${queryParams}`, {
		headers: {
			...(nonNullish(apiKey) && { ['x-cg-pro-api-key']: apiKey })
		}
	});

	if (!response.ok) {
		throw new Error('Coingecko API response not ok.');
	}

	return response.json();
};

const joinSimpleParams = (params: CoingeckoSimpleParams): string =>
	`${Object.entries(params)
		.map(([key, value]) => `${key}=${Array.isArray(value) ? value.join(',') : value}`)
		.join('&')}`;

const joinParams = (params: string[]): string => params.filter((param) => param !== '').join('&');
