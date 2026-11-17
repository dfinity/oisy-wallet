mod client;
mod platform;

use std::collections::HashMap;

use futures::future::join_all;
use shared::types::{exchange::ExchangeData, token_id::TokenId};

pub(crate) use self::platform::is_priceable_token_id;
use self::{
    client::CoinGeckoClient,
    platform::{coingecko_native_coin, coingecko_platform},
};
use crate::{
    exchange::{outcall::OutcallMode, provider::ExchangePriceProvider},
    types::storable::StoredTokenId,
};

const CHUNK_SIZE: usize = 50;

pub struct CoinGeckoProvider {
    client: CoinGeckoClient,
}

impl CoinGeckoProvider {
    pub fn new(api_key: String, mode: OutcallMode) -> Self {
        Self {
            client: CoinGeckoClient::new(api_key, mode),
        }
    }

    #[expect(dead_code)]
    pub fn with_base_url(mut self, base_url: String) -> Self {
        self.client = self.client.with_base_url(base_url);
        self
    }
}

/// `CoinGecko`'s platform id for Solana tokens.
const SOLANA_PLATFORM: &str = "solana";

/// The form in which a contract address is asked for, and under which its price is matched back to
/// the tokens.
///
/// An EVM address names the same contract in any case, so all saved forms of one address share the
/// lower-case key. A Solana mint is base58, where case is part of the address, so it is kept as
/// saved. Ledger ids are principal text, which is lower case already.
fn contract_key(platform: &str, address: &str) -> String {
    if platform == SOLANA_PLATFORM {
        address.to_string()
    } else {
        address.to_lowercase()
    }
}

struct ClassifiedTokens<'a> {
    native_coins: HashMap<&'a str, Vec<StoredTokenId>>,
    /// The contract addresses to ask for on each platform, each once, as [`contract_key`] gives
    /// them.
    contract_platforms: HashMap<String, Vec<String>>,
    /// The tokens that the price of a `(platform, contract_key)` belongs to.
    address_to_token_ids: HashMap<(String, String), Vec<StoredTokenId>>,
}

/// Sorts `token_ids` into native coins and contract addresses per platform.
///
/// The addresses go into the lookup URLs as they are, so only checked forms are added: hex EVM
/// addresses (see [`shared::types::custom_token::ErcTokenId::is_hex_address`]), base58 mints and
/// principal text.
fn classify_tokens<'a>(token_ids: &'a [StoredTokenId]) -> ClassifiedTokens<'a> {
    let mut native_coins: HashMap<&'a str, Vec<StoredTokenId>> = HashMap::new();
    let mut contract_platforms: HashMap<String, Vec<String>> = HashMap::new();
    let mut address_to_token_ids: HashMap<(String, String), Vec<StoredTokenId>> = HashMap::new();

    let mut add_contract = |platform: &str, address: &str, token_id: &StoredTokenId| {
        let key = contract_key(platform, address);
        let priced = address_to_token_ids
            .entry((platform.to_string(), key.clone()))
            .or_default();
        if priced.is_empty() {
            contract_platforms
                .entry(platform.to_string())
                .or_default()
                .push(key);
        }
        priced.push(token_id.clone());
    };

    for token_id in token_ids {
        let StoredTokenId(inner) = token_id;

        match inner {
            TokenId::EvmNative(chain_id) => {
                if let Some(coin_id) = coingecko_native_coin(*chain_id) {
                    native_coins
                        .entry(coin_id)
                        .or_default()
                        .push(token_id.clone());
                }
            }
            TokenId::IcpNative => {
                native_coins
                    .entry("internet-computer")
                    .or_default()
                    .push(token_id.clone());
            }
            TokenId::SolNativeMainnet => {
                native_coins
                    .entry("solana")
                    .or_default()
                    .push(token_id.clone());
            }
            TokenId::BtcNativeMainnet => {
                native_coins
                    .entry("bitcoin")
                    .or_default()
                    .push(token_id.clone());
            }
            TokenId::XrpNativeMainnet => {
                native_coins
                    .entry("ripple")
                    .or_default()
                    .push(token_id.clone());
            }

            TokenId::Erc20(address, chain_id) => {
                let Some(platform) = coingecko_platform(*chain_id) else {
                    continue;
                };

                // Saving a token checks its address, but a token saved before that check may
                // still name no contract.
                if !address.is_hex_address() {
                    continue;
                }

                add_contract(platform, address.as_str(), token_id);
            }
            TokenId::Icrc(ledger_id) => {
                add_contract("internet-computer", &ledger_id.to_text(), token_id);
            }
            TokenId::SplMainnet(address) => {
                add_contract(SOLANA_PLATFORM, address.as_str(), token_id);
            }

            // Testnet tokens, NFTs (ERC-721/1155), and ERC-4626 vaults are
            // intentionally skipped — no exchange rates are fetched for them.
            _ => {}
        }
    }

    ClassifiedTokens {
        native_coins,
        contract_platforms,
        address_to_token_ids,
    }
}

