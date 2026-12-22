import {
	SESSION_REQUEST_BTC_GET_ACCOUNT_ADDRESSES,
	SESSION_REQUEST_BTC_SIGN_MESSAGE,
	SESSION_REQUEST_BTC_SIGN_PSBT
} from '$btc/constants/wallet-connect.constants';
import { getAccountAddresses } from '$btc/services/wallet-connect.services';
import {
	BTC_MAINNET_NETWORK_ID,
	BTC_REGTEST_NETWORK_ID,
	BTC_TESTNET_NETWORK_ID
} from '$env/networks/networks.btc.env';
import {
	SESSION_REQUEST_ETH_SEND_TRANSACTION,
	SESSION_REQUEST_ETH_SIGN,
	SESSION_REQUEST_ETH_SIGN_LEGACY,
	SESSION_REQUEST_ETH_SIGN_V4,
	SESSION_REQUEST_PERSONAL_SIGN
} from '$eth/constants/wallet-connect.constants';
import {
	btcAddressMainnet,
	btcAddressRegtest,
	btcAddressTestnet
} from '$lib/derived/address.derived';
import { authIdentity } from '$lib/derived/auth.derived';
import { isBusy } from '$lib/derived/busy.derived';
import {
	modalUniversalScannerOpen,
	modalWalletConnect,
	modalWalletConnectSend,
	modalWalletConnectSign
} from '$lib/derived/modal.derived';
import { WizardStepsScanner } from '$lib/enums/wizard-steps';
import { i18n } from '$lib/stores/i18n.store';
import { modalStore } from '$lib/stores/modal.store';
import { scannerStepStore } from '$lib/stores/scanner.store';
import { toastsError, toastsShow } from '$lib/stores/toasts.store';
import { walletConnectProposalStore as proposalStore } from '$lib/stores/wallet-connect.store';
import type { OptionWalletConnectListener } from '$lib/types/wallet-connect';
import { replacePlaceholders } from '$lib/utils/i18n.utils';
import {
	SESSION_REQUEST_SOL_SIGN_AND_SEND_TRANSACTION,
	SESSION_REQUEST_SOL_SIGN_MESSAGE,
	SESSION_REQUEST_SOL_SIGN_TRANSACTION
} from '$sol/constants/wallet-connect.constants';
import { isNullish, nonNullish } from '@dfinity/utils';
import type { WalletKitTypes } from '@reown/walletkit';
import { getSdkError } from '@walletconnect/utils';
import { get } from 'svelte/store';

export const onSessionProposal = (sessionProposal: WalletKitTypes.SessionProposal) => {
	proposalStore.set(sessionProposal);
};

export const onSessionDelete = ({
	listener,
	callback
}: {
	listener: OptionWalletConnectListener;
	callback?: () => void;
}) => {
	// Prevent race condition
	if (isNullish(listener)) {
		return;
	}

	toastsShow({
		text: get(i18n).wallet_connect.info.session_ended,
		level: 'info',
		duration: 2000
	});

	callback?.();
};

// The scanner's steps that hold nothing for the user to decide.
const SCANNER_STEPS_WITHOUT_REVIEW: WizardStepsScanner[] = [
	WizardStepsScanner.SCAN,
	WizardStepsScanner.OISY_SCANNER_INFO,
	WizardStepsScanner.WALLET_CONNECT_CONNECT
];

// The scanner holds reviews of its own: a payment and a connection to a dApp.
const scannerReviewInProgress = (): boolean => {
	if (!get(modalUniversalScannerOpen)) {
		return false;
	}

	const step = get(scannerStepStore);

	if (isNullish(step) || SCANNER_STEPS_WITHOUT_REVIEW.includes(step)) {
		return false;
	}

	// Once the user has answered the connection review, the dApp may send its first request before
	// the review has closed. It opens as it would once the review is gone.
	return !(step === WizardStepsScanner.WALLET_CONNECT_REVIEW && get(isBusy));
};

export const onSessionRequest = async ({
	listener,
	sessionRequest
}: {
	listener: OptionWalletConnectListener;
	sessionRequest: WalletKitTypes.SessionRequest;
}) => {
	// Prevent race condition
	if (isNullish(listener)) {
		return;
	}

	// Another modal, like Send or Receive, is already in progress
	const otherModalInProgress =
		nonNullish(get(modalStore)) && !get(modalWalletConnect) && !get(modalUniversalScannerOpen);

	// A review the user has not answered yet is itself in progress. Letting a second request replace
	// it would swap the summary under the user's cursor, so the decision they end up making would be
	// about a transaction they never reviewed.
	const reviewInProgress =
		get(modalWalletConnectSign) || get(modalWalletConnectSend) || scannerReviewInProgress();

	if (otherModalInProgress || reviewInProgress) {
		toastsError({
			msg: {
				text: get(i18n).wallet_connect.error.skipping_request
			}
		});
		return;
	}

	const {
		id,
		topic,
		params: {
			request: { method }
		}
	} = sessionRequest;

	switch (method) {
		case SESSION_REQUEST_ETH_SIGN_LEGACY:
		case SESSION_REQUEST_ETH_SIGN_V4:
		case SESSION_REQUEST_ETH_SIGN:
		case SESSION_REQUEST_PERSONAL_SIGN:
		case SESSION_REQUEST_SOL_SIGN_TRANSACTION:
		case SESSION_REQUEST_SOL_SIGN_AND_SEND_TRANSACTION:
		case SESSION_REQUEST_SOL_SIGN_MESSAGE:
		case SESSION_REQUEST_BTC_SIGN_MESSAGE:
		case SESSION_REQUEST_BTC_SIGN_PSBT: {
			modalStore.openWalletConnectSign({ id: Symbol(), data: sessionRequest });
			return;
		}
		case SESSION_REQUEST_BTC_GET_ACCOUNT_ADDRESSES: {
			// `getAccountAddresses` only returns already-public account data (address, public key,
			// derivation path) with no signing or spend, so it is answered directly without a modal.
			await getAccountAddresses({
				listener,
				request: sessionRequest,
				identity: get(authIdentity),
				addresses: new Map([
					[BTC_MAINNET_NETWORK_ID, get(btcAddressMainnet)],
					[BTC_TESTNET_NETWORK_ID, get(btcAddressTestnet)],
					[BTC_REGTEST_NETWORK_ID, get(btcAddressRegtest)]
				])
			});
			return;
		}
		case SESSION_REQUEST_ETH_SEND_TRANSACTION: {
			modalStore.openWalletConnectSend({ id: Symbol(), data: sessionRequest });
			return;
		}
		default: {
			await listener?.rejectRequest({ topic, id, error: getSdkError('UNSUPPORTED_METHODS') });

			toastsError({
				msg: {
					text: replacePlaceholders(get(i18n).wallet_connect.error.method_not_support, {
						$method: method
					})
				}
			});

			close();
		}
	}
};
