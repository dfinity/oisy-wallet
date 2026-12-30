import { parseBoolEnvVar } from '$lib/utils/env.utils';
import { mockPage } from '$tests/mocks/page.store.mock';
import { resetBtcSendViaBackendBeforeEachTest } from '$tests/utils/btc-env.test-utils';
import {
	allowLoggingForDebugging,
	disableConsoleLog,
	failTestsThatLogToConsole
} from '$tests/utils/console.test-utils';
import { resetWalletConnectApproveHoldBeforeEachTest } from '$tests/utils/wallet-connect-approve-hold.test-utils';
import type { HttpAgent } from '@icp-sdk/core/agent';
import '@testing-library/jest-dom';
import { configure } from '@testing-library/svelte';
import 'fake-indexeddb/auto';
import { mock } from 'vitest-mock-extended';

// We mock ResizeObserver and element.animate because neither JSDOM nor Happy DOM supports them, while Svelte v5 requires them.
// Interesting related thread: https://github.com/testing-library/svelte-testing-library/issues/284
global.ResizeObserver = class ResizeObserver {
	observe() {
		// do nothing
	}
	unobserve() {
		// do nothing
	}
	disconnect() {
		// do nothing
	}
};

// eslint-disable-next-line local-rules/prefer-object-params
Element.prototype.animate = (
	_keyframes: Keyframe[] | PropertyIndexedKeyframes,
	options?: number | KeyframeAnimationOptions
): Animation => {
	const animation = {
		abort: vi.fn(),
		cancel: vi.fn(),
		finished: Promise.resolve()
	} as unknown as Animation;

	setTimeout(
		() =>
			animation.onfinish?.(
				Object.assign(new Event('finish'), { currentTime: null, timelineTime: null })
			),
		typeof options === 'number' ? options : Number(options?.duration ?? 0)
	);

	return animation;
};

Element.prototype.scrollTo = vi.fn();

vi.mock('$app/stores', () => ({
	page: mockPage
}));

vi.mock('$app/state', () => ({
	page: {},
	navigating: { to: null }
}));

vi.mock(import('$lib/actors/agents.ic'), async (importOriginal) => {
	const actual = await importOriginal();
	return {
		...actual,
		// eslint-disable-next-line require-await
		getAgent: async () => mock<HttpAgent>()
	};
});

// Off unless a spec turns it on: see `$tests/utils/btc-env.test-utils`.
vi.mock(import('$env/btc.env'), async (importOriginal) => {
	const { btcSendViaBackend } = await import('$tests/utils/btc-env.test-utils');

	return {
		...(await importOriginal()),
		get BTC_SEND_VIA_BACKEND_ENABLED() {
			return btcSendViaBackend.enabled;
		}
	};
});

// No hold on WalletConnect's Approve unless a spec turns it on: see
// `$tests/utils/wallet-connect-approve-hold.test-utils`.
vi.mock(import('$lib/constants/wallet-connect.constants'), async (importOriginal) => {
	const { walletConnectApproveHold } =
		await import('$tests/utils/wallet-connect-approve-hold.test-utils');

	return {
		...(await importOriginal()),
		get WALLET_CONNECT_APPROVE_HOLD_MS() {
			return walletConnectApproveHold.ms;
		}
	};
});

vi.mock('$lib/services/analytics-wrapper', () => ({
	loadPlausibleTracker: vi.fn(() => ({
		init: vi.fn(),
		track: vi.fn()
	}))
}));

// The real service sends HEAD requests and draws on a canvas, which specs must not reach. Specs rendering NFT media
// get the original URL; the service's own spec unmocks it.
vi.mock('$lib/services/nft-thumbnail.services', () => ({
	loadNftThumbnail: vi.fn(() => Promise.resolve(undefined)),
	resetNftThumbnails: vi.fn()
}));

vi.mock('ethers/providers', () => {
	const MockProvider = vi.fn(class {});

	const plugin = vi.fn();

	const network = vi.fn();
	network.prototype.attachPlugin = vi.fn();

	return {
		EtherscanProvider: MockProvider,
		InfuraProvider: MockProvider,
		JsonRpcProvider: MockProvider,
		EtherscanPlugin: plugin,
		Network: network
	};
});

vi.mock('idb-keyval', () => ({
	createStore: vi.fn(() => ({})),
	set: vi.fn(),
	get: vi.fn(),
	del: vi.fn(),
	clear: vi.fn(),
	delMany: vi.fn(),
	keys: vi.fn(() => []),
	update: vi.fn()
}));

failTestsThatLogToConsole();

resetBtcSendViaBackendBeforeEachTest();

resetWalletConnectApproveHoldBeforeEachTest();

const ALLOW_LOGGING_FOR_DEBUGGING = parseBoolEnvVar(
	process.env.ALLOW_LOGGING_FOR_DEBUGGING ?? import.meta.env.VITE_ALLOW_LOGGING_FOR_DEBUGGING
);

if (ALLOW_LOGGING_FOR_DEBUGGING) {
	allowLoggingForDebugging();
}

disableConsoleLog();

configure({
	testIdAttribute: 'data-tid'
});

window.matchMedia = vi.fn().mockImplementation((query) => ({
	matches: false,
	media: query,
	onchange: null,
	addListener: vi.fn(), // Deprecated
	removeListener: vi.fn(), // Deprecated
	addEventListener: vi.fn(),
	removeEventListener: vi.fn(),
	dispatchEvent: vi.fn()
}));
