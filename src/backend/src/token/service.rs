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

/// Turns down `tokens`, a user's whole list as it would be written, when they hold more than
/// [`MAX_EXTERNAL_CONTENT_SOURCE_URL_BYTES_PER_USER`] bytes of
/// [`CustomToken::allowed_external_content_source_urls`] entries. Passed as the list check of
/// [`add_to_user_token`].
///
/// # Errors
///
/// Returns an error when the entries pass the bound.
pub fn validate_allowed_external_content_source_url_total(
    tokens: &[CustomToken],
) -> Result<(), String> {
    if external_content_source_url_bytes(tokens) > MAX_EXTERNAL_CONTENT_SOURCE_URL_BYTES_PER_USER {
        return Err(format!(
            "allowed_external_content_source_urls of all custom tokens should not exceed {MAX_EXTERNAL_CONTENT_SOURCE_URL_BYTES_PER_USER} bytes"
        ));
    }
    Ok(())
}

/// Drops the [`CustomToken::allowed_external_content_source_urls`] entries of every token in
/// `tokens` when they hold more than [`MAX_EXTERNAL_CONTENT_SOURCE_URL_BYTES_PER_USER`] bytes
/// together. The tokens and their versions stay. Returns whether it dropped them.
pub fn strip_entries_above_bound(tokens: &mut [CustomToken]) -> bool {
    if external_content_source_url_bytes(tokens) <= MAX_EXTERNAL_CONTENT_SOURCE_URL_BYTES_PER_USER {
        return false;
    }

    for token in tokens.iter_mut() {
        token.allowed_external_content_source_urls = None;
    }

    true
}

