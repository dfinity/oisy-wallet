import { SUPPORTED_EVM_NETWORKS } from '$env/networks/networks-evm/networks.evm.env';
import { SUPPORTED_ETHEREUM_NETWORKS } from '$env/networks/networks.eth.env';
import { Erc165Identifier } from '$eth/constants/erc.constants';
import {
	ERC20_ABI,
	ERC20_PERMIT_ABI,
	ERC20_SCALED_UI_AMOUNT_ABI
} from '$eth/constants/erc20.constants';
import { ethersProvider } from '$eth/providers/ethers.providers';
import type { EthAddress } from '$eth/types/address';
import type { Erc20Provider } from '$eth/types/contracts-providers';
import type { Erc20ContractAddress, Erc20Metadata } from '$eth/types/erc20';
import type { EthersProviderNetwork } from '$eth/types/network';
import { isEthCallRefusedByContract } from '$eth/utils/eth.utils';
import { ZERO } from '$lib/constants/app.constants';
import { i18n } from '$lib/stores/i18n.store';
import type { NetworkId } from '$lib/types/network';
import { replacePlaceholders } from '$lib/utils/i18n.utils';
import { assertNonNullish } from '@dfinity/utils';
import { Contract, type ContractTransaction } from 'ethers/contract';
import { TypedDataEncoder } from 'ethers/hash';
import type { JsonRpcProvider } from 'ethers/providers';
import { get } from 'svelte/store';

export class InfuraErc20Provider implements Erc20Provider {
	protected readonly provider: JsonRpcProvider;

	constructor(private readonly network: EthersProviderNetwork) {
		this.provider = ethersProvider(this.network);
	}

	metadata = async ({ address }: Pick<Erc20ContractAddress, 'address'>): Promise<Erc20Metadata> => {
		const erc20Contract = new Contract(address, ERC20_ABI, this.provider);

		const [name, symbol, decimals] = await Promise.all([
			erc20Contract.name(),
			erc20Contract.symbol(),
			erc20Contract.decimals()
		]);

		return {
			name,
			symbol,
			decimals: Number(decimals)
		};
	};

	// `decimals` and `symbol` on their own, for a contract OISY does not list: the standard makes all
	// three getters optional, and a token that leaves out `name` is still one whose amounts can be
	// read.
	decimals = async ({ address }: Pick<Erc20ContractAddress, 'address'>): Promise<number> => {
		const erc20Contract = new Contract(address, ERC20_ABI, this.provider);
		return Number(await erc20Contract.decimals());
	};

	symbol = ({ address }: Pick<Erc20ContractAddress, 'address'>): Promise<string> => {
		const erc20Contract = new Contract(address, ERC20_ABI, this.provider);
		return erc20Contract.symbol();
	};

	balance = ({
		contract: { address: contractAddress },
		address
	}: {
		contract: Erc20ContractAddress;
		address: EthAddress;
	}): Promise<bigint> => {
		const erc20Contract = new Contract(contractAddress, ERC20_ABI, this.provider);
		return erc20Contract.balanceOf(address);
	};

	// ERC-8056 has a wallet find a token with a scaled UI amount through ERC-165. The token is asked
	// for that interface and for the one no contract supports, so that a contract claiming every
	// interface does not count. A refused call, or an answer that is not a boolean, is a contract
	// without ERC-165 and so without a scaled UI amount. Any other failure rejects, a node's own
	// included: a token must never count as unscaled for an answer that did not arrive.
	supportsScaledUiAmount = async ({
		address
	}: Pick<Erc20ContractAddress, 'address'>): Promise<boolean> => {
		const contract = new Contract(address, ERC20_SCALED_UI_AMOUNT_ABI, this.provider);

		const supports = async (interfaceId: Erc165Identifier): Promise<boolean> => {
			try {
				return (await contract.supportsInterface(interfaceId)) === true;
			} catch (err: unknown) {
				if (isEthCallRefusedByContract(err)) {
					return false;
				}

				throw err;
			}
		};

		const [scaled, invalid] = await Promise.all([
			supports(Erc165Identifier.ERC8056_SCALED_UI_AMOUNT),
			supports(Erc165Identifier.INVALID)
		]);

		return scaled && !invalid;
	};

	// The multiplier in effect now, with 18 decimals: ERC-8056's `uiMultiplier` already returns a
	// scheduled one from its time on.
	uiMultiplier = ({ address }: Pick<Erc20ContractAddress, 'address'>): Promise<bigint> => {
		const contract = new Contract(address, ERC20_SCALED_UI_AMOUNT_ABI, this.provider);
		return contract.uiMultiplier();
	};

