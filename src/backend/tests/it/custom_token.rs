use std::{sync::LazyLock, time::Duration};

use candid::Principal;
use pretty_assertions::assert_eq;
use shared::types::{
    custom_token::{
        ChainId, CustomToken, Dip721Token, ErcToken, ErcTokenId, ExtV2Token, IcPunksToken,
        Icrc7Token, IcrcToken, SplToken, SplTokenId, Token,
    },
    Stats, TokenVersion,
};

use crate::{
    exchange::enable_exchange_rate_refresh,
    utils::{
        assertion::{assert_custom_tokens_eq, assert_tokens_data_eq},
        mock::{CALLER, USER_1},
        pocketic::{controller, setup, PicCanisterTrait, REFUSED_BY_INSPECTION},
    },
};

static ICRC_TOKEN: LazyLock<IcrcToken> = LazyLock::new(|| IcrcToken {
    ledger_id: Principal::from_text("ddsp7-7iaaa-aaaaq-aacqq-cai").unwrap(),
    index_id: Some(Principal::from_text("dnqcx-eyaaa-aaaaq-aacrq-cai").unwrap()),
});
static USER_TOKEN: LazyLock<CustomToken> = LazyLock::new(|| CustomToken {
    token: Token::Icrc(ICRC_TOKEN.clone()),
    enabled: true,
    version: None,
    section: None,
    allow_external_content_source: None,
    allowed_external_content_source_urls: None,
});
static ANOTHER_USER_TOKEN: LazyLock<CustomToken> = LazyLock::new(|| CustomToken {
    token: Token::Icrc(IcrcToken {
        ledger_id: Principal::from_text("uf2wh-taaaa-aaaaq-aabna-cai").unwrap(),
        index_id: Some(Principal::from_text("ux4b6-7qaaa-aaaaq-aaboa-cai").unwrap()),
    }),
    enabled: true,
    version: None,
    section: None,
    allow_external_content_source: None,
    allowed_external_content_source_urls: None,
});
static USER_TOKEN_NO_INDEX: LazyLock<CustomToken> = LazyLock::new(|| CustomToken {
    token: Token::Icrc(IcrcToken {
        ledger_id: Principal::from_text("ddsp7-7iaaa-aaaaq-aacqq-cai").unwrap(),
        index_id: None,
    }),
    enabled: true,
    version: None,
    section: None,
    allow_external_content_source: None,
    allowed_external_content_source_urls: None,
});
static SPL_TOKEN_ID: LazyLock<SplTokenId> =
    LazyLock::new(|| SplTokenId("AQoKYV7tYpTrFZN6P5oUufbQKAUr9mNYGe1TTJC9wajM".to_string()));
static SPL_TOKEN: LazyLock<CustomToken> = LazyLock::new(|| CustomToken {
    token: Token::SplMainnet(SplToken {
        token_address: SPL_TOKEN_ID.clone(),
        symbol: Some("BOOONDOGGLE".to_string()),
        decimals: Some(u8::MAX),
    }),
    enabled: true,
    version: None,
    section: None,
    allow_external_content_source: None,
    allowed_external_content_source_urls: None,
});
static ERC20_TOKEN_ID: LazyLock<ErcTokenId> =
    LazyLock::new(|| ErcTokenId("0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913".to_string()));
static ERC20_CHAIN_ID: LazyLock<ChainId> = LazyLock::new(|| 8453);
static ERC20_TOKEN: LazyLock<CustomToken> = LazyLock::new(|| CustomToken {
    token: Token::Erc20(ErcToken {
        token_address: ERC20_TOKEN_ID.clone(),
        chain_id: *ERC20_CHAIN_ID,
    }),
    enabled: true,
    version: None,
    section: None,
    allow_external_content_source: None,
    allowed_external_content_source_urls: None,
});
static ERC4626_TOKEN_ID: LazyLock<ErcTokenId> =
    LazyLock::new(|| ErcTokenId("0x0d877dc7c8fa3ad980dfdb18b48ec9f8768359c4".to_string()));
static ERC4626_CHAIN_ID: LazyLock<ChainId> = LazyLock::new(|| 8453);
static ERC4626_TOKEN: LazyLock<CustomToken> = LazyLock::new(|| CustomToken {
    token: Token::Erc20(ErcToken {
        token_address: ERC4626_TOKEN_ID.clone(),
        chain_id: *ERC4626_CHAIN_ID,
    }),
    enabled: true,
    version: None,
    section: None,
    allow_external_content_source: None,
    allowed_external_content_source_urls: None,
});
static ERC721_TOKEN_ID: LazyLock<ErcTokenId> =
    LazyLock::new(|| ErcTokenId("0x8821bee2ba0df28761afff119d66390d594cd280".to_string()));
static ERC721_CHAIN_ID: LazyLock<ChainId> = LazyLock::new(|| 137);
static ERC721_TOKEN: LazyLock<CustomToken> = LazyLock::new(|| CustomToken {
    token: Token::Erc721(ErcToken {
        token_address: ERC721_TOKEN_ID.clone(),
        chain_id: *ERC721_CHAIN_ID,
    }),
    enabled: true,
    version: None,
    section: None,
    allow_external_content_source: Some(true),
    allowed_external_content_source_urls: None,
});
static ERC1155_TOKEN_ID: LazyLock<ErcTokenId> =
    LazyLock::new(|| ErcTokenId("0x6a00bfd7f89204721aaf9aec39592cf444bff845".to_string()));
