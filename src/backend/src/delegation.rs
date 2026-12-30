use candid::Principal;
use ic_canister_sig_creation::CanisterSigPublicKey;
use ic_cdk::api::is_controller;
use shared::types::delegation::IIDelegationChain;

use crate::state::read_config;

/// Reads the known II canister IDs and whether the delegation guard is enabled from the backend
/// configuration. The guard is enabled in **every** environment, production included.
fn read_ii_verification_config() -> (Vec<Principal>, bool) {
    read_config(|config| {
        let ii_ids = config.ii_canister_id.map_or_default(|id| vec![id]);
        let guard_enabled = true;
        (ii_ids, guard_enabled)
    })
}

/// Requires that a non-controller caller signed in with Internet Identity.
///
/// A caller's principal is the hash of the public key at the root of the delegation chain that
/// signed its call, and the IC accepts the call only after it has checked every signature along
/// that chain. A root key of an II canister signs with that canister's canister signature. So a
/// chain whose public key hashes to the caller and is a canister-signature key of a known II
/// canister shows that the caller signed in with II; checking II's signature again here would
/// show nothing more. The rest of the chain is not read.
///
/// The IC's checks are `verify_envelope` and `verify_delegations` in
/// <https://internetcomputer.org/docs/references/ic-interface-spec#authentication>: the sender
/// must be the self-authenticating id of the root key, and every delegation's signature must hold
/// and its expiration must not have passed.
///
/// When `guard_enabled` is `false` the check is a no-op. All environments pass `true`; `false` is
/// only used to exercise the disabled path in tests. Controllers bypass the check, with or without
/// a chain.
pub fn require_ii_delegation(
    chain: Option<&IIDelegationChain>,
    caller_is_controller: bool,
    caller: Principal,
    known_ii_canister_ids: &[Principal],
    guard_enabled: bool,
) -> Result<(), String> {
    if !guard_enabled || caller_is_controller {
        return Ok(());
    }

    let chain = chain.ok_or_else(|| "II delegation chain is required".to_string())?;

    let derived_principal = Principal::self_authenticating(&chain.public_key);
    if derived_principal != caller {
        return Err(format!(
            "delegation chain public key does not match caller: derived={derived_principal}, caller={caller}"
        ));
    }

    let canister_sig_pk = CanisterSigPublicKey::try_from(chain.public_key.as_slice())
        .map_err(|e| format!("root public key is not a valid canister signature key: {e}"))?;

    if !known_ii_canister_ids.contains(&canister_sig_pk.canister_id) {
        return Err(format!(
            "delegation root key belongs to canister {} which is not a known II canister",
            canister_sig_pk.canister_id
        ));
    }

    Ok(())
}

/// [`require_ii_delegation`] for `caller` with this canister's II configuration, controllers
/// let through.
pub fn require_caller_ii_delegation(
    chain: Option<&IIDelegationChain>,
    caller: Principal,
) -> Result<(), String> {
    let (ii_canister_ids, guard_enabled) = read_ii_verification_config();

    require_ii_delegation(
        chain,
        is_controller(&caller),
        caller,
        &ii_canister_ids,
        guard_enabled,
    )
}

#[cfg(test)]
mod tests {
    use candid::Principal;
    use ic_canister_sig_creation::CanisterSigPublicKey;
    use shared::types::delegation::{Delegation, IIDelegationChain, SignedDelegation};

    use super::require_ii_delegation;

    fn test_ii_canister_id() -> Principal {
        Principal::from_text("rwlgt-iiaaa-aaaaa-aaaaa-cai").unwrap()
    }

    fn make_canister_sig_public_key(canister_id: Principal) -> Vec<u8> {
        CanisterSigPublicKey::new(canister_id, b"test-seed".to_vec()).to_der()
    }

    /// A chain with `public_key` at its root. Its signature is made up: the check never reads it.
    fn make_chain(public_key: Vec<u8>) -> IIDelegationChain {
        IIDelegationChain {
            public_key,
            delegations: vec![SignedDelegation {
                delegation: Delegation {
                    pubkey: b"session".to_vec(),
                    expiration: 0,
                    targets: None,
                },
                signature: vec![0u8; 32],
            }],
        }
    }

