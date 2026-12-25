//! Types related to the signer & topping up the cycles ledger account for use with the signer.

use std::fmt::Debug;

use candid::{CandidType, Deserialize, Nat, Principal};
use ic_cycles_ledger_client::ApproveError;
use serde::Serialize;

use crate::types::pow::AllowSigningStatus;

/// The subaccount of the backend's cycles-ledger account that pays for signer calls: the backend
/// funds it and approves the signer from it, and the frontend names it in `SIGNER_PAYMENT_TYPE`
/// (`signer.constants.ts`), which must match. The default account is no longer funded, so
/// allowances granted from it before can spend only what is left there.
pub const SIGNER_PAYMENT_SUBACCOUNT: [u8; 32] = {
    let mut subaccount = [0; 32];
    subaccount[31] = 1;
    subaccount
};

/// Errors that can occur when retrieving the allowed cycles from the cycles ledger.
#[derive(CandidType, Deserialize, Debug, Clone, Eq, PartialEq)]
pub enum GetAllowedCyclesError {
    FailedToContactCyclesLedger,
    Other(String),
    /// The caller has exceeded the call rate limit.
    RateLimited(RateLimitError),
}

/// Error returned when a caller exceeds the allowed call rate.
#[derive(CandidType, Serialize, Deserialize, Debug, Clone, Eq, PartialEq)]
pub struct RateLimitError {
    pub max_calls: u32,
    pub window_ns: u64,
    pub caller: Principal,
}

#[derive(CandidType, Deserialize, Debug, Clone, Eq, PartialEq)]
pub enum AllowSigningError {
    Other(String),
    FailedToContactCyclesLedger,
    ApproveError(ApproveError),
    /// The caller exceeded the per-caller business rate limit.
    RateLimited(RateLimitError),
    /// The caller hit the high-frequency guard rate limit designed to prevent
    /// cycle-draining attacks before any inter-canister call is made.
    RateLimitedByGuard(RateLimitError),
    /// The provided II delegation chain is missing or failed verification.
    InvalidDelegationChain {
        msg: String,
    },
}

#[derive(CandidType, Deserialize, Clone, Eq, PartialEq, Debug)]
pub struct AllowSigningRequest {
    pub ii_delegation_chain: Option<super::delegation::IIDelegationChain>,
}

#[derive(CandidType, Deserialize, Clone, Eq, PartialEq, Debug)]
pub struct AllowSigningResponse {
    pub status: AllowSigningStatus,
    pub allowed_cycles: Nat,
}

#[derive(CandidType, Deserialize, Clone, Eq, PartialEq, Debug)]
pub struct GetAllowedCyclesResponse {
    pub allowed_cycles: Nat,
}

pub mod topup {
    use std::fmt::Debug;

    use candid::{CandidType, Deserialize, Nat};
    use serde::Serialize;

    use crate::types::signer::RateLimitError;

    /// A request to top up the cycles ledger.
    #[derive(CandidType, Deserialize, Debug, Clone, Eq, PartialEq, Default)]
    pub struct TopUpCyclesLedgerRequest {
        /// If the cycles ledger account balance is below this threshold, top it up.
        pub threshold: Option<Nat>,
        /// The most to send to the cycles ledger, as a percentage of the backend canister's cycles
        /// above its frozen reserve plus a margin: 20% of the reserve, at least 5T.
        pub percentage: Option<u8>,
    }
    impl TopUpCyclesLedgerRequest {
        /// Checks that the request is valid.
        ///
        /// # Errors
        /// - If the percentage is out of bounds.
        pub fn check(&self) -> Result<(), TopUpCyclesLedgerError> {
            if let Some(percentage) = self.percentage {
                if !(MIN_PERCENTAGE..=MAX_PERCENTAGE).contains(&percentage) {
                    return Err(TopUpCyclesLedgerError::InvalidArgPercentageOutOfRange {
                        percentage,
                        min: MIN_PERCENTAGE,
                        max: MAX_PERCENTAGE,
                    });
                }
            }
            Ok(())
        }

        /// The requested threshold for topping up the cycles ledger, if provided, else the
        /// default.
        #[must_use]
        pub fn threshold(&self) -> Nat {
            self.threshold
                .clone()
                .unwrap_or(Nat::from(DEFAULT_CYCLES_LEDGER_TOP_UP_THRESHOLD))
        }

        /// The balance a top-up brings the cycles ledger account up to: the default target, or
        /// the threshold if the request sets a higher one, so that a top-up never stops short of
        /// the threshold that triggered it.
        #[must_use]
        pub fn target(&self) -> Nat {
            self.threshold()
                .max(Nat::from(DEFAULT_CYCLES_LEDGER_TOP_UP_TARGET))
        }