/// Input to one parallel fan-out branch: the native-coin batch carries the
/// list of coin IDs to fetch; the per-chunk branch carries the platform name
/// and an address slice.
enum FetchInput<'a> {
    Native(Vec<&'a str>),
    Chunk {
        platform: &'a str,
        addresses: &'a [String],
    },
}

/// Lightweight tag returned alongside each outcome so the post-`join_all`
/// loop knows how to interpret the result. `Chunk` re-borrows the platform
/// name (the original lives in `contract_platforms`, which outlives the
/// futures) so we don't need to clone strings.
enum FetchTag<'a> {
    Native,
    Chunk(&'a str),
}

impl ExchangePriceProvider for CoinGeckoProvider {
    async fn fetch_prices(
        &self,
        token_ids: &[StoredTokenId],
    ) -> Result<Vec<(StoredTokenId, ExchangeData)>, String> {
        let ClassifiedTokens {
            native_coins,
            contract_platforms,
            address_to_token_ids,
        } = classify_tokens(token_ids);

        // Issue all independent HTTP outcalls concurrently. On the IC each
        // outcall goes through consensus independently, so the prior
        // sequential loop added up to multi-second wall-time penalties for
        // users with tokens spread across several chains. `join_all` polls
        // each future together, so the total wait is the slowest single
        // outcall instead of the sum of all of them.
        let mut inputs: Vec<FetchInput<'_>> = Vec::new();

        if !native_coins.is_empty() {
            inputs.push(FetchInput::Native(native_coins.keys().copied().collect()));
        }

        for (platform, addresses) in &contract_platforms {
            for chunk in addresses.chunks(CHUNK_SIZE) {
                inputs.push(FetchInput::Chunk {
                    platform: platform.as_str(),
                    addresses: chunk,
                });
            }
        }

        let outcomes = join_all(inputs.into_iter().map(|input| async move {
            match input {
                FetchInput::Native(coin_ids) => {
                    let outcome = self.client.fetch_coin_prices(&coin_ids).await;
                    (FetchTag::Native, outcome)
                }
                FetchInput::Chunk {
                    platform,
                    addresses,
                } => {
                    let outcome = self.client.fetch_token_prices(platform, addresses).await;
                    (FetchTag::Chunk(platform), outcome)
                }
            }
        }))
        .await;

        let mut result = Vec::new();

        for (tag, outcome) in outcomes {
            match (tag, outcome) {
                (FetchTag::Native, Ok(prices)) => {
                    for (coin_id, exchange_data) in &prices {
                        if let Some(token_ids) = native_coins.get(coin_id.as_str()) {
                            for token_id in token_ids {
                                result.push((token_id.clone(), exchange_data.clone()));
                            }
                        }
                    }
                }
                (FetchTag::Native, Err(err)) => {
                    ic_cdk::println!("Failed to fetch native coin prices: {err}");
                }
                (FetchTag::Chunk(platform), Ok(prices)) => {
                    for (address, exchange_data) in &prices {
                        let key = (platform.to_string(), contract_key(platform, address));
                        if let Some(token_ids) = address_to_token_ids.get(&key) {
                            for token_id in token_ids {
                                result.push((token_id.clone(), exchange_data.clone()));
                            }
                        }
                    }
                }
                (FetchTag::Chunk(platform), Err(err)) => {
                    ic_cdk::println!("Failed to fetch prices for {platform}: {err}");
                }
            }
        }

        Ok(result)
    }
}

