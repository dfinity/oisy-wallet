//! Drops the [`CustomToken::allowed_external_content_source_urls`] entries of the stored custom
//! token lists that hold more than [`MAX_EXTERNAL_CONTENT_SOURCE_URL_BYTES_PER_USER`] bytes of
//! them.
//!
//! New lists are checked against the bound when they are written, but lists written before it may
//! still hold more. This goes through every list in timer batches after an upgrade. A list keeps
//! its tokens and their versions; only the URL entries go, no matter which caller added them.
//! The wallet can write back existing entries when saving other token preferences.
//!
//! TODO: remove this module and its start in `post_upgrade` only after every upgraded canister
//! has logged cleanup completion. An upgrade can interrupt the timer before it visits every list.

use std::{ops::Bound, time::Duration};

use ic_cdk_timers::set_timer;
#[cfg(doc)]
use shared::types::custom_token::CustomToken;

use super::service::strip_entries_above_bound;
#[cfg(doc)]
use super::service::MAX_EXTERNAL_CONTENT_SOURCE_URL_BYTES_PER_USER;
use crate::{
    state::{mutate_state, State},
    types::{Candid, StoredPrincipal},
};

/// Instructions a batch may use before the remaining lists wait for the next batch.
///
/// A timer message may use 40B instructions, so the headroom above this budget leaves room for the
/// largest list a batch may end on.
const BATCH_INSTRUCTION_BUDGET: u64 = 2_000_000_000;

/// Pause between batches, so that the cleanup leaves room for other messages.
const BATCH_INTERVAL: Duration = Duration::from_secs(1);

/// Starts the cleanup from the first list.
pub(crate) fn start_external_content_source_url_cleanup() {
    schedule_batch(None, 0);
}

fn schedule_batch(after: Option<StoredPrincipal>, cleaned_so_far: usize) {
    let delay = if after.is_none() {
        Duration::ZERO
    } else {
        BATCH_INTERVAL
    };

    set_timer(delay, async move {
        let (next, cleaned) = mutate_state(|s| {
            clean_batch(s, after, || {
                ic_cdk::api::instruction_counter() < BATCH_INSTRUCTION_BUDGET
            })
        });
        let cleaned_so_far = cleaned_so_far + cleaned;

        match next {
            Some(after) => schedule_batch(Some(after), cleaned_so_far),
            None => ic_cdk::println!(
                "Dropped external content source URLs from {cleaned_so_far} custom token lists"
            ),
        }
    });
}

/// Cleans the lists that come after `after`, one at a time, for as long as `within_budget` holds,
/// and always at least one, so that every batch makes progress.
///
/// Returns the owner of the last list cleaned while lists remain, or `None` once all of them are
/// done, together with the number of lists that changed.
fn clean_batch(
    s: &mut State,
    mut after: Option<StoredPrincipal>,
    mut within_budget: impl FnMut() -> bool,
) -> (Option<StoredPrincipal>, usize) {
    let mut cleaned = 0;

    loop {
        let next = match after {
            Some(after) => s
                .custom_token
                .keys_range((Bound::Excluded(after), Bound::Unbounded))
                .next(),
            None => s.custom_token.keys().next(),
        };
        let Some(owner) = next else {
            return (None, cleaned);
        };

        if drop_entries_above_bound(s, owner) {
            cleaned += 1;
        }
        after = Some(owner);

        if !within_budget() {
            return (after, cleaned);
        }
    }
}

/// Drops every [`CustomToken::allowed_external_content_source_urls`] entry of the list when the
/// list holds more than the bound, and writes it back under the same owner. A list within the
/// bound is left as it is.
fn drop_entries_above_bound(s: &mut State, owner: StoredPrincipal) -> bool {
    let Some(Candid(mut tokens)) = s.custom_token.get(&owner) else {
        return false;
    };
    if !strip_entries_above_bound(&mut tokens) {
        return false;
    }

    s.custom_token.insert(owner, Candid(tokens));
    true
}

#[cfg(test)]
mod tests {
    use candid::Principal;
    use pretty_assertions::assert_eq;
    use shared::types::custom_token::{CustomToken, IcrcToken, Token};

    use super::*;
    use crate::{
        state::read_state,
        token::service::{
            external_content_source_url_bytes, MAX_EXTERNAL_CONTENT_SOURCE_URL_BYTES_PER_USER,
        },
    };

