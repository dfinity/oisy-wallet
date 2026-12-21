use std::thread::LocalKey;

use ic_cdk::{
    api::{msg_caller, time},
    update,
};
use shared::types::{
    custom_token::{CustomToken, CustomTokenId, Token},
    token_id::TokenId,
};

use crate::{
    exchange,
    state::{mutate_state, read_state},
    token::{self, MAX_TOKEN_LIST_LENGTH},
    types::StoredPrincipal,
    utils::{
        guards::caller_is_registered_user,
        rate_limiter::{
            RateLimiter, CUSTOM_TOKEN_WRITE_RATE_LIMITER, LIST_CUSTOM_TOKENS_RATE_LIMITER,
        },
    },
};

/// Traps when the caller has no calls left in `limiter`.
///
/// A refused call is not counted, so the trap takes nothing back. A write that is counted and then
/// turned down is answered with a reject instead ([`reply_or_reject`]), which keeps the count.
fn check_rate_limit(limiter: &'static LocalKey<RateLimiter>) {
    let caller = msg_caller();
    let now_ns = time();
    limiter.with(|limiter| {
        if let Err(e) = limiter.check_only(caller, now_ns) {
            ic_cdk::trap(format!(
                "Rate limit reached: at most {} calls per {} seconds",
                e.max_calls,
                e.window_ns / 1_000_000_000
            ));
        }
        limiter.record(caller, now_ns);
    });
}

/// Answers a write made with `manual_reply = true`. When `result` is `Ok`, it sends what
/// `#[update]` sends for a function without a return value (`encode_one(())`); otherwise it rejects
/// the call with the error.
///
/// Unlike a trap, a reject keeps the state changes of the call, so the limiter's count of a write
/// that is turned down stays. Nothing else is written before such an error.
fn reply_or_reject(result: Result<(), String>) {
    match result {
        Ok(()) => match candid::encode_one(()) {
            Ok(bytes) => ic_cdk::api::msg_reply(bytes),
            Err(err) => ic_cdk::trap(format!("Failed to encode the reply: {err}")),
        },
        Err(err) => ic_cdk::api::msg_reject(err),
    }
}

/// Maximum number of entries allowed in
/// [`CustomToken::allowed_external_content_source_urls`].
///
/// These are user-consented origins/URLs for fetching external NFT media; even
/// large collections only have a handful of distinct providers, so a small cap
/// is sufficient and keeps stable memory usage bounded.
const MAX_ALLOWED_EXTERNAL_CONTENT_SOURCE_URLS: usize = 20;

/// Maximum byte length of any single entry in
/// [`CustomToken::allowed_external_content_source_urls`].
///
/// Aligns with the widely-used 2048-byte URL limit; longer values almost
/// certainly indicate malformed or abusive input.
const MAX_ALLOWED_EXTERNAL_CONTENT_SOURCE_URL_LENGTH: usize = 2048;

/// Validates the user-controlled
/// [`CustomToken::allowed_external_content_source_urls`] field before
/// persisting it, to prevent unbounded growth of stable memory and cycle
/// costs on `set_custom_token` / `set_many_custom_tokens`.
fn validate_allowed_external_content_source_urls(token: &CustomToken) -> Result<(), String> {
    let Some(urls) = token.allowed_external_content_source_urls.as_ref() else {
        return Ok(());
    };

    if urls.len() > MAX_ALLOWED_EXTERNAL_CONTENT_SOURCE_URLS {
        return Err(format!(
            "allowed_external_content_source_urls length should not exceed {MAX_ALLOWED_EXTERNAL_CONTENT_SOURCE_URLS}"
        ));
    }

    if urls
        .iter()
        .any(|url| url.len() > MAX_ALLOWED_EXTERNAL_CONTENT_SOURCE_URL_LENGTH)
    {
        return Err(format!(
            "allowed_external_content_source_urls entry length should not exceed {MAX_ALLOWED_EXTERNAL_CONTENT_SOURCE_URL_LENGTH}"
        ));
    }

    Ok(())
}

/// Refuses an EVM token whose contract address is not `0x` followed by 40 hex digits (see
/// [`shared::types::custom_token::ErcTokenId::is_hex_address`]).
fn validate_erc_token_address(token: &CustomToken) -> Result<(), String> {
    let (Token::Erc20(erc_token)
    | Token::Erc721(erc_token)
    | Token::Erc1155(erc_token)
    | Token::Erc4626(erc_token)) = &token.token
    else {
        return Ok(());
    };

    if erc_token.token_address.is_hex_address() {
        Ok(())
    } else {
        Err("token_address should be 0x followed by 40 hex digits".to_string())
    }
}

/// Checks `tokens`, merges them into the caller's list and records their activity.
fn save_custom_tokens(tokens: Vec<CustomToken>) -> Result<(), String> {
    if tokens.len() > MAX_TOKEN_LIST_LENGTH {
        return Err(format!(
            "Token list length should not exceed {MAX_TOKEN_LIST_LENGTH}"
        ));
    }

    for token in &tokens {
        validate_allowed_external_content_source_urls(token)?;
        validate_erc_token_address(token)?;
    }

    let stored_principal = StoredPrincipal(msg_caller());

    mutate_state(|s| {
        token::add_to_user_token(
            stored_principal,
            &mut s.custom_token,
            &tokens,
            |t: &CustomToken| CustomTokenId::from(&t.token),
            token::validate_allowed_external_content_source_url_total,
        )
    })?;

    let ids: Vec<TokenId> = tokens
        .into_iter()
        .map(|CustomToken { token, .. }| TokenId::from(&token))
        .collect();

    exchange::record_token_activity(msg_caller(), &ids, time());

    Ok(())
}