static ERC1155_CHAIN_ID: LazyLock<ChainId> = LazyLock::new(|| 42161);
static ERC1155_TOKEN: LazyLock<CustomToken> = LazyLock::new(|| CustomToken {
    token: Token::Erc1155(ErcToken {
        token_address: ERC1155_TOKEN_ID.clone(),
        chain_id: *ERC1155_CHAIN_ID,
    }),
    enabled: true,
    version: None,
    section: None,
    allow_external_content_source: Some(false),
    allowed_external_content_source_urls: None,
});
static EXT_V2_TOKEN: LazyLock<CustomToken> = LazyLock::new(|| CustomToken {
    token: Token::ExtV2(ExtV2Token {
        canister_id: Principal::from_text("ckbgq-4yaaa-aaaak-qi2xq-cai").unwrap(),
    }),
    enabled: true,
    version: None,
    section: None,
    allow_external_content_source: None,
    allowed_external_content_source_urls: None,
});
static DIP721_TOKEN: LazyLock<CustomToken> = LazyLock::new(|| CustomToken {
    token: Token::Dip721(Dip721Token {
        canister_id: Principal::from_text("qcg3w-tyaaa-aaaah-qakea-cai").unwrap(),
    }),
    enabled: true,
    version: None,
    section: None,
    allow_external_content_source: None,
    allowed_external_content_source_urls: None,
});
static ICPUNKS_TOKEN: LazyLock<CustomToken> = LazyLock::new(|| CustomToken {
    token: Token::IcPunks(IcPunksToken {
        canister_id: Principal::from_text("qcg3w-tyaaa-aaaah-qakea-cai").unwrap(),
    }),
    enabled: true,
    version: None,
    section: None,
    allow_external_content_source: None,
    allowed_external_content_source_urls: None,
});
static ICRC7_TOKEN: LazyLock<CustomToken> = LazyLock::new(|| CustomToken {
    token: Token::Icrc7(Icrc7Token {
        canister_id: Principal::from_text("xea2t-daaaa-aaaaj-qnp2a-cai").unwrap(),
    }),
    enabled: true,
    version: None,
    section: None,
    allow_external_content_source: None,
    allowed_external_content_source_urls: None,
});
static LOTS_OF_CUSTOM_TOKENS: LazyLock<Vec<CustomToken>> = LazyLock::new(|| {
    vec![
        USER_TOKEN.clone(),
        ANOTHER_USER_TOKEN.clone(),
        SPL_TOKEN.clone(),
        ERC20_TOKEN.clone(),
        ERC721_TOKEN.clone(),
        ERC1155_TOKEN.clone(),
        ERC4626_TOKEN.clone(),
        EXT_V2_TOKEN.clone(),
        DIP721_TOKEN.clone(),
        ICPUNKS_TOKEN.clone(),
        ICRC7_TOKEN.clone(),
    ]
});

#[test]
fn test_add_custom_tokens() {
    for token in LOTS_OF_CUSTOM_TOKENS.iter() {
        test_add_custom_token(token);
    }
}

/// Sanity check for the `caller_is_registered_user` guard on
/// `set_custom_token`: a non-anonymous caller that has not created a user
/// profile must be rejected by the guard before any endpoint logic runs.
#[test]
fn test_set_custom_token_requires_registered_user() {
    let pic_setup = setup();
    // Non-anonymous caller, but no user profile has been created.
    let caller = Principal::from_text(CALLER).unwrap();

    let response = pic_setup.update::<()>(caller, "set_custom_token", USER_TOKEN.clone());

    assert_eq!(
        response,
        Err("Update call error. RejectionCode: CanisterReject, Error: Update call error. RejectionCode: CanisterReject, Error: Caller has no user profile. Please create a user profile first via `create_user_profile`.".to_string())
    );
}

#[test]
fn test_set_custom_token_rejects_too_many_allowed_external_content_source_urls() {
    let pic_setup = setup();

    let caller = Principal::from_text(CALLER).unwrap();
    pic_setup.ensure_user_profile(caller);

    let too_many_urls: Vec<String> = (0..21)
        .map(|i| format!("https://example.com/asset/{i}"))
        .collect();
    let token = CustomToken {
        allowed_external_content_source_urls: Some(too_many_urls),
        ..USER_TOKEN.clone()
    };

    let result = pic_setup.update::<()>(caller, "set_custom_token", token);

    assert!(result.is_err());
    assert!(result
        .unwrap_err()
        .contains("allowed_external_content_source_urls length should not exceed 20"));
}

#[test]
fn test_set_custom_token_rejects_overlong_allowed_external_content_source_url() {
    let pic_setup = setup();

    let caller = Principal::from_text(CALLER).unwrap();
    pic_setup.ensure_user_profile(caller);

    let overlong_url = format!("https://example.com/{}", "a".repeat(2049));
    let token = CustomToken {
        allowed_external_content_source_urls: Some(vec![overlong_url]),
        ..USER_TOKEN.clone()
    };

    let result = pic_setup.update::<()>(caller, "set_custom_token", token);

    assert!(result.is_err());
    assert!(result
        .unwrap_err()
        .contains("allowed_external_content_source_urls entry length should not exceed 2048"));
}

