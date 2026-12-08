pub mod impls;

use candid::{CandidType, Deserialize, Nat};

use super::{signer::RateLimitError, token_id::TokenId};

/// Maximum number of transactions that can be stored per (user, token) pair.
pub const MAX_USER_TRANSACTIONS_PER_TOKEN: usize = 10_000;

/// Maximum number of tokens a user can store transactions for.
pub const MAX_USER_TRANSACTION_TOKENS_PER_USER: usize = 500;

/// The number of transactions the backend keeps over all users. A save always stores what is
/// new; past this number, hourly housekeeping drops whole histories, least recently saved first,
/// so that the newest transactions are the ones kept.
pub const MAX_STORED_USER_TRANSACTIONS: u64 = 50_000_000;

/// Maximum number of transactions that can be saved in a single request.
pub const MAX_SAVE_USER_TRANSACTIONS_BATCH: usize = 500;

/// Maximum number of transactions that can be returned in a single response.
pub const MAX_GET_USER_TRANSACTIONS_RESULTS: u64 = 100;

/// Maximum length, in bytes, of an EVM transaction `id`: the transaction hash,
/// `0x` and 32 bytes in hex.
pub const MAX_EVM_USER_TRANSACTION_ID_LEN: usize = 2 + 2 * 32;

/// Maximum length, in bytes, of a Solana transaction `id`: a signature
/// (88 bytes) plus a disambiguating suffix.
pub const MAX_SOL_USER_TRANSACTION_ID_LEN: usize = 128;

/// Maximum length, in bytes, of an EVM address: `0x` and 20 bytes in hex.
pub const MAX_EVM_USER_TRANSACTION_ADDRESS_LEN: usize = 2 + 2 * 20;

/// Maximum length, in bytes, of a Solana address: 32 bytes in base58. Both
/// address formats are ASCII, so bytes and characters coincide here.
pub const MAX_SOL_USER_TRANSACTION_ADDRESS_LEN: usize = 44;

/// Maximum length, in bytes, of the hex-encoded EVM input data. Ordinary token
/// transfers use 138 bytes and even large contract calls stay well below this,
/// so the cap only excludes payloads that are not transaction calldata.
pub const MAX_USER_TRANSACTION_DATA_LEN: usize = 16 * 1024;

/// Length, in bytes, the hex-encoded EVM input data is cut to when stored: `0x`, the
/// 4-byte function selector and the first two 32-byte arguments. That is all the
/// wallet reads from it to tell an approve, transfer or deposit and to name its
/// spender, recipient or amount.
pub const MAX_STORED_USER_TRANSACTION_DATA_LEN: usize = 2 + 2 * (4 + 2 * 32);

/// Maximum width, in bits, of any amount stored on a transaction (value, fee,
/// gas, NFT token id). Every chain OISY supports expresses these in at most
/// 256 bits, so a wider value is never real chain data. `Nat` is
/// variable-length on the wire, so without this bound a single transaction
/// could carry megabytes of digits.
pub const MAX_USER_TRANSACTION_AMOUNT_BITS: u64 = 256;

/// A finalized transaction stored in the backend.
///
/// Contains common fields shared across all networks plus a network-specific
/// payload via [`NetworkTransactionData`]. Only fully confirmed/finalized
/// transactions should be stored here.
#[derive(CandidType, Deserialize, Clone, Debug, Eq, PartialEq)]
pub struct UserTransaction {
    /// Network-unique identifier (EVM tx hash, BTC txid, SOL signature,
    /// stringified ICRC block index, etc.)
    pub id: String,
    /// Chain-specific ordering index (EVM block number, Bitcoin block height,
    /// Solana slot, ICP block index, etc.)
    pub block_index: u64,
    /// Block timestamp in seconds since epoch.
    pub timestamp: u64,
    /// Sender address or account.
    pub from: String,
    /// Recipient address or account (`None` for contract creation, mint, burn, …).
    pub to: Option<String>,
    /// Value transferred in the token's smallest unit.
    pub value: Nat,
    /// Network-specific data that only applies to a particular chain family.
    pub network_data: NetworkTransactionData,
}

/// Discriminated union carrying the chain-specific portion of a transaction.
#[derive(CandidType, Deserialize, Clone, Debug, Eq, PartialEq)]
pub enum NetworkTransactionData {
    Evm(EvmTransactionData),
    Icrc(IcrcTransactionData),
    Btc(BtcTransactionData),
    Sol(SolTransactionData),
}

