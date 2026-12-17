import { nonNullish } from '@dfinity/utils';

// The custom token list is loaded by `LoaderTokens` and again after each save, and these refreshes can
// overlap: the one that settles last is not always the one that started last. So each refresh is
// numbered as it starts, and once a refresh's list is accepted, a refresh that started before it no
// longer reaches the stores.
let lastStartedRefresh = 0;
let lastAcceptedRefresh = 0;

export const startCustomTokensRefresh = (): number => ++lastStartedRefresh;

// Accepts the list of a refresh for the stores, unless a refresh that started later was accepted first.
export const acceptCustomTokensRefresh = (refresh: number): boolean => {
	if (refresh < lastAcceptedRefresh) {
		return false;
	}

	lastAcceptedRefresh = refresh;

	return true;
};

// A list loaded outside of a refresh is never superseded.
export const isCustomTokensRefreshSuperseded = (refresh: number | undefined): boolean =>
	nonNullish(refresh) && refresh < lastAcceptedRefresh;