#[test]
fn test_set_many_custom_tokens_rejects_too_many_allowed_external_content_source_urls() {
    let pic_setup = setup();

    let caller = Principal::from_text(CALLER).unwrap();
    pic_setup.ensure_user_profile(caller);

    let too_many_urls: Vec<String> = (0..21)
        .map(|i| format!("https://example.com/asset/{i}"))
        .collect();
    let tokens = vec![
        USER_TOKEN.clone(),
        CustomToken {
            allowed_external_content_source_urls: Some(too_many_urls),
            ..ANOTHER_USER_TOKEN.clone()
        },
    ];

    let result = pic_setup.update::<()>(caller, "set_many_custom_tokens", tokens);

    assert!(result.is_err());
    assert!(result
        .unwrap_err()
        .contains("allowed_external_content_source_urls length should not exceed 20"));
}

#[test]
fn test_set_custom_token_accepts_allowed_external_content_source_urls_at_limit() {
    let pic_setup = setup();

    let caller = Principal::from_text(CALLER).unwrap();
    pic_setup.ensure_user_profile(caller);

    let urls_at_limit: Vec<String> = (0..20)
        .map(|i| format!("https://example.com/asset/{i}"))
        .collect();
    let token = CustomToken {
        allowed_external_content_source_urls: Some(urls_at_limit),
        ..USER_TOKEN.clone()
    };

    let result = pic_setup.update::<()>(caller, "set_custom_token", token);

    assert_eq!(result, Ok(()));
}

/// 42 characters, as decoding requires, but not hex.
fn evm_address_that_is_not_hex() -> ErcTokenId {
    ErcTokenId(format!("0x{}", "g".repeat(40)))
}

#[test]
fn test_set_custom_token_rejects_an_evm_address_that_is_not_hex() {
    let pic_setup = setup();

    let caller = Principal::from_text(CALLER).unwrap();
    pic_setup.ensure_user_profile(caller);

    let token = CustomToken {
        token: Token::Erc20(ErcToken {
            token_address: evm_address_that_is_not_hex(),
            chain_id: *ERC20_CHAIN_ID,
        }),
        ..ERC20_TOKEN.clone()
    };

    let result = pic_setup.update::<()>(caller, "set_custom_token", token);

    assert!(result.is_err());
    assert!(result
        .unwrap_err()
        .contains("token_address should be 0x followed by 40 hex digits"));
    assert_eq!(
        pic_setup.update::<Vec<CustomToken>>(caller, "list_custom_tokens", ()),
        Ok(Vec::new())
    );
}

#[test]
fn test_set_many_custom_tokens_rejects_an_evm_address_that_is_not_hex() {
    let pic_setup = setup();

    let caller = Principal::from_text(CALLER).unwrap();
    pic_setup.ensure_user_profile(caller);

    let tokens = vec![
        USER_TOKEN.clone(),
        CustomToken {
            token: Token::Erc721(ErcToken {
                token_address: evm_address_that_is_not_hex(),
                chain_id: *ERC721_CHAIN_ID,
            }),
            ..ERC721_TOKEN.clone()
        },
    ];

    let result = pic_setup.update::<()>(caller, "set_many_custom_tokens", tokens);

    assert!(result.is_err());
    assert!(result
        .unwrap_err()
        .contains("token_address should be 0x followed by 40 hex digits"));
    assert_eq!(
        pic_setup.update::<Vec<CustomToken>>(caller, "list_custom_tokens", ()),
        Ok(Vec::new()),
        "Nothing of the list should be saved."
    );
}

fn test_add_custom_token(user_token: &CustomToken) {
    let pic_setup = setup();

    let caller = Principal::from_text(CALLER).unwrap();
    pic_setup.ensure_user_profile(caller);

    let before_set = pic_setup.update::<Vec<CustomToken>>(caller, "list_custom_tokens", ());

    assert_eq!(before_set, Ok(Vec::new()));

    let result = pic_setup.update::<()>(caller, "set_custom_token", user_token.clone());

    assert_eq!(result, Ok(()));

    let after_set = pic_setup.update::<Vec<CustomToken>>(caller, "list_custom_tokens", ());

    let expected_tokens: Vec<CustomToken> = vec![user_token.with_incremented_version()];
    assert_tokens_data_eq(&after_set.unwrap(), &expected_tokens);
}

#[test]
fn test_remove_custom_spl_token() {
    test_remove_custom_token(&SPL_TOKEN);
}

#[test]
fn test_remove_custom_erc20_token() {
    test_remove_custom_token(&ERC20_TOKEN);
}

#[test]
fn test_remove_custom_erc721_token() {
    test_remove_custom_token(&ERC721_TOKEN);
}

#[test]
fn test_remove_custom_erc1155_token() {
    test_remove_custom_token(&ERC1155_TOKEN);
}

#[test]
fn test_remove_custom_erc4626_token() {
    test_remove_custom_token(&ERC4626_TOKEN);
}

#[test]
fn test_remove_custom_icrc_token() {
    test_remove_custom_token(&USER_TOKEN);
}

#[test]
fn test_remove_custom_ext_v2_token() {
    test_remove_custom_token(&EXT_V2_TOKEN);
}

#[test]
fn test_remove_custom_di721_token() {
    test_remove_custom_token(&DIP721_TOKEN);
}

