#!/usr/bin/env node

import { createAgent } from '@dfinity/utils';
import { Actor, AnonymousIdentity, type ActorSubclass } from '@icp-sdk/core/agent';
import type { IDL } from '@icp-sdk/core/candid';
import { Principal } from '@icp-sdk/core/principal';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { parseArgs } from 'node:util';
import { brotliDecompressSync, gunzipSync } from 'node:zlib';

type Blob = Uint8Array | number[];

interface AssetEncoding {
	content_encoding: string;
}

interface Asset {
	key: string;
	encodings: AssetEncoding[];
}

interface AssetContent {
	content: Blob;
	content_encoding: string;
	sha256: [] | [Blob];
	total_length: bigint;
}

interface AssetService {
	list: (request: { start: [] | [bigint]; length: [] | [bigint] }) => Promise<Asset[]>;
	get: (request: { key: string; accept_encodings: string[] }) => Promise<AssetContent>;
	get_chunk: (request: {
		key: string;
		content_encoding: string;
		index: bigint;
		sha256: [] | [Blob];
	}) => Promise<{ content: Blob }>;
}

// The methods are declared without the query annotation, so every answer goes through consensus.
const idlFactory: IDL.InterfaceFactory = ({ IDL }) => {
	const Blob = IDL.Vec(IDL.Nat8);

	return IDL.Service({
		list: IDL.Func(
			[IDL.Record({ start: IDL.Opt(IDL.Nat), length: IDL.Opt(IDL.Nat) })],
			[
				IDL.Vec(
					IDL.Record({
						key: IDL.Text,
						encodings: IDL.Vec(IDL.Record({ content_encoding: IDL.Text }))
					})
				)
			],
			[]
		),
		get: IDL.Func(
			[IDL.Record({ key: IDL.Text, accept_encodings: IDL.Vec(IDL.Text) })],
			[
				IDL.Record({
					content: Blob,
					content_encoding: IDL.Text,
					sha256: IDL.Opt(Blob),
					total_length: IDL.Nat
				})
			],
			[]
		),
		get_chunk: IDL.Func(
			[
				IDL.Record({
					key: IDL.Text,
					content_encoding: IDL.Text,
					index: IDL.Nat,
					sha256: IDL.Opt(Blob)
				})
			],
			[IDL.Record({ content: Blob })],
			[]
		)
	});
};

const MAINNET_HOST = 'https://icp-api.io';
const CANISTER_IDS_FILE = 'canister_ids.json';
const LIST_PAGE_LENGTH = 100n;
const PARALLEL_CALLS = 16;

// The asset sync skips hidden files and folders, except the folders it knows.
const KNOWN_DIRECTORIES = ['.well-known'];

const DECODERS: Record<string, (content: Buffer) => Buffer> = {
	identity: (content) => content,
	gzip: (content) => gunzipSync(content),
	br: (content) => brotliDecompressSync(content)
};

const {
	values: { canister, files, host = MAINNET_HOST }
} = parseArgs({
	options: {
		canister: { type: 'string' },
		files: { type: 'string' },
		host: { type: 'string' }
	}
});

if (canister === undefined || files === undefined) {
	console.error(
		'Usage: npm run assets:check -- --canister <name or ID> --files <build folder> [--host <URL>]'
	);
	process.exit(1);
}

if (!existsSync(files)) {
	console.error(`The build folder ${files} does not exist.`);
	process.exit(1);
}

const resolveCanisterId = (nameOrId: string): Principal => {
	const canisterIds: Record<string, { ic?: string }> = existsSync(CANISTER_IDS_FILE)
		? JSON.parse(readFileSync(CANISTER_IDS_FILE, 'utf-8'))
		: {};

	return Principal.fromText(canisterIds[nameOrId]?.ic ?? nameOrId);
};

const listBuildFiles = (dir: string): string[] =>
	readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
		const path = join(dir, entry.name);

		if (entry.isDirectory()) {
			return entry.name.startsWith('.') && !KNOWN_DIRECTORIES.includes(entry.name)
				? []
				: listBuildFiles(path);
		}

		return entry.isFile() && !entry.name.startsWith('.') ? [path] : [];
	});

const toKey = (path: string): string => `/${relative(files, path).split(sep).join('/')}`;

