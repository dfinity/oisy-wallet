import { CYCLES_LEDGER_CANISTER_ID } from '$env/networks/networks.icrc.env';
import { OWN_CYCLES_ENABLED } from '$env/own-cycles.env';
import { allowance, approve, balance, transfer } from '$icp/api/icrc-ledger.api';
import { getAccountIdentifier } from '$icp/utils/icp-account.utils';
import {
	OWN_CYCLES_SIGNER_APPROVAL,
	OWN_CYCLES_SUBACCOUNT,
	SIGNER_PAYMENT_SUBACCOUNT
} from '$lib/canisters/signer.constants';
import { BACKEND_CANISTER_PRINCIPAL, SIGNER_CANISTER_ID, ZERO } from '$lib/constants/app.constants';
import type { NullishIdentity } from '$lib/types/identity';
import { assertNonNullish, isNullish } from '@dfinity/utils';
import type { IcrcAccount } from '@icp-sdk/canisters/ledger/icrc';
import type { Identity } from '@icp-sdk/core/agent';
import { Principal } from '@icp-sdk/core/principal';

export interface OwnCycles {
	// The reserve usage credits: the balance of the user's own-cycles subaccount, which the signer
	// charges when the OISY allowance can't cover a signature.
	reserve: bigint;
	// The user's ICP Cycles balance, their main account, which fills the reserve.
	balance: bigint;
	// What the signer may still charge to the reserve: the approval left, set once and very large.
	approved: bigint;
}

// The signer charges "patron pays" through an approval to its main account, with the caller's ICP
// account identifier as the spender's subaccount (`principal2account` in the signer's payment
// library), the same spender account the OISY allowance approves.
const signerSpender = (owner: Principal): IcrcAccount => ({
	owner: Principal.fromText(SIGNER_CANISTER_ID),
	subaccount: getAccountIdentifier(owner).toUint8Array()
});

const loadReserve = ({
	identity,
	certified = false
}: {
	identity: Identity;
	certified?: boolean;
}): Promise<bigint> =>
	balance({
		identity,
		certified,
		ledgerCanisterId: CYCLES_LEDGER_CANISTER_ID,
		owner: identity.getPrincipal(),
		subaccount: OWN_CYCLES_SUBACCOUNT
	});

const loadSignerApproval = async ({
	identity,
	certified = false
}: {
	identity: Identity;
	certified?: boolean;
}): Promise<bigint> => {
	const owner = identity.getPrincipal();

	const { allowance: approved } = await allowance({
		identity,
		certified,
		ledgerCanisterId: CYCLES_LEDGER_CANISTER_ID,
		owner: { owner, subaccount: OWN_CYCLES_SUBACCOUNT },
		spender: signerSpender(owner)
	});

	return approved;
};

/**
 * The reserve usage credits, the ICP Cycles balance and the approval left for the signer on the
 * reserve, read with queries unless `certified`: they are only shown. They come from the cycles
 * ledger itself, so they are there whether or not the user has TCYCLES enabled.
 */
export const loadOwnCycles = async ({
	identity,
	certified = false
}: {
	identity: NullishIdentity;
	certified?: boolean;
}): Promise<OwnCycles> => {
	assertNonNullish(identity);

	const owner = identity.getPrincipal();

	const [reserve, ownBalance, approved] = await Promise.all([
		loadReserve({ identity, certified }),
		balance({ identity, certified, ledgerCanisterId: CYCLES_LEDGER_CANISTER_ID, owner }),
		loadSignerApproval({ identity, certified })
	]);

	return { reserve, balance: ownBalance, approved };
};

/**
 * What is left of the free OISY allowance, read with a query unless `certified`, as it is only
 * shown. The backend's signer-payment subaccount (`SIGNER_PAYMENT_SUBACCOUNT`) approves the signer,
 * with the user's ICP account identifier as the spender's subaccount (`principal2account` in the
 * backend). A granted allowance request can
 * still raise it.
 */