#[test]
fn test_remove_custom_icpunks_token() {
    test_remove_custom_token(&ICPUNKS_TOKEN);
}

#[test]
fn test_remove_custom_icrc7_token() {
    test_remove_custom_token(&ICRC7_TOKEN);
}

#[test]
fn test_remove_custom_no_index_token() {
    test_remove_custom_token(&USER_TOKEN_NO_INDEX);
}

fn test_remove_custom_token(token: &CustomToken) {
    let pic_setup = setup();

    let caller = Principal::from_text(CALLER).unwrap();
    pic_setup.ensure_user_profile(caller);

    let before_set = pic_setup.update::<Vec<CustomToken>>(caller, "list_custom_tokens", ());

    assert_eq!(before_set, Ok(Vec::new()));

    let result = pic_setup.update::<()>(caller, "set_custom_token", token.clone());

    assert_eq!(result, Ok(()));

    let before_remove = pic_setup.update::<Vec<CustomToken>>(caller, "list_custom_tokens", ());

    let expected_tokens: Vec<CustomToken> = vec![token.with_incremented_version()];
    assert_tokens_data_eq(&before_remove.unwrap(), &expected_tokens);

    let result = pic_setup.update::<()>(caller, "remove_custom_token", token.clone());

    assert_eq!(result, Ok(()));

    let after_remove = pic_setup.update::<Vec<CustomToken>>(caller, "list_custom_tokens", ());

    assert_eq!(after_remove, Ok(Vec::new()));
}

#[test]
fn test_update_custom_token_with_index() {
    test_update_custom_token(&USER_TOKEN);
}

#[test]
fn test_update_custom_token_without_index() {
    test_update_custom_token(&USER_TOKEN_NO_INDEX);
}

fn test_update_custom_token(user_token: &CustomToken) {
    let pic_setup = setup();

    let caller = Principal::from_text(CALLER).unwrap();
    pic_setup.ensure_user_profile(caller);

    let result = pic_setup.update::<()>(caller, "set_custom_token", user_token.clone());

    assert!(result.is_ok());

    let results = pic_setup.update::<Vec<CustomToken>>(caller, "list_custom_tokens", ());

    let expected_tokens: Vec<CustomToken> = vec![user_token.with_incremented_version()];

    assert!(results.is_ok());

    assert_custom_tokens_eq(&results.clone().unwrap(), &expected_tokens);

    let update_token: CustomToken = CustomToken {
        enabled: false,
        token: user_token.token.clone(),
        version: results.unwrap().first().unwrap().version,
        section: user_token.section.clone(),
        allow_external_content_source: user_token.allow_external_content_source,
        allowed_external_content_source_urls: user_token
            .allowed_external_content_source_urls
            .clone(),
    };

    let update_result = pic_setup.update::<()>(caller, "set_custom_token", update_token.clone());

    assert!(update_result.is_ok());

    let updated_results = pic_setup.update::<Vec<CustomToken>>(caller, "list_custom_tokens", ());

    let expected_updated_tokens: Vec<CustomToken> = vec![update_token.with_incremented_version()];

    assert!(updated_results.is_ok());

    let updated_tokens = updated_results.unwrap();

    assert_custom_tokens_eq(&updated_tokens.clone(), &expected_updated_tokens);
}

#[test]
fn test_add_many_custom_tokens_with_index() {
    test_add_many_custom_tokens(&USER_TOKEN);
}

#[test]
fn test_add_many_custom_tokens_without_index() {
    test_add_many_custom_tokens(&USER_TOKEN_NO_INDEX);
}

fn test_add_many_custom_tokens(user_token: &CustomToken) {
    let pic_setup = setup();

    let caller = Principal::from_text(CALLER).unwrap();
    pic_setup.ensure_user_profile(caller);

    let before_set = pic_setup.update::<Vec<CustomToken>>(caller, "list_custom_tokens", ());

    assert!(before_set.is_ok());
    assert_eq!(before_set.unwrap().len(), 0);

    let tokens: Vec<CustomToken> = vec![user_token.clone(), ANOTHER_USER_TOKEN.clone()];

    let result = pic_setup.update::<()>(caller, "set_many_custom_tokens", tokens);

    assert!(result.is_ok());

    let after_set = pic_setup.update::<Vec<CustomToken>>(caller, "list_custom_tokens", ());

    let expected_tokens: Vec<CustomToken> = vec![
        user_token.with_incremented_version(),
        ANOTHER_USER_TOKEN.with_incremented_version(),
    ];
    assert_tokens_data_eq(&after_set.unwrap(), &expected_tokens);
}

#[test]
fn test_update_many_custom_tokens_with_index() {
    test_update_many_custom_tokens(&USER_TOKEN);
}

#[test]
fn test_update_many_custom_tokens_without_index() {
    test_update_many_custom_tokens(&USER_TOKEN_NO_INDEX);
}

