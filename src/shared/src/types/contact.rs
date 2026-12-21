use std::collections::BTreeMap;

use candid::{encode_one, CandidType, Deserialize};
use serde::Deserializer;
use serde_bytes::ByteBuf;

use super::account::TokenAccountId;
// Re-export image size limit used by validation so tests and external modules can reference it
pub use crate::impls::MAX_IMAGE_SIZE_BYTES;
use crate::validate::Validate;

/// Maximum number of contacts per principal
pub const MAX_CONTACTS_PER_USER: usize = 500;

/// The most bytes a principal's contacts may hold together, each contact measured by
/// [`contact_bytes`].
///
/// The limits of a single contact multiply with the number of contacts, and every contact call
/// reads the principal's whole address book, so this bound keeps that read small. It fits 500
/// contacts of about 1 KB each, such as a name and 6 labelled addresses.
pub const MAX_CONTACTS_BYTES_PER_USER: usize = 512 * 1024;

/// Maximum number of images per principal (100)
pub const MAX_IMAGES_PER_PRINCIPAL: usize = 100;

/// Maximum number of contacts per `get_contact_images` call.
///
/// A reply in replicated execution, which a certified call gets, is capped at 2 MiB. 16 images of
/// at most `MAX_IMAGE_SIZE_BYTES` stay well below that.
pub const MAX_CONTACT_IMAGES_PER_CALL: usize = 16;

/// Encoded size up to which `get_contacts_page` fills a page (1.5 MiB).
///
/// The caps allow an address book far larger than the 2 MiB reply of a certified call; the margin
/// covers the reply's own encoding around the contacts.
pub const CONTACTS_PAGE_MAX_BYTES: usize = 1_536 * 1024;

/// Represents the MIME type of image.
#[derive(CandidType, Deserialize, serde::Serialize, Clone, Debug, Eq, PartialEq)]
pub enum ImageMimeType {
    #[serde(rename = "image/jpeg")]
    Jpeg,
    #[serde(rename = "image/png")]
    Png,
    #[serde(rename = "image/gif")]
    Gif,
    #[serde(rename = "image/webp")]
    Webp,
}

impl ImageMimeType {
    /// Returns the MIME type as a string
    #[must_use]
    pub fn as_str(&self) -> &'static str {
        match self {
            ImageMimeType::Jpeg => "image/jpeg",
            ImageMimeType::Png => "image/png",
            ImageMimeType::Gif => "image/gif",
            ImageMimeType::Webp => "image/webp",
        }
    }

    /// Returns a list of all supported MIME types
    #[must_use]
    pub fn supported_types() -> &'static [&'static str] {
        &["image/jpeg", "image/png", "image/gif", "image/webp"]
    }
}

#[derive(CandidType, Deserialize, Clone, Debug, Eq, PartialEq)]
#[serde(remote = "Self")]
pub struct Contact {
    pub id: u64,
    pub name: String,
    pub addresses: Vec<ContactAddressData>,
    pub update_timestamp_ns: u64,
    #[serde(default, deserialize_with = "deserialize_inline_image")]
    pub image: Option<ContactImage>,
}

