import type { BtcAddress } from '$btc/types/address';
import type { EthAddress } from '$eth/types/address';
import type {
	OnramperIdSchema,
	OnramperNetworkIdSchema,
	OnramperSupportedCryptoSchema
} from '$lib/schema/onramper.schema';
import type * as z from 'zod';

export type OnramperNetworkId = z.infer<typeof OnramperNetworkIdSchema>;

export type OnramperId = z.infer<typeof OnramperIdSchema>;

export type OnramperTransactionType = 'buy' | 'sell';

export type OnramperSupportedCrypto = z.infer<typeof OnramperSupportedCryptoSchema>;

// OnRamper's id of each token in one of its lists, keyed by network and address.
export type OnramperIdsByAddress = Map<string, OnramperId>;

// A list that could not be loaded is missing.
export type OnramperIds = Record<OnramperTransactionType, OnramperIdsByAddress | undefined>;

// The lists while they load. Each settles on its own and never rejects.
export type OnramperIdsLoading = Record<
	OnramperTransactionType,
	Promise<OnramperIdsByAddress | undefined>
>;

// OnRamper's `mode` is a comma-separated list; the order sets the order of the widget's tabs.
export type OnramperMode = 'buy' | 'buy,sell';

export type OnramperPaymentMethodId = 'creditcard';

// TODO: refine the type for IC/ICRC address to be more clear
export type OnramperWalletAddress = BtcAddress | EthAddress | string;

export interface OnramperNetworkWallet {
	networkId: OnramperNetworkId;
	wallet: OnramperWalletAddress;
}
