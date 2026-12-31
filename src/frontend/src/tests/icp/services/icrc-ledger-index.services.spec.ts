import { ICP_TOKEN } from '$env/tokens/tokens.icp.env';
import { SNS_BUILTIN_TOKENS } from '$env/tokens/tokens.sns.env';
import { getIndexPrincipal } from '$icp/api/icrc-ledger.api';
import { loadLedgerNamedIndexes } from '$icp/services/icrc-ledger-index.services';
import { icrcLedgerIndexStore } from '$icp/stores/icrc-ledger-index.store';
import type { IcToken } from '$icp/types/ic-token';
import { parseTokenId } from '$lib/validation/token.validation';
import { mockValidDip20Token, mockValidIcrcToken } from '$tests/mocks/ic-tokens.mock';
import { mockIdentity, mockPrincipal2 } from '$tests/mocks/identity.mock';
import { get } from 'svelte/store';

vi.mock('$icp/api/icrc-ledger.api', () => ({
	getIndexPrincipal: vi.fn()
}));

describe('icrc-ledger-index.services', () => {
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
