import { findLookalike, toLookalikeKey } from '$lib/utils/lookalike.utils';

describe('lookalike.utils', () => {
	describe('toLookalikeKey', () => {
		it.each([
			{ how: 'a Cyrillic \u{421}', text: 'USD\u{421}' },
			{ how: 'a Cyrillic \u{405}', text: 'U\u{405}DC' },
			{ how: 'a Greek lunate sigma', text: 'USD\u{3F9}' },
			{ how: 'full-width letters', text: '\u{FF35}\u{FF33}\u{FF24}\u{FF23}' },
			{ how: 'a Roman numeral one hundred', text: 'USD\u{216D}' },
			{ how: 'lower case', text: 'usdc' },
			{ how: 'an accent', text: 'USD\u{C7}' },
			{ how: 'a zero-width space', text: 'US\u{200B}DC' },
			{ how: 'a trailing space', text: 'USDC ' }
		])('should give USDC written with $how the key of USDC', ({ text }) => {
			expect(toLookalikeKey(text)).toBe(toLookalikeKey('USDC'));
		});

		it.each(['USDT', 'USD', 'USDCC', 'ckUSDC'])('should keep %s apart from USDC', (text) => {
			expect(toLookalikeKey(text)).not.toBe(toLookalikeKey('USDC'));
		});

		it('should treat a digit and the letter it looks like alike', () => {
			expect(toLookalikeKey('B0B')).toBe(toLookalikeKey('BOB'));
		});
	});

	describe('findLookalike', () => {
		const among = [
			{ symbol: 'ICP', name: 'Internet Computer' },
			{ symbol: 'ckBTC', name: 'ckBTC' },
			{ symbol: 'MOON', name: 'Moon' }
		];

		it('should find a token whose symbol looks like the symbol', () => {
			expect(
				findLookalike({ token: { symbol: 'ck\u{412}\u{422}\u{421}', name: 'Mine' }, among })
			).toBe(among[1]);
		});

		it('should find a token whose name looks like the name', () => {
			expect(findLookalike({ token: { symbol: 'XYZ', name: 'Internet Computer' }, among })).toBe(
				among[0]
			);
		});

		it('should find a token whose symbol looks like the name', () => {
			expect(findLookalike({ token: { symbol: 'XYZ', name: 'ckBTC' }, among })).toBe(among[1]);
		});

		describe('a token OISY shows under its own symbol or name', () => {
			const shown = [
				{
					symbol: 'BITCAT\u{2022}ID\u{2022}YRMO\u{2022}ODIN',
					name: 'BITCAT\u{2022}ID\u{2022}YRMO\u{2022}ODIN',
					oisySymbol: { oisySymbol: 'BITCAT' }
				},
				{
					symbol: 'TCYCLES',
					name: 'Trillion Cycles',
					oisyName: { oisyName: 'ICP Cycles (Trillion)' }
				}
			];

			it.each([
				{ label: 'the symbol OISY shows', token: { symbol: 'BITCAT', name: 'Mine' }, index: 0 },
				{
					label: 'the name OISY shows',
					token: { symbol: 'XYZ', name: 'ICP Cycles (Trillion)' },
					index: 1
				},
				{
					label: 'the ledger symbol',
					token: { symbol: 'BITCAT\u{2022}ID\u{2022}YRMO\u{2022}ODIN', name: 'Mine' },
					index: 0
				}
			])('should find it by $label', ({ token, index }) => {
				expect(findLookalike({ token, among: shown })).toBe(shown[index]);
			});
		});

		it.each([
			{ label: 'icp', token: { symbol: 'icp', name: 'Mine' }, index: 0 },
			{ label: 'internet computer', token: { symbol: 'XYZ', name: 'internet computer' }, index: 0 },
			{ label: 'moon', token: { symbol: 'moon', name: 'Mine' }, index: 2 },
			{ label: 'MOON in a name', token: { symbol: 'XYZ', name: 'MOON' }, index: 2 }
		])(
			'should find a token whatever the case of a letter with a lookalike: $label',
			({ token, index }) => {
				expect(findLookalike({ token, among })).toBe(among[index]);
			}
		);

		// Both only turn into a lowercase m, which the list maps to rn, after the mapping.
		it.each([
			{ how: 'a bold italic capital M', name: 'Internet Co\u{1D474}puter' },
			{ how: 'a circled small m', name: 'Internet Co\u{24DC}puter' }
		])(
			'should find a token through a letter that becomes one with a lookalike: $how',
			({ name }) => {
				expect(findLookalike({ token: { symbol: 'XYZ', name }, among })).toBe(among[0]);
			}
		);

		it('should read two characters as the one letter they look like together', () => {
			expect(findLookalike({ token: { symbol: 'XYZ', name: 'Internet Cornputer' }, among })).toBe(
				among[0]
			);
		});

		describe('a copy of BTC or ICONFUCIUS', () => {
			const listed = [
				{ symbol: 'BTC', name: 'Bitcoin' },
				{ symbol: 'ICONFUCIUS', name: 'ICONFUCIUS' }
			];

			// A mathematical capital has no lower case, so only its NFKC form, lowered, reads its I as an i.
			it.each([
				{
					how: 'all bold',
					token: {
						symbol: 'XYZ',
						name: '\u{1D401}\u{1D408}\u{1D413}\u{1D402}\u{1D40E}\u{1D408}\u{1D40D}'
					},
					index: 0
				},
				{
					how: 'a bold I in mixed case',
					token: { symbol: 'iCONFUC\u{1D408}US', name: 'Mine' },
					index: 1
				}
			])('should find the token it copies in mathematical capitals: $how', ({ token, index }) => {
				expect(findLookalike({ token, among: listed })).toBe(listed[index]);
			});

			// Each character is read on its own: an l for one I and a lowercase i for the next, or a Greek
			// capital Nu, which reads as an N as written and as a v in lower case.
			it.each([
				{ how: 'an l and a lowercase i', token: { symbol: 'lCONFUCiUS', name: 'Mine' }, index: 1 },
				{ how: 'a Greek capital Nu', token: { symbol: 'XYZ', name: 'BITCOI\u{39D}' }, index: 0 }
			])('should find the token it copies with readings mixed: $how', ({ token, index }) => {
				expect(findLookalike({ token, among: listed })).toBe(listed[index]);
			});
		});

		it('should still treat a lowercase l as the capital I it looks like', () => {
			expect(findLookalike({ token: { symbol: 'lCP', name: 'Mine' }, among })).toBe(among[0]);
		});

		it('should keep apart letters that only match in another case', () => {
			expect(
				findLookalike({
					token: { symbol: 'lcp', name: 'Mine' },
					among: [{ symbol: 'icp', name: 'icp' }]
				})
			).toBeUndefined();
		});

		it('should find nothing for a token that looks like none of them', () => {
			expect(findLookalike({ token: { symbol: 'XYZ', name: 'Xyz Token' }, among })).toBeUndefined();
		});

		it('should find nothing without a symbol or name', () => {
			expect(findLookalike({ token: {}, among })).toBeUndefined();
			expect(findLookalike({ token: { symbol: '\u{200B}', name: ' ' }, among })).toBeUndefined();
		});
	});
});
