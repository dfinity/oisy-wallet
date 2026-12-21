import { hexlify, toUtf8Bytes } from 'ethers/utils';

// The text Liquidium's app has a wallet sign to link it to an account, as it builds it.
export const mockLiquidiumLinkWalletMessage = `Liquidium: Link Wallet

Action: Link wallet to account
Target Principal: rrkah-fqaaa-aaaaa-aaaaq-cai
Expires: 1797400000`;

// As a dApp sends it in `personal_sign` / `eth_sign`: the UTF-8 bytes, hex encoded.
export const mockLiquidiumLinkWalletMessageHex = hexlify(
	toUtf8Bytes(mockLiquidiumLinkWalletMessage)
);
