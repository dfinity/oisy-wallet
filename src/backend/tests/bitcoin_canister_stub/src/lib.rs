//! A stand-in for the Bitcoin canister in the backend's `PocketIC` tests, installed at its id.
//!
//! It serves one set of UTXOs, whatever the address, newest first and `PAGE_SIZE` to a page, with
//! page tokens and the `min_confirmations` filter, as the Bitcoin canister does. A test adds UTXOs,
//! moves the tip, refuses the page tokens given out so far, and reads which pages were requested.

use std::cell::RefCell;

use candid::CandidType;
use ic_cdk::{query, update};
use ic_cdk_bitcoin_canister::{
    GetUtxosRequest, GetUtxosResponse, Height, Page, Utxo, UtxosFilterInRequest,
};

/// UTXOs per page. The Bitcoin canister's pages hold 1,000; small pages let a test read many of
/// them with few UTXOs.
const PAGE_SIZE: usize = 10;

#[derive(Default)]
struct Chain {
    /// Newest first.
    utxos: Vec<Utxo>,
    tip_height: Height,
    /// Part of every page token; moving it on refuses the tokens given out before.
    token_epoch: u32,
    requests: Vec<UtxosRequest>,
}

/// A `bitcoin_get_utxos` request the stub answered.
#[derive(CandidType, Clone)]
enum UtxosRequest {
    /// The first page, at the request's confirmation floor.
    FirstPage { min_confirmations: Option<u32> },
    /// A further page, by its token: `index` counts the pages before it.
    Page { index: u32 },
}

thread_local! {
    static CHAIN: RefCell<Chain> = RefCell::new(Chain::default());
}

/// A page token: the epoch it was given out in, the height its read lists the UTXOs as of, and the
/// page's index.
fn page_token(epoch: u32, height: Height, index: u32) -> Page {
    Page::from(
        [
            epoch.to_be_bytes(),
            height.to_be_bytes(),
            index.to_be_bytes(),
        ]
        .concat(),
    )
}

fn parse_page_token(page: &[u8]) -> Option<(u32, Height, u32)> {
    let [e0, e1, e2, e3, h0, h1, h2, h3, i0, i1, i2, i3] = <[u8; 12]>::try_from(page).ok()?;
    Some((
        u32::from_be_bytes([e0, e1, e2, e3]),
        Height::from_be_bytes([h0, h1, h2, h3]),
        u32::from_be_bytes([i0, i1, i2, i3]),
    ))
}

#[update]
fn bitcoin_get_utxos(request: GetUtxosRequest) -> GetUtxosResponse {
    CHAIN.with_borrow_mut(|chain| {
        let (height, index) = match request.filter {
            Some(UtxosFilterInRequest::Page(page) | UtxosFilterInRequest::page(page)) => {
                let Some((epoch, height, index)) = parse_page_token(&page) else {
                    ic_cdk::trap("MalformedPage");
                };
                if epoch != chain.token_epoch {
                    ic_cdk::trap("UnknownTipBlockHash");
                }
                chain.requests.push(UtxosRequest::Page { index });
                (height, index)
            }
            filter => {
                let min_confirmations = match filter {
                    Some(
                        UtxosFilterInRequest::MinConfirmations(n)
                        | UtxosFilterInRequest::min_confirmations(n),
                    ) => Some(n),
                    _ => None,
                };
                chain
                    .requests
                    .push(UtxosRequest::FirstPage { min_confirmations });
                // A UTXO in the tip block has one confirmation.
                let depth = min_confirmations.unwrap_or(1).saturating_sub(1);
                (chain.tip_height.saturating_sub(depth), 0)
            }
        };

        let start = usize::try_from(index)
            .unwrap_or(usize::MAX)
            .saturating_mul(PAGE_SIZE);
        let mut listed = chain.utxos.iter().filter(|utxo| utxo.height <= height);
        let utxos: Vec<Utxo> = listed
            .by_ref()
            .skip(start)
            .take(PAGE_SIZE)
            .cloned()
            .collect();
        let next_page = listed
            .next()
            .is_some()
            .then(|| page_token(chain.token_epoch, height, index.saturating_add(1)));

        GetUtxosResponse {
            utxos,
            tip_block_hash: vec![],
            tip_height: height,
            next_page,
        }
    })
}

#[update]
fn add_utxos(utxos: Vec<Utxo>) {
    CHAIN.with_borrow_mut(|chain| {
        chain.utxos.extend(utxos);
        chain.utxos.sort_by(|a, b| {
            b.height
                .cmp(&a.height)
                .then_with(|| a.outpoint.cmp(&b.outpoint))
        });
    });
}

#[update]
fn set_tip_height(height: Height) {
    CHAIN.with_borrow_mut(|chain| chain.tip_height = height);
}

/// Refuses every page token given out so far, as the Bitcoin canister does with
/// `UnknownTipBlockHash` once the block a token was read at is gone.
#[update]
fn refuse_page_tokens() {
    CHAIN.with_borrow_mut(|chain| chain.token_epoch = chain.token_epoch.wrapping_add(1));
}

/// The `bitcoin_get_utxos` requests answered so far, oldest first.
#[query]
fn utxos_requests() -> Vec<UtxosRequest> {
    CHAIN.with_borrow(|chain| chain.requests.clone())
}
