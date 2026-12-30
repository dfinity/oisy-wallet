//! Which ingress messages the backend accepts, checked in `inspect_message` before the canister
//! pays for them.
//!
//! The canister pays to accept an ingress message before the method or its guard runs, and the
//! fee grows with the size of the message. Message inspection runs before that, on a single node
//! and at no cost to the canister, so a message refused there costs the canister nothing. It
//! refuses the anonymous principal calling a guarded method, which the guard would refuse anyway,
//! an update call to a query method that is only read as a query, and an argument above one cap
//! for every method. The cap fits every valid request but a large batch, which the frontend sends
//! in several calls that each fit.
//!
//! It does not check whether the caller is a registered user. Inspection may run on a node that
//! has not yet applied the latest updates, so it would refuse some calls a user makes right after
//! signing up. The guards stay as they are: inspection runs on one node only, and never for calls
//! from other canisters. So every guard checks the argument size again with [`arg_fits`], before
//! the argument is decoded.

use candid::Principal;

/// The largest Candid argument, in bytes, that a method accepts, whether it comes over ingress or
/// from another canister.
///
/// It is above the largest valid request but a batch: an `update_contact` with a 100 KiB image, a
/// 100-character name and 40 labelled addresses encodes to about 132 KB when every character takes
/// four bytes. The frontend sends a larger batch of user transactions or custom tokens in several
/// calls that each fit, which works because a single valid transaction or custom token is far
/// smaller. Accepting a message of this size costs the canister about 0.9B cycles on a 34-node
/// subnet, against about 11B at the IC's 2 MiB ingress limit.
pub const MAX_INGRESS_ARG_BYTES: usize = 160 * 1024;

/// The methods that accept the anonymous principal over ingress: the endpoints without a caller
/// guard, whose only guard checks the argument size.
pub const ANONYMOUS_METHODS: [&str; 6] = [
    "consume_personal_note_share",
    "exchange_rate_enabled",
    "get_api_doc",
    "get_personal_note_share",
    "get_tip",
    "new_user_signups_allowed",
];

/// Query methods that are only read as queries. Message inspection runs only for update calls,
/// so it refuses every ingress message to them; their `called_as_query` guard refuses the calls
/// from other canisters, which inspection never sees.
pub const QUERY_ONLY_METHODS: [&str; 9] = [
    "get_contact",
    "get_contacts",
    "get_my_tips",
    "get_personal_note_shares_count",
    "get_personal_notes",
    "get_personal_notes_count",
    "get_user_agreement_history",
    "has_user_profile",
    "http_request",
];

/// Whether a Candid argument of `arg_bytes` bytes is within [`MAX_INGRESS_ARG_BYTES`].
#[must_use]
pub fn arg_fits(arg_bytes: usize) -> bool {
    arg_bytes <= MAX_INGRESS_ARG_BYTES
}

/// Whether the backend accepts an ingress message that calls `method` as `caller` with a Candid
/// argument of `arg_bytes` bytes.
#[must_use]
pub fn accepts_ingress(method: &str, caller: Principal, arg_bytes: usize) -> bool {
    let caller_accepted = caller != Principal::anonymous() || ANONYMOUS_METHODS.contains(&method);
    caller_accepted && !QUERY_ONLY_METHODS.contains(&method) && arg_fits(arg_bytes)
}

#[cfg(test)]
mod tests {
    use candid::Principal;

    use super::{
        accepts_ingress, arg_fits, ANONYMOUS_METHODS, MAX_INGRESS_ARG_BYTES, QUERY_ONLY_METHODS,
    };

    fn user() -> Principal {
        Principal::from_slice(&[1; 29])
    }

    #[test]
    fn anonymous_callers_are_refused_on_guarded_methods() {
        for method in [
            "create_user_profile",
            "get_user_profile",
            "set_custom_token",
            "allow_signing",
        ] {
            assert!(
                !accepts_ingress(method, Principal::anonymous(), 0),
                "{method} has a caller guard, so it should refuse the anonymous principal."
            );
            assert!(accepts_ingress(method, user(), 0), "{method}");
        }
    }

    #[test]
    fn anonymous_callers_are_accepted_on_unguarded_methods() {
        for method in ANONYMOUS_METHODS {
            assert!(
                accepts_ingress(method, Principal::anonymous(), 0),
                "{method} has no caller guard, so it should accept the anonymous principal."
            );
        }
    }

    #[test]
    fn an_argument_fits_up_to_the_cap() {
        assert!(arg_fits(0));
        assert!(arg_fits(MAX_INGRESS_ARG_BYTES));
        assert!(!arg_fits(MAX_INGRESS_ARG_BYTES + 1));
    }

    #[test]
    fn arguments_above_the_cap_are_refused() {
        assert!(accepts_ingress(
            "update_contact",
            user(),
            MAX_INGRESS_ARG_BYTES
        ));
        assert!(!accepts_ingress(
            "update_contact",
            user(),
            MAX_INGRESS_ARG_BYTES + 1
        ));
        assert!(
            !accepts_ingress("get_tip", Principal::anonymous(), MAX_INGRESS_ARG_BYTES + 1),
            "The cap applies to the methods without a caller guard too."
        );
    }

    #[test]
    fn query_only_methods_are_refused_as_update_calls() {
        for method in QUERY_ONLY_METHODS {
            assert!(
                !accepts_ingress(method, user(), 0),
                "{method} is read as a query only, so an update call to it should be refused."
            );
        }
        assert!(
            accepts_ingress("get_contacts_page", user(), 0),
            "The wallet reads contacts certified, through update calls."
        );
    }

    #[test]
    fn batch_methods_are_capped_too() {
        for method in ["save_user_transactions", "set_many_custom_tokens"] {
            assert!(
                accepts_ingress(method, user(), MAX_INGRESS_ARG_BYTES),
                "{method}"
            );
            assert!(
                !accepts_ingress(method, user(), MAX_INGRESS_ARG_BYTES + 1),
                "{method} should refuse an argument above the cap."
            );
        }
    }

    #[test]
    fn queries_the_wallet_reads_certified_are_accepted_as_update_calls() {
        for method in ["get_active_user_transactions", "get_user_profile"] {
            assert!(
                accepts_ingress(method, user(), 0),
                "{method} is read certified, through update calls."
            );
        }
    }
}