#[cfg(test)]
mod tests {
    use candid::Principal;
    use pretty_assertions::assert_eq;
    use shared::types::{
        custom_token::{ErcTokenId, SplTokenId},
        token_id::TokenId,
    };

    use super::*;

    fn erc20(address: &str, chain_id: u64) -> StoredTokenId {
        StoredTokenId(TokenId::Erc20(ErcTokenId(address.to_string()), chain_id))
    }

    fn icrc(principal: &str) -> StoredTokenId {
        StoredTokenId(TokenId::Icrc(Principal::from_text(principal).unwrap()))
    }

    fn spl(address: &str) -> StoredTokenId {
        StoredTokenId(TokenId::SplMainnet(SplTokenId(address.to_string())))
    }

    #[test]
    fn classify_tokens_groups_native_tokens_by_coingecko_coin_id() {
        let eth = StoredTokenId(TokenId::EvmNative(1));
        let base_eth = StoredTokenId(TokenId::EvmNative(8453));
        let robinhood_eth = StoredTokenId(TokenId::EvmNative(4663));
        let bnb = StoredTokenId(TokenId::EvmNative(56));
        let icp = StoredTokenId(TokenId::IcpNative);
        let sol = StoredTokenId(TokenId::SolNativeMainnet);
        let btc = StoredTokenId(TokenId::BtcNativeMainnet);
        let xrp = StoredTokenId(TokenId::XrpNativeMainnet);
        let unsupported_evm = StoredTokenId(TokenId::EvmNative(999));
        let btc_testnet = StoredTokenId(TokenId::BtcNativeTestnet);
        let sol_devnet = StoredTokenId(TokenId::SolNativeDevnet);

        let tokens = [
            eth.clone(),
            base_eth.clone(),
            robinhood_eth.clone(),
            bnb.clone(),
            icp.clone(),
            sol.clone(),
            btc.clone(),
            xrp.clone(),
            unsupported_evm,
            btc_testnet,
            sol_devnet,
        ];
        let classified = classify_tokens(&tokens);

        assert_eq!(
            classified.native_coins.get("ethereum"),
            Some(&vec![eth, base_eth, robinhood_eth])
        );
        assert_eq!(classified.native_coins.get("binancecoin"), Some(&vec![bnb]));
        assert_eq!(
            classified.native_coins.get("internet-computer"),
            Some(&vec![icp])
        );
        assert_eq!(classified.native_coins.get("solana"), Some(&vec![sol]));
        assert_eq!(classified.native_coins.get("bitcoin"), Some(&vec![btc]));
        assert_eq!(classified.native_coins.get("ripple"), Some(&vec![xrp]));
        assert_eq!(classified.native_coins.len(), 6);
        assert!(classified.contract_platforms.is_empty());
        assert!(classified.address_to_token_ids.is_empty());
    }

    #[test]
    fn classify_tokens_groups_contracts_by_platform() {
        let ethereum = erc20("0x1f9840a85d5aF5bf1D1762F925BDADdC4201F984", 1);
        let base = erc20("0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", 8453);
        let icrc = icrc("ryjl3-tyaaa-aaaaa-aaaba-cai");
        let spl = spl("So11111111111111111111111111111111111111112");
        let unsupported_chain = erc20("0xUnsupported", 999);
        let erc721 = StoredTokenId(TokenId::Erc721(ErcTokenId("0xNFT".to_string()), 1));

        let tokens = [
            ethereum.clone(),
            base.clone(),
            icrc.clone(),
            spl.clone(),
            unsupported_chain,
            erc721,
        ];
        let classified = classify_tokens(&tokens);

        assert!(classified.native_coins.is_empty());
        assert_eq!(
            classified.contract_platforms.get("ethereum"),
            Some(&vec![
                "0x1f9840a85d5af5bf1d1762f925bdaddc4201f984".to_string()
            ])
        );
        assert_eq!(
            classified.contract_platforms.get("base"),
            Some(&vec![
                "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913".to_string()
            ])
        );
        assert_eq!(
            classified.contract_platforms.get("internet-computer"),
            Some(&vec!["ryjl3-tyaaa-aaaaa-aaaba-cai".to_string()])
        );
        assert_eq!(
            classified.contract_platforms.get("solana"),
            Some(&vec![
                "So11111111111111111111111111111111111111112".to_string()
            ])
        );
        assert_eq!(classified.contract_platforms.len(), 4);
        assert_eq!(
            classified.address_to_token_ids.get(&(
                "ethereum".to_string(),
                "0x1f9840a85d5af5bf1d1762f925bdaddc4201f984".to_string()
            )),
            Some(&vec![ethereum])
        );
        assert_eq!(
            classified.address_to_token_ids.get(&(
                "base".to_string(),
                "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913".to_string()
            )),
            Some(&vec![base])
        );
        assert_eq!(
            classified.address_to_token_ids.get(&(
                "internet-computer".to_string(),
                "ryjl3-tyaaa-aaaaa-aaaba-cai".to_string()
            )),
            Some(&vec![icrc])
        );
        assert_eq!(
            classified.address_to_token_ids.get(&(
                "solana".to_string(),
                "So11111111111111111111111111111111111111112".to_string()
            )),
            Some(&vec![spl])
        );
        assert_eq!(classified.address_to_token_ids.len(), 4);
    }