/// Adds `incoming` to the caller's list, or updates the entries with the same id.
///
/// `check_list` sees the whole list as it will be written and returns an error to turn it down.
///
/// # Errors
///
/// Returns an error, and writes nothing, when an update carries another version than the stored
/// entry, when the list would pass [`MAX_TOKEN_LIST_LENGTH`], or when `check_list` turns the list
/// down.
pub fn add_to_user_token<T, Id, F, C>(
    stored_principal: StoredPrincipal,
    user_token: &mut StableBTreeMap<StoredPrincipal, Candid<Vec<T>>, VMem>,
    incoming: &[T],
    id_of: F,
    check_list: C,
) -> Result<(), String>
where
    T: for<'de> Deserialize<'de> + CandidType + Clone + TokenVersion,
    Id: Eq,
    F: Fn(&T) -> Id,
    C: FnOnce(&[T]) -> Result<(), String>,
{
    let Candid(mut tokens) = user_token.get(&stored_principal).unwrap_or_default();

    // Pre-allocate for bulk additions
    tokens.reserve(incoming.len());

    for token in incoming {
        let id = id_of(token);

        if let Some(slot) = tokens.iter_mut().find(|t| id_of(*t) == id) {
            if token.get_version() != slot.get_version() {
                return Err(format!(
                    "Version mismatch, token update not allowed. Existing token: {slot:?}, New token: {token:?}"
                ));
            }
            *slot = token.with_incremented_version();
        } else {
            if tokens.len() == MAX_TOKEN_LIST_LENGTH {
                return Err(format!(
                    "Token list length should not exceed {MAX_TOKEN_LIST_LENGTH}"
                ));
            }
            tokens.push(token.with_initial_version());
        }
    }

    check_list(&tokens)?;

    user_token.insert(stored_principal, Candid(tokens));

    Ok(())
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
    fn strips_the_entries_of_a_list_above_the_bound_and_keeps_its_tokens() {
        let half = MAX_EXTERNAL_CONTENT_SOURCE_URL_BYTES_PER_USER / 2;
        let mut tokens = vec![
            CustomToken {
                version: Some(3),
                ..icrc_token(1, Some(vec!["a".repeat(half + 1)]))
            },
            icrc_token(2, Some(vec!["b".repeat(half)])),
        ];

        assert!(strip_entries_above_bound(&mut tokens));
        assert_eq!(
            tokens,
            vec![
                CustomToken {
                    version: Some(3),
                    ..icrc_token(1, None)
                },
                icrc_token(2, None),
            ]
        );
    }

    #[test]
    fn leaves_a_list_at_the_bound_as_it_is() {
        let half = MAX_EXTERNAL_CONTENT_SOURCE_URL_BYTES_PER_USER / 2;
        let list = vec![
            icrc_token(1, Some(vec!["a".repeat(half)])),
            icrc_token(2, Some(vec!["b".repeat(half)])),
        ];
        let mut tokens = list.clone();

        assert!(!strip_entries_above_bound(&mut tokens));
        assert_eq!(tokens, list);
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
        const TWO_BYTE_LENGTH_THRESHOLD: usize = 128;
        let mut url_bytes_left = MAX_EXTERNAL_CONTENT_SOURCE_URL_BYTES_PER_USER;
        let tokens: Vec<_> = (0..MAX_TOKEN_LIST_LENGTH)
            .map(|index| {
                let mut mint = [u8::MAX; 32];
                let suffix = u32::try_from(index).expect("token index fits in u32");
                mint[28..].copy_from_slice(&suffix.to_be_bytes());

                let entries = (0..20)
                    .map(|_| {
                        let len = url_bytes_left.min(TWO_BYTE_LENGTH_THRESHOLD);
                        url_bytes_left -= len;
                        "a".repeat(len)
                    })
                    .collect();

                CustomToken {
                    token: Token::SplMainnet(SplToken {
                        token_address: SplTokenId(bs58::encode(mint).into_string()),
                        symbol: Some("\u{1F600}".repeat(MAX_SYMBOL_LENGTH)),
                        decimals: Some(u8::MAX),
                    }),
                    enabled: true,
                    version: Some(u64::MAX),
                    section: Some(TokenSection::Spam),
                    allow_external_content_source: Some(true),
                    allowed_external_content_source_urls: Some(entries),
                }
            })
            .collect();
        assert_eq!(
            external_content_source_url_bytes(&tokens),
            MAX_EXTERNAL_CONTENT_SOURCE_URL_BYTES_PER_USER
        );

        let encoded = candid::encode_one(&tokens).expect("the list encodes");

        assert!(
            encoded.len() < 512 * 1024,
            "{} bytes, a quarter of a reply is 524288",
            encoded.len()
        );
    }

    fn stored_list(principal: StoredPrincipal) -> Option<Vec<CustomToken>> {
        read_state(|s| s.custom_token.get(&principal).map(|tokens| tokens.0))
    }

    fn add(
        principal: StoredPrincipal,
        incoming: &[CustomToken],
        check_list: impl FnOnce(&[CustomToken]) -> Result<(), String>,
    ) -> Result<(), String> {
        mutate_state(|s| {
            add_to_user_token(principal, &mut s.custom_token, incoming, id_of, check_list)
        })
    }

    #[test]
    fn the_list_check_sees_the_stored_and_the_incoming_tokens_together() {
        let principal = StoredPrincipal(Principal::from_slice(&[9]));
        let stored = icrc_token(1, Some(vec!["https://a.example".to_string()]));
        assert_eq!(
            add(principal, std::slice::from_ref(&stored), |_| Ok(())),
            Ok(())
        );

        let mut seen = Vec::new();
        let updated = CustomToken {
            enabled: false,
            version: Some(1),
            ..stored.clone()
        };
        let added = icrc_token(2, Some(vec!["https://b.example".to_string()]));
        let result = add(principal, &[updated, added.clone()], |tokens| {
            seen = tokens.to_vec();
            Ok(())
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
        assert_eq!(result, Ok(()));
        assert_eq!(seen, expected);
        assert_eq!(stored_list(principal), Some(expected));
    }

    #[test]
    fn a_list_the_check_turns_down_is_not_written() {
        let principal = StoredPrincipal(Principal::from_slice(&[9]));
        let stored = icrc_token(1, None);
        assert_eq!(
            add(principal, std::slice::from_ref(&stored), |_| Ok(())),
            Ok(())
        );

        let result = add(principal, &[icrc_token(2, None)], |_| {
            Err("too large".to_string())
        });

        assert_eq!(result, Err("too large".to_string()));
        assert_eq!(
            stored_list(principal),
            Some(vec![CustomToken {
                version: Some(1),
                ..stored
            }])
        );
    }

    #[test]
    fn an_update_with_another_version_is_refused_and_nothing_is_written() {
        let principal = StoredPrincipal(Principal::from_slice(&[9]));
        let stored = icrc_token(1, None);
        assert_eq!(
            add(principal, std::slice::from_ref(&stored), |_| Ok(())),
            Ok(())
        );

        // The new token comes first, so a write of the partly merged list would keep it.
        let stale = CustomToken {
            enabled: false,
            version: Some(7),
            ..stored.clone()
        };
        let result = add(principal, &[icrc_token(2, None), stale], |_| Ok(()));

        assert!(result.is_err_and(|e| e.starts_with("Version mismatch")));
        assert_eq!(
            stored_list(principal),
            Some(vec![CustomToken {
                version: Some(1),
                ..stored
            }])
        );
    }
}