// Older asset canisters ignore `start` and `length` and return every asset at once; newer ones return one page per call.
const listAssets = async (actor: ActorSubclass<AssetService>): Promise<Asset[]> => {
	const assets = new Map<string, Asset>();

	for (;;) {
		const page = await actor.list({ start: [BigInt(assets.size)], length: [LIST_PAGE_LENGTH] });
		const newAssets = page.filter(({ key }) => !assets.has(key));

		if (newAssets.length === 0) {
			return [...assets.values()];
		}

		newAssets.forEach((asset) => assets.set(asset.key, asset));
	}
};

const readContent = async ({
	actor,
	key,
	encoding
}: {
	actor: ActorSubclass<AssetService>;
	key: string;
	encoding: string;
}): Promise<Buffer> => {
	const { content, content_encoding, sha256, total_length } = await actor.get({
		key,
		accept_encodings: [encoding]
	});

	if (content_encoding !== encoding) {
		throw new Error(`${key}: asked for the ${encoding} encoding, received ${content_encoding}.`);
	}

	const firstChunk = Buffer.from(content);
	const chunks = [firstChunk];
	let { length } = firstChunk;

	for (let index = 1n; BigInt(length) < total_length; index++) {
		const { content: chunk } = await actor.get_chunk({
			key,
			content_encoding: encoding,
			index,
			sha256
		});

		if (chunk.length === 0) {
			throw new Error(`${key}: chunk ${index} of the ${encoding} encoding is empty.`);
		}

		chunks.push(Buffer.from(chunk));
		length += chunk.length;
	}

	return Buffer.concat(chunks);
};

const runInParallel = async (tasks: (() => Promise<void>)[]): Promise<void> => {
	const queue = [...tasks];

	const worker = async () => {
		for (let task = queue.shift(); task !== undefined; task = queue.shift()) {
			await task();
		}
	};

	await Promise.all(Array.from({ length: PARALLEL_CALLS }, worker));
};

const canisterId = resolveCanisterId(canister);
const isLocal = ['127.0.0.1', 'localhost'].includes(new URL(host).hostname);

const agent = await createAgent({
	identity: new AnonymousIdentity(),
	host,
	fetchRootKey: isLocal
});

const actor = Actor.createActor<AssetService>(idlFactory, { agent, canisterId });

const buildFiles = new Map(listBuildFiles(files).map((path) => [toKey(path), path]));
const assets = await listAssets(actor);

const differences: string[] = [];

const assetKeys = new Set(assets.map(({ key }) => key));

[...buildFiles.keys()]
	.filter((key) => !assetKeys.has(key))
	.forEach((key) => differences.push(`${key}: in the build, not on the canister`));

const checks = assets.flatMap(({ key, encodings }) => {
	const path = buildFiles.get(key);

	if (path === undefined) {
		differences.push(`${key}: on the canister, not in the build`);
		return [];
	}

	if (encodings.length === 0) {
		differences.push(`${key}: on the canister, but has no content encodings`);
		return [];
	}

	return encodings.map(({ content_encoding: encoding }) => ({ key, path, encoding }));
});

console.log(
	`Checking ${checks.length} encodings of ${assets.length} files on ${canisterId.toText()} against ${files}...`
);

let checked = 0;

await runInParallel(
	checks.map(({ key, path, encoding }) => async () => {
		const decode = Object.hasOwn(DECODERS, encoding) ? DECODERS[encoding] : undefined;

		if (decode === undefined) {
			differences.push(`${key}: unknown encoding ${encoding}`);
			return;
		}

		try {
			const content = decode(await readContent({ actor, key, encoding }));

			if (!content.equals(readFileSync(path))) {
				differences.push(`${key}: the ${encoding} encoding differs from the build`);
			}
		} catch (err) {
			differences.push(
				`${key}: could not check the ${encoding} encoding: ${err instanceof Error ? err.message : String(err)}`
			);
		}

		checked++;

		if (checked % 100 === 0) {
			console.log(`${checked} of ${checks.length} encodings checked`);
		}
	})
);

if (differences.length > 0) {
	console.error(`${differences.length} differences between the canister and the build:`);
	differences.sort().forEach((difference) => console.error(`  ${difference}`));
	process.exit(1);
}

console.log(`All ${assets.length} files on ${canisterId.toText()} match the build.`);
