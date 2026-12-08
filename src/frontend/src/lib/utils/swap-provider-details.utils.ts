import { dAppDescriptions } from '$env/dapp-descriptions.env';
import { swapProvidersDetails } from '$lib/constants/swap.constants';
import type { OisyDappDescription } from '$lib/types/dapp-description';
import type { SwapProvider, SwapProvidersConfig } from '$lib/types/swap';
import { nonNullish } from '@dfinity/utils';

// Kept apart from swap.utils.ts on purpose: the signed-out landing's swap preview needs only this
// lookup, and swap.utils.ts pulls in the swap services and provider SDKs.
export const findSwapProvider = (
	providerId: string
): OisyDappDescription | SwapProvidersConfig | undefined => {
	const normalizedId = providerId.toLowerCase();
	const icDAppProvider = dAppDescriptions.find(({ id }) => id === normalizedId);

	if (icDAppProvider) {
		return icDAppProvider;
	}

	const exactMatch = swapProvidersDetails[providerId as SwapProvider];

	if (nonNullish(exactMatch)) {
		return { id: providerId, ...exactMatch };
	}

	const normalizedMatch = swapProvidersDetails[normalizedId as SwapProvider];

	if (nonNullish(normalizedMatch)) {
		return { id: normalizedId, ...normalizedMatch };
	}
};
