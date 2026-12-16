import type { CustomToken } from '$declarations/backend/backend.did';
import { processCustomTokens as processErc1155CustomTokens } from '$eth/services/erc1155.services';
import { processCustomTokens as processErc20CustomTokens } from '$eth/services/erc20.services';
import { processCustomTokens as processErc4626CustomTokens } from '$eth/services/erc4626.services';
import { processCustomTokens as processErc721CustomTokens } from '$eth/services/erc721.services';
import { erc1155CustomTokensStore } from '$eth/stores/erc1155-custom-tokens.store';
import { erc20CustomTokensStore } from '$eth/stores/erc20-custom-tokens.store';
import { erc4626CustomTokensStore } from '$eth/stores/erc4626-custom-tokens.store';
import { erc721CustomTokensStore } from '$eth/stores/erc721-custom-tokens.store';
import { processCustomTokens as processExtCustomTokens } from '$icp/services/ext.services';
import { processCustomTokens as processIcPunksCustomTokens } from '$icp/services/icpunks.services';
import { processCustomTokens as processIcrcCustomTokens } from '$icp/services/icrc.services';
import { processCustomTokens as processIcrc7CustomTokens } from '$icp/services/icrc7.services';
import { dip721CustomTokensStore } from '$icp/stores/dip721-custom-tokens.store';
import { extCustomTokensStore } from '$icp/stores/ext-custom-tokens.store';
import { icPunksCustomTokensStore } from '$icp/stores/icpunks-custom-tokens.store';
import { icrcCustomTokensStore } from '$icp/stores/icrc-custom-tokens.store';
import { icrc7CustomTokensStore } from '$icp/stores/icrc7-custom-tokens.store';
import { setManyCustomTokens } from '$lib/api/backend.api';
import { ProgressStepsAddToken } from '$lib/enums/progress-steps';
import {
	acceptCustomTokensRefresh,
	startCustomTokensRefresh
} from '$lib/services/custom-tokens-refresh.services';
import { loadNetworkCustomTokens } from '$lib/services/custom-tokens.services';
import type { SaveTokensParams } from '$lib/services/manage-tokens.services';
import { i18n } from '$lib/stores/i18n.store';
import { toastsError } from '$lib/stores/toasts.store';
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
// ICRC, EXT, ICPunks and ICRC-7 processors get an uncertified pass and then a certified one, for their
// metadata, side by side, so a slow one does not hold up the others. The ERC and SPL processors get one
// certified pass, without the response they keep between the passes of `LoaderTokens`, which another
// refresh may have replaced. A list that fails to load leaves the tokens as they are and does not
// fail the save, which has already run. A failed cache write does not count as a failed load, since
// the list has arrived.
const reloadAllCustomTokens = async ({ identity }: { identity: Identity }) => {
	// Built here, not when the module loads: `erc4626.services` imports this module, so an import
	// could still be unset at that point.
	// They load their metadata with a query first and then certified.
	const icCustomTokenProcessors: ((params: LoadCustomTokenParams) => Promise<void>)[] = [
		processIcrcCustomTokens,
		processExtCustomTokens,
		// TODO: add Dip721 here (and in the tests)
		processIcPunksCustomTokens,
		processIcrc7CustomTokens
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
		toastsError({ msg: { text: get(i18n).init.error.load_token_list }, err });

		return;
	}

	// A refresh that started later, such as another save's, already gave the stores a newer list.
	if (!acceptCustomTokensRefresh(refresh)) {
		return;
	}

	await Promise.all([
		...icCustomTokenProcessors.map(async (processTokens) => {
			await processTokens({ identity, tokens, certified: false, refresh });
			await processTokens({ identity, tokens, certified: true, refresh });
		}),
		...ercSplCustomTokenProcessors.map((processTokens) =>
			processTokens({ identity, tokens, certified: true, reuseQueryResponse: false, refresh })
		)
	]);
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
		await reloadAllCustomTokens({ identity });
	}
};