fn test_update_many_custom_tokens(user_token: &CustomToken) {
    let pic_setup = setup();

    let caller = Principal::from_text(CALLER).unwrap();
    pic_setup.ensure_user_profile(caller);

    let tokens: Vec<CustomToken> = vec![user_token.clone(), ANOTHER_USER_TOKEN.clone()];

    let result = pic_setup.update::<()>(caller, "set_many_custom_tokens", tokens.clone());

    assert!(result.is_ok());

    let results = pic_setup.update::<Vec<CustomToken>>(caller, "list_custom_tokens", ());

    assert!(results.is_ok());

    let expected_tokens: Vec<CustomToken> = vec![
        user_token.with_incremented_version(),
        ANOTHER_USER_TOKEN.with_incremented_version(),
    ];

    assert_custom_tokens_eq(&results.clone().unwrap(), &expected_tokens);

    let update_token: CustomToken = CustomToken {
        enabled: false,
        token: user_token.token.clone(),
        version: results.clone().unwrap().first().unwrap().version,
        section: user_token.section.clone(),
        allow_external_content_source: user_token.allow_external_content_source,
        allowed_external_content_source_urls: user_token
            .allowed_external_content_source_urls
            .clone(),
    };

    let update_another_token: CustomToken = CustomToken {
        enabled: false,
        token: ANOTHER_USER_TOKEN.token.clone(),
        version: results.unwrap().get(1).unwrap().version,
        section: user_token.section.clone(),
        allow_external_content_source: user_token.allow_external_content_source,
        allowed_external_content_source_urls: user_token
            .allowed_external_content_source_urls
            .clone(),
    };

    let update_tokens: Vec<CustomToken> = vec![update_token.clone(), update_another_token.clone()];

    let update_result =
        pic_setup.update::<()>(caller, "set_many_custom_tokens", update_tokens.clone());

    assert!(update_result.is_ok());

    let updated_results = pic_setup.update::<Vec<CustomToken>>(caller, "list_custom_tokens", ());

    assert!(updated_results.is_ok());

    let expected_update_tokens: Vec<CustomToken> = vec![
        update_token.with_incremented_version(),
        update_another_token.with_incremented_version(),
    ];

    let reupdated_tokens = updated_results.unwrap();

    assert_custom_tokens_eq(&reupdated_tokens.clone(), &expected_update_tokens);
}

#[test]
fn test_list_custom_tokens() {
    let pic_setup = setup();

    let caller = Principal::from_text(CALLER).unwrap();
    pic_setup.ensure_user_profile(caller);

    let _ = pic_setup.update::<()>(caller, "set_custom_token", USER_TOKEN.clone());

    let _ = pic_setup.update::<()>(caller, "set_custom_token", ANOTHER_USER_TOKEN.clone());

    let results = pic_setup.update::<Vec<CustomToken>>(caller, "list_custom_tokens", ());

    let expected_tokens: Vec<CustomToken> = vec![
        USER_TOKEN.with_incremented_version(),
        ANOTHER_USER_TOKEN.with_incremented_version(),
    ];

    assert!(results.is_ok());

    let list_tokens = results.unwrap();

    assert_custom_tokens_eq(&list_tokens.clone(), &expected_tokens);
}

#[test]
fn test_cannot_update_custom_token_without_version_with_index() {
    test_cannot_update_custom_token_without_version(&USER_TOKEN);
}

#[test]
fn test_cannot_update_custom_token_without_version_without_index() {
    test_cannot_update_custom_token_without_version(&USER_TOKEN_NO_INDEX);
}

fn test_cannot_update_custom_token_without_version(user_token: &CustomToken) {
    let pic_setup = setup();

    let caller = Principal::from_text(CALLER).unwrap();
    pic_setup.ensure_user_profile(caller);

    let result = pic_setup.update::<()>(caller, "set_custom_token", user_token.clone());

    assert!(result.is_ok());

    let update_token: CustomToken = CustomToken {
        enabled: false,
        token: user_token.token.clone(),
        version: None,
        section: user_token.section.clone(),
        allow_external_content_source: user_token.allow_external_content_source,
        allowed_external_content_source_urls: user_token
            .allowed_external_content_source_urls
            .clone(),
    };

    let update_result = pic_setup.update::<()>(caller, "set_custom_token", update_token.clone());

    assert!(update_result.is_err());
    assert!(update_result
        .unwrap_err()
        .contains("Version mismatch, token update not allowed"));
}

#[test]
fn test_cannot_update_custom_token_with_invalid_version_with_index() {
    test_cannot_update_custom_token_with_invalid_version(&USER_TOKEN);
}

#[test]
fn test_cannot_update_custom_token_with_invalid_version_without_index() {
    test_cannot_update_custom_token_with_invalid_version(&USER_TOKEN_NO_INDEX);
}

fn test_cannot_update_custom_token_with_invalid_version(user_token: &CustomToken) {
    let pic_setup = setup();

    let caller = Principal::from_text(CALLER).unwrap();
    pic_setup.ensure_user_profile(caller);

    let result = pic_setup.update::<()>(caller, "set_custom_token", user_token.clone());

    assert!(result.is_ok());

    let update_token: CustomToken = CustomToken {
        enabled: false,
        token: user_token.token.clone(),
        version: Some(123_456_789),
        section: user_token.section.clone(),
        allow_external_content_source: user_token.allow_external_content_source,
        allowed_external_content_source_urls: user_token
            .allowed_external_content_source_urls
            .clone(),
    };

    let update_result = pic_setup.update::<()>(caller, "set_custom_token", update_token.clone());

    assert!(update_result.is_err());
    assert!(update_result
        .unwrap_err()
        .contains("Version mismatch, token update not allowed"));
}

