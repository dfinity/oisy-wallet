import type { BtcCertifiedTransactionsData } from '$btc/stores/btc-transactions.store';
import type { EthCertifiedTransactionsData } from '$eth/stores/eth-transactions.store';
import type { IcCertifiedTransactionsData } from '$icp/stores/ic-transactions.store';
import type { IcToken } from '$icp/types/ic-token';
import type { NullishIdentity } from '$lib/types/identity';
import type { NetworkId } from '$lib/types/network';
import type { Token, TokenId } from '$lib/types/token';
import type { SolCertifiedTransactionsData } from '$sol/stores/sol-transactions.store';
import type { Principal } from '@icp-sdk/core/principal';

export type IdbTransactionsStoreData =
	| BtcCertifiedTransactionsData
	| EthCertifiedTransactionsData
	| IcCertifiedTransactionsData
	| SolCertifiedTransactionsData;

export interface SetIdbTransactionsParams<T extends IdbTransactionsStoreData> {
	identity: NullishIdentity;
	tokens: Token[];
	transactionsStoreData: T;
}

export interface GetIdbTransactionsParams {
	principal: Principal;
	tokenId: TokenId;
	networkId: NetworkId;
}

export type GetIdbIcTransactionsParams = Omit<GetIdbTransactionsParams, 'tokenId'> &
	Pick<IcToken, 'ledgerCanisterId' | 'indexCanisterId'>;
