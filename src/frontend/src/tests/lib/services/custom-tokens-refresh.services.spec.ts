import {
	acceptCustomTokensRefresh,
	isCustomTokensRefreshSuperseded,
	startCustomTokensRefresh
} from '$lib/services/custom-tokens-refresh.services';

describe('custom-tokens-refresh.services', () => {
	describe('startCustomTokensRefresh', () => {
		it('should number the refreshes in the order they start', () => {
			const first = startCustomTokensRefresh();
			const second = startCustomTokensRefresh();

			expect(second).toBeGreaterThan(first);
		});
	});

	describe('acceptCustomTokensRefresh', () => {
		it('should accept a refresh that started after the last accepted one', () => {
			const older = startCustomTokensRefresh();
			const newer = startCustomTokensRefresh();

			expect(acceptCustomTokensRefresh(older)).toBeTruthy();
			expect(acceptCustomTokensRefresh(newer)).toBeTruthy();
		});

		it('should refuse a refresh once a refresh that started after it was accepted', () => {
			const older = startCustomTokensRefresh();
			const newer = startCustomTokensRefresh();

			expect(acceptCustomTokensRefresh(newer)).toBeTruthy();
			expect(acceptCustomTokensRefresh(older)).toBeFalsy();
		});

		it('should accept the same refresh again', () => {
			const refresh = startCustomTokensRefresh();

			expect(acceptCustomTokensRefresh(refresh)).toBeTruthy();
			expect(acceptCustomTokensRefresh(refresh)).toBeTruthy();
		});
	});

	describe('isCustomTokensRefreshSuperseded', () => {
		it('should not supersede a list loaded outside of a refresh', () => {
			acceptCustomTokensRefresh(startCustomTokensRefresh());

			expect(isCustomTokensRefreshSuperseded(undefined)).toBeFalsy();
		});

		it('should not supersede the last accepted refresh', () => {
			const refresh = startCustomTokensRefresh();

			acceptCustomTokensRefresh(refresh);

			expect(isCustomTokensRefreshSuperseded(refresh)).toBeFalsy();
		});

		it('should supersede a refresh once a refresh that started after it was accepted', () => {
			const older = startCustomTokensRefresh();

			acceptCustomTokensRefresh(older);
			acceptCustomTokensRefresh(startCustomTokensRefresh());

			expect(isCustomTokensRefreshSuperseded(older)).toBeTruthy();
		});

		it('should not supersede a refresh for one that started after it but was not accepted', () => {
			const older = startCustomTokensRefresh();

			startCustomTokensRefresh();

			expect(isCustomTokensRefreshSuperseded(older)).toBeFalsy();
		});
	});
});
