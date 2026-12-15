import { PRIVATE_ICP_KEYS_BASE } from '$env/private-icp.env';
import { privateIcpStore } from '$icp/stores/private-icp.store';
import { ZERO } from '$lib/constants/app.constants';
import { ProgressStepsPrivateIcp } from '$lib/enums/progress-steps';
import type { Identity } from '@icp-sdk/core/agent';
import type {
	OnProgress,
	PrivateEngine,
	Quote,
	SendResult,
	Snapshot,
	StepId
} from 'menese-shielded-icp';
import { clearLocalData } from 'menese-shielded-icp/local-data';

// The engine, its two workers and its two wasm modules load only when Private ICP is opened:
// a session that never opens it downloads none of them and makes no call to the shielded ledger.

const ENGINE_STEP: Record<StepId, ProgressStepsPrivateIcp> = {
	keys: ProgressStepsPrivateIcp.KEYS,
	prepare: ProgressStepsPrivateIcp.PREPARE,
	approve: ProgressStepsPrivateIcp.APPROVE,
	prove: ProgressStepsPrivateIcp.PROVE,
	submit: ProgressStepsPrivateIcp.SUBMIT,
	confirm: ProgressStepsPrivateIcp.CONFIRM
};

export const toProgressStep = (step: StepId): ProgressStepsPrivateIcp => ENGINE_STEP[step];

const createEngine = async (identity: Identity): Promise<PrivateEngine> => {
	const [
		{ PrivateEngine, mainnet },
		{ default: ProverWorker },
		{ default: ClaimScanWorker },
		{ default: proverWasm },
		{ default: claimScanWasm }
	] = await Promise.all([
		import('menese-shielded-icp'),
		import('menese-shielded-icp/workers/prover?worker'),
		import('menese-shielded-icp/workers/claim-scan?worker'),
		import('menese-shielded-icp/wasm/prover.wasm?url'),
		import('menese-shielded-icp/wasm/claim-scan.wasm?url')
	]);

	const engine = new PrivateEngine({
		network: mainnet({ keysBase: PRIVATE_ICP_KEYS_BASE }),
		identity,
		workers: { prover: () => new ProverWorker(), claimScan: () => new ClaimScanWorker() },
		wasm: { prover: proverWasm, claimScan: claimScanWasm }
	});

	// Opening derives the account's vetKey (one update call to the shielded directory), so it is
	// done once per principal per page load.
	await engine.open();

	return engine;
};

// One engine per principal. A failed open is not kept, so the next attempt opens again.
const engines = new Map<string, Promise<PrivateEngine>>();

const engineFor = (identity: Identity): Promise<PrivateEngine> => {
	const key = identity.getPrincipal().toText();

	const known = engines.get(key);
	if (known !== undefined) {
		return known;
	}

	const opening = createEngine(identity);
	engines.set(key, opening);
	opening.catch(() => {
		if (engines.get(key) === opening) {
			engines.delete(key);
		}
	});

	return opening;
};

const keep = ({ identity, snapshot }: { identity: Identity; snapshot: Snapshot }): Snapshot => {
	const key = identity.getPrincipal().toText();
	privateIcpStore.update((all) => ({ ...all, [key]: { ...snapshot } }));
	return snapshot;
};

const onEngineProgress =
	(progress: (step: ProgressStepsPrivateIcp) => void): OnProgress =>
	({ step }) =>
		progress(toProgressStep(step));

// Opens the engine for this principal if needed, then reads the private balance, the payments waiting
// to be claimed and this account's own unclaimed sends from the ledger.
export const loadPrivateIcp = async ({ identity }: { identity: Identity }): Promise<Snapshot> => {
	const engine = await engineFor(identity);
	return keep({ identity, snapshot: await engine.sync() });
};

