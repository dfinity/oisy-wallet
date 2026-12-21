//! Trims the stored address books that hold more than [`MAX_CONTACTS_BYTES_PER_USER`].
//!
//! New writes are checked against the bound, but address books written before it may hold more.
//! This goes through every address book in timer batches after an upgrade. An address book above
//! the bound keeps its contacts in ID order for as long as they fit within it; the contacts after
//! them are dropped together with their images.
//!
//! TODO: remove this module and its start in `post_upgrade` only after every upgraded canister
//! has logged cleanup completion. An upgrade can interrupt the timer before it visits every
//! address book.

use std::{ops::Bound, time::Duration};

use ic_cdk_timers::set_timer;
use shared::types::contact::{contact_bytes, MAX_CONTACTS_BYTES_PER_USER};

use crate::{
    state::{mutate_state, State},
    types::{storable::ContactImageKey, Candid, StoredPrincipal},
};

/// Instructions a batch may use before the remaining address books wait for the next batch.
///
/// A timer message may use 40B instructions, so the headroom above this budget leaves room for the
/// largest address book a batch may end on.
const BATCH_INSTRUCTION_BUDGET: u64 = 2_000_000_000;

/// Pause between batches, so that the cleanup leaves room for other messages.
const BATCH_INTERVAL: Duration = Duration::from_secs(1);

/// What the cleanup has trimmed.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
struct Trimmed {
    address_books: usize,
    contacts: usize,
}

/// Starts the cleanup from the first address book.
pub(crate) fn start_size_cleanup() {
    schedule_batch(None, Trimmed::default());
}

fn schedule_batch(after: Option<StoredPrincipal>, trimmed_so_far: Trimmed) {
    let delay = if after.is_none() {
        Duration::ZERO
    } else {
        BATCH_INTERVAL
    };

    set_timer(delay, async move {
        let (next, trimmed) = mutate_state(|s| {
            trim_batch(s, after, || {
                ic_cdk::api::instruction_counter() < BATCH_INSTRUCTION_BUDGET
            })
        });
        let trimmed_so_far = Trimmed {
            address_books: trimmed_so_far.address_books + trimmed.address_books,
            contacts: trimmed_so_far.contacts + trimmed.contacts,
        };

        match next {
            Some(after) => schedule_batch(Some(after), trimmed_so_far),
            None => ic_cdk::println!(
                "Trimmed {} address books to the size bound, dropping {} contacts",
                trimmed_so_far.address_books,
                trimmed_so_far.contacts
            ),
        }
    });
}

/// Trims the address books that come after `after`, one at a time, for as long as
/// `within_budget` holds, and always at least one, so that every batch makes progress.
///
/// Returns the owner of the last address book visited while address books remain, or `None` once
/// all of them are done, together with what was trimmed.
fn trim_batch(
    s: &mut State,
    mut after: Option<StoredPrincipal>,
    mut within_budget: impl FnMut() -> bool,
) -> (Option<StoredPrincipal>, Trimmed) {
    let mut trimmed = Trimmed::default();

    loop {
        let next = match after {
            Some(after) => s
                .contact
                .keys_range((Bound::Excluded(after), Bound::Unbounded))
                .next(),
            None => s.contact.keys().next(),
        };
        let Some(owner) = next else {
            return (None, trimmed);
        };

        let dropped = trim_to_bound(s, owner);
        if dropped > 0 {
            trimmed.address_books += 1;
            trimmed.contacts += dropped;
        }
        after = Some(owner);

        if !within_budget() {
            return (after, trimmed);
        }
    }
}

/// Keeps the owner's contacts in ID order for as long as they fit within the bound, and drops the
/// contacts after them together with their images. An address book within the bound is left as it
/// is.
///
/// Returns the number of contacts dropped.
fn trim_to_bound(s: &mut State, owner: StoredPrincipal) -> usize {
    let Some(Candid(mut stored_contacts)) = s.contact.get(&owner) else {
        return 0;
    };

    let mut kept_bytes: usize = 0;
    let first_dropped = stored_contacts.contacts.iter().find_map(|(id, contact)| {
        kept_bytes = kept_bytes.saturating_add(contact_bytes(contact));
        (kept_bytes > MAX_CONTACTS_BYTES_PER_USER).then_some(*id)
    });
    let Some(first_dropped) = first_dropped else {
        return 0;
    };

    let dropped = stored_contacts.contacts.split_off(&first_dropped);
    for id in dropped.keys() {
        s.contact_image.remove(&ContactImageKey(owner, *id));
    }
    s.contact.insert(owner, Candid(stored_contacts));

    dropped.len()
}

#[cfg(test)]
mod tests {
    use candid::Principal;
    use pretty_assertions::assert_eq;
    use serde_bytes::ByteBuf;
    use shared::types::{
        account::{SolPrincipal, TokenAccountId},
        contact::{
            contacts_bytes, Contact, ContactAddressData, ContactImage, ImageMimeType,
            StoredContacts,
        },
    };

    use super::*;
    use crate::state::read_state;

    fn owner(seed: u8) -> StoredPrincipal {
        StoredPrincipal(Principal::from_slice(&[seed]))
    }

    /// A contact at the limits of one contact: a 100-character name and 40 addresses of 128
    /// characters, each with a 50-character label.
    fn contact_at_the_limits(id: u64) -> Contact {
        Contact {
            id,
            name: format!("{id:0>100}"),
            addresses: (0..40)
                .map(|index| ContactAddressData {
                    token_account_id: TokenAccountId::Sol(SolPrincipal(format!("{index:0>128}"))),
                    label: Some(format!("{index:0>50}")),
                })
                .collect(),
            update_timestamp_ns: 0,
            image: None,
        }
    }