/// EVM / Ethereum-family transaction data: what the wallet shows for a transaction.
#[derive(CandidType, Deserialize, Clone, Debug, Eq, PartialEq)]
pub struct EvmTransactionData {
    pub gas_price: Option<Nat>,
    pub gas_used: Option<Nat>,
    /// Hex-encoded input data, stored cut to `MAX_STORED_USER_TRANSACTION_DATA_LEN`.
    pub data: Option<String>,
    /// NFT token ID (ERC-721 / ERC-1155).
    pub nft_token_id: Option<Nat>,
}

/// ICRC / ICP transaction data.
#[derive(CandidType, Deserialize, Clone, Debug, Eq, PartialEq)]
pub struct IcrcTransactionData {
    pub fee: Option<Nat>,
    pub memo: Option<Vec<u8>>,
    pub tx_type: IcrcTransactionType,
}

/// The kind of ICRC ledger operation.
#[derive(CandidType, Deserialize, Clone, Debug, Eq, PartialEq)]
pub enum IcrcTransactionType {
    Transfer,
    Approve { spender: String },
    Mint,
    Burn,
}

/// Bitcoin transaction data.
#[derive(CandidType, Deserialize, Clone, Debug, Eq, PartialEq)]
pub struct BtcTransactionData {
    pub fee: Option<Nat>,
}

/// Solana transaction data.
#[derive(CandidType, Deserialize, Clone, Debug, Eq, PartialEq)]
pub struct SolTransactionData {
    pub fee: Option<Nat>,
    /// Owner account that controls the source token account (relevant for SPL).
    pub from_owner: Option<String>,
    /// Owner account that controls the destination token account.
    pub to_owner: Option<String>,
}

/// Request to retrieve stored transactions with cursor-based pagination.
#[derive(CandidType, Deserialize, Clone, Eq, PartialEq, Debug)]
pub struct GetUserTransactionsRequest {
    /// Which token's transactions to retrieve
    pub token_id: TokenId,
    /// Opaque pagination cursor returned as `next_start` from a previous response.
    /// `None` starts from the newest transactions.
    pub start: Option<u64>,
    /// Maximum number of transactions to return (capped at `MAX_GET_USER_TRANSACTIONS_RESULTS`)
    pub max_results: u64,
}

/// Response containing stored transactions and pagination info.
#[derive(CandidType, Deserialize, Clone, Eq, PartialEq, Debug)]
pub struct GetUserTransactionsResponse {
    /// The requested transactions, sorted newest first
    pub transactions: Vec<UserTransaction>,
    /// Block index of the newest stored transaction for this token.
    /// The frontend should fetch from the network starting after this block.
    pub newest_block_index: Option<u64>,
    /// Block index of the oldest stored transaction for this token.
    /// The frontend can fetch from the network with `endBlock = oldest_block_index - 1`
    /// to load even older history.
    pub oldest_block_index: Option<u64>,
    /// Total number of transactions stored for this (user, token) pair.
    /// The frontend can compare this against `MAX_USER_TRANSACTIONS_PER_TOKEN` to skip
    /// saving older transactions that would be immediately evicted.
    pub total_stored: u64,
    /// Opaque cursor for the next page. Pass as `start` to fetch older transactions.
    /// `None` when there are no more older transactions.
    pub next_start: Option<u64>,
}

/// Request to save finalized transactions.
#[derive(CandidType, Deserialize, Clone, Eq, PartialEq, Debug)]
#[serde(remote = "Self")]
pub struct SaveUserTransactionsRequest {
    /// Which token these transactions belong to
    pub token_id: TokenId,
    /// Transactions to save (must be finalized/immutable)
    pub transactions: Vec<UserTransaction>,
}

#[derive(CandidType, Deserialize, Clone, Eq, PartialEq, Debug)]
pub enum UserTransactionError {
    /// Reserved for future caller-validation logic.
    UserNotFound,
    TooManyTransactions,
    /// Reserved — duplicates are currently silently skipped during save.
    DuplicateTransaction {
        id: String,
    },
    InternalError {
        msg: String,
    },
    /// The user already stores transactions for `MAX_USER_TRANSACTION_TOKENS_PER_USER` tokens.
    TooManyTokens,
    RateLimited(RateLimitError),
}
