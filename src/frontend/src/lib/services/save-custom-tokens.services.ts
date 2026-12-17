import type { CustomToken } from '$declarations/backend/backend.did';
import { processCustomTokens as processErc1155CustomTokens } from '$eth/services/erc1155.services';
import { processCustomTokens as processErc20CustomTokens } from '$eth/services/erc20.services';
import { processCustomTokens as processErc4626CustomTokens } from '$eth/services/erc4626.services';
import { processCustomTokens as processErc721CustomTokens } from '$eth/services/erc721.services';
import { erc1155CustomTokensStore } from '$eth/stores/erc1155-custom-tokens.store';
import { erc20CustomTokensStore } from '$eth/stores/erc20-custom-tokens.store';
import { erc4626CustomTokensStore } from '$eth/stores/erc4626-custom-tokens.store';
import { erc721CustomTokensStore } from '$eth/stores/erc721-custom-tokens.store';
import { loadCustomTokens as loadCustomExtTokens } from '$icp/services/ext.services';
import { loadCustomTokens as loadCustomIcPunksTokens } from '$icp/services/icpunks.services';
import { loadCustomTokens as loadCustomIcrcTokens } from '$icp/services/icrc.services';
import { loadCustomTokens as loadCustomIcrc7Tokens } from '$icp/services/icrc7.services';
import { dip721CustomTokensStore } from '$icp/stores/dip721-custom-tokens.store';
import { extCustomTokensStore } from '$icp/stores/ext-custom-tokens.store';
import { icPunksCustomTokensStore } from '$icp/stores/icpunks-custom-tokens.store';
import { icrcCustomTokensStore } from '$icp/stores/icrc-custom-tokens.store';
import { icrc7CustomTokensStore } from '$icp/stores/icrc7-custom-tokens.store';
import { setManyCustomTokens } from '$lib/api/backend.api';
import { ProgressStepsAddToken } from '$lib/enums/progress-steps';
import {
	acceptCustomTokensRefresh,
	isCustomTokensRefreshSuperseded,
	startCustomTokensRefresh
} from '$lib/services/custom-tokens-refresh.services';
import { loadNetworkCustomTokens } from '$lib/services/custom-tokens.services';
import type { SaveTokensParams } from '$lib/services/manage-tokens.services';
import { backendCustomTokens } from '$lib/stores/backend-custom-tokens.store';
import { i18n } from '$lib/stores/i18n.store';
import { toastsErrorNoTrace } from '$lib/stores/toasts.store';
import type {
	LoadCustomTokenParams,
	ProcessCustomTokenParams,
	SaveCustomErcVariant,
	SaveCustomTokenWithKey
} from '$lib/types/custom-token';
import { toCustomToken } from '$lib/utils/custom-token.utils';
import { processCustomTokens as processSplCustomTokens } from '$sol/services/spl.services';
import { splCustomTokensStore } from '$sol/stores/spl-custom-tokens.store';
import { assertNever } from '@dfinity/utils';
import type { Identity } from '@icp-sdk/core/agent';
import { get } from 'svelte/store';

const parseErcIdentifier = (token: SaveCustomErcVariant) => `${token.address}#${token.chainId}`;

const hideTokenByKey = (token: SaveCustomTokenWithKey) => {
	if (token.networkKey === 'Icrc') {
		icrcCustomTokensStore.resetByIdentifier(token.ledgerCanisterId);

		return;
	}

	if (token.networkKey === 'ExtV2') {
		extCustomTokensStore.resetByIdentifier(token.canisterId);

		return;
	}

	if (token.networkKey === 'Dip721') {
		dip721CustomTokensStore.resetByIdentifier(token.canisterId);

		return;
	}

	if (token.networkKey === 'IcPunks') {
		icPunksCustomTokensStore.resetByIdentifier(token.canisterId);

		return;
	}

	if (token.networkKey === 'Icrc7') {
		icrc7CustomTokensStore.resetByIdentifier(token.canisterId);

		return;
	}

	if (token.networkKey === 'Erc20') {
		erc20CustomTokensStore.resetByIdentifier(parseErcIdentifier(token));

		return;
	}

	if (token.networkKey === 'Erc4626') {
		erc4626CustomTokensStore.resetByIdentifier(parseErcIdentifier(token));

		return;
	}

	if (token.networkKey === 'Erc721') {
		erc721CustomTokensStore.resetByIdentifier(parseErcIdentifier(token));

		return;
	}

	if (token.networkKey === 'Erc1155') {
		erc1155CustomTokensStore.resetByIdentifier(parseErcIdentifier(token));

		return;
	}

	if (token.networkKey === 'SplMainnet' || token.networkKey === 'SplDevnet') {
		splCustomTokensStore.resetByIdentifier(token.address);

		return;
	}

	assertNever(token.networkKey, `Unexpected networkKey: ${token.networkKey}`);
};