// What an action will cost and take, worked out before anything is sent.
export const quotePrivateIcp = async ({
	identity,
	kind,
	amount,
	to
}: {
	identity: Identity;
	kind: 'makePrivate' | 'send' | 'moveOut';
	amount: bigint;
	to?: string;
}): Promise<Quote> => {
	const engine = await engineFor(identity);
	return await engine.quote({ kind, amountE8s: amount, to });
};

// The quote for claiming a payment or taking one back. The engine's `quote` does not cover these: each
// is one transfer that spends the payment's notes, so it is always possible, costs the ledger's transfer
// fee out of the payment, and takes the steps the engine's `claim` / `takeBack` report (the proof keys
// first, when this device has not loaded them yet).
export const quotePrivateIcpPayment = async ({
	identity
}: {
	identity: Identity;
}): Promise<Quote> => {
	const engine = await engineFor(identity);
	return {
		possible: true,
		reason: null,
		privateFeesE8s: engine.fees.sendE8s,
		publicFeesE8s: ZERO,
		claimable: false,
		steps: [...(engine.keysCached ? [] : (['keys'] as const)), 'prove', 'submit', 'confirm']
	};
};

interface ActionParams {
	identity: Identity;
	progress: (step: ProgressStepsPrivateIcp) => void;
}

const run = async <T>({
	identity,
	progress,
	action
}: ActionParams & {
	action: (params: { engine: PrivateEngine; onProgress: OnProgress }) => Promise<T>;
}): Promise<T> => {
	progress(ProgressStepsPrivateIcp.INITIALIZATION);

	const engine = await engineFor(identity);

	try {
		return await action({ engine, onProgress: onEngineProgress(progress) });
	} finally {
		// Every action syncs once it is accepted; a refused one leaves the balance as it was.
		keep({ identity, snapshot: engine.snapshot });
	}
};

export const makeIcpPrivate = ({
	amount,
	...params
}: ActionParams & { amount: bigint }): Promise<void> =>
	run({
		...params,
		action: ({ engine, onProgress }) => engine.makePrivate({ amountE8s: amount, onProgress })
	});

export const sendIcpPrivately = ({
	to,
	amount,
	...params
}: ActionParams & { to: string; amount: bigint }): Promise<SendResult> =>
	run({
		...params,
		action: ({ engine, onProgress }) => engine.sendPrivately({ to, amountE8s: amount, onProgress })
	});

export const claimPrivateIcpPayment = ({
	paymentId,
	...params
}: ActionParams & { paymentId: string }): Promise<void> =>
	run({
		...params,
		action: ({ engine, onProgress }) => engine.claim({ paymentId, onProgress })
	});

export const takeBackPrivateIcpPayment = ({
	paymentId,
	...params
}: ActionParams & { paymentId: string }): Promise<void> =>
	run({
		...params,
		action: ({ engine, onProgress }) => engine.takeBack({ paymentId, onProgress })
	});

export const moveIcpOutOfPrivate = ({
	amount,
	...params
}: ActionParams & { amount: bigint }): Promise<void> =>
	run({
		...params,
		action: ({ engine, onProgress }) => engine.moveOut({ amountE8s: amount, onProgress })
	});

// Files this account's private address in the shielded directory, so others can pay it directly
// rather than with a claimable payment.
export const enablePrivateIcp = async ({ identity }: { identity: Identity }): Promise<void> => {
	const engine = await engineFor(identity);
	await engine.enable();
	keep({ identity, snapshot: engine.snapshot });
};

// On sign-out with storage clearing: closes every open engine and deletes what the engine kept on this
// device (its note cache and proving-key cache). Neither holds a secret, but either shows that the
// device has used Private ICP. `clearLocalData` is the package's small local-data module (no
// dependencies), imported statically so sign-out never waits on loading it.
export const clearIdbPrivateIcp = async (): Promise<void> => {
	const open = [...engines.values()];
	engines.clear();
	privateIcpStore.set({});

	await Promise.allSettled(open.map(async (engine) => (await engine).close()));

	await clearLocalData();
};