    fn book(ids: impl IntoIterator<Item = u64>) -> StoredContacts {
        StoredContacts {
            contacts: ids
                .into_iter()
                .map(|id| (id, contact_at_the_limits(id)))
                .collect(),
            update_timestamp_ns: 7,
        }
    }

    /// Enough contacts at the limits to pass the bound.
    fn book_above_bound() -> StoredContacts {
        book(0..80)
    }

    /// Writes the address book as one written before the bound: storing does not check it.
    fn store(owner: StoredPrincipal, stored_contacts: &StoredContacts) {
        mutate_state(|s| {
            s.contact.insert(owner, Candid(stored_contacts.clone()));
        });
    }

    fn stored(owner: StoredPrincipal) -> Option<StoredContacts> {
        read_state(|s| {
            s.contact
                .get(&owner)
                .map(|stored_contacts| stored_contacts.0)
        })
    }

    fn store_image(owner: StoredPrincipal, id: u64) {
        mutate_state(|s| {
            s.contact_image.insert(
                ContactImageKey(owner, id),
                Candid(ContactImage {
                    data: ByteBuf::from(vec![0x89, 0x50, 0x4E, 0x47]),
                    mime_type: ImageMimeType::Png,
                }),
            );
        });
    }

    fn has_image(owner: StoredPrincipal, id: u64) -> bool {
        read_state(|s| s.contact_image.contains_key(&ContactImageKey(owner, id)))
    }

    /// `stored_contacts` as the cleanup leaves it: the contacts that fit, in ID order.
    fn trimmed(stored_contacts: &StoredContacts) -> StoredContacts {
        let mut kept = StoredContacts {
            contacts: std::collections::BTreeMap::new(),
            update_timestamp_ns: stored_contacts.update_timestamp_ns,
        };
        for (id, contact) in &stored_contacts.contacts {
            kept.contacts.insert(*id, contact.clone());
            if contacts_bytes(&kept) > MAX_CONTACTS_BYTES_PER_USER {
                kept.contacts.remove(id);
                break;
            }
        }
        kept
    }

    #[test]
    fn the_test_address_book_is_above_the_bound() {
        assert!(contacts_bytes(&book_above_bound()) > MAX_CONTACTS_BYTES_PER_USER);
    }

    #[test]
    fn keeps_the_contacts_that_fit_in_id_order_and_drops_the_rest_with_their_images() {
        let o = owner(1);
        let stored_contacts = book_above_bound();
        store(o, &stored_contacts);
        store_image(o, 0);
        store_image(o, 79);

        let expected = trimmed(&stored_contacts);
        let dropped = stored_contacts.contacts.len() - expected.contacts.len();
        assert!(dropped > 0);

        let result = mutate_state(|s| trim_batch(s, None, || true));

        assert_eq!(
            result,
            (
                None,
                Trimmed {
                    address_books: 1,
                    contacts: dropped,
                }
            )
        );
        let after = stored(o).expect("the address book stays");
        assert_eq!(after, expected);
        assert!(contacts_bytes(&after) <= MAX_CONTACTS_BYTES_PER_USER);
        assert!(has_image(o, 0), "a kept contact keeps its image");
        assert!(!has_image(o, 79), "a dropped contact loses its image");
    }

    #[test]
    fn leaves_address_books_within_the_bound_as_they_are() {
        let within = owner(1);
        let empty = owner(2);
        let within_contacts = trimmed(&book_above_bound());
        let empty_contacts = book([]);
        store(within, &within_contacts);
        store(empty, &empty_contacts);
        let last_id = *within_contacts
            .contacts
            .keys()
            .last()
            .expect("the address book holds contacts");
        store_image(within, last_id);

        let result = mutate_state(|s| trim_batch(s, None, || true));

        assert_eq!(result, (None, Trimmed::default()));
        assert_eq!(stored(within), Some(within_contacts));
        assert_eq!(stored(empty), Some(empty_contacts));
        assert!(has_image(within, last_id));
    }

    #[test]
    fn leaves_the_images_of_other_owners_as_they_are() {
        let above = owner(1);
        let other = owner(2);
        store(above, &book_above_bound());
        store(other, &book([79]));
        store_image(other, 79);

        mutate_state(|s| trim_batch(s, None, || true));

        assert!(has_image(other, 79));
    }

    #[test]
    fn resumes_after_the_last_address_book_of_a_batch() {
        let owners = [owner(1), owner(2), owner(3)];
        for o in owners {
            store(o, &book_above_bound());
        }

        // A spent budget still trims one address book per batch.
        let mut after = None;
        let mut batches = 0;
        let mut address_books = 0;
        loop {
            let (next, batch_trimmed) = mutate_state(|s| trim_batch(s, after, || false));
            batches += 1;
            address_books += batch_trimmed.address_books;
            match next {
                Some(next) => after = Some(next),
                None => break,
            }
        }

        assert_eq!((batches, address_books), (4, 3));
        for o in owners {
            assert_eq!(stored(o), Some(trimmed(&book_above_bound())));
        }
    }

    #[test]
    fn running_again_changes_nothing() {
        let o = owner(1);
        store(o, &book_above_bound());
        mutate_state(|s| trim_batch(s, None, || true));

        let result = mutate_state(|s| trim_batch(s, None, || true));

        assert_eq!(result, (None, Trimmed::default()));
        assert_eq!(stored(o), Some(trimmed(&book_above_bound())));
    }

    #[test]
    fn finishes_at_once_without_address_books() {
        let result = mutate_state(|s| trim_batch(s, None, || true));

        assert_eq!(result, (None, Trimmed::default()));
    }
}
