import type { CustomToken } from '$declarations/backend/backend.did';
import { MAX_BACKEND_INGRESS_ARG_BYTES } from '$lib/constants/backend.constants';
import { backendArgBytes, splitByBackendArgBytes } from '$lib/utils/backend-arg-size.utils';
import { mockCustomTokens } from '$tests/mocks/custom-tokens.mock';
import { toNullable } from '@dfinity/utils';

describe('backend-arg-size.utils', () => {
	const tokenWithUrls = ({ count, length }: { count: number; length: number }): CustomToken => ({
		...mockCustomTokens[0],
		allowed_external_content_source_urls: toNullable(
			Array.from({ length: count }, () => 'https://example.com/'.padEnd(length, 'a'))
		)
	});

	const tokensArgBytes = (tokens: CustomToken[]): number =>
		backendArgBytes({ method: 'set_many_custom_tokens', args: [tokens] });

	const split = (tokens: CustomToken[]): CustomToken[][] =>
		splitByBackendArgBytes({
			items: tokens,
			method: 'set_many_custom_tokens',
			toArgs: (batch) => [batch]
		});

	describe('backendArgBytes', () => {
		it('should grow with the argument', () => {
			// Both lengths take two bytes to encode, so only the text itself differs.
			const short = tokensArgBytes([tokenWithUrls({ count: 1, length: 200 })]);
			const long = tokensArgBytes([tokenWithUrls({ count: 1, length: 1_200 })]);

			expect(long - short).toBe(1_000);
		});

		it('should throw for a method the backend does not have', () => {
			expect(() =>
				backendArgBytes({
					method: 'no_such_method' as 'set_many_custom_tokens',
					args: [[]]
				})
			).toThrow();
		});
	});

	describe('splitByBackendArgBytes', () => {
		it('should keep a list that fits in one batch', () => {
			expect(split(mockCustomTokens)).toEqual([mockCustomTokens]);
		});

		it('should keep an empty list as one batch, so the call is still made', () => {
			expect(split([])).toEqual([[]]);
		});

		it('should split a list that is too large into batches that fit, in order', () => {
			const tokens = Array.from({ length: 10 }, (_, index) => ({
				...tokenWithUrls({ count: 20, length: 2_000 }),
				version: toNullable(BigInt(index))
			}));

			expect(tokensArgBytes(tokens)).toBeGreaterThan(MAX_BACKEND_INGRESS_ARG_BYTES);

			const batches = split(tokens);

			expect(batches.length).toBeGreaterThan(1);

			batches.forEach((batch) => {
				expect(tokensArgBytes(batch)).toBeLessThanOrEqual(MAX_BACKEND_INGRESS_ARG_BYTES);
			});

			expect(batches.flat()).toEqual(tokens);
		});

		it('should keep a single item that is too large as a batch of its own', () => {
			const token = tokenWithUrls({ count: 1, length: MAX_BACKEND_INGRESS_ARG_BYTES + 1 });

			expect(split([token])).toEqual([[token]]);
		});
	});
});