/// Add or update custom token for the user.
#[update(guard = "caller_is_registered_user", manual_reply = true)]
pub fn set_custom_token(token: CustomToken) {
    check_rate_limit(&CUSTOM_TOKEN_WRITE_RATE_LIMITER);

    reply_or_reject(save_custom_tokens(vec![token]));
}

#[update(guard = "caller_is_registered_user", manual_reply = true)]
pub fn set_many_custom_tokens(tokens: Vec<CustomToken>) {
    check_rate_limit(&CUSTOM_TOKEN_WRITE_RATE_LIMITER);

    reply_or_reject(save_custom_tokens(tokens));
}

/// Remove custom token for the user.
#[update(guard = "caller_is_registered_user")]
pub fn remove_custom_token(token: CustomToken) {
    check_rate_limit(&CUSTOM_TOKEN_WRITE_RATE_LIMITER);

    let CustomToken { token, .. } = token;

    let stored_principal = StoredPrincipal(msg_caller());

    mutate_state(|s| {
        let find = |t: &CustomToken| -> bool {
            CustomTokenId::from(&t.token) == CustomTokenId::from(&token)
        };

        token::remove_from_user_token(stored_principal, &mut s.custom_token, &find);
    });
}

/// List the custom tokens for the calling user.
///
/// Note: This method was previously exposed as a *query* but is now an *update*
/// call. The change is intentional and breaking: `list_custom_tokens` now tracks
/// token activity by calling `record_token_activity`, which mutates canister state.
/// Because queries must not modify state on the IC, this function must be an
/// update, not a query.
///
/// Implications for callers:
/// - This call now participates in consensus and may have higher latency than a query.
/// - It consumes cycles as an update call.
/// - Integrations that previously relied on query semantics must be updated to invoke this as an
///   update method.
#[update(guard = "caller_is_registered_user")]
#[must_use]
pub fn list_custom_tokens() -> Vec<CustomToken> {
    check_rate_limit(&LIST_CUSTOM_TOKENS_RATE_LIMITER);

    let stored_principal = StoredPrincipal(msg_caller());

    let mut tokens = read_state(|s| s.custom_token.get(&stored_principal).unwrap_or_default().0);
    // A list stored before the bound can hold more until the cleanup reaches it, and its whole
    // reply could pass 2 MiB. The stored list is left to the cleanup.
    token::strip_entries_above_bound(&mut tokens);

    if !tokens.is_empty() {
        let ids: Vec<TokenId> = tokens.iter().map(|t| TokenId::from(&t.token)).collect();

        exchange::record_token_activity(msg_caller(), &ids, time());
    }

    tokens
}

#[cfg(test)]
mod tests {
    use candid::{encode_one, Principal};
    use shared::{
        ingress::MAX_INGRESS_ARG_BYTES,
        types::custom_token::{CustomToken, IcrcToken, Token, TokenSection},
    };

    use super::{
        MAX_ALLOWED_EXTERNAL_CONTENT_SOURCE_URLS, MAX_ALLOWED_EXTERNAL_CONTENT_SOURCE_URL_LENGTH,
    };

    /// Message inspection refuses a `set_custom_token` or `set_many_custom_tokens` argument above
    /// `MAX_INGRESS_ARG_BYTES` before the canister decodes it, so the largest token the validation
    /// accepts has to fit, alone and as a list of one: the frontend splits a list until each call
    /// fits, down to a single token. The URLs make up almost all of it.
    #[test]
    fn the_largest_valid_custom_token_fits_the_ingress_cap() {
        let token = CustomToken {
            token: Token::Icrc(IcrcToken {
                ledger_id: Principal::from_slice(&[1; 29]),
                index_id: Some(Principal::from_slice(&[2; 29])),
            }),
            enabled: true,
            version: Some(u64::MAX),
            section: Some(TokenSection::Spam),
            allow_external_content_source: Some(true),
            allowed_external_content_source_urls: Some(vec![
                "a".repeat(
                    MAX_ALLOWED_EXTERNAL_CONTENT_SOURCE_URL_LENGTH
                );
                MAX_ALLOWED_EXTERNAL_CONTENT_SOURCE_URLS
            ]),
        };

        let bytes = encode_one(&token).unwrap().len();
        assert!(
            bytes <= MAX_INGRESS_ARG_BYTES,
            "The largest valid custom token encodes to {bytes} bytes, above the ingress cap of {MAX_INGRESS_ARG_BYTES}."
        );

        let list_bytes = encode_one(vec![token]).unwrap().len();
        assert!(
            list_bytes <= MAX_INGRESS_ARG_BYTES,
            "A list of only the largest valid custom token encodes to {list_bytes} bytes, above the ingress cap of {MAX_INGRESS_ARG_BYTES}."
        );
    }
}
