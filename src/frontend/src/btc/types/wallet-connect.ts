export interface WalletConnectBtcApproveRequestMessage {
	signature: string;
	address: string;
}

// Reown bitcoin `getAccountAddresses` returns a list of address descriptors —
// https://docs.reown.com/advanced/multichain/rpc-reference/bitcoin-rpc#getaccountaddresses
export interface WalletConnectBtcAccountAddress {
	address: string;
	publicKey: string;
	// BIP-84 path of the returned address. OISY exposes the first external Native SegWit (P2WPKH)
	// address; the coin type is network-aware (`m/84'/0'/0'/0/0` on mainnet, `m/84'/1'/0'/0/0` on
	// test networks).
	path: string;
	// Reown's address intention. OISY exposes a single P2WPKH address used both to receive and to
	// pay, so it is advertised with the `payment` intention.
	intention: 'payment' | 'ordinal';
}

export type WalletConnectBtcAccountAddresses = WalletConnectBtcAccountAddress[];

// The previous output a PSBT input spends, read from the field the signing path consumes.
export interface WalletConnectBtcPsbtPrevout {
	value: bigint;
	script: Uint8Array;
}

export interface WalletConnectBtcPsbtInputPrevout {
	// Undefined when the input states no previous output the signing path would use, or when the
	// input is ambiguous, in which case no figure may be derived from it.
	prevout: WalletConnectBtcPsbtPrevout | undefined;
	// `true` when `prevout` is read from a `nonWitnessUtxo` that is the transaction the input's
	// outpoint names, so its value and script are those of the output being spent. A `witnessUtxo`
	// alone is only what the dApp states.
	proven: boolean;
	// `true` when the input's previous output cannot be pinned to one reading: either it is stated
	// twice, in `witnessUtxo` and in `nonWitnessUtxo`, and the two disagree, or a `nonWitnessUtxo`
	// is present but unusable (unparsable, missing the vout the input references, or not the
	// transaction the outpoint names). Either way the review could show a value or an address the
	// signature does not commit to.
	ambiguous: boolean;
}

export interface WalletConnectBtcDecodedPsbtInput {
	address: string | undefined;
	// Undefined when OISY cannot establish what the input is worth: neither the wallet's UTXO set nor
	// the previous transaction the outpoint names states it. It must NOT be conflated with a
	// zero-value input in the review.
	value: bigint | undefined;
	// Whether this input belongs to the wallet's own P2WPKH address and will be signed.
	signedByWallet: boolean;
}

// What an `OP_RETURN` output carries: text when it is one push of printable ASCII, otherwise every
// byte after `OP_RETURN` in hex. The two are kept apart so a text never reads as hex, or the reverse.
export type WalletConnectBtcPsbtOutputData = { text: string } | { hex: string };

export interface WalletConnectBtcDecodedPsbtOutput {
	// Undefined for an output that pays no address, such as one carrying `OP_RETURN` data.
	address: string | undefined;
	// Set for an `OP_RETURN` output only.
	data?: WalletConnectBtcPsbtOutputData;
	value: bigint;
}

export interface WalletConnectBtcDecodedPsbt {
	inputs: WalletConnectBtcDecodedPsbtInput[];
	outputs: WalletConnectBtcDecodedPsbtOutput[];
	// Sum of the values of the wallet-owned inputs that will be signed. This is the gross signed input
	// value, NOT the net spend (it ignores any change returned to the wallet).
	totalSignedInputs: bigint;
	// Sum(inputs) - sum(outputs); undefined when the value of any input is unknown.
	fee: bigint | undefined;
	broadcast: boolean;
	// `true` when at least one input's previous output cannot be pinned to one reading, either
	// because it is stated twice and the statements disagree, or because its `nonWitnessUtxo` is
	// unreadable. Every figure above would then rest on a guess about what the signer will consume,
	// so the request must be neither displayed nor signed.
	ambiguous: boolean;
	// `true` when an input has a value OISY could check neither against the wallet's UTXO set nor
	// against the previous transaction its outpoint names. A signature commits to the value of the
	// input it signs only, so signatures over different stated values of the same transaction can be
	// combined: the request must be neither displayed nor signed.
	unverified: boolean;
	// `true` when an output neither pays an address OISY can name nor carries `OP_RETURN` data, so the
	// review could not say where its value goes: the request must be neither displayed nor signed.
	undescribed: boolean;
}

// Reown bitcoin `signPsbt` response — https://docs.reown.com/advanced/multichain/rpc-reference/bitcoin-rpc
export interface WalletConnectBtcApproveSignPsbtMessage {
	psbt: string;
	txid?: string;
}
