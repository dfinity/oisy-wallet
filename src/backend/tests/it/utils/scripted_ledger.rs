//! A stand-in ledger that answers the three calls tips make — `icrc1_fee`,
//! `icrc2_allowance` and `icrc2_transfer_from` — with bytes the test picks, so a
//! test decides how large each answer is.
//!
//! The Wasm module is put together byte by byte here rather than compiled,
//! which needs no toolchain and no dependency: each method appends one stretch
//! of the canister's memory to its reply and sends it. Answers given as bytes
//! sit in a data segment at the start of memory. An answer given as a length is
//! that many bytes of memory nothing wrote to: zeros, which are not Candid.

use candid::{encode_args, CandidType, Principal};
use pocket_ic::PocketIc;
use pretty_assertions::assert_eq;

/// What one method answers.
pub enum Answer {
    /// These bytes, usually a Candid encoding.
    Bytes(Vec<u8>),
    /// This many zero bytes.
    Zeros(u32),
}

/// Enough for the canister to produce its answers.
const LEDGER_CYCLES: u128 = 2_000_000_000_000;

const WASM_PAGE_BYTES: u32 = 64 * 1024;

/// Deploys the same ledger as [`deploy`] at `ledger`, an id the test picks, such
/// as one the backend treats differently. The id must belong to a subnet the
/// `PocketIc` instance has.
pub fn deploy_at(
    pic: &PocketIc,
    ledger: Principal,
    fee: Answer,
    allowance: Answer,
    transfer_from: Answer,
) -> Principal {
    pic.create_canister_with_id(None, None, ledger)
        .expect("the id belongs to a subnet of this instance and is free");
    install(pic, ledger, fee, allowance, transfer_from);
    ledger
}

fn install(
    pic: &PocketIc,
    ledger: Principal,
    fee: Answer,
    allowance: Answer,
    transfer_from: Answer,
) {
    pic.add_cycles(ledger, LEDGER_CYCLES);
    pic.install_canister(
        ledger,
        module(&[
            ("icrc1_fee", fee),
            ("icrc2_allowance", allowance),
            ("icrc2_transfer_from", transfer_from),
        ]),
        vec![],
        None,
    );
}

/// Deploys a ledger whose `icrc1_fee`, `icrc2_allowance` and
/// `icrc2_transfer_from` answer `fee`, `allowance` and `transfer_from`.
pub fn deploy(pic: &PocketIc, fee: Answer, allowance: Answer, transfer_from: Answer) -> Principal {
    let ledger = pic.create_canister();
    install(pic, ledger, fee, allowance, transfer_from);
    ledger
}

/// `value`'s Candid encoding followed by a second value, a vector of `u32::MAX`
/// empty elements, which takes five bytes.
pub fn followed_by_long_empty_vector(value: impl CandidType) -> Vec<u8> {
    let mut answer = encode_args((value, vec![(); 1])).expect("the answer encodes");
    assert_eq!(
        answer.pop(),
        Some(1),
        "the vector's length is the last byte"
    );
    uleb(u32::MAX, &mut answer);
    answer
}

fn module(methods: &[(&str, Answer)]) -> Vec<u8> {
    // The answers given as bytes, back to back from address 0.
    let data: Vec<u8> = methods
        .iter()
        .flat_map(|(_, answer)| match answer {
            Answer::Bytes(bytes) => bytes.clone(),
            Answer::Zeros(_) => Vec::new(),
        })
        .collect();
    // Zeros are read from the first page past the data, which nothing writes to.
    let zeros_at = (len(&data) / WASM_PAGE_BYTES + 1) * WASM_PAGE_BYTES;
    let mut next_byte = 0;
    let spans: Vec<(u32, u32)> = methods
        .iter()
        .map(|(_, answer)| match answer {
            Answer::Bytes(bytes) => {
                let at = next_byte;
                next_byte += len(bytes);
                (at, len(bytes))
            }
            Answer::Zeros(count) => (zeros_at, *count),
        })
        .collect();
    let pages = spans
        .iter()
        .map(|(at, count)| (at + count).div_ceil(WASM_PAGE_BYTES))
        .max()
        .unwrap_or(1)
        .max(1);
    let methods_count = len(&spans);

    let mut module = b"\0asm\x01\0\0\0".to_vec();

    // Types: 0 is `(i32, i32) -> ()`, 1 is `() -> ()`.
    section(&mut module, 1, &[2, 0x60, 2, 0x7f, 0x7f, 0, 0x60, 0, 0]);

    // Imports, which take function indices 0 and 1.
    let mut imports = vec![2];
    for (field, type_index) in [("msg_reply_data_append", 0), ("msg_reply", 1)] {
        name(&mut imports, "ic0");
        name(&mut imports, field);
        imports.extend([0x00, type_index]);
    }
    section(&mut module, 2, &imports);

    // One function of type 1 per method, from index 2.
    let mut functions = Vec::new();
    uleb(methods_count, &mut functions);
    functions.extend(std::iter::repeat_n(1, spans.len()));
    section(&mut module, 3, &functions);

    let mut memory = vec![1, 0x00];
    uleb(pages, &mut memory);
    section(&mut module, 5, &memory);

    let mut exports = Vec::new();
    uleb(methods_count, &mut exports);
    for (index, (method, _)) in (2..).zip(methods) {
        name(&mut exports, &format!("canister_update {method}"));
        exports.push(0x00);
        uleb(index, &mut exports);
    }
    section(&mut module, 7, &exports);

    // Each body: no locals, `msg_reply_data_append(at, count)`, `msg_reply()`.
    let mut code = Vec::new();
    uleb(methods_count, &mut code);
    for (at, count) in &spans {
        let mut body = vec![0];
        for value in [at, count] {
            body.push(0x41);
            sleb(*value, &mut body);
        }
        body.extend([0x10, 0, 0x10, 1, 0x0b]);
        uleb(len(&body), &mut code);
        code.extend(body);
    }
    section(&mut module, 10, &code);

    // One active segment for memory 0 at offset 0.
    let mut segment = vec![1, 0x00, 0x41, 0, 0x0b];
    uleb(len(&data), &mut segment);
    segment.extend(data);
    section(&mut module, 11, &segment);

    module
}

pub(super) fn section(module: &mut Vec<u8>, id: u8, body: &[u8]) {
    module.push(id);
    uleb(len(body), module);
    module.extend_from_slice(body);
}

pub(super) fn name(out: &mut Vec<u8>, name: &str) {
    uleb(len(name.as_bytes()), out);
    out.extend_from_slice(name.as_bytes());
}

pub(super) fn len<T>(items: &[T]) -> u32 {
    u32::try_from(items.len()).expect("the module stays far below 4 GiB")
}

/// Unsigned LEB128, for sizes, counts and indices.
pub(super) fn uleb(mut value: u32, out: &mut Vec<u8>) {
    loop {
        let byte = u8::try_from(value & 0x7f).expect("seven bits fit in a byte");
        value >>= 7;
        if value == 0 {
            out.push(byte);
            return;
        }
        out.push(byte | 0x80);
    }
}

/// Signed LEB128, for the operand of `i32.const`. Only ever given values that
/// are non-negative as an `i32`, so the last byte only has to keep its sign
/// bit clear.
pub(super) fn sleb(mut value: u32, out: &mut Vec<u8>) {
    loop {
        let byte = u8::try_from(value & 0x7f).expect("seven bits fit in a byte");
        value >>= 7;
        if value == 0 && byte & 0x40 == 0 {
            out.push(byte);
            return;
        }
        out.push(byte | 0x80);
    }
}
