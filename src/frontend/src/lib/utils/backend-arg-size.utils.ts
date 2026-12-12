import type { _SERVICE as BackendService } from '$declarations/backend/backend.did';
import { idlFactory } from '$declarations/backend/backend.factory.did';
import { MAX_BACKEND_INGRESS_ARG_BYTES } from '$lib/constants/backend.constants';
import { isNullish } from '@dfinity/utils';
import { IDL } from '@icp-sdk/core/candid';

type BackendMethod = keyof BackendService;

const backendIdlFactory: IDL.InterfaceFactory = idlFactory;

let cachedArgTypes: Map<string, IDL.Type[]> | undefined;

const argTypesOf = (method: BackendMethod): IDL.Type[] => {
	cachedArgTypes ??= new Map(
		backendIdlFactory({ IDL })._fields.map(([name, func]) => [name, func.argTypes])
	);

	const argTypes = cachedArgTypes.get(method);

	if (isNullish(argTypes)) {
		throw new Error(`The backend has no method ${method}.`);
	}

	return argTypes;
};

/**
 * The size, in bytes, of the Candid argument that a call to the backend's `method` with `args`
 * carries: the agent encodes it the same way.
 */
export const backendArgBytes = ({
	method,
	args
}: {
	method: BackendMethod;
	args: unknown[];
}): number => IDL.encode(argTypesOf(method), args).byteLength;

/**
 * Splits `items` into consecutive batches, in order, so that each call to the backend's `method`
 * with `toArgs(batch)` stays within `MAX_BACKEND_INGRESS_ARG_BYTES`. A batch that is too large is
 * halved until it fits; a single item that is too large stays a batch of its own.
 */
export const splitByBackendArgBytes = <T>({
	items,
	method,
	toArgs
}: {
	items: T[];
	method: BackendMethod;
	toArgs: (batch: T[]) => unknown[];
}): T[][] => {
	if (
		items.length <= 1 ||
		backendArgBytes({ method, args: toArgs(items) }) <= MAX_BACKEND_INGRESS_ARG_BYTES
	) {
		return [items];
	}

	const middle = Math.ceil(items.length / 2);

	return [
		...splitByBackendArgBytes({ items: items.slice(0, middle), method, toArgs }),
		...splitByBackendArgBytes({ items: items.slice(middle), method, toArgs })
	];
};
