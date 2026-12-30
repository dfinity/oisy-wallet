use ic_cdk::{query, update};
use shared::types::{
    contact::{CreateContactRequest, GetContactImagesRequest, UpdateContactRequest},
    result_types::{
        CreateContactResult, DeleteContactResult, GetContactImagesResult, GetContactResult,
        GetContactsPageResult, GetContactsResult, UpdateContactResult,
    },
};

use crate::{
    contacts,
    utils::{
        guards::{called_as_query, caller_is_not_anonymous, caller_is_registered_user},
        rate_limiter::{check_rate_limit, CONTACT_WRITE_RATE_LIMITER},
    },
};

/// Creates a new contact for the caller.
///
/// # Errors
/// Errors are enumerated by: `ContactError`.
///
/// # Returns
/// The created contact on success.

#[update(guard = "caller_is_registered_user")]
#[must_use]
pub async fn create_contact(request: CreateContactRequest) -> CreateContactResult {
    check_rate_limit(&CONTACT_WRITE_RATE_LIMITER);

    let result = contacts::create_contact(request).await;
    result.into()
}

/// Updates an existing contact for the caller.
///
/// # Errors
/// Errors are enumerated by: `ContactError`.
#[update(guard = "caller_is_registered_user")]
#[must_use]
pub fn update_contact(request: UpdateContactRequest) -> UpdateContactResult {
    check_rate_limit(&CONTACT_WRITE_RATE_LIMITER);

    let result = contacts::update_contact(request);
    result.into()
}

/// Deletes a contact for the caller.
///
/// # Errors
/// Errors are enumerated by: `ContactError`.
///
/// # Notes
/// This operation is idempotent - it will return OK if the contact has already been deleted.
#[update(guard = "caller_is_registered_user")]
#[must_use]
pub fn delete_contact(contact_id: u64) -> DeleteContactResult {
    check_rate_limit(&CONTACT_WRITE_RATE_LIMITER);

    let result = contacts::delete_contact(contact_id);
    result.into()
}

/// Gets a contact by ID for the caller.
///
/// # Arguments
/// * `contact_id` - The unique identifier of the contact to retrieve
/// # Returns
/// * `Ok(GetContactResult)` - The requested contact if found
/// # Errors
/// * `ContactNotFound` - If no contact for the provided `contact_id` could be found
// The wallet never reads it certified: it loads contacts with `get_contacts_page` and
// `get_contact_images`. See `shared::ingress::QUERY_ONLY_METHODS`.
#[query(guard = "called_as_query", guard = "caller_is_not_anonymous")]
#[must_use]
pub fn get_contact(contact_id: u64) -> GetContactResult {
    contacts::get_contact(contact_id).into()
}

/// Returns all contacts for the caller
///
/// This query function returns a list of the user's contacts.
/// # Returns
/// * `Ok(Vec<Contact>)` - A vector of the user's contacts.
// The wallet never reads it certified: it loads contacts with `get_contacts_page` and
// `get_contact_images`. See `shared::ingress::QUERY_ONLY_METHODS`.
#[query(guard = "called_as_query", guard = "caller_is_not_anonymous")]
#[must_use]
pub fn get_contacts() -> GetContactsResult {
    let result = Ok(contacts::get_contacts());
    result.into()
}

/// Returns a page of the caller's contacts, without their images.
///
/// A page holds contacts in ID order until their encoded size reaches `CONTACTS_PAGE_MAX_BYTES`, so
/// that the reply stays below the 2 MiB a certified call can return. `get_contact_images` returns
/// the images.
/// # Arguments
/// * `after` - The `next` of the previous page; none for the first page.
/// # Returns
/// * `Ok(ContactsPage)` - The page, with `next` set while contacts remain after it.
#[query(guard = "caller_is_not_anonymous")]
#[must_use]
pub fn get_contacts_page(after: Option<u64>) -> GetContactsPageResult {
    let result = Ok(contacts::get_contacts_page(after));
    result.into()
}

/// Returns the images of the given contacts of the caller.
///
/// A call takes at most `MAX_CONTACT_IMAGES_PER_CALL` contact IDs, so that the reply stays below
/// the 2 MiB a certified call can return.
/// # Arguments
/// * `request` - The IDs of the caller's contacts whose images to return.
/// # Returns
/// * `Ok(Vec<ContactImageEntry>)` - The images found; contacts the caller does not have, and
///   contacts without an image, are left out.
#[query(guard = "caller_is_not_anonymous")]
#[must_use]
pub fn get_contact_images(request: GetContactImagesRequest) -> GetContactImagesResult {
    let result = Ok(contacts::get_contact_images(request.contact_ids));
    result.into()
}