    #[test]
    fn classify_tokens_leaves_out_evm_addresses_that_are_not_hex() {
        let not_hex = erc20(&format!("0x{}", "g".repeat(40)), 1);
        let hex = erc20("0x1f9840a85d5af5bf1d1762f925bdaddc4201f984", 1);

        let tokens = [not_hex, hex.clone()];
        let classified = classify_tokens(&tokens);

        assert_eq!(
            classified.contract_platforms.get("ethereum"),
            Some(&vec![
                "0x1f9840a85d5af5bf1d1762f925bdaddc4201f984".to_string()
            ])
        );
        assert_eq!(classified.address_to_token_ids.len(), 1);
        assert_eq!(
            classified.address_to_token_ids.get(&(
                "ethereum".to_string(),
                "0x1f9840a85d5af5bf1d1762f925bdaddc4201f984".to_string()
            )),
            Some(&vec![hex])
        );
    }

    #[test]
    fn classify_tokens_asks_once_for_an_evm_address_saved_in_several_cases() {
        let checksummed = erc20("0x1f9840a85d5aF5bf1D1762F925BDADdC4201F984", 1);
        let lower_case = erc20("0x1f9840a85d5af5bf1d1762f925bdaddc4201f984", 1);

        let tokens = [checksummed.clone(), lower_case.clone()];
        let classified = classify_tokens(&tokens);

        assert_eq!(
            classified.contract_platforms.get("ethereum"),
            Some(&vec![
                "0x1f9840a85d5af5bf1d1762f925bdaddc4201f984".to_string()
            ])
        );
        assert_eq!(
            classified.address_to_token_ids.get(&(
                "ethereum".to_string(),
                contract_key("ethereum", "0x1F9840A85D5AF5BF1D1762F925BDADDC4201F984")
            )),
            Some(&vec![checksummed, lower_case]),
            "A price for the address, in whatever case it comes, belongs to both tokens."
        );
    }

    #[test]
    fn classify_tokens_keeps_solana_mints_that_differ_in_case_apart() {
        let mint = spl("So11111111111111111111111111111111111111112");
        let other_mint = spl("so11111111111111111111111111111111111111112");

        let tokens = [mint.clone(), other_mint.clone()];
        let classified = classify_tokens(&tokens);

        assert_eq!(
            classified.contract_platforms.get("solana"),
            Some(&vec![
                "So11111111111111111111111111111111111111112".to_string(),
                "so11111111111111111111111111111111111111112".to_string()
            ])
        );
        assert_eq!(
            classified.address_to_token_ids.get(&(
                "solana".to_string(),
                contract_key("solana", "So11111111111111111111111111111111111111112")
            )),
            Some(&vec![mint])
        );
        assert_eq!(
            classified.address_to_token_ids.get(&(
                "solana".to_string(),
                contract_key("solana", "so11111111111111111111111111111111111111112")
            )),
            Some(&vec![other_mint])
        );
    }
}
