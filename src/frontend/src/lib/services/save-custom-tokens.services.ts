import { loadCustomTokens as loadCustomErc1155Tokens } from '$eth/services/erc1155.services';
import { loadCustomTokens as loadCustomErc20Tokens } from '$eth/services/erc20.services';
import { loadCustomErc4626Tokens } from '$eth/services/erc4626.services';
import { loadCustomTokens as loadCustomErc721Tokens } from '$eth/services/erc721.services';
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
import { icrcUnavailableCustomTokensStore } from '$icp/stores/icrc-unavailable-custom-tokens.store';
import { icrc7CustomTokensStore } from '$icp/stores/icrc7-custom-tokens.store';
import { setManyCustomTokens } from '$lib/api/backend.api';
import { ProgressStepsAddToken } from '$lib/enums/progress-steps';
import type { SaveTokensParams } from '$lib/services/manage-tokens.services';
import { i18n } from '$lib/stores/i18n.store';
import type { SaveCustomErcVariant, SaveCustomTokenWithKey } from '$lib/types/custom-token';
import { toCustomToken } from '$lib/utils/custom-token.utils';
import { loadCustomTokens as loadCustomSplTokens } from '$sol/services/spl.services';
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

const reloadAllCustomTokens = ({ identity }: { identity: Identity }) =>
	Promise.all([
		loadCustomErc20Tokens({ identity }),
		loadCustomErc4626Tokens({ identity }),
		loadCustomErc721Tokens({ identity }),
		loadCustomErc1155Tokens({ identity }),
		loadCustomIcrcTokens({ identity }),
		loadCustomExtTokens({ identity }),
		// TODO: add loadCustomDip721Tokens here (and in the tests)
		loadCustomIcPunksTokens({ identity }),
		loadCustomIcrc7Tokens({ identity }),
		loadCustomSplTokens({ identity })
	]);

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

		// Saved again, so a delete earlier on this page no longer keeps the token out of the lists.
		tokens.forEach((token) => {
			if (token.networkKey === 'Icrc') {
				icrcUnavailableCustomTokensStore.forgetDeleted({
					standard: 'icrc',
					canisterId: token.ledgerCanisterId
				});
			}

			if (token.networkKey === 'Icrc7') {
				icrcUnavailableCustomTokensStore.forgetDeleted({
					standard: 'icrc7',
					canisterId: token.canisterId
				});
			}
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