// Loads the list once for every standard, as `LoaderTokens` does; the list call is certified. The
// ICRC, EXT, ICPunks and ICRC-7 loaders take that list and load their metadata with queries and
// certified at once, keeping the certified answer (`queryAndUpdate`). The ERC and SPL processors get
// one certified pass, without the response they keep between the passes of `LoaderTokens`, which
// another refresh may have replaced. A list that fails to load does not fail the save, which has
// already run; it returns `false`, unless a refresh that started later has already brought the
// tokens up to date. A failed cache write does not count as a failed load, since the list has
// arrived.
const reloadAllCustomTokens = async ({ identity }: { identity: Identity }): Promise<boolean> => {
	// Built here, not when the module loads: `erc4626.services` imports this module, so an import
	// could still be unset at that point.
	const icCustomTokenLoaders: ((
		params: Omit<LoadCustomTokenParams, 'certified'>
	) => Promise<void>)[] = [
		loadCustomIcrcTokens,
		loadCustomExtTokens,
		// TODO: add Dip721 here (and in the tests)
		loadCustomIcPunksTokens,
		loadCustomIcrc7Tokens
	];

	// Their metadata does not depend on the certified flag.
	const ercSplCustomTokenProcessors: ((params: ProcessCustomTokenParams) => Promise<void>)[] = [
		processErc20CustomTokens,
		processErc4626CustomTokens,
		processErc721CustomTokens,
		processErc1155CustomTokens,
		processSplCustomTokens
	];

	const refresh = startCustomTokensRefresh();

	let tokens: CustomToken[];

	try {
		tokens = await loadNetworkCustomTokens({
			identity,
			certified: true,
			ignoreCacheWriteError: true,
			refresh
		});
	} catch (err: unknown) {
		// A later refresh has already brought the tokens up to date.
		if (isCustomTokensRefreshSuperseded(refresh)) {
			return true;
		}

		toastsErrorNoTrace({ msg: { text: get(i18n).init.error.load_token_list }, err });

		return false;
	}

	// A refresh that started later, such as another save's, already gave the stores a newer list.
	if (!acceptCustomTokensRefresh(refresh)) {
		return true;
	}

	// Set again once accepted, as `LoaderTokens` does, so the rows follow the accepted list without
	// relying on the order in which the loads published theirs.
	backendCustomTokens.set(tokens);

	await Promise.all([
		...icCustomTokenLoaders.map((loadTokens) => loadTokens({ identity, tokens, refresh })),
		...ercSplCustomTokenProcessors.map((processTokens) =>
			processTokens({ identity, tokens, certified: true, reuseQueryResponse: false, refresh })
		)
	]);

	return true;
};

export const saveCustomTokens = async ({
	progress,
	identity,
	tokens
}: SaveTokensParams<SaveCustomTokenWithKey>) => {
	progress?.(ProgressStepsAddToken.SAVE);

	const save = async () => {
		await setManyCustomTokens({
			identity,
			tokens: tokens.map(toCustomToken),
			nullishIdentityErrorMessage: get(i18n).auth.error.no_internet_identity
		});

		progress?.(ProgressStepsAddToken.UPDATE_UI);

		// Hide tokens that have been disabled
		const disabledTokens = tokens.filter(({ enabled }) => !enabled);
		disabledTokens.forEach(hideTokenByKey);
	};

	try {
		await save();
	} finally {
		const reloaded = await reloadAllCustomTokens({ identity });

		// Without the new list, the stores still hold the saved tokens as they were before the save, for
		// example with media consent the save has turned off. A failed save may still have written some
		// of its batches, so drop them in either case until the next load.
		if (!reloaded) {
			tokens.forEach(hideTokenByKey);
		}
	}
};
