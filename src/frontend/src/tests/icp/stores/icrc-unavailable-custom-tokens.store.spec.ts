import { IC_CKETH_LEDGER_CANISTER_ID } from '$env/tokens/tokens-icrc/tokens.icrc.ck.eth.env';
import { icrcUnavailableCustomTokensStore } from '$icp/stores/icrc-unavailable-custom-tokens.store';
import type { IcrcUnavailableCustomToken } from '$icp/types/icrc-custom-token';
import { mockCustomTokens } from '$tests/mocks/custom-tokens.mock';
import { mockLedgerCanisterId } from '$tests/mocks/ic-tokens.mock';
import { get } from 'svelte/store';

describe('icrc-unavailable-custom-tokens.store', () => {
	const [firstCustomToken, secondCustomToken, thirdCustomToken] = mockCustomTokens;

	const firstToken: IcrcUnavailableCustomToken = {
		standard: 'icrc',
		canisterId: mockLedgerCanisterId,
		customToken: firstCustomToken
	};

	const secondToken: IcrcUnavailableCustomToken = {
		standard: 'icrc',
		canisterId: IC_CKETH_LEDGER_CANISTER_ID,
		customToken: secondCustomToken
	};

	// An ICRC-7 collection at the same canister ID as the first token.
	const collection: IcrcUnavailableCustomToken = {
		standard: 'icrc7',
		canisterId: mockLedgerCanisterId,
		customToken: thirdCustomToken
	};

	beforeEach(() => {
		icrcUnavailableCustomTokensStore.reset();
	});

	it('should hold the tokens it is given', () => {
		icrcUnavailableCustomTokensStore.set({ standard: 'icrc', tokens: [firstToken, secondToken] });

		expect(get(icrcUnavailableCustomTokensStore)).toEqual([firstToken, secondToken]);
	});

	it('should replace only the tokens of the standard it is given', () => {
		icrcUnavailableCustomTokensStore.set({ standard: 'icrc', tokens: [firstToken, secondToken] });
		icrcUnavailableCustomTokensStore.set({ standard: 'icrc7', tokens: [collection] });

		icrcUnavailableCustomTokensStore.set({ standard: 'icrc', tokens: [secondToken] });

		expect(get(icrcUnavailableCustomTokensStore)).toEqual([secondToken, collection]);

		icrcUnavailableCustomTokensStore.set({ standard: 'icrc7', tokens: [] });

		expect(get(icrcUnavailableCustomTokensStore)).toEqual([secondToken]);
	});

	it('should list the ICRC tokens before the ICRC-7 collections, whichever is written last', () => {
		icrcUnavailableCustomTokensStore.set({ standard: 'icrc7', tokens: [collection] });
		icrcUnavailableCustomTokensStore.set({ standard: 'icrc', tokens: [firstToken] });

		expect(get(icrcUnavailableCustomTokensStore)).toEqual([firstToken, collection]);
	});

	it('should remove a deleted token', () => {
		icrcUnavailableCustomTokensStore.set({ standard: 'icrc', tokens: [firstToken, secondToken] });

		icrcUnavailableCustomTokensStore.remove(firstToken);

		expect(get(icrcUnavailableCustomTokensStore)).toEqual([secondToken]);
	});

	it('should keep a deleted token out of every later write', () => {
		icrcUnavailableCustomTokensStore.set({ standard: 'icrc', tokens: [firstToken, secondToken] });

		icrcUnavailableCustomTokensStore.remove(firstToken);

		// A loading round that read the saved tokens before the delete.
		icrcUnavailableCustomTokensStore.set({ standard: 'icrc', tokens: [firstToken, secondToken] });

		expect(get(icrcUnavailableCustomTokensStore)).toEqual([secondToken]);
	});

	it('should tell which tokens were deleted', () => {
		icrcUnavailableCustomTokensStore.remove(firstToken);

		expect(icrcUnavailableCustomTokensStore.isDeleted(firstToken)).toBeTruthy();
		expect(icrcUnavailableCustomTokensStore.isDeleted(secondToken)).toBeFalsy();
	});

	it('should tell a deleted token from a collection at the same canister ID', () => {
		icrcUnavailableCustomTokensStore.set({ standard: 'icrc', tokens: [firstToken] });
		icrcUnavailableCustomTokensStore.set({ standard: 'icrc7', tokens: [collection] });

		icrcUnavailableCustomTokensStore.remove(firstToken);

		expect(icrcUnavailableCustomTokensStore.isDeleted(collection)).toBeFalsy();
		expect(get(icrcUnavailableCustomTokensStore)).toEqual([collection]);
	});

	it('should let a token saved again after a delete back in', () => {
		icrcUnavailableCustomTokensStore.remove(firstToken);

		icrcUnavailableCustomTokensStore.forgetDeleted(firstToken);

		expect(icrcUnavailableCustomTokensStore.isDeleted(firstToken)).toBeFalsy();

		icrcUnavailableCustomTokensStore.set({ standard: 'icrc', tokens: [firstToken, secondToken] });

		expect(get(icrcUnavailableCustomTokensStore)).toEqual([firstToken, secondToken]);
	});

	it('should forget the deleted tokens on reset', () => {
		icrcUnavailableCustomTokensStore.set({ standard: 'icrc', tokens: [firstToken] });

		icrcUnavailableCustomTokensStore.remove(firstToken);

		icrcUnavailableCustomTokensStore.reset();

		expect(get(icrcUnavailableCustomTokensStore)).toEqual([]);

		icrcUnavailableCustomTokensStore.set({ standard: 'icrc', tokens: [firstToken] });

		expect(get(icrcUnavailableCustomTokensStore)).toEqual([firstToken]);
	});
});
