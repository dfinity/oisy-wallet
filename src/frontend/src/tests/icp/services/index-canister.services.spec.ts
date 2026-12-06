import { ICP_TOKEN } from '$env/tokens/tokens.icp.env';
import { SNS_BUILTIN_TOKENS } from '$env/tokens/tokens.sns.env';
import { getStatus } from '$icp/api/icrc-index-ng.api';
import { getBlocks, getIndexPrincipal } from '$icp/api/icrc-ledger.api';
import {
	isIndexCanisterAwake,
	loadLedgerNamedIndexes
} from '$icp/services/index-canister.services';
import { icrcLedgerIndexStore } from '$icp/stores/icrc-ledger-index.store';
import type { IcToken } from '$icp/types/ic-token';
import { ZERO } from '$lib/constants/app.constants';
import { parseTokenId } from '$lib/validation/token.validation';
import {
	mockIndexCanisterId,
	mockLedgerCanisterId,
	mockValidDip20Token,
	mockValidIcrcToken
} from '$tests/mocks/ic-tokens.mock';
import { mockIdentity, mockPrincipal2 } from '$tests/mocks/identity.mock';
import type { IcrcIndexDid, IcrcLedgerDid } from '@icp-sdk/canisters/ledger/icrc';
import { get } from 'svelte/store';

vi.mock('$icp/api/icrc-index-ng.api', () => ({
	getStatus: vi.fn()
}));

vi.mock('$icp/api/icrc-ledger.api', () => ({
	getBlocks: vi.fn(),
	getIndexPrincipal: vi.fn()
}));

