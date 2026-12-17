//! The Bitcoin canister stub (`tests/bitcoin_canister_stub`), which
//! `BackendBuilder::with_bitcoin_canister_stub` installs at the Bitcoin canister's id.
use std::sync::Arc;

use candid::{CandidType, Principal};
use ic_cdk_bitcoin_canister::{Height, Utxo};
use pocket_ic::PocketIc;
use serde::Deserialize;

use super::pocketic::{PicBackend, PicCanisterTrait, BITCOIN_CANISTER_ID};

/// A `bitcoin_get_utxos` request the stub answered, as the stub records it.
#[derive(CandidType, Deserialize)]
enum UtxosRequest {
    /// The first page, at the request's confirmation floor.
    FirstPage { min_confirmations: Option<u32> },
    /// A further page, by its token: `index` counts the pages before it.
    Page { index: u32 },
}

/// The first page at the confirmation floor `min_confirmations`, as
/// [`BitcoinCanisterStub::requests`] names it.
pub fn first_page_request(min_confirmations: u32) -> String {
    format!("first page, floor {min_confirmations}")
}

/// The page after the first `index` pages, as [`BitcoinCanisterStub::requests`] names it.
pub fn page_request(index: u32) -> String {
    format!("page {index}")
}

impl UtxosRequest {
    fn name(&self) -> String {
        match self {
            Self::FirstPage {
                min_confirmations: Some(min_confirmations),
            } => first_page_request(*min_confirmations),
            Self::FirstPage {
                min_confirmations: None,
            } => "first page".to_string(),
            Self::Page { index } => page_request(*index),
        }
    }
}

pub struct BitcoinCanisterStub {
    pic: Arc<PocketIc>,
}

impl PicCanisterTrait for BitcoinCanisterStub {
    fn pic(&self) -> Arc<PocketIc> {
        self.pic.clone()
    }

    fn canister_id(&self) -> Principal {
        Principal::from_text(BITCOIN_CANISTER_ID).expect("Unexpected bitcoin canister id")
    }
}

impl BitcoinCanisterStub {
    /// The stub on `backend`'s `PocketIC`.
    pub fn of(backend: &PicBackend) -> Self {
        Self {
            pic: backend.pic.clone(),
        }
    }

    /// Adds `utxos` to those the stub serves.
    pub fn add_utxos(&self, utxos: Vec<Utxo>) {
        self.update::<()>(Principal::anonymous(), "add_utxos", utxos)
            .expect("add_utxos failed");
    }

    /// Moves the tip to `height`: a UTXO at a height up to it has `height - its height + 1`
    /// confirmations.
    pub fn set_tip_height(&self, height: Height) {
        self.update::<()>(Principal::anonymous(), "set_tip_height", height)
            .expect("set_tip_height failed");
    }

    /// Refuses every page token given out so far, as the Bitcoin canister does with
    /// `UnknownTipBlockHash`.
    pub fn refuse_page_tokens(&self) {
        self.update::<()>(Principal::anonymous(), "refuse_page_tokens", ())
            .expect("refuse_page_tokens failed");
    }

    /// The `bitcoin_get_utxos` requests answered so far, oldest first, by name: see
    /// [`first_page_request`] and [`page_request`].
    pub fn requests(&self) -> Vec<String> {
        self.query::<Vec<UtxosRequest>>(Principal::anonymous(), "utxos_requests", ())
            .expect("utxos_requests failed")
            .iter()
            .map(UtxosRequest::name)
            .collect()
    }

    /// Runs `call`, and returns what it returns with the requests the stub answered meanwhile.
    pub fn requests_during<T>(&self, call: impl FnOnce() -> T) -> (T, Vec<String>) {
        let before = self.requests().len();
        let result = call();
        (result, self.requests().split_off(before))
    }
}