    /// The check for a non-controller caller, with the guard enabled and the test II canister.
    fn require(chain: &IIDelegationChain, caller: Principal) -> Result<(), String> {
        require_ii_delegation(Some(chain), false, caller, &[test_ii_canister_id()], true)
    }

    #[test]
    fn test_require_controller_bypasses_without_chain() {
        let result = require_ii_delegation(None, true, Principal::anonymous(), &[], true);
        assert!(result.is_ok());
    }

    #[test]
    fn test_require_controller_bypasses_with_chain() {
        let chain = make_chain(make_canister_sig_public_key(test_ii_canister_id()));
        let result = require_ii_delegation(Some(&chain), true, Principal::anonymous(), &[], true);
        assert!(result.is_ok());
    }

    #[test]
    fn test_require_non_controller_missing_chain_guard_enabled() {
        let result = require_ii_delegation(None, false, Principal::anonymous(), &[], true);
        assert_eq!(result.unwrap_err(), "II delegation chain is required");
    }

    #[test]
    fn test_require_non_controller_missing_chain_guard_disabled() {
        let result = require_ii_delegation(None, false, Principal::anonymous(), &[], false);
        assert!(result.is_ok());
    }

    #[test]
    fn test_require_passes_for_the_caller_of_an_ii_key() {
        let pk = make_canister_sig_public_key(test_ii_canister_id());
        let caller = Principal::self_authenticating(&pk);

        assert!(require(&make_chain(pk), caller).is_ok());
    }

    #[test]
    fn test_require_reads_only_the_public_key_of_the_chain() {
        // The IC checked the chain that signed the call; the copy in the argument adds nothing,
        // so its delegations do not change the outcome. Request types bound them on decode.
        let pk = make_canister_sig_public_key(test_ii_canister_id());
        let caller = Principal::self_authenticating(&pk);
        let mut chain = make_chain(pk);

        chain.delegations[0].delegation.targets = Some(vec![Principal::anonymous()]);
        chain.delegations.push(chain.delegations[0].clone());
        assert!(require(&chain, caller).is_ok());

        chain.delegations.clear();
        assert!(require(&chain, caller).is_ok());
    }

    #[test]
    fn test_require_rejects_principal_mismatch() {
        let chain = make_chain(make_canister_sig_public_key(test_ii_canister_id()));
        let wrong_caller = Principal::self_authenticating(b"someone-else");

        let err = require(&chain, wrong_caller).unwrap_err();
        assert!(err.contains("does not match caller"));
    }

    #[test]
    fn test_require_rejects_unknown_ii_canister() {
        let unknown_canister = Principal::from_text("rrkah-fqaaa-aaaaa-aaaaq-cai").unwrap();
        let pk = make_canister_sig_public_key(unknown_canister);
        let caller = Principal::self_authenticating(&pk);

        let err = require(&make_chain(pk), caller).unwrap_err();
        assert!(err.contains("not a known II canister"));
    }

    #[test]
    fn test_require_rejects_a_key_pair_the_caller_made() {
        // An Ed25519 key, as a script makes one: the caller's principal is its hash, but it is no
        // canister-signature key.
        let mut pk = vec![
            0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x03, 0x21, 0x00,
        ];
        pk.extend_from_slice(&[7u8; 32]);
        let caller = Principal::self_authenticating(&pk);

        let err = require(&make_chain(pk), caller).unwrap_err();
        assert!(err.contains("not a valid canister signature key"));
    }

    #[test]
    fn test_require_rejects_invalid_public_key() {
        let bad_pk = vec![
            0x30, 0x20, 0x30, 0x0c, 0x06, 0x0a, 0x2b, 0x06, 0x01, 0x04, 0x01, 0x82, 0xdc, 0x7c,
            0x05, 0x01, 0x03, 0x10, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
            0x00, 0x00, 0x00, 0x00, 0x00, 0x99,
        ];
        let caller = Principal::self_authenticating(&bad_pk);

        let err = require(&make_chain(bad_pk), caller).unwrap_err();
        assert!(err.contains("not a valid canister signature key"));
    }
}