#[test]
fn test_anonymous_cannot_add_custom_token() {
    let pic_setup = setup();

    let result = pic_setup.update::<()>(
        Principal::anonymous(),
        "set_custom_token",
        USER_TOKEN.clone(),
    );

    assert!(result.is_err());
    assert!(result.unwrap_err().contains(REFUSED_BY_INSPECTION));
}

#[test]
fn test_anonymous_cannot_list_custom_tokens() {
    let pic_setup = setup();

    let result = pic_setup.update::<()>(
        Principal::anonymous(),
        "list_custom_tokens",
        USER_TOKEN.clone(),
    );

    assert!(result.is_err());
    assert!(result.unwrap_err().contains(REFUSED_BY_INSPECTION));
}

#[test]
fn test_user_cannot_list_another_custom_tokens() {
    let pic_setup = setup();

    let caller = Principal::from_text(CALLER).unwrap();
    pic_setup.ensure_user_profile(caller);

    let _ = pic_setup.update::<()>(caller, "set_custom_token", USER_TOKEN.clone());

    let another_caller =
        Principal::from_text("yaa3n-twfur-6xz6e-3z7ep-xln56-222kz-w2b2m-y5wqz-vu6kk-s3fdg-lqe")
            .unwrap();
    pic_setup.ensure_user_profile(another_caller);

    let results = pic_setup.update::<Vec<CustomToken>>(another_caller, "list_custom_tokens", ());

    assert!(results.is_ok());

    let results_tokens = results.unwrap();

    assert_eq!(results_tokens.len(), 0);
}

#[test]
fn test_set_custom_token_tracks_activity() {
    let pic_setup = setup();
    enable_exchange_rate_refresh(&pic_setup);

    let caller = Principal::from_text(CALLER).unwrap();
    pic_setup.ensure_user_profile(caller);

    let stats_before = pic_setup
        .query::<Stats>(controller(), "stats", ())
        .expect("Failed to get stats");

    assert_eq!(stats_before.token_activity_count, 0);

    pic_setup
        .update::<()>(caller, "set_custom_token", USER_TOKEN.clone())
        .expect("Failed to set custom token");

    let stats_after = pic_setup
        .query::<Stats>(controller(), "stats", ())
        .expect("Failed to get stats");

    assert_eq!(stats_after.token_activity_count, 1);
}

#[test]
fn test_custom_tokens_track_no_activity_while_price_refresh_is_off() {
    let pic_setup = setup();

    let caller = Principal::from_text(CALLER).unwrap();
    pic_setup.ensure_user_profile(caller);

    pic_setup
        .update::<()>(caller, "set_custom_token", USER_TOKEN.clone())
        .expect("Failed to set custom token");
    pic_setup
        .update::<()>(
            caller,
            "set_many_custom_tokens",
            vec![ANOTHER_USER_TOKEN.clone()],
        )
        .expect("Failed to set many custom tokens");
    pic_setup
        .update::<Vec<CustomToken>>(caller, "list_custom_tokens", ())
        .expect("Failed to list custom tokens");

    let stats = pic_setup
        .query::<Stats>(controller(), "stats", ())
        .expect("Failed to get stats");

    assert_eq!(stats.token_activity_count, 0);
}

#[test]
fn test_custom_tokens_record_activity_three_times_a_minute_per_caller() {
    let pic_setup = setup();
    enable_exchange_rate_refresh(&pic_setup);

    let caller = Principal::from_text(CALLER).unwrap();
    pic_setup.ensure_user_profile(caller);

    let icrc_token = |ledger: u8| CustomToken {
        token: Token::Icrc(IcrcToken {
            ledger_id: Principal::from_slice(&[ledger, 1]),
            index_id: None,
        }),
        ..USER_TOKEN.clone()
    };
    let token_activity_count = || {
        pic_setup
            .query::<Stats>(controller(), "stats", ())
            .expect("Failed to get stats")
            .token_activity_count
    };

    for ledger in 1..=4 {
        pic_setup
            .update::<()>(caller, "set_custom_token", icrc_token(ledger))
            .expect("Failed to set custom token");
    }
    assert_eq!(
        token_activity_count(),
        3,
        "The fourth token within the minute should not be recorded"
    );

    pic_setup.pic.advance_time(Duration::from_secs(60));
    pic_setup
        .update::<()>(caller, "set_custom_token", icrc_token(5))
        .expect("Failed to set custom token");
    assert_eq!(token_activity_count(), 4);
}

#[test]
fn test_set_many_custom_tokens_tracks_activity() {
    let pic_setup = setup();
    enable_exchange_rate_refresh(&pic_setup);

    let caller = Principal::from_text(CALLER).unwrap();
    pic_setup.ensure_user_profile(caller);

    let tokens: Vec<CustomToken> = vec![USER_TOKEN.clone(), ANOTHER_USER_TOKEN.clone()];

    pic_setup
        .update::<()>(caller, "set_many_custom_tokens", &tokens)
        .expect("Failed to set many custom tokens");

    let stats = pic_setup
        .query::<Stats>(controller(), "stats", ())
        .expect("Failed to get stats");

    assert_eq!(stats.token_activity_count, 2);
}

