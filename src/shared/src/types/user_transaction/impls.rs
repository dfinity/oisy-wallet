//! Methods for saved transaction data transfer objects.

use candid::{Deserialize, Nat};
use serde::{de, Deserializer};

use super::{
    NetworkTransactionData, SaveUserTransactionsRequest, UserTransaction,
    MAX_EVM_USER_TRANSACTION_ADDRESS_LEN, MAX_EVM_USER_TRANSACTION_ID_LEN,
    MAX_SAVE_USER_TRANSACTIONS_BATCH, MAX_SOL_USER_TRANSACTION_ADDRESS_LEN,
    MAX_SOL_USER_TRANSACTION_ID_LEN, MAX_USER_TRANSACTION_AMOUNT_BITS,
    MAX_USER_TRANSACTION_DATA_LEN,
};
use crate::{
    types::token_id::TokenId,
    validate::{validate_on_deserialize, Validate},
};

/// A save takes at most `MAX_SAVE_USER_TRANSACTIONS_BATCH` transactions, for a token the wallet
/// keeps a history for, each with the data of that token's chain and every free-form field capped.
/// Checked while the request is decoded, so a request that fails never reaches the endpoint.
///
/// A stored history is trimmed by count (`MAX_USER_TRANSACTIONS_PER_TOKEN`), which bounds how many
/// transactions a caller keeps but not how many bytes each one carries. These caps are what make
/// the size of a stored transaction provable: ids and addresses are capped at the formats of the
/// token's chain, and amounts and EVM input data far above any real chain value, so only payloads
/// that are not transaction data are refused.
impl Validate for SaveUserTransactionsRequest {
    fn validate(&self) -> Result<(), candid::Error> {
        let count = self.transactions.len();
        if count > MAX_SAVE_USER_TRANSACTIONS_BATCH {
            return Err(candid::Error::msg(format!(
                "{count} transactions exceed the batch of {MAX_SAVE_USER_TRANSACTIONS_BATCH}"
            )));
        }
        validate_token_id(&self.token_id)?;
        for tx in &self.transactions {
            validate_transaction(&self.token_id, tx)?;
        }
        Ok(())
    }
}
validate_on_deserialize!(SaveUserTransactionsRequest);

/// Accept only the tokens the wallet keeps a history for: native EVM tokens, ERC-20, native SOL
/// and SPL. Their addresses are checked when the token id itself is decoded.
fn validate_token_id(token_id: &TokenId) -> Result<(), candid::Error> {
    match token_id {
        TokenId::EvmNative(_)
        | TokenId::Erc20(..)
        | TokenId::SolNativeMainnet
        | TokenId::SolNativeDevnet
        | TokenId::SplMainnet(_)
        | TokenId::SplDevnet(_) => Ok(()),
        TokenId::Erc721(..)
        | TokenId::Erc1155(..)
        | TokenId::Erc4626(..)
        | TokenId::Icrc(_)
        | TokenId::IcpNative
        | TokenId::BtcNativeMainnet
        | TokenId::BtcNativeTestnet
        | TokenId::ExtV2(_)
        | TokenId::Dip721(_)
        | TokenId::IcPunks(_)
        | TokenId::Icrc7(_)
        | TokenId::XrpNativeMainnet => Err(candid::Error::msg(format!(
            "no history is stored for {token_id:?}"
        ))),
    }
}

/// The data of the token's chain, with every field within its cap. The message names the field
/// that is not.
fn validate_transaction(token_id: &TokenId, tx: &UserTransaction) -> Result<(), candid::Error> {
    // No chain is anywhere near this block. Keeping it free is what lets the backend end a
    // history's key range right after its last row.
    if tx.block_index == u64::MAX {
        return Err(candid::Error::msg(format!(
            "block_index {} is not a block",
            u64::MAX
        )));
    }
    require_amount("value", &tx.value)?;

    match (token_id, &tx.network_data) {
        (TokenId::EvmNative(_) | TokenId::Erc20(..), NetworkTransactionData::Evm(d)) => {
            require_len("id", &tx.id, MAX_EVM_USER_TRANSACTION_ID_LEN)?;
            for (field, address) in [("from", Some(tx.from.as_str())), ("to", tx.to.as_deref())] {
                if let Some(address) = address {
                    require_len(field, address, MAX_EVM_USER_TRANSACTION_ADDRESS_LEN)?;
                }
            }
            for (field, amount) in [
                ("gas_price", d.gas_price.as_ref()),
                ("gas_used", d.gas_used.as_ref()),
                ("nft_token_id", d.nft_token_id.as_ref()),
            ] {
                if let Some(amount) = amount {
                    require_amount(field, amount)?;
                }
            }
            if let Some(data) = d.data.as_deref() {
                require_len("data", data, MAX_USER_TRANSACTION_DATA_LEN)?;
            }
        }
        (
            TokenId::SolNativeMainnet
            | TokenId::SolNativeDevnet
            | TokenId::SplMainnet(_)
            | TokenId::SplDevnet(_),
            NetworkTransactionData::Sol(d),
        ) => {
            require_len("id", &tx.id, MAX_SOL_USER_TRANSACTION_ID_LEN)?;
            for (field, address) in [
                ("from", Some(tx.from.as_str())),
                ("to", tx.to.as_deref()),
                ("from_owner", d.from_owner.as_deref()),
                ("to_owner", d.to_owner.as_deref()),
            ] {
                if let Some(address) = address {
                    require_len(field, address, MAX_SOL_USER_TRANSACTION_ADDRESS_LEN)?;
                }
            }
            if let Some(fee) = d.fee.as_ref() {
                require_amount("fee", fee)?;
            }
        }
        _ => {
            return Err(candid::Error::msg(format!(
                "network_data does not fit {token_id:?}"
            )))
        }
    }

    Ok(())
}

/// Every field measured here is an address, a hash or hex calldata, so it is ASCII in practice.
/// The cap is on bytes regardless, which is what bounds the stored size.
fn require_len(field: &str, value: &str, max: usize) -> Result<(), candid::Error> {
    if value.len() > max {
        return Err(candid::Error::msg(format!("{field} exceeds {max} bytes")));
    }
    Ok(())
}

fn require_amount(field: &str, amount: &Nat) -> Result<(), candid::Error> {
    if amount.0.bits() > MAX_USER_TRANSACTION_AMOUNT_BITS {
        return Err(candid::Error::msg(format!(
            "{field} exceeds {MAX_USER_TRANSACTION_AMOUNT_BITS} bits"
        )));
    }
    Ok(())
}
