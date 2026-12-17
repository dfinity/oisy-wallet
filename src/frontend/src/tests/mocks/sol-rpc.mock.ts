import type { AccountInfo } from '$declarations/sol_rpc/sol_rpc.did';
import { SYSTEM_PROGRAM_ADDRESS, TOKEN_2022_PROGRAM_ADDRESS } from '$sol/constants/sol.constants';
import type { SolanaParsedAccountInfo } from '$sol/types/sol-rpc';
import { mockSolAddress } from '$tests/mocks/sol.mock';
import { address, lamports, type Base64EncodedBytes } from '@solana/kit';

export const mockParsedAccountInfoAsString =
	'{"info":{"decimals":5,"freezeAuthority":null,"isInitialized":true,"mintAuthority":null,"supply":"8879703657698256210"},"type":"mint"}';

export const mockParsedAccountInfo = {
	info: {
		decimals: 5,
		freezeAuthority: null,
		isInitialized: true,
		mintAuthority: null,
		supply: '8879703657698256210'
	},
	type: 'mint'
};

export const mockAccountInfo: AccountInfo = {
	executable: false,
	owner: mockSolAddress,
	lamports: 1000n,
	data: {
		json: { space: 1n, parsed: mockParsedAccountInfoAsString, program: SYSTEM_PROGRAM_ADDRESS }
	},
	space: 1n,
	rentEpoch: 123n
};

// A Token-2022 mint as the RPC answers it under `jsonParsed`, with the scaled UI amount extension
// when given its state.
export const mockParsedMintAccount = ({
	decimals = 6,
	scaledUiAmountConfig
}: {
	decimals?: number;
	scaledUiAmountConfig?: Record<string, unknown>;
} = {}): NonNullable<SolanaParsedAccountInfo> => ({
	executable: false,
	lamports: lamports(1_461_600n),
	owner: address(TOKEN_2022_PROGRAM_ADDRESS),
	space: 82n,
	data: {
		program: 'spl-token-2022',
		space: 82n,
		parsed: {
			type: 'mint',
			info: {
				decimals,
				...(scaledUiAmountConfig !== undefined && {
					extensions: [{ extension: 'scaledUiAmountConfig', state: scaledUiAmountConfig }]
				})
			}
		}
	}
});

// An account as the RPC answers it under `jsonParsed` when it cannot parse it, as a Token-2022 mint
// allocated but not initialized yet: its data as base64.
export const mockBase64Account: NonNullable<SolanaParsedAccountInfo> = {
	executable: false,
	lamports: lamports(1_461_600n),
	owner: address(TOKEN_2022_PROGRAM_ADDRESS),
	space: 82n,
	data: ['' as Base64EncodedBytes, 'base64']
};
