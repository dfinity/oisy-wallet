use candid::{CandidType, Deserialize};
use ic_stable_structures::StableBTreeMap;
use shared::types::{custom_token::CustomToken, TokenVersion};

use crate::types::{Candid, StoredPrincipal, VMem};

pub const MAX_TOKEN_LIST_LENGTH: usize = 1000;

/// Most bytes the [`CustomToken::allowed_external_content_source_urls`] entries of one user's
/// custom tokens may hold together.
///
/// The limits on each token's entries apply on top of this bound for the whole list. With it the
/// largest list stays a small multiple of one without entries, and its reply stays well below
/// 2 MiB.
pub const MAX_EXTERNAL_CONTENT_SOURCE_URL_BYTES_PER_USER: usize = 64 * 1024;

/// The bytes of all [`CustomToken::allowed_external_content_source_urls`] entries in `tokens`.
#[must_use]
pub fn external_content_source_url_bytes(tokens: &[CustomToken]) -> usize {
    tokens
        .iter()
        .filter_map(|token| token.allowed_external_content_source_urls.as_ref())
        .flatten()
        .map(String::len)
        .sum()
}

/// Adds `incoming` to the caller's list, or updates the entries with the same id.
///
/// `check_list` sees the whole list as it will be written and traps to turn it down.
pub fn add_to_user_token<T, Id, F, C>(
    stored_principal: StoredPrincipal,
    user_token: &mut StableBTreeMap<StoredPrincipal, Candid<Vec<T>>, VMem>,
    incoming: &[T],
    id_of: F,
    check_list: C,
) where
    T: for<'de> Deserialize<'de> + CandidType + Clone + TokenVersion,
    Id: Eq,
    F: Fn(&T) -> Id,
    C: FnOnce(&[T]),
{
    let Candid(mut tokens) = user_token.get(&stored_principal).unwrap_or_default();

    // Pre-allocate for bulk additions
    tokens.reserve(incoming.len());

    for token in incoming {
        let id = id_of(token);

        if let Some(slot) = tokens.iter_mut().find(|t| id_of(*t) == id) {
            if token.get_version() == slot.get_version() {
                *slot = token.with_incremented_version();
            } else {
                ic_cdk::trap(format!(
                    "Version mismatch, token update not allowed. Existing token: {slot:?}, New token: {token:?}"
                ));
            }
        } else {
            if tokens.len() == MAX_TOKEN_LIST_LENGTH {
                ic_cdk::trap(format!(
                    "Token list length should not exceed {MAX_TOKEN_LIST_LENGTH}"
                ));
            }
            tokens.push(token.with_initial_version());
        }
    }

    check_list(&tokens);

    user_token.insert(stored_principal, Candid(tokens));
}

pub fn remove_from_user_token<T>(
    stored_principal: StoredPrincipal,
    user_token: &mut StableBTreeMap<StoredPrincipal, Candid<Vec<T>>, VMem>,
    find: &dyn Fn(&T) -> bool,
) where
    T: for<'a> Deserialize<'a> + CandidType,
{
    match user_token.get(&stored_principal) {
        None => (),
        Some(Candid(mut tokens)) => {
            if let Some(p) = tokens.iter().position(find) {
                tokens.swap_remove(p);
                user_token.insert(stored_principal, Candid(tokens));
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use candid::Principal;
    use pretty_assertions::assert_eq;
    use shared::types::{
        custom_token::{CustomTokenId, IcrcToken, SplToken, SplTokenId, Token, TokenSection},
        MAX_SYMBOL_LENGTH,
    };

    use super::*;
    use crate::state::{mutate_state, read_state};

    fn icrc_token(seed: u8, urls: Option<Vec<String>>) -> CustomToken {
        CustomToken {
            token: Token::Icrc(IcrcToken {
                ledger_id: Principal::from_slice(&[seed, 1]),
                index_id: None,
            }),
            enabled: true,
            version: None,
            section: None,
            allow_external_content_source: None,
            allowed_external_content_source_urls: urls,
        }
    }

    fn id_of(token: &CustomToken) -> CustomTokenId {
        CustomTokenId::from(&token.token)
    }

    #[test]
    fn counts_the_bytes_of_every_entry_of_every_token() {
        let tokens = [
            icrc_token(1, None),
            icrc_token(2, Some(vec![])),
            icrc_token(3, Some(vec!["ab".to_string(), "cde".to_string()])),
            icrc_token(4, Some(vec![String::new(), "fghi".to_string()])),
        ];

        assert_eq!(external_content_source_url_bytes(&tokens), 9);
        assert_eq!(external_content_source_url_bytes(&[]), 0);
    }

    #[test]
    fn the_largest_list_within_the_bounds_stays_well_below_one_reply() {
        // The largest token without entries is a Solana token with the longest address and a
        // symbol of four-byte characters. Each token holds the most entries, and together they
        // hold the most bytes.
        let entry_bytes = MAX_EXTERNAL_CONTENT_SOURCE_URL_BYTES_PER_USER / MAX_TOKEN_LIST_LENGTH;
        let mut entries = vec![String::new(); 19];
        entries.push("a".repeat(entry_bytes));
        let token = CustomToken {
            token: Token::SplMainnet(SplToken {
                token_address: SplTokenId("1".repeat(44)),
                symbol: Some("\u{1F600}".repeat(MAX_SYMBOL_LENGTH)),
                decimals: Some(u8::MAX),
            }),
            enabled: true,
            version: Some(u64::MAX),
            section: Some(TokenSection::Spam),
            allow_external_content_source: Some(true),
            allowed_external_content_source_urls: Some(entries),
        };
        let tokens = vec![token; MAX_TOKEN_LIST_LENGTH];
        assert!(
            external_content_source_url_bytes(&tokens)
                <= MAX_EXTERNAL_CONTENT_SOURCE_URL_BYTES_PER_USER
        );

        let encoded = candid::encode_one(&tokens).expect("the list encodes");

        assert!(
            encoded.len() < 512 * 1024,
            "{} bytes, a quarter of a reply is 524288",
            encoded.len()
        );
    }

    #[test]
    fn the_list_check_sees_the_stored_and_the_incoming_tokens_together() {
        let principal = StoredPrincipal(Principal::from_slice(&[9]));
        let stored = icrc_token(1, Some(vec!["https://a.example".to_string()]));
        mutate_state(|s| {
            add_to_user_token(
                principal,
                &mut s.custom_token,
                std::slice::from_ref(&stored),
                id_of,
                |_| (),
            );
        });

        let mut seen = Vec::new();
        let updated = CustomToken {
            enabled: false,
            version: Some(1),
            ..stored.clone()
        };
        let added = icrc_token(2, Some(vec!["https://b.example".to_string()]));
        mutate_state(|s| {
            add_to_user_token(
                principal,
                &mut s.custom_token,
                &[updated, added.clone()],
                id_of,
                |tokens: &[CustomToken]| seen = tokens.to_vec(),
            );
        });

        let expected = vec![
            CustomToken {
                enabled: false,
                version: Some(2),
                ..stored
            },
            CustomToken {
                version: Some(1),
                ..added
            },
        ];
        assert_eq!(seen, expected);
        assert_eq!(
            read_state(|s| s.custom_token.get(&principal).map(|tokens| tokens.0)),
            Some(expected)
        );
    }
}
