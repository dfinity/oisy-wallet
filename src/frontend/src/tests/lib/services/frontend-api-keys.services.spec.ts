import type { FrontendApiKeys } from '$declarations/backend/backend.did';
import { mockIIDelegationChain, mockIIDelegationIdentity } from '$tests/mocks/ii-delegation.mock';
import { toNullable } from '@dfinity/utils';
import type { Identity } from '@icp-sdk/core/agent';

describe('frontend-api-keys.services', () => {
	const fallback = 'BUILTINKEY';
	const backendKey = 'BACKENDKEY';

	const keys = (etherscanApiKey?: string): FrontendApiKeys => ({
		etherscan_api_key: toNullable(etherscanApiKey),
		coingecko_api_key: []
	});

	// The service keeps what it read in module state, so each test starts from a fresh copy and
	// mocks the modules that copy imports.
	const loadService = async ({
		identity = mockIIDelegationIdentity
	}: { identity?: Identity | null } = {}) => {
		vi.resetModules();

		const { AuthClientProvider } = await import('$lib/providers/auth-client.providers');
		const loadIdentity = vi
			.spyOn(AuthClientProvider.getInstance(), 'loadIdentity')
			.mockResolvedValue(identity ?? undefined);

		const api = await import('$lib/api/backend.api');
		const getFrontendApiKeys = vi.spyOn(api, 'getFrontendApiKeys');

		const consoleUtils = await import('$lib/utils/console.utils');
		const consoleWarn = vi.spyOn(consoleUtils, 'consoleWarn').mockImplementation(() => undefined);

		const service = await import('$lib/services/frontend-api-keys.services');
		const etherscanApiKey = () => service.frontendApiKey({ name: 'etherscan_api_key', fallback });

		return { service, etherscanApiKey, getFrontendApiKeys, consoleWarn, loadIdentity };
	};

	beforeEach(() => {
		vi.useFakeTimers();
	});

	afterEach(() => {
		vi.useRealTimers();
		vi.restoreAllMocks();
	});

	it('should return the fallback without asking the backend while signed out', async () => {
		const { etherscanApiKey, getFrontendApiKeys } = await loadService({ identity: null });

		await expect(etherscanApiKey()).resolves.toBe(fallback);

		expect(getFrontendApiKeys).not.toHaveBeenCalled();
	});

	it("should return the key the backend holds, sending the identity's II delegation chain", async () => {
		const { etherscanApiKey, getFrontendApiKeys } = await loadService();
		getFrontendApiKeys.mockResolvedValue(keys(backendKey));

		await expect(etherscanApiKey()).resolves.toBe(backendKey);

		expect(getFrontendApiKeys).toHaveBeenCalledExactlyOnceWith({
			identity: mockIIDelegationIdentity,
			iiDelegationChain: mockIIDelegationChain
		});
	});

	it('should return the key for the provider asked for', async () => {
		const { service, getFrontendApiKeys } = await loadService();
		getFrontendApiKeys.mockResolvedValue({
			...keys(backendKey),
			coingecko_api_key: toNullable('COINGECKOKEY')
		});

		await expect(
			service.frontendApiKey({ name: 'coingecko_api_key', fallback: 'BUILTINCOINGECKOKEY' })
		).resolves.toBe('COINGECKOKEY');
		await expect(service.frontendApiKey({ name: 'etherscan_api_key', fallback })).resolves.toBe(
			backendKey
		);

		expect(getFrontendApiKeys).toHaveBeenCalledOnce();
	});

	it('should return the fallback for a provider the backend holds no key for', async () => {
		const { service, getFrontendApiKeys } = await loadService();
		getFrontendApiKeys.mockResolvedValue(keys(backendKey));

		await expect(
			service.frontendApiKey({ name: 'coingecko_api_key', fallback: 'BUILTINCOINGECKOKEY' })
		).resolves.toBe('BUILTINCOINGECKOKEY');
	});

	it('should ask for the identity again on the next read after a signed-out one', async () => {
		const { etherscanApiKey, getFrontendApiKeys, loadIdentity } = await loadService({
			identity: null
		});
		getFrontendApiKeys.mockResolvedValue(keys(backendKey));

		await expect(etherscanApiKey()).resolves.toBe(fallback);

		loadIdentity.mockResolvedValue(mockIIDelegationIdentity);

		await expect(etherscanApiKey()).resolves.toBe(backendKey);
		expect(getFrontendApiKeys).toHaveBeenCalledOnce();
	});

	it('should return the fallback when the backend holds no key', async () => {
		const { etherscanApiKey, getFrontendApiKeys } = await loadService();
		getFrontendApiKeys.mockResolvedValue(keys());

		await expect(etherscanApiKey()).resolves.toBe(fallback);
	});

	it('should ask the backend once within the TTL, and again once it has passed', async () => {
		const { service, etherscanApiKey, getFrontendApiKeys } = await loadService();
		getFrontendApiKeys.mockResolvedValue(keys(backendKey));

		await etherscanApiKey();
		vi.advanceTimersByTime(service.FRONTEND_API_KEYS_TTL_MS - 1);
		await etherscanApiKey();

		expect(getFrontendApiKeys).toHaveBeenCalledOnce();

		getFrontendApiKeys.mockResolvedValue(keys('ROTATEDKEY'));
		vi.advanceTimersByTime(1);

		await expect(etherscanApiKey()).resolves.toBe('ROTATEDKEY');
		expect(getFrontendApiKeys).toHaveBeenCalledTimes(2);
	});

	it('should share one backend call between reads made at the same time', async () => {
		const { etherscanApiKey, getFrontendApiKeys } = await loadService();
		getFrontendApiKeys.mockResolvedValue(keys(backendKey));

		const results = await Promise.all([etherscanApiKey(), etherscanApiKey(), etherscanApiKey()]);

		expect(results).toEqual([backendKey, backendKey, backendKey]);
		expect(getFrontendApiKeys).toHaveBeenCalledOnce();
	});

	it('should fall back and wait one TTL before asking again when the call fails', async () => {
		const { service, etherscanApiKey, getFrontendApiKeys, consoleWarn } = await loadService();
		getFrontendApiKeys.mockRejectedValue(new Error('Canister has no query method'));

		await expect(etherscanApiKey()).resolves.toBe(fallback);
		await expect(etherscanApiKey()).resolves.toBe(fallback);

		expect(getFrontendApiKeys).toHaveBeenCalledOnce();
		expect(consoleWarn).toHaveBeenCalledOnce();

		getFrontendApiKeys.mockResolvedValue(keys(backendKey));
		vi.advanceTimersByTime(service.FRONTEND_API_KEYS_TTL_MS);

		await expect(etherscanApiKey()).resolves.toBe(backendKey);
	});

	it('should fall back when the identity cannot be read', async () => {
		const { etherscanApiKey, getFrontendApiKeys, consoleWarn, loadIdentity } = await loadService();
		loadIdentity.mockRejectedValue(new Error('IndexedDB unavailable'));

		await expect(etherscanApiKey()).resolves.toBe(fallback);

		expect(getFrontendApiKeys).not.toHaveBeenCalled();
		expect(consoleWarn).toHaveBeenCalledOnce();
	});

	it('should keep the last key it read when a later call fails', async () => {
		const { service, etherscanApiKey, getFrontendApiKeys } = await loadService();
		getFrontendApiKeys.mockResolvedValue(keys(backendKey));

		await etherscanApiKey();

		getFrontendApiKeys.mockRejectedValue(new Error('unreachable'));
		vi.advanceTimersByTime(service.FRONTEND_API_KEYS_TTL_MS);

		await expect(etherscanApiKey()).resolves.toBe(backendKey);
		expect(getFrontendApiKeys).toHaveBeenCalledTimes(2);
	});
});