        /// The most a top-up may send, as a percentage of the backend's cycles above its frozen
        /// reserve, if provided, else the default.
        #[must_use]
        pub fn percentage(&self) -> u8 {
            self.percentage
                .unwrap_or(DEFAULT_CYCLES_LEDGER_TOP_UP_PERCENTAGE)
        }
    }
    /// The default cycles ledger top up threshold.  If the cycles ledger balance falls below
    /// this, it should be topped up.
    pub const DEFAULT_CYCLES_LEDGER_TOP_UP_THRESHOLD: u128 = 50_000_000_000_000; // 50T
    /// The default balance a top-up brings the cycles ledger account back up to.  The gap to the
    /// threshold is the smallest top-up, so a small gap keeps each deposit small.
    pub const DEFAULT_CYCLES_LEDGER_TOP_UP_TARGET: u128 = 70_000_000_000_000; // 70T
    /// The most a top-up sends by default, as a percentage of the backend canister's cycles above
    /// its frozen reserve plus a margin: 20% of the reserve, at least 5T.
    pub const DEFAULT_CYCLES_LEDGER_TOP_UP_PERCENTAGE: u8 = 50;
    /// The minimum sensible percentage to send to the cycles ledger.
    /// - Note: With 0% the backend canister would never top up the cycles ledger.
    pub const MIN_PERCENTAGE: u8 = 1;
    /// The maximum sensible percentage to send to the cycles ledger.
    /// - Note: With 100% the backend canister would be left with no cycles.
    pub const MAX_PERCENTAGE: u8 = 99;

    /// Possible error conditions when topping up the cycles ledger.
    #[derive(CandidType, Serialize, Deserialize, Debug, Clone, Eq, PartialEq)]
    pub enum TopUpCyclesLedgerError {
        CouldNotGetBalanceFromCyclesLedger,
        InvalidArgPercentageOutOfRange {
            percentage: u8,
            min: u8,
            max: u8,
        },
        CouldNotTopUpCyclesLedger {
            available: Nat,
            tried_to_send: Nat,
        },
        /// The caller has exceeded the call rate limit.
        RateLimited(RateLimitError),
    }
    /// Possible successful responses when topping up the cycles ledger.
    #[derive(CandidType, Serialize, Deserialize, Debug, Clone, Eq, PartialEq)]
    pub struct TopUpCyclesLedgerResponse {
        /// The ledger balance after topping up.
        pub ledger_balance: Nat,
        /// The backend canister cycles after topping up.
        pub backend_cycles: Nat,
        /// The amount topped up.
        /// - Zero if the ledger balance was already sufficient.
        /// - The requested amount otherwise.
        pub topped_up: Nat,
    }

    #[derive(CandidType, Serialize, Deserialize, Clone, Eq, PartialEq, Debug)]
    pub enum TopUpCyclesLedgerResult {
        /// The cycles ledger was topped up successfully.
        Ok(TopUpCyclesLedgerResponse),
        /// The cycles ledger could not be topped up due to an error.
        Err(TopUpCyclesLedgerError),
    }
    impl From<Result<TopUpCyclesLedgerResponse, TopUpCyclesLedgerError>> for TopUpCyclesLedgerResult {
        fn from(result: Result<TopUpCyclesLedgerResponse, TopUpCyclesLedgerError>) -> Self {
            match result {
                Ok(res) => TopUpCyclesLedgerResult::Ok(res),
                Err(err) => TopUpCyclesLedgerResult::Err(err),
            }
        }
    }

    #[cfg(test)]
    mod tests {
        use candid::Nat;
        use pretty_assertions::assert_eq;

        use super::{
            TopUpCyclesLedgerRequest, DEFAULT_CYCLES_LEDGER_TOP_UP_PERCENTAGE,
            DEFAULT_CYCLES_LEDGER_TOP_UP_TARGET, DEFAULT_CYCLES_LEDGER_TOP_UP_THRESHOLD,
        };

        #[test]
        fn defaults_fill_up_to_a_target_above_the_threshold() {
            let request = TopUpCyclesLedgerRequest::default();
            assert_eq!(
                request.threshold(),
                Nat::from(DEFAULT_CYCLES_LEDGER_TOP_UP_THRESHOLD)
            );
            assert_eq!(
                request.target(),
                Nat::from(DEFAULT_CYCLES_LEDGER_TOP_UP_TARGET)
            );
            assert_eq!(
                request.percentage(),
                DEFAULT_CYCLES_LEDGER_TOP_UP_PERCENTAGE
            );
            assert!(request.target() > request.threshold());
        }

        #[test]
        fn target_rises_to_a_threshold_above_the_default_target() {
            let threshold = Nat::from(DEFAULT_CYCLES_LEDGER_TOP_UP_TARGET + 1);
            let request = TopUpCyclesLedgerRequest {
                threshold: Some(threshold.clone()),
                percentage: None,
            };
            assert_eq!(request.target(), threshold);
        }

        #[test]
        fn target_stays_at_the_default_for_a_lower_threshold() {
            let request = TopUpCyclesLedgerRequest {
                threshold: Some(Nat::from(0u32)),
                percentage: None,
            };
            assert_eq!(
                request.target(),
                Nat::from(DEFAULT_CYCLES_LEDGER_TOP_UP_TARGET)
            );
        }
    }
}
