//! A canister that passes calls on to the backend, so that a test can call the backend as another
//! canister does. Such calls skip message inspection.
//!
//! Like [`super::scripted_ledger`], the Wasm module is put together byte by byte rather than
//! compiled. Each method it exports copies its own argument, calls the backend's method of the same
//! name with those bytes, and answers with the backend's reply, or rejects with the backend's
//! reject message.

use candid::Principal;
use pocket_ic::{PocketIc, RejectResponse};

use super::scripted_ledger::{len, name, section, sleb, uleb};

/// Enough for the calls a test makes, each with an argument of up to 2 MiB.
const RELAY_CYCLES: u128 = 10_000_000_000_000;

const WASM_PAGE_BYTES: u32 = 64 * 1024;

/// Where arguments and answers are copied to: the second page, past the data segment.
const BUFFER_AT: u32 = WASM_PAGE_BYTES;

/// The first page for the data segment, then room for an argument or answer of up to 2 MiB, the
/// most a call between canisters carries.
const PAGES: u32 = 1 + 2 * 1024 * 1024 / WASM_PAGE_BYTES + 1;

// Imported functions, in the order the module imports them.
const MSG_ARG_DATA_SIZE: u8 = 0;
const MSG_ARG_DATA_COPY: u8 = 1;
const CALL_NEW: u8 = 2;
const CALL_DATA_APPEND: u8 = 3;
const CALL_PERFORM: u8 = 4;
const MSG_REPLY_DATA_APPEND: u8 = 5;
const MSG_REPLY: u8 = 6;
const MSG_REJECT_MSG_SIZE: u8 = 7;
const MSG_REJECT_MSG_COPY: u8 = 8;
const MSG_REJECT: u8 = 9;

/// The two callbacks follow the imports; the relayed methods follow them.
const ON_REPLY: u8 = 10;
const ON_REJECT: u8 = 11;
const FIRST_METHOD: u32 = 12;

/// Deploys a canister that passes each of `methods` on to `backend`.
pub fn deploy(pic: &PocketIc, backend: Principal, methods: &[&str]) -> Principal {
    let relay = pic.create_canister();
    pic.add_cycles(relay, RELAY_CYCLES);
    pic.install_canister(relay, module(backend, methods), vec![], None);
    relay
}

/// Calls `method` on `relay`, which calls the backend's `method` with `arg` as it is.
pub fn call(
    pic: &PocketIc,
    relay: Principal,
    method: &str,
    arg: Vec<u8>,
) -> Result<Vec<u8>, RejectResponse> {
    pic.update_call(relay, Principal::anonymous(), method, arg)
}