	getFeeData = async ({
		contract: { address: contractAddress },
		to,
		from,
		amount
	}: {
		contract: Erc20ContractAddress;
		from: EthAddress;
		to: EthAddress;
		amount: bigint;
	}): Promise<bigint> => {
		const erc20Contract = new Contract(contractAddress, ERC20_ABI, this.provider);

		const results = await Promise.allSettled([
			erc20Contract.approve.estimateGas(to, amount, { from }),
			erc20Contract.transfer.estimateGas(to, amount, { from })
		]);

		return results.reduce((max, result) => {
			if (result.status === 'fulfilled' && result.value > max) {
				return result.value;
			}
			return max;
		}, ZERO);
	};

	// Transaction send: https://ethereum.stackexchange.com/a/131944

	populateTransaction = ({
		contract: { address: contractAddress },
		to,
		amount
	}: {
		contract: Erc20ContractAddress;
		to: EthAddress;
		amount: bigint;
	}): Promise<ContractTransaction> => {
		const erc20Contract = new Contract(contractAddress, ERC20_ABI, this.provider);
		return erc20Contract.transfer.populateTransaction(to, amount);
	};

	populateApprove = ({
		contract: { address: contractAddress },
		spender,
		amount
	}: {
		contract: Erc20ContractAddress;
		spender: EthAddress;
		amount: bigint;
	}): Promise<ContractTransaction> => {
		const erc20Contract = new Contract(contractAddress, ERC20_ABI, this.provider);
		return erc20Contract.approve.populateTransaction(spender, amount);
	};

	allowance = ({
		contract: { address: contractAddress },
		owner,
		spender
	}: {
		contract: Erc20ContractAddress;
		owner: EthAddress;
		spender: EthAddress;
	}): Promise<bigint> => {
		const erc20Contract = new Contract(contractAddress, ERC20_ABI, this.provider);
		return erc20Contract.allowance(owner, spender);
	};

	// We use this function to differentiate between Erc20 and Erc721 contracts, because currently we do
	// not have another way to find out the token standard only by contract address.
	isErc20 = async ({ contractAddress }: { contractAddress: string }): Promise<boolean> => {
		const erc20Contract = new Contract(contractAddress, ERC20_ABI, this.provider);

		try {
			await erc20Contract.decimals();
			return true;
		} catch (_: unknown) {
			return false;
		}
	};

	isErc20SupportsPermit = async ({
		contractAddress,
		userAddress,
		chainId
	}: {
		contractAddress: string;
		userAddress: EthAddress;
		chainId: bigint;
	}): Promise<boolean> => {
		const { nonces, DOMAIN_SEPARATOR, version, name } = new Contract(
			contractAddress,
			ERC20_PERMIT_ABI,
			this.provider
		);

		try {
			const [, domainSeparator, tokenVersion, tokenName] = await Promise.all([
				nonces(userAddress),
				DOMAIN_SEPARATOR(),
				version(),
				name()
			]);

			// Probing for the getters is not enough: a token can expose all of them yet hash a
			// different domain shape (salt-based domains without chainId, DAI-style permits), and a
			// permit signed over the wrong domain can never be verified by the token. Only report
			// support when the standard EIP-2612 domain reproduces the token's DOMAIN_SEPARATOR;
			// everything else must go through the on-chain approval flow.
			return (
				TypedDataEncoder.hashDomain({
					name: tokenName,
					version: tokenVersion,
					chainId,
					verifyingContract: contractAddress
				}).toLowerCase() === domainSeparator.toLowerCase()
			);
		} catch (_: unknown) {
			return false;
		}
	};
}

const providers: Record<NetworkId, InfuraErc20Provider> = [
	...SUPPORTED_ETHEREUM_NETWORKS,
	...SUPPORTED_EVM_NETWORKS
].reduce<Record<NetworkId, InfuraErc20Provider>>(
	(acc, network) => ({ ...acc, [network.id]: new InfuraErc20Provider(network) }),
	{}
);

export const infuraErc20Providers = (networkId: NetworkId): InfuraErc20Provider => {
	const provider = providers[networkId];

	assertNonNullish(
		provider,
		replacePlaceholders(get(i18n).init.error.no_infura_erc20_provider, {
			$network: networkId.toString()
		})
	);

	return provider;
};
