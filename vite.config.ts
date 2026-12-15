import inject from '@rollup/plugin-inject';
import { sveltekit } from '@sveltejs/kit/vite';
import { basename, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { GetModuleInfo } from 'rollup';
import { defineConfig, loadEnv, normalizePath, type UserConfig } from 'vite';
import { reactivityDebugPlugin } from './vite.plugin.reactivity-debug';
import { defineViteReplacements, readCanisterIds } from './vite.utils';

// npm run dev = local
// npm run build = local
// dfx deploy = local
// dfx deploy --network ic = ic
// dfx deploy --network beta = beta
// dfx deploy --network staging = staging
const network = process.env.DFX_NETWORK ?? 'local';

const projectRoot = fileURLToPath(new URL('.', import.meta.url));
const landingSectionsEntry = normalizePath(
	resolve(projectRoot, 'src/frontend/src/lib/components/auth/LandingSections.svelte')
);
const landingSectionsByGraph = new WeakMap<GetModuleInfo, Set<string>>();

const landingSectionModules = (getModuleInfo: GetModuleInfo): Set<string> => {
	const cached = landingSectionsByGraph.get(getModuleInfo);
	if (cached !== undefined) {
		return cached;
	}

	const modules = new Set<string>();
	const collect = (id: string) => {
		const info = getModuleInfo(id);
		if (modules.has(id) || !info || info.isExternal) {
			return;
		}

		modules.add(id);
		info.importedIds.forEach(collect);
	};
	collect(landingSectionsEntry);

	// A shared import and its dependencies must keep their usual chunk assignments.
	// LandingSections itself is the dynamic entry, so its caller is expected to be outside this set.
	const shared = [...modules].filter((id) => {
		const info = getModuleInfo(id);
		return (
			id !== landingSectionsEntry &&
			info !== null &&
			(info.isEntry ||
				[...info.importers, ...info.dynamicImporters].some((importer) => !modules.has(importer)))
		);
	});
	const removeShared = (id: string) => {
		if (id !== landingSectionsEntry && modules.delete(id)) {
			getModuleInfo(id)?.importedIds.forEach(removeShared);
		}
	};
	shared.forEach(removeShared);

	landingSectionsByGraph.set(getModuleInfo, modules);
	return modules;
};

const config: UserConfig = {
	plugins: [reactivityDebugPlugin(), sveltekit()],
	resolve: {
		alias: {
			$declarations: resolve('./src/declarations'),
			// Rollup can fail to resolve "exports" subpaths in dynamic import(); pin the entry file.
			'barcode-detector/ponyfill': resolve(
				projectRoot,
				'node_modules/barcode-detector/dist/es/ponyfill.js'
			)
		}
	},
	build: {
		target: 'es2020',
		rollupOptions: {
			output: {
				// eslint-disable-next-line local-rules/prefer-object-params -- Rollup defines this callback signature.
				manualChunks: (id, { getModuleInfo }) => {
					const folder = dirname(id);
					const preview = 'LandingWalletPreview.svelte';
					const inlineSvg = id.endsWith('.svg?inline') ? getModuleInfo(id) : null;
					const previewOnlySvg =
						inlineSvg?.importers.length === 1 &&
						basename(inlineSvg.importers[0]) === preview &&
						inlineSvg.dynamicImporters.length === 0;

					// Keep the signed-out artwork separate from the shared application bundle.
					if (basename(id) === preview || previewOnlySvg) {
						return 'landing-wallet-preview';
					}

					if (landingSectionModules(getModuleInfo).has(id)) {
						return 'landing-sections';
					}

					if (folder.includes('src/frontend/src/lib/i18n') && id.endsWith('.json')) {
						return `i18n-${basename(id, '.json')}`;
					}

					const lazy = ['@dfinity/nns', '@dfinity/nns-proto', 'barcode-detector', 'qr-creator'];

					if (
						['@sveltejs', 'svelte', ...lazy].find((lib) => folder.includes(lib)) === undefined &&
						folder.includes('node_modules')
					) {
						return 'vendor';
					}

					if (
						lazy.find((lib) => folder.includes(lib)) !== undefined &&
						folder.includes('node_modules')
					) {
						return 'lazy';
					}

					return 'index';
				}
			},
			// Polyfill Buffer for production build
			plugins: [
				inject({
					modules: { Buffer: ['buffer', 'Buffer'] }
				})
			],
			external: (id) => {
				// A list of file to exclude because we parse those manually with custom scripts.
				const filename = basename(id);
				return ['+oisy.page.css'].includes(filename);
			}
		}
	},
	// proxy /api to port 4943 during development
	server: {
		proxy: {
			'/api': 'http://localhost:4943'
		}
	},
	optimizeDeps: {
		esbuildOptions: {
			define: {
				global: 'globalThis'
			},
			plugins: [
				{
					name: 'fix-node-globals-polyfill',
					setup: (build) => {
						build.onResolve({ filter: /_virtual-process-polyfill_\.js/ }, ({ path }) => ({ path }));
					}
				}
			]
		}
	},
	worker: {
		format: 'es'
	}
};

export default defineConfig((): UserConfig => {
	// Expand environment - .env files - with canister IDs
	process.env = {
		...process.env,
		...loadEnv(
			network === 'ic'
				? 'production'
				: ['beta', 'staging'].includes(network)
					? network
					: 'development',
			process.cwd()
		),
		...readCanisterIds({ prefix: 'VITE_' })
	};

	return {
		...config,
		// Backwards compatibility for auto generated types of dfx that are meant for webpack and process.env
		define: {
			'process.env': {
				...readCanisterIds({}),
				DFX_NETWORK: network
			},
			...defineViteReplacements()
		}
	};
});
