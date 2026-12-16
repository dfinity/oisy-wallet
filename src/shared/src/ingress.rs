//! Which ingress messages the backend accepts, checked in `inspect_message` before the canister
//! pays for them.
//!
//! The canister pays to accept an ingress message before the method or its guard runs, and the
//! fee grows with the size of the message. Message inspection runs before that, on a single node
//! and at no cost to the canister, so a message refused there costs the canister nothing. It
//! refuses only messages the method would refuse anyway: the anonymous principal calling a
//! guarded method, and an argument larger than any request the method accepts.
//!
//! It does not check whether the caller is a registered user. Inspection may run on a node that
//! has not yet applied the latest updates, so it would refuse some calls a user makes right after
//! signing up. The guards stay as they are: inspection runs on one node only, and never for calls
//! from other canisters.

use candid::Principal;

/// The largest Candid argument, in bytes, that a method outside [`UNCAPPED_METHODS`] accepts over
/// ingress.
///
/// It is above the largest valid request of those methods: an `update_contact` with a 100 KiB
/// image, a 100-character name and 40 labelled addresses encodes to about 132 KB when every
/// character takes four bytes. Accepting a message of this size costs the canister about 0.9B
/// cycles on a 34-node subnet, against about 11B at the IC's 2 MiB ingress limit.
pub const MAX_INGRESS_ARG_BYTES: usize = 160 * 1024;

/// The methods that keep the IC's own ingress limit, because a valid request can reach it: a batch
/// of up to 500 user transactions, or of up to 1,000 custom tokens with 20 URLs each.
pub const UNCAPPED_METHODS: [&str; 2] = ["save_user_transactions", "set_many_custom_tokens"];

/// The methods that accept the anonymous principal over ingress: the endpoints without a caller
/// guard.
pub const ANONYMOUS_METHODS: [&str; 6] = [
    "consume_personal_note_share",
    "exchange_rate_enabled",
    "get_api_doc",
    "get_personal_note_share",
    "get_tip",
    "new_user_signups_allowed",
];

/// Whether the backend accepts an ingress message that calls `method` as `caller` with a Candid
/// argument of `arg_bytes` bytes.
#[must_use]
pub fn accepts_ingress(method: &str, caller: Principal, arg_bytes: usize) -> bool {
    let caller_accepted = caller != Principal::anonymous() || ANONYMOUS_METHODS.contains(&method);
    let size_accepted = arg_bytes <= MAX_INGRESS_ARG_BYTES || UNCAPPED_METHODS.contains(&method);
    caller_accepted && size_accepted
}

#[cfg(test)]
mod tests {
    use candid::Principal;

    use super::{accepts_ingress, ANONYMOUS_METHODS, MAX_INGRESS_ARG_BYTES, UNCAPPED_METHODS};

    /// The IC's ingress limit on application and fiduciary subnets.
    const IC_INGRESS_LIMIT_BYTES: usize = 2 * 1024 * 1024;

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
    fn uncapped_methods_keep_the_ic_limit() {
        for method in UNCAPPED_METHODS {
            assert!(
                accepts_ingress(method, user(), IC_INGRESS_LIMIT_BYTES),
                "{method}"
            );
            assert!(
                !accepts_ingress(method, Principal::anonymous(), 0),
                "{method} has a caller guard, so it should refuse the anonymous principal."
            );
        }
    }
}
