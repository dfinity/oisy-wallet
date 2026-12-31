import { ICRC_CK_TOKENS, PUBLIC_ICRC_TOKENS } from '$env/tokens/tokens-icrc/tokens.icrc.ck.env';
import { ICRC_TOKENS } from '$env/tokens/tokens-icrc/tokens.icrc.env';
import { ICP_TOKEN } from '$env/tokens/tokens.icp.env';
import {
	LISTED_ICRC_LEDGER_CANISTER_IDS,
	LISTED_TOKEN_LABELS,
	NNS_GOVERNED_ICRC_INDEX_CANISTER_IDS
} from '$env/tokens/tokens.listed.env';
import { SNS_BUILTIN_TOKENS } from '$env/tokens/tokens.sns.env';
import type * as AppConstants from '$lib/constants/app.constants';
import { findLookalike } from '$lib/utils/lookalike.utils';
import { nonNullish } from '@dfinity/utils';

describe('tokens.listed.env', () => {
	it('should list the ICP ledger, the ICRC tokens and the SNS tokens', () => {
		expect(LISTED_ICRC_LEDGER_CANISTER_IDS.has(ICP_TOKEN.ledgerCanisterId)).toBeTruthy();

		[...ICRC_TOKENS, ...SNS_BUILTIN_TOKENS].forEach(({ ledgerCanisterId }) =>
			expect(LISTED_ICRC_LEDGER_CANISTER_IDS.has(ledgerCanisterId)).toBeTruthy()
		);
	});

	it('should map each ck and SNS ledger to the index OISY lists for it', () => {
		const tokens = [...PUBLIC_ICRC_TOKENS, ...ICRC_CK_TOKENS, ...SNS_BUILTIN_TOKENS].filter(
			({ indexCanisterId }) => nonNullish(indexCanisterId)
		);

		expect(tokens.length).toBeGreaterThan(0);

		tokens.forEach(({ ledgerCanisterId, indexCanisterId }) =>
			expect(NNS_GOVERNED_ICRC_INDEX_CANISTER_IDS.get(ledgerCanisterId)).toBe(indexCanisterId)
		);
	});

	it('should leave the ICP ledger out of the NNS-governed ICRC indexes', () => {
		expect(NNS_GOVERNED_ICRC_INDEX_CANISTER_IDS.has(ICP_TOKEN.ledgerCanisterId)).toBeFalsy();
	});

	it.each(['ICP', 'BTC', 'ETH', 'SOL', 'XRP', 'BNB', 'POL'])(
		'should know the symbol %s',
		(symbol) => {
			expect(LISTED_TOKEN_LABELS.some((label) => label.symbol === symbol)).toBeTruthy();
		}
	);

	it('should know the symbol of every ck token from its twin token', () => {
		const twinSymbols = [...PUBLIC_ICRC_TOKENS, ...ICRC_CK_TOKENS]
			.map(({ twinToken }) =>
				nonNullish(twinToken) && 'twinTokenSymbol' in twinToken
					? twinToken.twinTokenSymbol
					: undefined
			)
			.filter((symbol) => typeof symbol === 'string');

		expect(twinSymbols.length).toBeGreaterThan(0);

		twinSymbols.forEach((symbol) =>
			expect(LISTED_TOKEN_LABELS.some((label) => label.symbol === symbol)).toBeTruthy()
		);
	});

	describe('in a production build', () => {
		// The tests run as a local build, which loads only the testnet ck tokens, so the build is
		// mocked as production and the token modules are loaded again against the mock.
		beforeEach(() => {
			vi.doMock('$lib/constants/app.constants', async (importOriginal) => ({
				...(await importOriginal<typeof AppConstants>()),
				LOCAL: false,
				PROD: true
			}));
			vi.resetModules();
		});

		afterEach(() => {
			vi.doUnmock('$lib/constants/app.constants');
		});

		it("should match a ck token by its twin token's name alone", async () => {
			const { LISTED_TOKEN_LABELS: labels } = await import('$env/tokens/tokens.listed.env');

			expect(
				findLookalike({ token: { symbol: 'XYZ', name: 'USD Coin' }, among: labels })
			).toMatchObject({ symbol: 'ckUSDC' });
		});
	});

	describe('with the additional ICRC tokens', () => {
		// The tests run as a local build, which loads none of them, so two that OISY shows under a
		// label of its own stand in. The setup has already loaded the token modules, so they are
		// loaded again against the mock.
		beforeEach(() => {
			vi.doMock('$icp/utils/map-icrc-data', () => ({
				mapIcrcData: () => ({
					BITCAT: {
						ledgerCanisterId: 'xlwi6-kyaaa-aaaar-qarya-cai',
						symbol: 'BITCAT\u{2022}ID\u{2022}YRMO\u{2022}ODIN',
						name: 'BITCAT\u{2022}ID\u{2022}YRMO\u{2022}ODIN',
						decimals: 8,
						fee: 10n
					},
					TCYCLES: {
						ledgerCanisterId: 'um5iw-rqaaa-aaaaq-qaaba-cai',
						indexCanisterId: 'ul4oc-4iaaa-aaaaq-qaabq-cai',
						symbol: 'TCYCLES',
						name: 'Trillion Cycles',
						decimals: 12,
						fee: 100_000_000n
					}
				})
			}));
			vi.resetModules();
		});

		afterEach(() => {
			vi.doUnmock('$icp/utils/map-icrc-data');
		});

		it('should leave them out of the NNS-governed ICRC indexes', async () => {
			const { NNS_GOVERNED_ICRC_INDEX_CANISTER_IDS: indexes } =
				await import('$env/tokens/tokens.listed.env');

			expect(indexes.has('um5iw-rqaaa-aaaaq-qaaba-cai')).toBeFalsy();
			expect(indexes.has('xlwi6-kyaaa-aaaar-qarya-cai')).toBeFalsy();
		});

		it('should know the symbol or name OISY shows in place of a ledger label', async () => {
			const { LISTED_TOKEN_LABELS: labels } = await import('$env/tokens/tokens.listed.env');

			expect(labels).toContainEqual({
				symbol: 'BITCAT\u{2022}ID\u{2022}YRMO\u{2022}ODIN',
				name: 'BITCAT\u{2022}ID\u{2022}YRMO\u{2022}ODIN',
				oisySymbol: { oisySymbol: 'BITCAT' }
			});

			expect(labels).toContainEqual({
				symbol: 'TCYCLES',
				name: 'Trillion Cycles',
				oisyName: { oisyName: 'ICP Cycles (Trillion)' }
			});
		});
	});
});
