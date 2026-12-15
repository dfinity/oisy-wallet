// A collection of enums used in Oisy's various wizards when the effective actions are being executed.
// For example, in an Ethereum transfer, when the message is first signed and then effectively sent.

export enum ProgressStepsSend {
	INITIALIZATION = 'initialization',
	SIGN_APPROVE = 'sign_approve',
	APPROVE = 'approve',
	SIGN_TRANSFER = 'sign_transfer',
	TRANSFER = 'transfer',
	APPROVE_WALLET_CONNECT = 'approve_wallet_connect',
	DONE = 'done'
}

export enum ProgressStepsConvert {
	INITIALIZATION = 'initialization',
	CONVERT = 'convert',
	UPDATE_UI = 'update_ui',
	DONE = 'done'
}

export enum ProgressStepsSwap {
	INITIALIZATION = 'initialization',
	SIGN_APPROVE = 'sign_approve',
	APPROVE = 'approve',
	SIGN_TRANSFER = 'sign_transfer',
	SWAP = 'swap',
	WITHDRAW = 'withdraw',
	UPDATE_UI = 'update_ui',
	DONE = 'done'
}

export enum ProgressStepsSign {
	INITIALIZATION = 'initialization',
	SIGN = 'sign',
	APPROVE = 'approve',
	APPROVE_WALLET_CONNECT = 'approve_wallet_connect',
	DONE = 'done'
}

export enum ProgressStepsLoader {
	INITIALIZATION = 'initialization',
	ADDRESSES = 'addresses',
	DONE = 'done'
}

export enum ProgressStepsAddToken {
	INITIALIZATION = 'initialization',
	SAVE = 'save',
	UPDATE_UI = 'update_ui',
	DONE = 'done'
}

export enum ProgressStepsHideToken {
	INITIALIZATION = 'initialization',
	HIDE = 'hide',
	UPDATE_UI = 'update_ui',
	DONE = 'done'
}

export enum ProgressStepsSendIc {
	INITIALIZATION = 'initialization',
	APPROVE_FEES = 'approve_fees',
	APPROVE_TRANSFER = 'approve_transfer',
	SEND = 'send',
	RELOAD = 'reload',
	DONE = 'done'
}

export enum ProgressStepsSendBtc {
	INITIALIZATION = 'initialization',
	SEND = 'send',
	RELOAD = 'reload',
	DONE = 'done'
}

export enum ProgressStepsSendSol {
	INITIALIZATION = 'initialization',
	SIGN = 'sign',
	SEND = 'send',
	CONFIRM = 'confirm',
	RELOAD = 'reload',
	DONE = 'done'
}

export enum ProgressStepsSendXrp {
	INITIALIZATION = 'initialization',
	SIGN = 'sign',
	SEND = 'send',
	RELOAD = 'reload',
	DONE = 'done'
}

export enum ProgressStepsUpdateBalanceCkBtc {
	INITIALIZATION = 'initialization',
	RETRIEVE = 'retrieve',
	RELOAD = 'reload',
	DONE = 'done'
}

export enum AddressBookSteps {
	ADDRESS_BOOK = 'address_book',
	ADD_CONTACT = 'add_contact',
	SHOW_CONTACT = 'show_contact',
	EDIT_CONTACT_NAME = 'edit_contact_name',
	EDIT_CONTACT = 'edit_contact',
	DELETE_CONTACT = 'delete_contact',
	DELETE_ADDRESS = 'delete_address',
	EDIT_ADDRESS = 'edit_address',
	QR_CODE_SCAN = 'qr_code_scan',
	SHOW_ADDRESS = 'show_address',
	SAVE_ADDRESS = 'save_address',
	CREATE_CONTACT = 'create_contact'
}

export enum ProgressStepsStake {
	INITIALIZATION = 'initialization',
	APPROVE = 'approve',
	STAKE = 'stake',
	UPDATE_UI = 'update_ui',
	DONE = 'done'
}

export enum ProgressStepsUnstake {
	INITIALIZATION = 'initialization',
	UNSTAKE = 'unstake',
	UPDATE_UI = 'update_ui',
	DONE = 'done'
}

export enum ProgressStepsTradingWithdraw {
	INITIALIZATION = 'initialization',
	WITHDRAW = 'withdraw',
	UPDATE_UI = 'update_ui',
	DONE = 'done'
}

export enum ProgressStepsLiquidiumSupply {
	INITIALIZATION = 'initialization',
	TRANSFER = 'transfer',
	REGISTER = 'register',
	DONE = 'done'
}

export enum ProgressStepsLiquidiumBorrow {
	INITIALIZATION = 'initialization',
	SUBMIT = 'submit',
	REGISTER = 'register',
	DONE = 'done'
}

export enum ProgressStepsLiquidiumWithdraw {
	INITIALIZATION = 'initialization',
	SUBMIT = 'submit',
	REGISTER = 'register',
	DONE = 'done'
}

export enum ProgressStepsLiquidiumRepay {
	INITIALIZATION = 'initialization',
	TRANSFER = 'transfer',
	REGISTER = 'register',
	DONE = 'done'
}

export enum ProgressStepsClaimStakingReward {
	INITIALIZATION = 'initialization',
	CLAIM = 'claim',
	UPDATE_UI = 'update_ui',
	DONE = 'done'
}

export enum ProgressStepsTradingDeposit {
	INITIALIZATION = 'initialization',
	APPROVE = 'approve',
	DEPOSIT = 'deposit',
	UPDATE_UI = 'update_ui',
	DONE = 'done'
}

export enum ProgressStepsPayment {
	REQUEST_DETAILS = 'request_details',
	CREATE_TRANSACTION = 'create_transaction',
	SIGN_TRANSACTION = 'sign_transaction',
	PAY = 'pay'
}

export enum ProgressStepsLimitOrder {
	INITIALIZATION = 'initialization',
	PLACE = 'place',
	UPDATE_UI = 'update_ui',
	DONE = 'done'
}

/**
 * Creating a tip. Three stages, each a real canister call the sender waits on:
 * the approve that sets the amount aside, the `create_tip` that mints the link,
 * and the encrypted copy of the claim code that makes the link recoverable.
 *
 * The vetKD derivation is deliberately not a step of its own. It starts before
 * the approve and is awaited inside `SAVE`, so it has no moment of its own to
 * report — and it is the one part of this that means nothing to a sender.
 */
export enum ProgressStepsTip {
	RESERVE = 'reserve',
	CREATE = 'create',
	SAVE = 'save',
	DONE = 'done'
}

// Minting TCYCLES: the ICP transfer to the CMC, then the notify that mints.
export enum ProgressStepsCyclesMint {
	INITIALIZATION = 'initialization',
	TRANSFER = 'transfer',
	MINT = 'mint',
	DONE = 'done'
}

// Private ICP: the steps the shielded-ledger engine reports, with its own ids. An action shows only
// the steps its quote lists (KEYS only the first time on a device, APPROVE only to make ICP private).
export enum ProgressStepsPrivateIcp {
	INITIALIZATION = 'initialization',
	KEYS = 'keys',
	PREPARE = 'prepare',
	APPROVE = 'approve',
	PROVE = 'prove',
	SUBMIT = 'submit',
	CONFIRM = 'confirm',
	DONE = 'done'
}

// Topping up a canister: one cycles-ledger call.
export enum ProgressStepsCyclesTopUp {
	INITIALIZATION = 'initialization',
	// Paid with ICP only: the transfer to the CMC, before the top-up itself.
	TRANSFER = 'transfer',
	TOP_UP = 'top_up',
	DONE = 'done'
}
