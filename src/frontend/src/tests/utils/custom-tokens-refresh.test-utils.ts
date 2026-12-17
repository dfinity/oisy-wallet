import {
	acceptCustomTokensRefresh,
	startCustomTokensRefresh
} from '$lib/services/custom-tokens-refresh.services';

// A refresh accepted as the newest, as the loader and the refresh after a save accept theirs.
export const acceptedCustomTokensRefresh = (): number => {
	const refresh = startCustomTokensRefresh();

	acceptCustomTokensRefresh(refresh);

	return refresh;
};

// A refresh that a refresh started after it has replaced.
export const supersededCustomTokensRefresh = (): number => {
	const refresh = startCustomTokensRefresh();

	acceptCustomTokensRefresh(startCustomTokensRefresh());

	return refresh;
};