#[test]
fn test_set_custom_token_updates_activity_for_same_token() {
    let pic_setup = setup();
    enable_exchange_rate_refresh(&pic_setup);

    let caller = Principal::from_text(CALLER).unwrap();
    pic_setup.ensure_user_profile(caller);

    pic_setup
        .update::<()>(caller, "set_custom_token", USER_TOKEN.clone())
        .expect("Failed to set custom token");

    let results = pic_setup
        .update::<Vec<CustomToken>>(caller, "list_custom_tokens", ())
        .expect("Failed to list custom tokens");

    let update_token = CustomToken {
        enabled: false,
        version: results.first().unwrap().version,
        ..USER_TOKEN.clone()
    };

    pic_setup
        .update::<()>(caller, "set_custom_token", update_token)
        .expect("Failed to update custom token");

    let stats = pic_setup
        .query::<Stats>(controller(), "stats", ())
        .expect("Failed to get stats");

    assert_eq!(
        stats.token_activity_count, 1,
        "Updating the same token should not create a new activity entry"
    );
}

#[test]
fn test_housekeeping_evicts_stale_token_activity() {
    let pic_setup = setup();
    enable_exchange_rate_refresh(&pic_setup);

    let caller = Principal::from_text(CALLER).unwrap();
    pic_setup.ensure_user_profile(caller);

    pic_setup
        .update::<()>(caller, "set_custom_token", USER_TOKEN.clone())
        .expect("Failed to set custom token");

    let stats_before = pic_setup
        .query::<Stats>(controller(), "stats", ())
        .expect("Failed to get stats");
    assert_eq!(stats_before.token_activity_count, 1);

    pic_setup.pic.advance_time(Duration::from_secs(60 * 60 + 1));
    for _ in 0..10 {
        pic_setup.pic.tick();
    }

    let stats_after = pic_setup
        .query::<Stats>(controller(), "stats", ())
        .expect("Failed to get stats");
    assert_eq!(stats_after.token_activity_count, 0);
}

/// A full `token_activity` fits one eviction batch, so this covers the timer path end to end, not
/// the split: stopping at the budget and resuming are covered by the unit tests of
/// `token::activity::evict_inactive_tokens`.
#[test]
fn test_housekeeping_evicts_a_full_token_activity() {
    const FULL: u64 = 2_000;
    let pic_setup = setup();
    enable_exchange_rate_refresh(&pic_setup);

    let token_activity_count = || {
        pic_setup
            .query::<Stats>(controller(), "stats", ())
            .expect("Failed to get stats")
            .token_activity_count
    };

    // Two accounts with 1,000 ERC-20 tokens each fill `token_activity`.
    for account in 0..2u32 {
        let caller = Principal::self_authenticating(account.to_be_bytes());
        pic_setup.ensure_user_profile(caller);
        let tokens: Vec<CustomToken> = (0..1_000u32)
            .map(|n| CustomToken {
                token: Token::Erc20(ErcToken {
                    token_address: ErcTokenId(format!("0x{:040x}", account * 1_000 + n)),
                    chain_id: 1,
                }),
                ..USER_TOKEN.clone()
            })
            .collect();
        pic_setup
            .update::<()>(caller, "set_many_custom_tokens", tokens)
            .expect("Failed to set many custom tokens");
    }
    assert_eq!(token_activity_count(), FULL);

    pic_setup.pic.advance_time(Duration::from_secs(60 * 60 + 1));
    for _ in 0..20 {
        pic_setup.pic.advance_time(Duration::from_secs(1));
        pic_setup.pic.tick();
    }
    assert_eq!(token_activity_count(), 0);
}

/// An ICRC token on a ledger of its own that holds `urls`.
fn icrc_token_with_urls(ledger: u8, urls: Vec<String>) -> CustomToken {
    CustomToken {
        token: Token::Icrc(IcrcToken {
            ledger_id: Principal::from_slice(&[ledger, 1]),
            index_id: None,
        }),
        allowed_external_content_source_urls: Some(urls),
        ..USER_TOKEN.clone()
    }
}

/// `count` entries of 2,048 bytes, the longest an entry may be.
fn longest_urls(count: usize) -> Vec<String> {
    vec!["a".repeat(2_048); count]
}

const URL_TOTAL_REFUSAL: &str =
    "allowed_external_content_source_urls of all custom tokens should not exceed 65536 bytes";

#[test]
fn test_custom_tokens_hold_external_content_source_urls_up_to_a_bound_for_the_whole_list() {
    let pic_setup = setup();
    let caller = Principal::from_text(CALLER).unwrap();
    pic_setup.ensure_user_profile(caller);

    // 20 and 12 entries of 2,048 bytes: 65,536 bytes together, exactly the bound.
    let at_bound = vec![
        icrc_token_with_urls(1, longest_urls(20)),
        icrc_token_with_urls(2, longest_urls(12)),
    ];
    assert_eq!(
        pic_setup.update::<()>(caller, "set_many_custom_tokens", &at_bound),
        Ok(())
    );

    // One more byte in another token: the stored and the new entries count together.
    let result = pic_setup.update::<()>(
        caller,
        "set_custom_token",
        icrc_token_with_urls(3, vec!["a".to_string()]),
    );
    assert!(result.unwrap_err().contains(URL_TOTAL_REFUSAL));

    let listed = pic_setup
        .update::<Vec<CustomToken>>(caller, "list_custom_tokens", ())
        .expect("Failed to list custom tokens");
    let expected: Vec<_> = at_bound
        .iter()
        .map(TokenVersion::with_initial_version)
        .collect();
    assert_custom_tokens_eq(&listed, &expected);
}