/// Decodes [`Contact::image`], dropping an image that fails [`Validate`].
///
/// A principal's contacts are decoded as one [`StoredContacts`] value, and contacts written before
/// images moved to their own stable map still hold their image inline. Dropping an inline image
/// that fails validation keeps the rest of that value readable. Requests and the image map still
/// decode [`ContactImage`] with its validation.
fn deserialize_inline_image<'de, D>(deserializer: D) -> Result<Option<ContactImage>, D::Error>
where
    D: Deserializer<'de>,
{
    /// [`ContactImage`] through its `remote = "Self"` derive, which skips the validation that
    /// `validate_on_deserialize!` adds.
    #[derive(Deserialize)]
    #[serde(transparent)]
    struct UnvalidatedImage(#[serde(with = "ContactImage")] ContactImage);

    let image = Option::<UnvalidatedImage>::deserialize(deserializer)?;
    Ok(image
        .map(|UnvalidatedImage(image)| image)
        .filter(|image| image.validate().is_ok()))
}

#[derive(CandidType, Deserialize, serde::Serialize, Clone, Debug, Eq, PartialEq)]
#[serde(remote = "Self")]
pub struct ContactImage {
    pub data: ByteBuf,
    pub mime_type: ImageMimeType,
}

#[derive(CandidType, Deserialize, Clone, Debug, Eq, PartialEq)]
#[serde(remote = "Self")]
pub struct ContactAddressData {
    pub token_account_id: TokenAccountId,
    pub label: Option<String>,
}

#[derive(CandidType, Deserialize, Clone, Debug, Eq, PartialEq)]
pub struct StoredContacts {
    pub contacts: BTreeMap<u64, Contact>,
    pub update_timestamp_ns: u64,
}

#[derive(CandidType, Deserialize, Clone, Debug, Eq, PartialEq)]
#[serde(remote = "Self")]
pub struct CreateContactRequest {
    pub name: String,
    pub image: Option<ContactImage>,
}

#[derive(CandidType, Deserialize, Clone, Debug, Eq, PartialEq)]
#[serde(remote = "Self")]
pub struct UpdateContactRequest {
    pub id: u64,
    pub name: String,
    pub addresses: Vec<ContactAddressData>,
    pub update_timestamp_ns: u64,
    pub image: Option<ContactImage>,
}

/// A page of the caller's contacts, as returned by `get_contacts_page`.
#[derive(CandidType, Deserialize, Clone, Debug, Eq, PartialEq)]
pub struct ContactsPage {
    /// Contacts in ID order, without their images; `get_contact_images` returns those.
    pub contacts: Vec<Contact>,
    /// What to pass as `after` for the next page; none once this page holds the last contact.
    pub next: Option<u64>,
}

/// The caller's contacts whose images `get_contact_images` returns.
#[derive(CandidType, Deserialize, Clone, Debug, Eq, PartialEq)]
#[serde(remote = "Self")]
pub struct GetContactImagesRequest {
    pub contact_ids: Vec<u64>,
}

/// A contact's image, as returned by `get_contact_images`.
#[derive(CandidType, Deserialize, Clone, Debug, Eq, PartialEq)]
pub struct ContactImageEntry {
    pub contact_id: u64,
    pub image: ContactImage,
}

#[derive(CandidType, Deserialize, Clone, Eq, PartialEq, Debug)]
pub enum ContactError {
    ContactNotFound,
    InvalidContactData,
    RandomnessError,
    TooManyContacts,
    TooManyContactsWithImages,
    // The variants below have no producer, for three separate reasons.
    //
    // An oversized image is rejected while the request is being decoded, not by a handler:
    // `validate_on_deserialize!(ContactImage)` in `impls.rs` gives `ContactImage` a `Deserialize`
    // impl that runs `Validate` (non-recursive thanks to `#[serde(remote = "Self")]`), so candid
    // decoding is what fails the call. `types::tests::contact_image` pins this by asserting the
    // `Decode!` of an oversized image errors.
    //
    // An unsupported mime type fails decoding earlier still, as an unknown `ImageMimeType`
    // variant, so it never reaches `Validate` at all.
    //
    // Canister-wide memory pressure is handled by monitoring and cycles ops rather than by
    // individual write paths.
    //
    // All five are kept rather than removed because dropping a candid variant is a breaking
    // interface change.
    ImageTooLarge,
    CanisterMemoryNearCapacity,
    CanisterStatusError,
    InvalidImageFormat,
    ImageExceedsMaxSize,
}

/// Counts contacts whose image is still held inline in the contact blob.
///
/// Images written since they were split into their own map are not counted here; the caller adds
/// those. See `contacts::service::count_images`.
#[must_use]
pub fn count_contacts_with_inline_images(stored_contacts: &StoredContacts) -> usize {
    stored_contacts
        .contacts
        .values()
        .filter(|contact| contact.image.is_some())
        .count()
}

/// The encoded size of a contact without its image, which is held apart from the contact.
///
/// A contact that cannot be encoded counts as larger than any bound.
#[must_use]
pub fn contact_bytes(contact: &Contact) -> usize {
    let encoded = if contact.image.is_some() {
        encode_one(&Contact {
            image: None,
            ..contact.clone()
        })
    } else {
        encode_one(contact)
    };
    encoded.map_or(usize::MAX, |bytes| bytes.len())
}

/// The bytes of all of a principal's contacts, the measure of [`MAX_CONTACTS_BYTES_PER_USER`].
#[must_use]
pub fn contacts_bytes(stored_contacts: &StoredContacts) -> usize {
    stored_contacts
        .contacts
        .values()
        .map(contact_bytes)
        .fold(0, usize::saturating_add)
}

/// Validates that a principal's contacts, as they are about to be written, stay within
/// [`MAX_CONTACTS_BYTES_PER_USER`].
///
/// # Errors
/// Returns `TooManyContacts` if they hold more: the address book is full.
pub fn validate_contacts_bytes(stored_contacts: &StoredContacts) -> Result<(), ContactError> {
    if contacts_bytes(stored_contacts) > MAX_CONTACTS_BYTES_PER_USER {
        return Err(ContactError::TooManyContacts);
    }

    Ok(())
}

/// Validates that adding a new image won't exceed the per-principal image limit.
///
/// Takes the count rather than the contact store because a principal's images live in two places
/// while the inline-image format is still being phased out; assembling the count is the caller's
/// job.
///
/// # Errors
/// Returns `TooManyContactsWithImages` if the principal is already at the cap.
pub fn validate_principal_memory_limit(
    current_image_count: usize,
    is_adding_new_image: bool,
) -> Result<(), ContactError> {
    if !is_adding_new_image {
        return Ok(());
    }

    if current_image_count >= MAX_IMAGES_PER_PRINCIPAL {
        return Err(ContactError::TooManyContactsWithImages);
    }

    Ok(())
}

#[cfg(test)]
mod tests {
    use std::collections::BTreeMap;

    use pretty_assertions::assert_eq;
    use serde_bytes::ByteBuf;

    use super::{
        contact_bytes, contacts_bytes, count_contacts_with_inline_images, validate_contacts_bytes,
        validate_principal_memory_limit, Contact, ContactAddressData, ContactError, ContactImage,
        ImageMimeType, StoredContacts, MAX_CONTACTS_BYTES_PER_USER, MAX_CONTACTS_PER_USER,
        MAX_IMAGES_PER_PRINCIPAL,
    };
    use crate::types::account::{SolPrincipal, TokenAccountId};

    fn image() -> ContactImage {
        ContactImage {
            data: ByteBuf::from(vec![0x89, 0x50, 0x4E, 0x47]),
            mime_type: ImageMimeType::Png,
        }
    }

    fn contacts_with_images(count: usize) -> StoredContacts {
        let mut contacts = BTreeMap::new();
        for id in 0..count {
            let id = id as u64;
            contacts.insert(
                id,
                Contact {
                    id,
                    name: format!("contact {id}"),
                    addresses: vec![],
                    update_timestamp_ns: 0,
                    image: Some(image()),
                },
            );
        }
        StoredContacts {
            contacts,
            update_timestamp_ns: 0,
        }
    }

    #[test]
    fn counts_only_contacts_that_carry_an_image() {
        let mut stored_contacts = contacts_with_images(3);
        stored_contacts.contacts.insert(
            99,
            Contact {
                id: 99,
                name: "no image".to_string(),
                addresses: vec![],
                update_timestamp_ns: 0,
                image: None,
            },
        );

        assert_eq!(count_contacts_with_inline_images(&stored_contacts), 3);
    }

    #[test]
    fn allows_a_new_image_below_the_cap() {
        assert_eq!(
            validate_principal_memory_limit(MAX_IMAGES_PER_PRINCIPAL - 1, true),
            Ok(())
        );
    }

    #[test]
    fn rejects_a_new_image_at_the_cap() {
        assert_eq!(
            validate_principal_memory_limit(MAX_IMAGES_PER_PRINCIPAL, true),
            Err(ContactError::TooManyContactsWithImages)
        );
    }

    /// A contact with `addresses` Solana addresses of `address_chars` characters, each labelled
    /// with `label_chars` characters, and a name of `name_chars` characters. Every character is
    /// `character`, so a four-byte character gives the largest contact at the same limits.
    fn contact(
        id: u64,
        character: char,
        name_chars: usize,
        addresses: usize,
        address_chars: usize,
        label_chars: usize,
    ) -> Contact {
        Contact {
            id,
            name: character.to_string().repeat(name_chars),
            addresses: (0..addresses)
                .map(|_| ContactAddressData {
                    token_account_id: TokenAccountId::Sol(SolPrincipal(
                        character.to_string().repeat(address_chars),
                    )),
                    label: Some(character.to_string().repeat(label_chars)),
                })
                .collect(),
            update_timestamp_ns: 0,
            image: None,
        }
    }

    fn book(contacts: impl IntoIterator<Item = Contact>) -> StoredContacts {
        StoredContacts {
            contacts: contacts
                .into_iter()
                .map(|contact| (contact.id, contact))
                .collect(),
            update_timestamp_ns: 0,
        }
    }

    #[test]
    fn the_size_of_a_contact_leaves_its_image_out() {
        let without_image = contact(1, 'a', 20, 2, 44, 10);
        let with_image = Contact {
            image: Some(image()),
            ..without_image.clone()
        };

        assert_eq!(contact_bytes(&with_image), contact_bytes(&without_image));
    }

    #[test]
    fn the_size_of_an_address_book_adds_up_its_contacts() {
        let first = contact(1, 'a', 20, 2, 44, 10);
        let second = contact(2, 'b', 100, 40, 128, 50);

        assert_eq!(
            contacts_bytes(&book([first.clone(), second.clone()])),
            contact_bytes(&first) + contact_bytes(&second)
        );
    }

    #[test]
    fn a_full_address_book_of_ordinary_contacts_fits_the_bound() {
        // A 30-character name and 6 addresses of the longest kind a supported chain produces (62
        // characters), each with a 20-character label.
        let full =
            book((0..MAX_CONTACTS_PER_USER as u64).map(|id| contact(id, 'a', 30, 6, 62, 20)));

        assert!(contacts_bytes(&full) <= MAX_CONTACTS_BYTES_PER_USER);
        assert_eq!(validate_contacts_bytes(&full), Ok(()));
    }

    #[test]
    fn an_address_book_at_the_limits_of_each_contact_is_refused() {
        let largest = book(
            (0..MAX_CONTACTS_PER_USER as u64).map(|id| contact(id, '\u{10000}', 100, 40, 128, 50)),
        );

        assert!(contacts_bytes(&largest) > 20 * MAX_CONTACTS_BYTES_PER_USER);
        assert_eq!(
            validate_contacts_bytes(&largest),
            Err(ContactError::TooManyContacts)
        );
    }

    #[test]
    fn allows_an_address_book_up_to_the_bound_and_refuses_one_more_contact() {
        let mut contacts = Vec::new();
        let mut id = 0;
        while contacts_bytes(&book(contacts.clone())) <= MAX_CONTACTS_BYTES_PER_USER {
            contacts.push(contact(id, 'a', 100, 40, 128, 50));
            id += 1;
        }
        let above = book(contacts.clone());
        contacts.pop();
        let within = book(contacts);

        assert_eq!(validate_contacts_bytes(&within), Ok(()));
        assert_eq!(
            validate_contacts_bytes(&above),
            Err(ContactError::TooManyContacts)
        );
    }

    #[test]
    fn allows_writes_that_do_not_add_an_image_at_the_cap() {
        assert_eq!(
            validate_principal_memory_limit(MAX_IMAGES_PER_PRINCIPAL, false),
            Ok(())
        );
    }
}