export const loadFreeAllowance = async ({
	identity,
	certified = false
}: {
	identity: NullishIdentity;
	certified?: boolean;
}): Promise<bigint> => {
	assertNonNullish(identity);

	const { allowance: free } = await allowance({
		identity,
		certified,
		ledgerCanisterId: CYCLES_LEDGER_CANISTER_ID,
		owner: { owner: BACKEND_CANISTER_PRINCIPAL, subaccount: SIGNER_PAYMENT_SUBACCOUNT },
		spender: signerSpender(identity.getPrincipal())
	});

	return free;
};

/**
 * Whether the user's own cycles can pay a charged call: paying with them is on, and the reserve
 * usage credits are not empty. No call's price is known, so any reserve counts. A query is enough:
 * the ledger enforces the balance when the signer charges it.
 *
 * It never throws: a reserve that can't be read counts as empty.
 */
export const canPayWithOwnCycles = async ({
	identity
}: {
	identity: NullishIdentity;
}): Promise<boolean> => {
	if (!OWN_CYCLES_ENABLED || isNullish(identity)) {
		return false;
	}

	try {
		return (await loadReserve({ identity })) > ZERO;
	} catch (_: unknown) {
		return false;
	}
};

/**
 * The approval for the signer is set when the approval left can't cover the new reserve, which in
 * practice is the first time only, as it is as large as the ledger allows.
 */
export const needsSignerApproval = ({ approved, reserve }: { approved: bigint; reserve: bigint }) =>
	reserve > ZERO && approved < reserve;

/**
 * Sets the reserve usage credits to `reserve`, 0 to withdraw them all. The difference moves between
 * the ICP Cycles balance and the reserve, one ledger call with one fee, and the first time the
 * signer is also approved on the reserve, a second call with a second fee.
 *
 * The ledger takes a move's fee from the account it moves from, on top of the amount, and the
 * approval's fee from the reserve. So a move in adds the approval's fee, and a move back keeps its
 * own fee in the reserve. A difference of one fee or less, which a move back can't make up, stays:
 * the reserve can end up to one fee above what the user set.
 *
 * It reads the reserve and the approval itself, certified, just before it moves anything: the values
 * the review showed can be out of date, after a move that went through and an approval that failed,
 * or a change in another tab, and moving from them would move the difference again.
 *
 * It returns the reserve it leaves.
 */
export const setReserve = async ({
	identity,
	reserve,
	fee
}: {
	identity: NullishIdentity;
	reserve: bigint;
	// The cycles ledger's fee for one call.
	fee: bigint;
}): Promise<bigint> => {
	assertNonNullish(identity);

	const owner = identity.getPrincipal();

	const [current, approved] = await Promise.all([
		loadReserve({ identity, certified: true }),
		loadSignerApproval({ identity, certified: true })
	]);

	const approveSigner = needsSignerApproval({ approved, reserve });
	const target = approveSigner ? reserve + fee : reserve;
	const moves = target > current || current - target > fee;

	if (target > current) {
		await transfer({
			identity,
			ledgerCanisterId: CYCLES_LEDGER_CANISTER_ID,
			to: { owner, subaccount: OWN_CYCLES_SUBACCOUNT },
			amount: target - current
		});
	} else if (current - target > fee) {
		await transfer({
			identity,
			ledgerCanisterId: CYCLES_LEDGER_CANISTER_ID,
			fromSubaccount: OWN_CYCLES_SUBACCOUNT,
			to: { owner },
			amount: current - target - fee
		});
	}

	if (approveSigner) {
		await approve({
			identity,
			ledgerCanisterId: CYCLES_LEDGER_CANISTER_ID,
			fromSubaccount: OWN_CYCLES_SUBACCOUNT,
			spender: signerSpender(owner),
			amount: OWN_CYCLES_SIGNER_APPROVAL
		});
	}

	// After a move, the reserve is the one entered. Without one, it stays as it was, less the
	// approval's fee if the signer was approved now.
	return moves ? reserve : current - (approveSigner ? fee : ZERO);
};