describe('index-canister.services', () => {
	describe('isIndexCanisterAwake', () => {
		const mockParams = {
			identity: mockIdentity,
			ledgerCanisterId: mockLedgerCanisterId,
			indexCanisterId: mockIndexCanisterId
		};

		const mockTotalBlocks = 123n;

		const mockGetBlocksResponse: IcrcLedgerDid.GetBlocksResult = {
			log_length: mockTotalBlocks,
			blocks: [],
			archived_blocks: []
		};

		const mockIndexCanisterStatus: IcrcIndexDid.Status = { num_blocks_synced: mockTotalBlocks };

		beforeEach(() => {
			vi.clearAllMocks();

			vi.mocked(getStatus).mockResolvedValue(mockIndexCanisterStatus);

			vi.mocked(getBlocks).mockResolvedValue(mockGetBlocksResponse);
		});

		it('should call Index canister `getStatus` with the correct parameters', async () => {
			await isIndexCanisterAwake(mockParams);

			expect(getStatus).toHaveBeenCalledExactlyOnceWith({
				identity: mockIdentity,
				indexCanisterId: mockIndexCanisterId,
				certified: true
			});
		});

		it('should call Ledger canister `getBlocks` with the correct parameters', async () => {
			await isIndexCanisterAwake(mockParams);

			expect(getBlocks).toHaveBeenCalledExactlyOnceWith({
				identity: mockIdentity,
				ledgerCanisterId: mockLedgerCanisterId,
				certified: true,
				args: []
			});
		});

		it('should return true if Index canister synced blocks equals Ledger canister total blocks', async () => {
			const result = await isIndexCanisterAwake(mockParams);

			expect(result).toBeTruthy();
		});

		it('should return true if Index canister synced blocks equals Ledger canister total blocks and both are zero', async () => {
			vi.mocked(getStatus).mockResolvedValueOnce({
				...mockIndexCanisterStatus,
				num_blocks_synced: ZERO
			});
			vi.mocked(getBlocks).mockResolvedValueOnce({ ...mockGetBlocksResponse, log_length: ZERO });

			const result = await isIndexCanisterAwake(mockParams);

			expect(result).toBeTruthy();
		});

		it('should call `getStatus` again if Index canister synced blocks number does not match the Ledger canister total blocks', async () => {
			vi.useFakeTimers();

			vi.mocked(getStatus)
				.mockResolvedValueOnce({
					...mockIndexCanisterStatus,
					num_blocks_synced: mockTotalBlocks - 1n
				})
				.mockResolvedValue(mockIndexCanisterStatus);

			const promise = isIndexCanisterAwake(mockParams);

			await vi.advanceTimersByTimeAsync(5000);

			await promise;

			expect(getStatus).toHaveBeenCalledTimes(2);
			expect(getStatus).toHaveBeenNthCalledWith(1, {
				identity: mockIdentity,
				indexCanisterId: mockIndexCanisterId,
				certified: true
			});
			expect(getStatus).toHaveBeenNthCalledWith(2, {
				identity: mockIdentity,
				indexCanisterId: mockIndexCanisterId,
				certified: true
			});

			vi.useRealTimers();
		});

		it('should return true if Index canister synced blocks number changes after an interval of time', async () => {
			vi.useFakeTimers();

			vi.mocked(getStatus)
				.mockResolvedValueOnce({
					...mockIndexCanisterStatus,
					num_blocks_synced: mockTotalBlocks - 1n
				})
				.mockResolvedValue(mockIndexCanisterStatus);

			const promise = isIndexCanisterAwake(mockParams);

			await vi.advanceTimersByTimeAsync(5000);

			const result = await promise;

			expect(result).toBeTruthy();

			vi.useRealTimers();
		});

		it('should return false if Index canister synced blocks number stays the same after an interval of time', async () => {
			vi.useFakeTimers();

			vi.mocked(getStatus).mockResolvedValue({
				...mockIndexCanisterStatus,
				num_blocks_synced: mockTotalBlocks - 1n
			});

			const promise = isIndexCanisterAwake(mockParams);

			await vi.advanceTimersByTimeAsync(5000);

			const result = await promise;

			expect(result).toBeFalsy();

			vi.useRealTimers();
		});
	});

	describe('loadLedgerNamedIndexes', () => {
		// The store keeps what each Ledger canister was asked across tests, so each test uses its own.
		let ledgerCount = 0;

		const icrcToken = (overrides: Partial<IcToken> = {}): IcToken => {
			ledgerCount++;

			return {
				...mockValidIcrcToken,
				id: parseTokenId(`IcrcTokenId${ledgerCount}`),
				ledgerCanisterId: `ledger-${ledgerCount}`,
				indexCanisterId: `index-${ledgerCount}`,
				...overrides
			};
		};

		beforeEach(() => {
			vi.clearAllMocks();

			vi.mocked(getIndexPrincipal).mockResolvedValue(mockPrincipal2);
		});

		it('should ask nothing without an identity', () => {
			loadLedgerNamedIndexes({ tokens: [icrcToken()], identity: null });

			expect(getIndexPrincipal).not.toHaveBeenCalled();
		});

		it('should ask the ledger of an ICRC token with an index, certified, and keep its answer', async () => {
			const token = icrcToken();

			loadLedgerNamedIndexes({ tokens: [token], identity: mockIdentity });

			expect(getIndexPrincipal).toHaveBeenCalledExactlyOnceWith({
				identity: mockIdentity,
				ledgerCanisterId: token.ledgerCanisterId,
				certified: true
			});

			await vi.waitFor(() =>
				expect(get(icrcLedgerIndexStore)[token.ledgerCanisterId]).toBe(mockPrincipal2.toText())
			);
		});

		it('should keep null while the ledger is asked', () => {
			vi.mocked(getIndexPrincipal).mockReturnValue(new Promise(() => {}));

			const token = icrcToken();

			loadLedgerNamedIndexes({ tokens: [token], identity: mockIdentity });

			expect(get(icrcLedgerIndexStore)[token.ledgerCanisterId]).toBeNull();
		});

		it('should keep null when the ledger names no index', async () => {
			vi.mocked(getIndexPrincipal).mockRejectedValue(new Error('Index principal not set'));

			const token = icrcToken();

			loadLedgerNamedIndexes({ tokens: [token], identity: mockIdentity });

			await vi.waitFor(() => expect(getIndexPrincipal).toHaveBeenCalledOnce());

			expect(get(icrcLedgerIndexStore)[token.ledgerCanisterId]).toBeNull();
		});

		it('should ask each ledger only once', () => {
			const token = icrcToken();
			const twin = { ...token, id: parseTokenId('TwinTokenId') };

			loadLedgerNamedIndexes({ tokens: [token, twin], identity: mockIdentity });
			loadLedgerNamedIndexes({ tokens: [token], identity: mockIdentity });

			expect(getIndexPrincipal).toHaveBeenCalledOnce();
		});

		it('should ask nothing for a token without an index', () => {
			loadLedgerNamedIndexes({
				tokens: [icrcToken({ indexCanisterId: undefined })],
				identity: mockIdentity
			});

			expect(getIndexPrincipal).not.toHaveBeenCalled();
		});

		it('should ask nothing for ICP or a DIP20 token', () => {
			loadLedgerNamedIndexes({
				tokens: [ICP_TOKEN, { ...mockValidDip20Token, indexCanisterId: 'dip20-index' }],
				identity: mockIdentity
			});

			expect(getIndexPrincipal).not.toHaveBeenCalled();
		});

		it('should ask nothing for a listed SNS token read from its listed index', () => {
			const [{ ledgerCanisterId, indexCanisterId }] = SNS_BUILTIN_TOKENS;

			loadLedgerNamedIndexes({
				tokens: [icrcToken({ ledgerCanisterId, indexCanisterId })],
				identity: mockIdentity
			});

			expect(getIndexPrincipal).not.toHaveBeenCalled();
		});

		it('should ask the ledger of a listed SNS token read from another index', () => {
			const [{ ledgerCanisterId }] = SNS_BUILTIN_TOKENS;

			loadLedgerNamedIndexes({
				tokens: [icrcToken({ ledgerCanisterId, indexCanisterId: 'other-index' })],
				identity: mockIdentity
			});

			expect(getIndexPrincipal).toHaveBeenCalledExactlyOnceWith({
				identity: mockIdentity,
				ledgerCanisterId,
				certified: true
			});
		});
	});
});
