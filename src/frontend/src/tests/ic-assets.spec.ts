import { assertNonNullish, nonNullish } from '@dfinity/utils';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

interface AssetsConfigRule {
	match: string;
	headers?: Record<string, string> | null;
}

/**
 * The asset canisters read `.ic-assets.json` when the frontend is deployed. Nothing at runtime
 * goes through it, so the headers that matter are checked here.
 */
describe('.ic-assets.json', () => {
	const rules: AssetsConfigRule[] = JSON.parse(
		readFileSync(join(process.cwd(), 'src/frontend/static/.ic-assets.json'), 'utf8')
	);

	const SVG_MATCH = '**/*.svg';

	describe('SVG files', () => {
		// An SVG opened on its own is a document. The policy keeps it from running scripts or
		// loading anything, and gives it an opaque origin. An `<img>` does not apply it, so the
		// files render there as they do without it.
		it('are served with a policy that sandboxes them and loads nothing', () => {
			const svgRules = rules.filter(({ match }) => match === SVG_MATCH);

			expect(svgRules).toHaveLength(1);

			const [{ headers }] = svgRules;

			const policy = headers?.['Content-Security-Policy'];

			assertNonNullish(policy);

			const directives = policy.split(';').map((directive) => directive.trim());

			expect(directives).toContain("default-src 'none'");
			expect(directives).toContain('sandbox');
			expect(directives.filter((directive) => /script|allow-/.test(directive))).toEqual([]);
		});

		it('keep that policy: no other rule clears the headers or sets another policy', () => {
			const otherRules = rules.filter(({ match }) => match !== SVG_MATCH);

			expect(otherRules.filter(({ headers }) => headers === null)).toEqual([]);
			expect(
				otherRules.filter(({ headers }) => nonNullish(headers?.['Content-Security-Policy']))
			).toEqual([]);
		});
	});
});