fn module(backend: Principal, methods: &[&str]) -> Vec<u8> {
    // The backend's id, then the method names, back to back from address 0.
    let mut data = backend.as_slice().to_vec();
    let mut names = Vec::new();
    for method in methods {
        names.push((len(&data), len(method.as_bytes())));
        data.extend_from_slice(method.as_bytes());
    }
    assert!(
        len(&data) < BUFFER_AT,
        "the data segment fits in the first page"
    );

    let mut module = b"\0asm\x01\0\0\0".to_vec();

    // Types: 0 `() -> ()`, 1 `() -> i32`, 2 `(i32, i32, i32) -> ()`, 3 `(i32, i32) -> ()`,
    // 4 `(i32 × 8) -> ()`, 5 `(i32) -> ()`.
    let i32_params = |count: usize| {
        let mut params = vec![0x60, u8::try_from(count).expect("few parameters")];
        params.extend(std::iter::repeat_n(0x7f, count));
        params
    };
    let mut types = vec![6, 0x60, 0, 0, 0x60, 0, 1, 0x7f];
    for count in [3, 2, 8, 1] {
        types.extend(i32_params(count));
        types.push(0);
    }
    section(&mut module, 1, &types);

    let mut imports = vec![10];
    for (field, type_index) in [
        ("msg_arg_data_size", 1),
        ("msg_arg_data_copy", 2),
        ("call_new", 4),
        ("call_data_append", 3),
        ("call_perform", 1),
        ("msg_reply_data_append", 3),
        ("msg_reply", 0),
        ("msg_reject_msg_size", 1),
        ("msg_reject_msg_copy", 2),
        ("msg_reject", 3),
    ] {
        name(&mut imports, "ic0");
        name(&mut imports, field);
        imports.extend([0x00, type_index]);
    }
    section(&mut module, 2, &imports);

    // The two callbacks take the environment value; the relayed methods take nothing.
    let mut functions = Vec::new();
    uleb(2 + len(methods), &mut functions);
    functions.extend([5, 5]);
    functions.extend(std::iter::repeat_n(0, methods.len()));
    section(&mut module, 3, &functions);

    // A table of two function references, for the callbacks `call_new` names by index.
    section(&mut module, 4, &[1, 0x70, 0x00, 2]);

    let mut memory = vec![1, 0x00];
    uleb(PAGES, &mut memory);
    section(&mut module, 5, &memory);

    let mut exports = Vec::new();
    uleb(len(methods), &mut exports);
    for (index, method) in (FIRST_METHOD..).zip(methods) {
        name(&mut exports, &format!("canister_update {method}"));
        exports.push(0x00);
        uleb(index, &mut exports);
    }
    section(&mut module, 7, &exports);

    // The callbacks at table indices 0 (reply) and 1 (reject).
    section(
        &mut module,
        9,
        &[1, 0x00, 0x41, 0, 0x0b, 2, ON_REPLY, ON_REJECT],
    );

    let mut code = Vec::new();
    uleb(2 + len(methods), &mut code);
    // On a reply: answer with its bytes. Local 0 is the environment value, reused for the size.
    let on_reply = function_body(
        &[],
        &[
            copy_to_buffer(MSG_ARG_DATA_SIZE, MSG_ARG_DATA_COPY),
            send_buffer(MSG_REPLY_DATA_APPEND),
            vec![0x10, MSG_REPLY],
        ]
        .concat(),
    );
    // On a reject: reject with its message.
    let on_reject = function_body(
        &[],
        &[
            copy_to_buffer(MSG_REJECT_MSG_SIZE, MSG_REJECT_MSG_COPY),
            send_buffer(MSG_REJECT),
        ]
        .concat(),
    );
    code.extend(on_reply);
    code.extend(on_reject);
    for (name_at, name_len) in &names {
        // Copy the argument, call the backend with it, and trap if the call could not be made.
        let mut body = copy_to_buffer(MSG_ARG_DATA_SIZE, MSG_ARG_DATA_COPY);
        for value in [0, len(backend.as_slice()), *name_at, *name_len, 0, 0, 1, 0] {
            i32_const(value, &mut body);
        }
        body.extend([0x10, CALL_NEW]);
        body.extend(send_buffer(CALL_DATA_APPEND));
        body.extend([0x10, CALL_PERFORM, 0x04, 0x40, 0x00, 0x0b]);
        code.extend(function_body(&[0x7f], &body));
    }
    section(&mut module, 10, &code);

    let mut segment = vec![1, 0x00, 0x41, 0, 0x0b];
    uleb(len(&data), &mut segment);
    segment.extend(data);
    section(&mut module, 11, &segment);

    module
}

/// A function body with one local of each type in `locals`, ending after `instructions`.
fn function_body(locals: &[u8], instructions: &[u8]) -> Vec<u8> {
    let mut body = Vec::new();
    uleb(len(locals), &mut body);
    for value_type in locals {
        body.extend([1, *value_type]);
    }
    body.extend_from_slice(instructions);
    body.push(0x0b);

    let mut sized = Vec::new();
    uleb(len(&body), &mut sized);
    sized.extend(body);
    sized
}

/// Copies `size()` bytes to the buffer with `copy(BUFFER_AT, 0, size)`, keeping the size in
/// local 0.
fn copy_to_buffer(size: u8, copy: u8) -> Vec<u8> {
    let mut instructions = Vec::new();
    i32_const(BUFFER_AT, &mut instructions);
    i32_const(0, &mut instructions);
    instructions.extend([0x10, size, 0x22, 0, 0x10, copy]);
    instructions
}

/// Calls `send(BUFFER_AT, size)` with the size kept in local 0.
fn send_buffer(send: u8) -> Vec<u8> {
    let mut instructions = Vec::new();
    i32_const(BUFFER_AT, &mut instructions);
    instructions.extend([0x20, 0, 0x10, send]);
    instructions
}

fn i32_const(value: u32, out: &mut Vec<u8>) {
    out.push(0x41);
    sleb(value, out);
}