#[test]
fn test_set_many_custom_tokens_stores_nothing_above_the_external_content_source_url_bound() {
    let pic_setup = setup();
    let caller = Principal::from_text(CALLER).unwrap();
    pic_setup.ensure_user_profile(caller);

    // Each token within its own limits, 81,920 bytes together.
    let above_bound = vec![
        icrc_token_with_urls(1, longest_urls(20)),
        icrc_token_with_urls(2, longest_urls(20)),
    ];
    let result = pic_setup.update::<()>(caller, "set_many_custom_tokens", &above_bound);
    assert!(result.unwrap_err().contains(URL_TOTAL_REFUSAL));

    let listed = pic_setup
        .update::<Vec<CustomToken>>(caller, "list_custom_tokens", ())
        .expect("Failed to list custom tokens");
    assert_eq!(listed, Vec::<CustomToken>::new());
}

#[test]
fn test_custom_token_writes_are_limited_per_caller() {
    let pic_setup = setup();
    let caller = Principal::from_text(CALLER).unwrap();
    let another_caller = Principal::from_text(USER_1).unwrap();
    pic_setup.ensure_user_profile(caller);
    pic_setup.ensure_user_profile(another_caller);

    assert_eq!(
        pic_setup.update::<()>(
            caller,
            "set_many_custom_tokens",
            vec![ANOTHER_USER_TOKEN.clone()],
        ),
        Ok(())
    );
    // Removing a token that is not in the list changes nothing, but it is a write.
    for _ in 0..29 {
        assert_eq!(
            pic_setup.update::<()>(caller, "remove_custom_token", USER_TOKEN.clone()),
            Ok(())
        );
    }

    // The three writes share one budget.
    let refusal = "Rate limit reached: at most 30 calls per 60 seconds";
    let set = pic_setup.update::<()>(caller, "set_custom_token", USER_TOKEN.clone());
    assert!(set.unwrap_err().contains(refusal));
    let set_many =
        pic_setup.update::<()>(caller, "set_many_custom_tokens", vec![USER_TOKEN.clone()]);
    assert!(set_many.unwrap_err().contains(refusal));
    let remove = pic_setup.update::<()>(caller, "remove_custom_token", ANOTHER_USER_TOKEN.clone());
    assert!(remove.unwrap_err().contains(refusal));

    // Reading the list and other callers' writes are counted apart.
    assert!(pic_setup
        .update::<Vec<CustomToken>>(caller, "list_custom_tokens", ())
        .is_ok());
    assert_eq!(
        pic_setup.update::<()>(another_caller, "set_custom_token", USER_TOKEN.clone()),
        Ok(())
    );

    pic_setup.pic.advance_time(Duration::from_secs(60));
    assert_eq!(
        pic_setup.update::<()>(caller, "set_custom_token", USER_TOKEN.clone()),
        Ok(())
    );
}

#[test]
fn test_refused_custom_token_writes_count_against_the_limit() {
    let pic_setup = setup();
    let caller = Principal::from_text(CALLER).unwrap();
    pic_setup.ensure_user_profile(caller);

    assert_eq!(
        pic_setup.update::<()>(caller, "set_custom_token", USER_TOKEN.clone()),
        Ok(())
    );

    // The token is stored with a version now, so the same call without one is turned down.
    for _ in 0..29 {
        let refused = pic_setup.update::<()>(caller, "set_custom_token", USER_TOKEN.clone());
        assert!(refused
            .unwrap_err()
            .contains("Version mismatch, token update not allowed"));
    }

    let limited = pic_setup.update::<()>(caller, "set_custom_token", ANOTHER_USER_TOKEN.clone());
    assert!(limited
        .unwrap_err()
        .contains("Rate limit reached: at most 30 calls per 60 seconds"));
}

#[test]
fn test_list_custom_tokens_is_limited_per_caller() {
    let pic_setup = setup();
    let caller = Principal::from_text(CALLER).unwrap();
    pic_setup.ensure_user_profile(caller);

    for _ in 0..120 {
        assert!(pic_setup
            .update::<Vec<CustomToken>>(caller, "list_custom_tokens", ())
            .is_ok());
    }

    let refused = pic_setup.update::<Vec<CustomToken>>(caller, "list_custom_tokens", ());
    assert!(refused
        .unwrap_err()
        .contains("Rate limit reached: at most 120 calls per 60 seconds"));

    // Another caller still has its own read budget.
    let another_caller = Principal::from_text(USER_1).unwrap();
    pic_setup.ensure_user_profile(another_caller);
    assert_eq!(
        pic_setup.update::<Vec<CustomToken>>(another_caller, "list_custom_tokens", ()),
        Ok(Vec::new())
    );

    // Writes are counted apart.
    assert_eq!(
        pic_setup.update::<()>(caller, "set_custom_token", USER_TOKEN.clone()),
        Ok(())
    );

    pic_setup.pic.advance_time(Duration::from_secs(60));
    assert_eq!(
        pic_setup.update::<Vec<CustomToken>>(caller, "list_custom_tokens", ()),
        Ok(vec![CustomToken {
            version: Some(1),
            ..USER_TOKEN.clone()
        }])
    );
}
