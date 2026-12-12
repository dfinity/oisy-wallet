export enum WizardStepsSend {
	TOKENS_LIST = 'Tokens List',
	NFTS_LIST = 'NFTs List',
	SEND_OR_TOP_UP = 'Send Or Top Up',
	DESTINATION = 'Destination',
	SEND = 'Send',
	REVIEW = 'Review',
	SENDING = 'Sending',
	QR_CODE_SCAN = 'QR Code Scan'
}

export enum WizardStepsSign {
	REVIEW = 'Review',
	SIGNING = 'Signing'
}

export enum WizardStepsConvert {
	CONVERT = 'Convert',
	DESTINATION = 'Destination Address',
	QR_CODE_SCAN = 'QR Code Scan',
	REVIEW = 'Review',
	CONVERTING = 'Converting'
}

export enum WizardStepsSwap {
	SWAP = 'Swap',
	REVIEW = 'Review',
	SWAPPING = 'Swapping',
	TOKENS_LIST = 'Tokens List',
	SELECT_PROVIDER = 'Select swap provider',
	MOVE_TOKEN = 'Move token'
}

export enum WizardStepsAuthHelp {
	OVERVIEW = 'Overview',
	HELP_NEW_IDENTITY = 'Help New Identity'
}

export enum WizardStepsHowToConvert {
	INFO = 'Info',
	ETH_QR_CODE = 'ETH QR Code'
}

export enum WizardStepsReceive {
	RECEIVE = 'Receive',
	QR_CODE = 'QR Code'
}

export enum TokenModalSteps {
	CONTENT = 'content',
	DELETE_CONFIRMATION = 'delete_confirmation',
	EDIT = 'edit',
	EDIT_PROGRESS = 'edit_progress'
}

export enum WizardStepsWalletConnect {
	CONNECT = 'Connect',
	REVIEW = 'Review'
}

export enum WizardStepsHideToken {
	HIDE = 'Hide',
	HIDING = 'Hiding'
}

export enum WizardStepsReceiveAddress {
	RECEIVE = 'Receive',
	QR_CODE = 'QR code'
}

export enum WizardStepsManageTokens {
	MANAGE = 'Manage',
	IMPORT = 'Import',
	REVIEW = 'Review',
	SAVING = 'Saving'
}

export enum WizardStepsStake {
	STAKE = 'Stake',
	REVIEW = 'Review',
	STAKING = 'Staking'
}

export enum WizardStepsUnstake {
	UNSTAKE = 'Unstake',
	REVIEW = 'Review',
	UNSTAKING = 'Unstaking'
}

export enum WizardStepsTradingWithdraw {
	WITHDRAW = 'Withdraw',
	REVIEW = 'Review',
	WITHDRAWING = 'Withdrawing',
	TOKENS_LIST = 'Tokens List'
}

export enum WizardStepsTip {
	INTRO = 'Intro',
	TOKENS_LIST = 'Tokens List',
	CREATE = 'Create',
	SHARE = 'Share',
	HISTORY = 'History'
}

export enum WizardStepsLiquidiumSupply {
	SUPPLY = 'Supply',
	REVIEW = 'Review',
	SUPPLYING = 'Supplying',
	TOKENS_LIST = 'Tokens List'
}

export enum WizardStepsLiquidiumBorrow {
	BORROW = 'Borrow',
	REVIEW = 'Review',
	BORROWING = 'Borrowing',
	TOKENS_LIST = 'Tokens List'
}

export enum WizardStepsLiquidiumWithdraw {
	WITHDRAW = 'Withdraw',
	REVIEW = 'Review',
	WITHDRAWING = 'Withdrawing',
	TOKENS_LIST = 'Tokens List'
}

export enum WizardStepsLiquidiumRepay {
	REPAY = 'Repay',
	REVIEW = 'Review',
	REPAYING = 'Repaying',
	TOKENS_LIST = 'Tokens List'
}

export enum WizardStepsClaimStakingReward {
	REVIEW = 'Review',
	CLAIMING = 'Claiming'
}

export enum WizardStepsTradingDeposit {
	DEPOSIT = 'Deposit',
	TOKENS_LIST = 'Tokens List',
	REVIEW = 'Review',
	DEPOSITING = 'Depositing'
}

export const WizardStepsGetToken = {
	GET_TOKEN: 'Get Token',
	RECEIVE: 'Receive',
	BUY_TOKEN: 'Buy Token',
	...WizardStepsSwap,
	...WizardStepsHowToConvert
} as const;

export enum WizardStepsScanner {
	OISY_SCANNER_INFO = 'Oisy Scanner Info',
	SCAN = 'Scan',
	PAY = 'Pay',
	TOKENS_LIST = 'Tokens List',
	PAYING = 'Paying',
	PAYMENT_CONFIRMED = 'Payment Confirmed',
	PAYMENT_FAILED = 'Payment Failed',
	PAYMENT_NOT_CONFIRMED = 'Payment Not Confirmed',
	WALLET_CONNECT_CONNECT = WizardStepsWalletConnect.CONNECT,
	WALLET_CONNECT_REVIEW = WizardStepsWalletConnect.REVIEW
}

export enum WizardStepsLimitOrder {
	FORM = 'Form',
	BASE_TOKEN = 'Base token',
	QUOTE_TOKEN = 'Quote token',
	REVIEW = 'Review',
	PLACING = 'Placing'
}

export enum WizardStepsPrivateIcp {
	OVERVIEW = 'Private ICP',
	FORM = 'Private ICP Amount',
	// Not 'Review': steps are found by name, and other wizards use 'Review'.
	REVIEW = 'Private ICP Review',
	PROGRESS = 'Private ICP Progress'
}

export enum WizardStepsCyclesMint {
	MINT = 'Mint',
	REVIEW = 'Review',
	MINTING = 'Minting'
}

export enum WizardStepsCyclesTopUp {
	// From Tools only: what the top-up is paid with.
	TOKEN = 'Token',
	CANISTER = 'Canister',
	AMOUNT = 'Amount',
	// Not 'Review': the send wizard hosts these steps next to its own Review step, and steps are
	// found by name.
	REVIEW = 'Top Up Review',
	TOPPING_UP = 'ToppingUp'
}