    fn owner(seed: u8) -> StoredPrincipal {
        StoredPrincipal(Principal::from_slice(&[seed]))
    }

    fn token(seed: u8, urls: Option<Vec<String>>) -> CustomToken {
        CustomToken {
            token: Token::Icrc(IcrcToken {
                ledger_id: Principal::from_slice(&[seed, 1]),
                index_id: None,
            }),
            enabled: true,
            version: Some(7),
            section: None,
            allow_external_content_source: Some(true),
            allowed_external_content_source_urls: urls,
        }
    }

    /// Twenty entries of 2,048 bytes: the most one token may hold.
    fn full_urls() -> Vec<String> {
        vec!["a".repeat(2_048); 20]
    }

    /// Enough tokens with [`full_urls`] to pass the bound.
    fn list_above_bound() -> Vec<CustomToken> {
        (0..2).map(|seed| token(seed, Some(full_urls()))).collect()
    }

    /// Writes the list as one written before the bound: storing does not check it.
    fn store(owner: StoredPrincipal, tokens: &[CustomToken]) {
        mutate_state(|s| {
            s.custom_token.insert(owner, Candid(tokens.to_vec()));
        });
    }

    fn stored(owner: StoredPrincipal) -> Option<Vec<CustomToken>> {
        read_state(|s| s.custom_token.get(&owner).map(|tokens| tokens.0))
    }

    fn without_entries(tokens: &[CustomToken]) -> Vec<CustomToken> {
        tokens
            .iter()
            .map(|token| CustomToken {
                allowed_external_content_source_urls: None,
                ..token.clone()
            })
            .collect()
    }

    #[test]
    fn the_test_list_is_above_the_bound() {
        assert!(
            external_content_source_url_bytes(&list_above_bound())
                > MAX_EXTERNAL_CONTENT_SOURCE_URL_BYTES_PER_USER
        );
    }

    #[test]
    fn drops_the_entries_of_a_list_above_the_bound_and_keeps_its_tokens() {
        let o = owner(1);
        let tokens = list_above_bound();
        store(o, &tokens);

        let result = mutate_state(|s| clean_batch(s, None, || true));

        assert_eq!(result, (None, 1));
        assert_eq!(stored(o), Some(without_entries(&tokens)));
    }

    #[test]
    fn leaves_lists_within_the_bound_as_they_are() {
        let at_bound = owner(1);
        let without_urls = owner(2);
        let at_bound_tokens = vec![token(
            1,
            Some(vec![
                "a".repeat(MAX_EXTERNAL_CONTENT_SOURCE_URL_BYTES_PER_USER)
            ]),
        )];
        let without_urls_tokens = vec![token(1, None), token(2, Some(vec![]))];
        store(at_bound, &at_bound_tokens);
        store(without_urls, &without_urls_tokens);

        let result = mutate_state(|s| clean_batch(s, None, || true));

        assert_eq!(result, (None, 0));
        assert_eq!(stored(at_bound), Some(at_bound_tokens));
        assert_eq!(stored(without_urls), Some(without_urls_tokens));
    }

    #[test]
    fn resumes_after_the_last_list_of_a_batch() {
        let owners = [owner(1), owner(2), owner(3)];
        for o in owners {
            store(o, &list_above_bound());
        }

        // A spent budget still cleans one list per batch.
        let mut after = None;
        let mut batches = 0;
        let mut cleaned = 0;
        loop {
            let (next, batch_cleaned) = mutate_state(|s| clean_batch(s, after, || false));
            batches += 1;
            cleaned += batch_cleaned;
            match next {
                Some(next) => after = Some(next),
                None => break,
            }
        }

        assert_eq!((batches, cleaned), (4, 3));
        for o in owners {
            assert_eq!(stored(o), Some(without_entries(&list_above_bound())));
        }
    }

    #[test]
    fn running_again_changes_nothing() {
        let o = owner(1);
        store(o, &list_above_bound());
        mutate_state(|s| clean_batch(s, None, || true));

        let result = mutate_state(|s| clean_batch(s, None, || true));

        assert_eq!(result, (None, 0));
        assert_eq!(stored(o), Some(without_entries(&list_above_bound())));
    }

    #[test]
    fn finishes_at_once_without_lists() {
        let result = mutate_state(|s| clean_batch(s, None, || true));

        assert_eq!(result, (None, 0));
    }
}
