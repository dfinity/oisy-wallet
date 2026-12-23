import {
	ANCHOR_IDL_ACCOUNT_DISCRIMINATOR,
	ANCHOR_IDL_ACCOUNT_HEADER_LENGTH,
	ANCHOR_IDL_ACCOUNT_LENGTH_OFFSET,
	ANCHOR_IDL_MAX_COMPRESSED_LENGTH,
	ANCHOR_IDL_MAX_DEPTH,
	ANCHOR_IDL_MAX_INFLATED_LENGTH,
	ANCHOR_IDL_SEED
} from '$sol/constants/sol.constants';
import type { SolAddress } from '$sol/types/address';
import { isNullish, nonNullish } from '@dfinity/utils';
import {
	createAddressWithSeed,
	getProgramDerivedAddress,
	address as solAddress,
	type ReadonlyUint8Array
} from '@solana/kit';

/**
 * Where a program publishes its own interface, if it publishes one.
 *
 * Anchor writes the IDL to an account derived from the program itself, so the address is arrived at
 * rather than looked up: seedless PDA of the program, then that as the base of a seeded address
 * owned by the program. Nothing here asks the network anything.
 */
export const findSolProgramIdlAddress = async ({
	programAddress
}: {
	programAddress: SolAddress;
}): Promise<SolAddress> => {
	const [baseAddress] = await getProgramDerivedAddress({
		programAddress: solAddress(programAddress),
		seeds: []
	});

	return await createAddressWithSeed({
		baseAddress,
		programAddress: solAddress(programAddress),
		seed: ANCHOR_IDL_SEED
	});
};

// A decompression stream inflates each chunk it is handed in one go, and deflate packs about a
// thousand bytes into one, so the compressed bytes go in a slice at a time, and the next slice only
// once what the last one inflated to has been read. That way inflating stops within about a slice's
// worth of output past the bound.
const INFLATE_SLICE_LENGTH = 1024;

/**
 * Inflates `bytes`, or returns `undefined` once the output passes `ANCHOR_IDL_MAX_INFLATED_LENGTH`.
 */
const inflate = async (bytes: Uint8Array<ArrayBuffer>): Promise<string | undefined> => {
	let sliceStart = 0;

	const stream = new ReadableStream<BufferSource>(
		{
			pull: (controller) => {
				if (sliceStart >= bytes.length) {
					controller.close();

					return;
				}

				controller.enqueue(bytes.subarray(sliceStart, sliceStart + INFLATE_SLICE_LENGTH));

				sliceStart += INFLATE_SLICE_LENGTH;
			}
		},
		// Nothing is queued ahead: a slice is handed over only when the decompression asks for one.
		{ highWaterMark: 0 }
	).pipeThrough(new DecompressionStream('deflate'));

	const reader = stream.getReader();

	const chunks: Uint8Array[] = [];

	let length = 0;

	let result = await reader.read();

	while (!result.done) {
		length += result.value.length;

		if (length > ANCHOR_IDL_MAX_INFLATED_LENGTH) {
			// Cancelling the output cancels the slices still to come as well.
			await reader.cancel();

			return undefined;
		}

		chunks.push(result.value);

		result = await reader.read();
	}

	// Sized once from the total rather than regrown per chunk: an IDL arrives in many of them, and
	// merging pairwise would copy what is already merged again every time.
	const inflated = new Uint8Array(length);

	let offset = 0;

	for (const chunk of chunks) {
		inflated.set(chunk, offset);

		offset += chunk.length;
	}

	return new TextDecoder().decode(inflated);
};

/**
 * Whether `json` nests arrays and objects deeper than `depth`, read without parsing it: `JSON.parse`
 * keeps a record of every level it enters, so a short text that does little but open arrays costs it
 * about a hundred times its own length in memory. Brackets inside strings are not levels.
 */
const nestsDeeperThan = ({ json, depth }: { json: string; depth: number }): boolean => {
	let level = 0;

	let inString = false;

	let escaped = false;

	for (const char of json) {
		if (escaped) {
			escaped = false;
		} else if (inString) {
			if (char === '\\') {
				escaped = true;
			} else if (char === '"') {
				inString = false;
			}
		} else if (char === '"') {
			inString = true;
		} else if (char === '[' || char === '{') {
			level++;

			if (level > depth) {
				return true;
			}
		} else if (char === ']' || char === '}') {
			level--;
		}
	}

	return false;
};

const isIdlAccount = (data: ReadonlyUint8Array<ArrayBuffer>): boolean =>
	data.length >= ANCHOR_IDL_ACCOUNT_HEADER_LENGTH &&
	ANCHOR_IDL_ACCOUNT_DISCRIMINATOR.every((byte, index) => data[index] === byte);

/**
 * The name a program gives itself, out of the IDL account's own bytes.
 *
 * The layout is Anchor's: a fixed discriminator, the authority allowed to rewrite it, the length of
 * what follows, then the IDL as zlib-compressed JSON. Anchor moved the name into `metadata` at
 * 0.30, so both places are read.
 *
 * The name is the program's own claim about itself, signed by nothing: the IDL's authority writes
 * whatever it likes there, and a hostile program can call its drain instruction anything. It is a
 * label for an instruction the review already refuses to state, never a reason to state one.
 *
 * Returns `undefined` for an account that is not an IDL, does not inflate, or is not JSON, and for
 * one larger or nesting deeper than the bounds in `sol.constants`. All of these mean the same thing
 * to the caller: this program does not say what it is.
 */
export const decodeSolProgramIdlName = async (
	data: ReadonlyUint8Array<ArrayBuffer>
): Promise<string | undefined> => {
	if (!isIdlAccount(data)) {
		return undefined;
	}

	const length = new DataView(data.buffer, data.byteOffset).getUint32(
		ANCHOR_IDL_ACCOUNT_LENGTH_OFFSET,
		true
	);

	if (
		length === 0 ||
		length > ANCHOR_IDL_MAX_COMPRESSED_LENGTH ||
		data.length < ANCHOR_IDL_ACCOUNT_HEADER_LENGTH + length
	) {
		return undefined;
	}

	try {
		const json = await inflate(
			data.subarray(ANCHOR_IDL_ACCOUNT_HEADER_LENGTH, ANCHOR_IDL_ACCOUNT_HEADER_LENGTH + length)
		);

		if (isNullish(json) || nestsDeeperThan({ json, depth: ANCHOR_IDL_MAX_DEPTH })) {
			return undefined;
		}

		const idl: unknown = JSON.parse(json);

		if (isNullish(idl) || typeof idl !== 'object') {
			return undefined;
		}

		const metadata = 'metadata' in idl ? idl.metadata : undefined;

		const name =
			nonNullish(metadata) && typeof metadata === 'object' && 'name' in metadata
				? metadata.name
				: 'name' in idl
					? idl.name
					: undefined;

		return typeof name === 'string' && name.length > 0 ? name : undefined;
	} catch (_: unknown) {
		return undefined;
	}
};
