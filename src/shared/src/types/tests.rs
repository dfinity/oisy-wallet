//! Tests for the types module.

mod bitcoin {
    //! Tests for the bitcoin types.
    use candid::{Decode, Encode};
    use ic_cdk_bitcoin_canister::{Network as BitcoinNetwork, OutPoint, Txid, Utxo};
    use serde_bytes::ByteBuf;

    use crate::{
        types::{
            bitcoin::{
                BtcAddPendingTransactionRequest, BtcBroadcastTransactionRequest,
                BtcGetSpendableUtxosResponse, PendingTransaction, MAX_BROADCAST_TX_BYTES,
                MAX_SPENDABLE_UTXOS, MAX_SPENDABLE_UTXOS_REPLY_BYTES, MAX_TXID_BYTES,
                MAX_UTXOS_LEN,
            },
            result_types::BtcGetSpendableUtxosResult,
        },
        validate::{test_validate_on_deserialize, TestVector, Validate},
    };

    test_validate_on_deserialize!(
        BtcAddPendingTransactionRequest,
        [
            TestVector {
                description: "BtcAddPendingTransactionRequest with max length txid",
                input: BtcAddPendingTransactionRequest {
                    txid: vec![0; MAX_TXID_BYTES],
                    utxos: vec![],
                    network: BitcoinNetwork::Mainnet,
                    ii_delegation_chain: None,
                },
                valid: true,
            },
            TestVector {
                description: "BtcAddPendingTransactionRequest with txid too long",
                input: BtcAddPendingTransactionRequest {
                    txid: vec![0; MAX_TXID_BYTES + 1],
                    utxos: vec![],
                    network: BitcoinNetwork::Mainnet,
                    ii_delegation_chain: None,
                },
                valid: false,
            },
            TestVector {
                description: "With a utxo of maximal length",
                input: BtcAddPendingTransactionRequest {
                    txid: vec![0; MAX_TXID_BYTES],
                    utxos: vec![Utxo {
                        outpoint: OutPoint {
                            txid: Txid::from([0; MAX_TXID_BYTES]),
                            vout: 0,
                        },
                        value: 0,
                        height: 0,
                    }],
                    network: BitcoinNetwork::Mainnet,
                    ii_delegation_chain: None,
                },
                valid: true,
            },
            TestVector {
                description: "With too many utxos",
                input: BtcAddPendingTransactionRequest {
                    txid: vec![0; MAX_TXID_BYTES],
                    utxos: vec![
                        Utxo {
                            outpoint: OutPoint {
                                txid: Txid::from([0; MAX_TXID_BYTES]),
                                vout: 0
                            },
                            value: 0,
                            height: 0,
                        };
                        MAX_UTXOS_LEN + 1
                    ],
                    network: BitcoinNetwork::Mainnet,
                    ii_delegation_chain: None,
                },
                valid: false,
            }
        ]
    );

    test_validate_on_deserialize!(
        PendingTransaction,
        [
            TestVector {
                description: "PendingTransaction with max length txid",
                input: PendingTransaction {
                    txid: vec![0; MAX_TXID_BYTES],
                    utxos: vec![],
                },
                valid: true,
            },
            TestVector {
                description: "PendingTransaction with txid too long",
                input: PendingTransaction {
                    txid: vec![0; MAX_TXID_BYTES + 1],
                    utxos: vec![],
                },
                valid: false,
            },
            TestVector {
                description: "PendingTransaction with too many utxos",
                input: PendingTransaction {
                    txid: vec![0; MAX_TXID_BYTES],
                    utxos: vec![
                        Utxo {
                            outpoint: OutPoint {
                                txid: Txid::from([0; MAX_TXID_BYTES]),
                                vout: 0,
                            },
                            value: 0,
                            height: 0,
                        };
                        MAX_UTXOS_LEN + 1
                    ],
                },
                valid: false,
            },
        ]
    );

    test_validate_on_deserialize!(
        BtcBroadcastTransactionRequest,
        [
            TestVector {
                description: "BtcBroadcastTransactionRequest with a transaction at the size cap",
                input: BtcBroadcastTransactionRequest {
                    network: BitcoinNetwork::Mainnet,
                    transaction: ByteBuf::from(vec![0; MAX_BROADCAST_TX_BYTES]),
                    ii_delegation_chain: None,
                },
                valid: true,
            },
            TestVector {
                description: "BtcBroadcastTransactionRequest with a transaction above the size cap",
                input: BtcBroadcastTransactionRequest {
                    network: BitcoinNetwork::Mainnet,
                    transaction: ByteBuf::from(vec![0; MAX_BROADCAST_TX_BYTES + 1]),
                    ii_delegation_chain: None,
                },
                valid: false,
            },
        ]
    );

    const REPLY_LIMIT_BYTES: usize = 2 * 1024 * 1024;

    fn largest_utxo() -> Utxo {
        Utxo {
            outpoint: OutPoint {
                txid: Txid::from([0xff; MAX_TXID_BYTES]),
                vout: u32::MAX,
            },
            value: u64::MAX,
            height: u32::MAX,
        }
    }

    fn largest_pending_transactions(count: usize) -> Vec<PendingTransaction> {
        vec![
            PendingTransaction {
                txid: vec![0xff; MAX_TXID_BYTES],
                utxos: vec![largest_utxo(); MAX_UTXOS_LEN],
            };
            count
        ]
    }

    /// Encodes the reply `btc_get_spendable_utxos` sends with as many UTXOs as fit beside
    /// `pending_transactions`.
    fn encoded_reply_len(pending_transactions: Vec<PendingTransaction>) -> usize {
        let max_utxos = BtcGetSpendableUtxosResponse::max_utxos_beside(&pending_transactions)
            .expect("the pending transactions fit");
        let reply = BtcGetSpendableUtxosResult::Ok(BtcGetSpendableUtxosResponse {
            utxos: vec![largest_utxo(); max_utxos],
            pending_transactions,
        });
        Encode!(&reply).unwrap().len()
    }

    #[test]
    fn spendable_utxos_without_pending_transactions_fill_the_cap_within_the_reply_limit() {
        assert_eq!(
            BtcGetSpendableUtxosResponse::max_utxos_beside(&[]),
            Some(MAX_SPENDABLE_UTXOS)
        );
        assert!(encoded_reply_len(vec![]) < REPLY_LIMIT_BYTES);
    }

    /// 300 pending transactions of 128 inputs each fit the existing limits and take about 1.9 MB.
    #[test]
    fn spendable_utxos_shrink_to_fit_beside_large_pending_transactions() {
        let pending_transactions = largest_pending_transactions(300);
        let max_utxos =
            BtcGetSpendableUtxosResponse::max_utxos_beside(&pending_transactions).unwrap();
        assert!(max_utxos < MAX_SPENDABLE_UTXOS, "{max_utxos} UTXOs");

        let encoded_len = encoded_reply_len(pending_transactions);
        assert!(encoded_len < REPLY_LIMIT_BYTES, "{encoded_len} bytes");
        assert!(
            encoded_len > MAX_SPENDABLE_UTXOS_REPLY_BYTES - 64,
            "the budget is used up to the last UTXO: {encoded_len} bytes"
        );
    }

    #[test]
    fn spendable_utxos_have_no_room_beside_pending_transactions_that_overflow_the_reply() {
        // 317 take 1 999 319 bytes, 318 take 2 005 626.
        assert_eq!(
            BtcGetSpendableUtxosResponse::max_utxos_beside(&largest_pending_transactions(317)),
            Some(13)
        );
        assert!(encoded_reply_len(largest_pending_transactions(317)) < REPLY_LIMIT_BYTES);
        assert_eq!(
            BtcGetSpendableUtxosResponse::max_utxos_beside(&largest_pending_transactions(318)),
            None
        );
    }
}

mod contact_image {
    //! Tests for `ContactImage` validation
    use candid::{Decode, Encode};
    use serde_bytes::ByteBuf;

    use crate::{
        types::contact::{ContactImage, ImageMimeType, MAX_IMAGE_SIZE_BYTES},
        validate::{test_validate_on_deserialize, TestVector, Validate},
    };

    test_validate_on_deserialize!(
        ContactImage,
        [
            TestVector {
                description: "ContactImage at max size (100 KB)",
                input: ContactImage {
                    data: ByteBuf::from(vec![0u8; MAX_IMAGE_SIZE_BYTES]),
                    mime_type: ImageMimeType::Png,
                },
                valid: true,
            },
            TestVector {
                description: "ContactImage exceeding max size (100 KB + 1)",
                input: ContactImage {
                    data: ByteBuf::from(vec![0u8; MAX_IMAGE_SIZE_BYTES + 1]),
                    mime_type: ImageMimeType::Jpeg,
                },
                valid: false,
            }
        ]
    );

    // Additional unit test ensuring Validate::validate works directly
    #[test]
    fn contact_image_validate_direct() {
        let ok = ContactImage {
            data: ByteBuf::from(vec![0u8; MAX_IMAGE_SIZE_BYTES]),
            mime_type: ImageMimeType::Webp,
        };
        assert!(ok.validate().is_ok());

        let too_big = ContactImage {
            data: ByteBuf::from(vec![0u8; MAX_IMAGE_SIZE_BYTES + 1]),
            mime_type: ImageMimeType::Gif,
        };
        assert!(too_big.validate().is_err());
    }

    mod spl {
        //! Tests for the spl module.
        use candid::{Decode, Encode};

        use crate::{
            types::{
                custom_token::{SplToken, SplTokenId},
                MAX_SYMBOL_LENGTH,
            },
            validate::{test_validate_on_deserialize, TestVector, Validate},
        };

        test_validate_on_deserialize!(
            SplToken,
            [
                TestVector {
                    input: SplToken {
                        token_address: SplTokenId("1".repeat(32)),
                        symbol: Some("☃☃☃ ☃ ☃☃☃".to_string()),
                        decimals: Some(6),
                    },
                    valid: true,
                    description: "Valid SplToken",
                },
                TestVector {
                    input: SplToken {
                        token_address: SplTokenId("1".repeat(32)),
                        symbol: None,
                        decimals: None,
                    },
                    valid: true,
                    description: "SplToken without a symbol or decimals",
                },
                TestVector {
                    input: SplToken {
                        token_address: SplTokenId("1".repeat(99)),
                        symbol: Some("Bouncy Castle".to_string()),
                        decimals: Some(6),
                    },
                    valid: false,
                    description: "SplToken with a token address that is too long",
                },
                TestVector {
                    input: SplToken {
                        token_address: SplTokenId("1".repeat(32)),
                        symbol: Some("B".repeat(MAX_SYMBOL_LENGTH + 1)),
                        decimals: Some(6),
                    },
                    valid: false,
                    description: "Too long symbol",
                },
                TestVector {
                    input: SplToken {
                        token_address: SplTokenId("1".repeat(32)),
                        symbol: Some("Bouncy Castle".to_string()),
                        decimals: Some(255),
                    },
                    valid: true,
                    description: "Maximum decimals",
                },
                TestVector {
                    input: SplToken {
                        token_address: SplTokenId("1".repeat(32)),
                        symbol: Some("Bouncy Castle".to_string()),
                        decimals: Some(0),
                    },
                    valid: true,
                    description: "Minimum decimals",
                }
            ]
        );
    }

    mod erc20 {
        //! Tests for the erc20 module.
        use candid::{Decode, Encode};

        use crate::{
            types::custom_token::{ErcToken, ErcTokenId},
            validate::{test_validate_on_deserialize, TestVector, Validate},
        };

        test_validate_on_deserialize!(
            ErcToken,
            [
                TestVector {
                    input: ErcToken {
                        token_address: ErcTokenId(
                            "0x1234567890123456789012345678901234567890".to_string()
                        ),
                        chain_id: 1
                    },
                    valid: true,
                    description: "Valid Erc20Token",
                },
                TestVector {
                    input: ErcToken {
                        token_address: ErcTokenId(
                            "0x12345678901234567890123456789012345678".to_string()
                        ),
                        chain_id: 1
                    },
                    valid: false,
                    description: "Erc20Token with a token address that is too short",
                },
                TestVector {
                    input: ErcToken {
                        token_address: ErcTokenId("1".repeat(99)),
                        chain_id: 1
                    },
                    valid: false,
                    description: "Erc20Token with a token address that is too long",
                },
                TestVector {
                    input: ErcToken {
                        token_address: ErcTokenId(format!("0x{}", "g".repeat(40))),
                        chain_id: 1
                    },
                    valid: true,
                    description: "Erc20Token whose 42-character address is not hex still decodes",
                },
                TestVector {
                    input: ErcToken {
                        token_address: ErcTokenId(
                            "0x1234567890123456789012345678901234567890".to_string()
                        ),
                        chain_id: u64::MAX
                    },
                    valid: true,
                    description: "Maximum chain ID",
                },
                TestVector {
                    input: ErcToken {
                        token_address: ErcTokenId(
                            "0x1234567890123456789012345678901234567890".to_string()
                        ),
                        chain_id: 0
                    },
                    valid: true,
                    description: "Minimum chain ID",
                }
            ]
        );

        #[test]
        fn is_hex_address_needs_0x_and_40_hex_digits() {
            for address in [
                "0x1f9840a85d5aF5bf1D1762F925BDADdC4201F984",
                "0x1f9840a85d5af5bf1d1762f925bdaddc4201f984",
                "0x1F9840A85D5AF5BF1D1762F925BDADDC4201F984",
            ] {
                assert!(
                    ErcTokenId(address.to_string()).is_hex_address(),
                    "{address} should be a hex address"
                );
            }

            for address in [
                "0x1f9840a85d5af5bf1d1762f925bdaddc4201f98g",
                "0X1f9840a85d5af5bf1d1762f925bdaddc4201f984",
                "001f9840a85d5af5bf1d1762f925bdaddc4201f984",
                "0x1f9840a85d5af5bf1d1762f925bdaddc4201f98",
                "0x1f9840a85d5af5bf1d1762f925bdaddc4201f9840",
                "",
            ] {
                assert!(
                    !ErcTokenId(address.to_string()).is_hex_address(),
                    "{address} should not be a hex address"
                );
            }
        }
    }

    mod icrc {
        //! Tests for the icrc module.
        use candid::{Decode, Encode, Principal};

        use crate::{
            types::custom_token::IcrcToken,
            validate::{test_validate_on_deserialize, TestVector, Validate},
        };

        fn canister_id1() -> Principal {
            Principal::from_text("um5iw-rqaaa-aaaaq-qaaba-cai").unwrap()
        }
        fn canister_id2() -> Principal {
            Principal::from_text("rdmx6-jaaaa-aaaaa-aaadq-cai").unwrap()
        }
        fn user_id() -> Principal {
            Principal::from_text("tdb26-jop6k-aogll-7ltgs-eruif-6kk7m-qpktf-gdiqx-mxtrf-vb5e6-eqe")
                .unwrap()
        }

        test_validate_on_deserialize!(
            IcrcToken,
            vec![
                TestVector {
                    input: IcrcToken {
                        ledger_id: canister_id1(),
                        index_id: None,
                    },
                    valid: true,
                    description: "IcrcToken with valid ledger_id",
                },
                TestVector {
                    input: IcrcToken {
                        ledger_id: canister_id2(),
                        index_id: Some(canister_id1()),
                    },
                    valid: true,
                    description: "IcrcToken with valid ledger_id and index",
                },
                TestVector {
                    input: IcrcToken {
                        ledger_id: Principal::anonymous(),
                        index_id: None,
                    },
                    valid: false,
                    description: "IcrcToken with anonymous ledger_id",
                },
                TestVector {
                    input: IcrcToken {
                        ledger_id: Principal::anonymous(),
                        index_id: Some(Principal::anonymous()),
                    },
                    valid: false,
                    description: "IcrcToken with anonymous ledger_id and index",
                },
                TestVector {
                    input: IcrcToken {
                        ledger_id: canister_id1(),
                        index_id: Some(Principal::anonymous()),
                    },
                    valid: false,
                    description: "IcrcToken with valid ledger_id and anonymous index",
                },
                TestVector {
                    input: IcrcToken {
                        ledger_id: Principal::management_canister(),
                        index_id: Some(canister_id2()),
                    },
                    valid: false,
                    description: "IcrcToken with the management canister as ledger_id",
                },
                TestVector {
                    input: IcrcToken {
                        ledger_id: Principal::management_canister(),
                        index_id: Some(Principal::anonymous()),
                    },
                    valid: false,
                    description:
                        "IcrcToken with the management canister as ledger_id and anonymous index",
                },
                TestVector {
                    input: IcrcToken {
                        ledger_id: Principal::management_canister(),
                        index_id: None,
                    },
                    valid: false,
                    description: "IcrcToken with the management canister as ledger_id and no index",
                },
                TestVector {
                    input: IcrcToken {
                        ledger_id: Principal::anonymous(),
                        index_id: Some(Principal::management_canister()),
                    },
                    valid: false,
                    description:
                        "IcrcToken with anonymous ledger_id and the management canister as index",
                },
                TestVector {
                    input: IcrcToken {
                        ledger_id: user_id(),
                        index_id: None,
                    },
                    valid: false,
                    description: "IcrcToken with user or network principal as ledger_id",
                },
            ]
        );
    }

    mod ext_v2 {
        //! Tests for the `ext_v2` module.
        use candid::{Decode, Encode, Principal};

        use crate::{
            types::custom_token::ExtV2Token,
            validate::{test_validate_on_deserialize, TestVector, Validate},
        };

        fn canister_id1() -> Principal {
            Principal::from_text("ckbgq-4yaaa-aaaak-qi2xq-cai").unwrap()
        }
        fn user_id() -> Principal {
            Principal::from_text("tdb26-jop6k-aogll-7ltgs-eruif-6kk7m-qpktf-gdiqx-mxtrf-vb5e6-eqe")
                .unwrap()
        }

        test_validate_on_deserialize!(
            ExtV2Token,
            [
                TestVector {
                    input: ExtV2Token {
                        canister_id: canister_id1(),
                    },
                    valid: true,
                    description: "ExtV2Token with valid canister_id",
                },
                TestVector {
                    input: ExtV2Token {
                        canister_id: Principal::anonymous(),
                    },
                    valid: false,
                    description: "ExtV2Token with anonymous canister_id",
                },
                TestVector {
                    input: ExtV2Token {
                        canister_id: Principal::management_canister(),
                    },
                    valid: false,
                    description: "ExtV2Token with the management canister as canister_id",
                },
                TestVector {
                    input: ExtV2Token {
                        canister_id: user_id(),
                    },
                    valid: false,
                    description: "ExtV2Token with user or network principal as canister_id",
                }
            ]
        );
    }

    mod dip721 {
        //! Tests for the dip721 module.
        use candid::{Decode, Encode, Principal};

        use crate::{
            types::custom_token::Dip721Token,
            validate::{test_validate_on_deserialize, TestVector, Validate},
        };

        fn canister_id1() -> Principal {
            Principal::from_text("qcg3w-tyaaa-aaaah-qakea-cai").unwrap()
        }
        fn user_id() -> Principal {
            Principal::from_text("tdb26-jop6k-aogll-7ltgs-eruif-6kk7m-qpktf-gdiqx-mxtrf-vb5e6-eqe")
                .unwrap()
        }

        test_validate_on_deserialize!(
            Dip721Token,
            [
                TestVector {
                    input: Dip721Token {
                        canister_id: canister_id1(),
                    },
                    valid: true,
                    description: "Dip721Token with valid canister_id",
                },
                TestVector {
                    input: Dip721Token {
                        canister_id: Principal::anonymous(),
                    },
                    valid: false,
                    description: "Dip721Token with anonymous canister_id",
                },
                TestVector {
                    input: Dip721Token {
                        canister_id: Principal::management_canister(),
                    },
                    valid: false,
                    description: "Dip721Token with the management canister as canister_id",
                },
                TestVector {
                    input: Dip721Token {
                        canister_id: user_id(),
                    },
                    valid: false,
                    description: "Dip721Token with user or network principal as canister_id",
                }
            ]
        );
    }

    mod icpunks {
        //! Tests for the icpunks module.
        use candid::{Decode, Encode, Principal};

        use crate::{
            types::custom_token::IcPunksToken,
            validate::{test_validate_on_deserialize, TestVector, Validate},
        };

        fn canister_id1() -> Principal {
            Principal::from_text("qcg3w-tyaaa-aaaah-qakea-cai").unwrap()
        }
        fn user_id() -> Principal {
            Principal::from_text("tdb26-jop6k-aogll-7ltgs-eruif-6kk7m-qpktf-gdiqx-mxtrf-vb5e6-eqe")
                .unwrap()
        }

        test_validate_on_deserialize!(
            IcPunksToken,
            [
                TestVector {
                    input: IcPunksToken {
                        canister_id: canister_id1(),
                    },
                    valid: true,
                    description: "IcPunksToken with valid canister_id",
                },
                TestVector {
                    input: IcPunksToken {
                        canister_id: Principal::anonymous(),
                    },
                    valid: false,
                    description: "IcPunksToken with anonymous canister_id",
                },
                TestVector {
                    input: IcPunksToken {
                        canister_id: Principal::management_canister(),
                    },
                    valid: false,
                    description: "IcPunksToken with the management canister as canister_id",
                },
                TestVector {
                    input: IcPunksToken {
                        canister_id: user_id(),
                    },
                    valid: false,
                    description: "IcPunksToken with user or network principal as canister_id",
                }
            ]
        );
    }

    mod icrc7 {
        //! Tests for the icrc7 module.
        use candid::{Decode, Encode, Principal};

        use crate::{
            types::custom_token::Icrc7Token,
            validate::{test_validate_on_deserialize, TestVector, Validate},
        };

        fn canister_id1() -> Principal {
            Principal::from_text("xea2t-daaaa-aaaaj-qnp2a-cai").unwrap()
        }
        fn user_id() -> Principal {
            Principal::from_text("tdb26-jop6k-aogll-7ltgs-eruif-6kk7m-qpktf-gdiqx-mxtrf-vb5e6-eqe")
                .unwrap()
        }

        test_validate_on_deserialize!(
            Icrc7Token,
            [
                TestVector {
                    input: Icrc7Token {
                        canister_id: canister_id1(),
                    },
                    valid: true,
                    description: "Icrc7Token with valid canister_id",
                },
                TestVector {
                    input: Icrc7Token {
                        canister_id: Principal::anonymous(),
                    },
                    valid: false,
                    description: "Icrc7Token with anonymous canister_id",
                },
                TestVector {
                    input: Icrc7Token {
                        canister_id: Principal::management_canister(),
                    },
                    valid: false,
                    description: "Icrc7Token with the management canister as canister_id",
                },
                TestVector {
                    input: Icrc7Token {
                        canister_id: user_id(),
                    },
                    valid: false,
                    description: "Icrc7Token with user or network principal as canister_id",
                }
            ]
        );
    }
}

mod token {
    use candid::{Decode, Encode};

    use crate::{
        types::{token::UserToken, MAX_SYMBOL_LENGTH},
        validate::{test_validate_on_deserialize, TestVector, Validate},
    };

    test_validate_on_deserialize!(
        UserToken,
        [
            TestVector {
                description: "UserToken with valid contract address",
                input: UserToken {
                    contract_address: "0x1234567890123456789012345678901234567890".to_string(),
                    chain_id: 1,
                    symbol: Some("Bouncy Castle".to_string()),
                    decimals: Some(6),
                    version: None,
                    enabled: None,
                },
                valid: true,
            },
            TestVector {
                description: "UserToken with contract address too long",
                input: UserToken {
                    contract_address: "0x12345678901234567890123456789012345678901".to_string(),
                    chain_id: 1,
                    symbol: Some("Bouncy Castle".to_string()),
                    decimals: Some(6),
                    version: None,
                    enabled: None,
                },
                valid: false,
            },
            TestVector {
                description: "UserToken with contract address too short",
                input: UserToken {
                    contract_address: "0x123456789012345678901234567890123456789".to_string(),
                    chain_id: 1,
                    symbol: Some("Bouncy Castle".to_string()),
                    decimals: Some(6),
                    version: None,
                    enabled: None,
                },
                valid: false,
            },
            TestVector {
                description: "UserToken with symbol too long",
                input: UserToken {
                    contract_address: "0x1234567890123456789012345678901234567890".to_string(),
                    chain_id: 1,
                    symbol: Some("B".repeat(MAX_SYMBOL_LENGTH + 1)),
                    decimals: Some(6),
                    version: None,
                    enabled: None,
                },
                valid: false,
            }
        ]
    );
}

mod user_profile {
    use candid::{Decode, Encode};

    use crate::{
        types::user_profile::UserProfile,
        validate::{test_validate_on_deserialize, TestVector, Validate},
    };

    test_validate_on_deserialize!(
        UserProfile,
        [TestVector {
            description: "UserProfile with valid data",
            input: UserProfile {
                created_timestamp: 0,
                updated_timestamp: 0,
                version: None,
                settings: None,
                agreements: None,
            },
            valid: true,
        }]
    );
}

mod agreement {
    use candid::{Decode, Encode};

    use crate::{
        types::agreement::{UpdateUserAgreementsRequest, UserAgreement, UserAgreements},
        validate::{test_validate_on_deserialize, TestVector, Validate},
    };

    fn request(text_sha256: &str) -> UpdateUserAgreementsRequest {
        UpdateUserAgreementsRequest {
            current_user_version: None,
            agreements: UserAgreements {
                license_agreement: UserAgreement {
                    accepted: Some(true),
                    text_sha256: Some(text_sha256.to_string()),
                    ..Default::default()
                },
                ..Default::default()
            },
        }
    }

    test_validate_on_deserialize!(
        UpdateUserAgreementsRequest,
        [
            TestVector {
                description: "No hash provided",
                input: UpdateUserAgreementsRequest {
                    current_user_version: None,
                    agreements: UserAgreements::default(),
                },
                valid: true,
            },
            TestVector {
                description: "Lowercase hex hash of the expected length",
                input: request(&"0123456789abcdef".repeat(4)),
                valid: true,
            },
            TestVector {
                description: "Uppercase hex hash of the expected length",
                input: request(&"0123456789ABCDEF".repeat(4)),
                valid: true,
            },
            TestVector {
                description: "Right length, but not hexadecimal",
                input: request(&"z".repeat(64)),
                valid: false,
            },
            TestVector {
                description: "Right length, but a single non-hex character",
                input: request(&format!("{}g", "a".repeat(63))),
                valid: false,
            },
            TestVector {
                description: "Right length, but punctuation rather than hex",
                input: request(&"-".repeat(64)),
                valid: false,
            },
            TestVector {
                description: "64 bytes of multi-byte characters rather than 64 hex digits",
                input: request(&"\u{e9}".repeat(32)),
                valid: false,
            },
            TestVector {
                description: "Hexadecimal, but too short",
                input: request("abc123"),
                valid: false,
            },
        ]
    );
}

mod stored_contacts {
    //! Tests for decoding `StoredContacts`, the per-principal contact value in stable memory.
    use std::collections::BTreeMap;

    use candid::{decode_one, encode_one, CandidType};
    use pretty_assertions::assert_eq;
    use serde_bytes::ByteBuf;

    use crate::types::contact::{
        Contact, ContactAddressData, ContactImage, ImageMimeType, StoredContacts,
        MAX_IMAGE_SIZE_BYTES,
    };

    fn contact(id: u64, image: Option<ContactImage>) -> Contact {
        Contact {
            id,
            name: format!("Contact {id}"),
            addresses: vec![],
            update_timestamp_ns: 1,
            image,
        }
    }

    fn image(size: usize) -> ContactImage {
        ContactImage {
            data: ByteBuf::from(vec![0u8; size]),
            mime_type: ImageMimeType::Png,
        }
    }

    #[test]
    fn decoding_drops_an_inline_image_that_fails_validation() {
        // Encoding does not validate, so this is the value a contact written before the image size
        // check holds.
        let stored = StoredContacts {
            contacts: BTreeMap::from([
                (1, contact(1, Some(image(MAX_IMAGE_SIZE_BYTES + 1)))),
                (2, contact(2, Some(image(MAX_IMAGE_SIZE_BYTES)))),
                (3, contact(3, None)),
            ]),
            update_timestamp_ns: 1,
        };

        let decoded: StoredContacts = decode_one(&encode_one(&stored).unwrap()).unwrap();

        assert_eq!(decoded.contacts[&1], contact(1, None));
        assert_eq!(decoded.contacts[&2], stored.contacts[&2]);
        assert_eq!(decoded.contacts[&3], stored.contacts[&3]);
    }

    #[test]
    fn decoding_accepts_contacts_stored_without_an_image_field() {
        #[derive(CandidType)]
        struct ContactWithoutImage {
            id: u64,
            name: String,
            addresses: Vec<ContactAddressData>,
            update_timestamp_ns: u64,
        }

        #[derive(CandidType)]
        struct StoredContactsWithoutImages {
            contacts: BTreeMap<u64, ContactWithoutImage>,
            update_timestamp_ns: u64,
        }

        let stored = StoredContactsWithoutImages {
            contacts: BTreeMap::from([(
                1,
                ContactWithoutImage {
                    id: 1,
                    name: "Contact 1".to_string(),
                    addresses: vec![],
                    update_timestamp_ns: 1,
                },
            )]),
            update_timestamp_ns: 1,
        };

        let decoded: StoredContacts = decode_one(&encode_one(&stored).unwrap()).unwrap();

        assert_eq!(decoded.contacts[&1], contact(1, None));
    }
}

mod get_contact_images_request {
    //! Tests for `GetContactImagesRequest` validation
    use candid::{Decode, Encode};

    use crate::{
        types::contact::{GetContactImagesRequest, MAX_CONTACT_IMAGES_PER_CALL},
        validate::{test_validate_on_deserialize, TestVector, Validate},
    };

    test_validate_on_deserialize!(
        GetContactImagesRequest,
        [
            TestVector {
                description: "GetContactImagesRequest at the per-call limit",
                input: GetContactImagesRequest {
                    contact_ids: (0..MAX_CONTACT_IMAGES_PER_CALL as u64).collect(),
                },
                valid: true,
            },
            TestVector {
                description: "GetContactImagesRequest over the per-call limit",
                input: GetContactImagesRequest {
                    contact_ids: (0..=MAX_CONTACT_IMAGES_PER_CALL as u64).collect(),
                },
                valid: false,
            }
        ]
    );
}

mod save_user_transactions_request {
    //! Tests for `SaveUserTransactionsRequest` validation
    use candid::{Decode, Encode, Nat, Principal};

    use crate::{
        ingress::MAX_INGRESS_ARG_BYTES,
        types::{
            custom_token::{ErcTokenId, SplTokenId},
            token_id::TokenId,
            user_transaction::{
                BtcTransactionData, EvmTransactionData, IcrcTransactionData, IcrcTransactionType,
                NetworkTransactionData, SaveUserTransactionsRequest, SolTransactionData,
                UserTransaction, MAX_EVM_USER_TRANSACTION_ADDRESS_LEN,
                MAX_EVM_USER_TRANSACTION_ID_LEN, MAX_SAVE_USER_TRANSACTIONS_BATCH,
                MAX_SOL_USER_TRANSACTION_ADDRESS_LEN, MAX_SOL_USER_TRANSACTION_ID_LEN,
                MAX_USER_TRANSACTION_DATA_LEN,
            },
        },
        validate::{test_validate_on_deserialize, TestVector, Validate},
    };

    const EVM_ADDRESS: &str = "0x1234567890123456789012345678901234567890";
    const SOL_ADDRESS: &str = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";

    /// 2^256 - 1, the widest amount of any chain OISY supports.
    fn widest_amount() -> Nat {
        Nat::parse(
            b"115792089237316195423570985008687907853269984665640564039457584007913129639935",
        )
        .unwrap()
    }

    /// 2^256, one bit wider than any real chain amount.
    fn over_width_amount() -> Nat {
        Nat::parse(
            b"115792089237316195423570985008687907853269984665640564039457584007913129639936",
        )
        .unwrap()
    }

    fn evm_tx() -> UserTransaction {
        UserTransaction {
            id: format!("0x{}", "ab".repeat(32)),
            block_index: 1,
            timestamp: 1,
            from: EVM_ADDRESS.to_string(),
            to: Some(EVM_ADDRESS.to_string()),
            value: Nat::from(1_000u64),
            network_data: NetworkTransactionData::Evm(EvmTransactionData {
                gas_price: Some(Nat::from(20_000_000_000u64)),
                gas_used: Some(Nat::from(21_000u64)),
                data: Some("0x".to_string()),
                nft_token_id: None,
            }),
        }
    }

    fn sol_tx() -> UserTransaction {
        UserTransaction {
            id: "5".repeat(88),
            block_index: 1,
            timestamp: 1,
            from: SOL_ADDRESS.to_string(),
            to: Some(SOL_ADDRESS.to_string()),
            value: Nat::from(1_000u64),
            network_data: NetworkTransactionData::Sol(SolTransactionData {
                fee: Some(Nat::from(5_000u64)),
                from_owner: Some(SOL_ADDRESS.to_string()),
                to_owner: Some(SOL_ADDRESS.to_string()),
            }),
        }
    }

    /// `tx` with `change` applied.
    fn changed(
        mut tx: UserTransaction,
        change: impl FnOnce(&mut UserTransaction),
    ) -> UserTransaction {
        change(&mut tx);
        tx
    }

    /// [`evm_tx`] with `change` applied to its EVM data.
    fn evm_tx_with(change: impl FnOnce(&mut EvmTransactionData)) -> UserTransaction {
        changed(evm_tx(), |tx| {
            if let NetworkTransactionData::Evm(data) = &mut tx.network_data {
                change(data);
            }
        })
    }

    /// [`sol_tx`] with `change` applied to its Solana data.
    fn sol_tx_with(change: impl FnOnce(&mut SolTransactionData)) -> UserTransaction {
        changed(sol_tx(), |tx| {
            if let NetworkTransactionData::Sol(data) = &mut tx.network_data {
                change(data);
            }
        })
    }

    fn erc20() -> TokenId {
        TokenId::Erc20(ErcTokenId(EVM_ADDRESS.to_string()), 1)
    }

    fn spl() -> TokenId {
        TokenId::SplMainnet(SplTokenId(SOL_ADDRESS.to_string()))
    }

    fn save(token_id: TokenId, transactions: Vec<UserTransaction>) -> SaveUserTransactionsRequest {
        SaveUserTransactionsRequest {
            token_id,
            transactions,
        }
    }

    fn vector(
        description: &'static str,
        token_id: TokenId,
        transactions: Vec<UserTransaction>,
        valid: bool,
    ) -> TestVector<SaveUserTransactionsRequest> {
        TestVector {
            description,
            input: save(token_id, transactions),
            valid,
        }
    }

    /// Each token kind with a history, with its chain's data.
    fn accepted() -> Vec<TestVector<SaveUserTransactionsRequest>> {
        let evm = TokenId::EvmNative(1);
        let spl_devnet = TokenId::SplDevnet(SplTokenId(SOL_ADDRESS.to_string()));
        vec![
            vector("EVM data, native EVM", evm.clone(), vec![evm_tx()], true),
            vector("EVM data, ERC-20", erc20(), vec![evm_tx()], true),
            vector(
                "Solana data, SOL",
                TokenId::SolNativeMainnet,
                vec![sol_tx()],
                true,
            ),
            vector(
                "Solana data, SOL devnet",
                TokenId::SolNativeDevnet,
                vec![sol_tx()],
                true,
            ),
            vector("Solana data, SPL", spl(), vec![sol_tx()], true),
            vector("Solana data, SPL devnet", spl_devnet, vec![sol_tx()], true),
            vector("No transactions", evm.clone(), vec![], true),
            vector(
                "A full batch",
                evm,
                vec![evm_tx(); MAX_SAVE_USER_TRANSACTIONS_BATCH],
                true,
            ),
        ]
    }

    /// Every field at its cap.
    fn accepted_at_caps() -> Vec<TestVector<SaveUserTransactionsRequest>> {
        let evm = changed(
            evm_tx_with(|data| {
                data.gas_price = Some(widest_amount());
                data.gas_used = Some(widest_amount());
                data.data = Some("0".repeat(MAX_USER_TRANSACTION_DATA_LEN));
                data.nft_token_id = Some(widest_amount());
            }),
            |tx| {
                tx.id = "a".repeat(MAX_EVM_USER_TRANSACTION_ID_LEN);
                tx.block_index = u64::MAX - 1;
                tx.from = "a".repeat(MAX_EVM_USER_TRANSACTION_ADDRESS_LEN);
                tx.to = Some("a".repeat(MAX_EVM_USER_TRANSACTION_ADDRESS_LEN));
                tx.value = widest_amount();
            },
        );
        let sol = changed(
            sol_tx_with(|data| {
                data.fee = Some(widest_amount());
                data.from_owner = Some("a".repeat(MAX_SOL_USER_TRANSACTION_ADDRESS_LEN));
                data.to_owner = Some("a".repeat(MAX_SOL_USER_TRANSACTION_ADDRESS_LEN));
            }),
            |tx| {
                tx.id = "a".repeat(MAX_SOL_USER_TRANSACTION_ID_LEN);
                tx.from = "a".repeat(MAX_SOL_USER_TRANSACTION_ADDRESS_LEN);
                tx.to = Some("a".repeat(MAX_SOL_USER_TRANSACTION_ADDRESS_LEN));
                tx.value = widest_amount();
            },
        );
        vec![
            vector(
                "Every EVM field at its cap",
                TokenId::EvmNative(1),
                vec![evm],
                true,
            ),
            vector(
                "Every Solana field at its cap",
                TokenId::SolNativeMainnet,
                vec![sol],
                true,
            ),
        ]
    }

    /// A token without a history, or the data of another chain than the token's.
    fn refused_tokens_and_chains() -> Vec<TestVector<SaveUserTransactionsRequest>> {
        let evm = TokenId::EvmNative(1);
        let icrc_data = |tx: &mut UserTransaction| {
            tx.network_data = NetworkTransactionData::Icrc(IcrcTransactionData {
                fee: Some(Nat::from(10u64)),
                memo: Some(vec![0; 32]),
                tx_type: IcrcTransactionType::Transfer,
            });
        };
        let btc_data = |tx: &mut UserTransaction| {
            tx.network_data = NetworkTransactionData::Btc(BtcTransactionData { fee: None });
        };
        let erc721 = TokenId::Erc721(ErcTokenId(EVM_ADDRESS.to_string()), 1);
        let icrc = TokenId::Icrc(Principal::from_slice(&[0]));
        vec![
            vector("ICRC token", icrc, vec![evm_tx()], false),
            vector("ICP", TokenId::IcpNative, vec![evm_tx()], false),
            vector("BTC", TokenId::BtcNativeMainnet, vec![evm_tx()], false),
            vector("ERC-721", erc721, vec![evm_tx()], false),
            vector("XRP", TokenId::XrpNativeMainnet, vec![evm_tx()], false),
            vector("ICP, no transactions", TokenId::IcpNative, vec![], false),
            vector(
                "Solana data, native EVM",
                evm.clone(),
                vec![sol_tx()],
                false,
            ),
            vector("Solana data, ERC-20", erc20(), vec![sol_tx()], false),
            vector(
                "EVM data, SOL",
                TokenId::SolNativeMainnet,
                vec![evm_tx()],
                false,
            ),
            vector(
                "ICRC data, native EVM",
                evm.clone(),
                vec![changed(evm_tx(), icrc_data)],
                false,
            ),
            vector(
                "ICRC data, SPL",
                spl(),
                vec![changed(sol_tx(), icrc_data)],
                false,
            ),
            vector(
                "BTC data, native EVM",
                evm,
                vec![changed(evm_tx(), btc_data)],
                false,
            ),
        ]
    }

    /// A batch, or one field, one past its cap.
    fn refused_over_caps() -> Vec<TestVector<SaveUserTransactionsRequest>> {
        let evm = TokenId::EvmNative(1);
        let sol = TokenId::SolNativeMainnet;
        let over_evm_address = || Some("a".repeat(MAX_EVM_USER_TRANSACTION_ADDRESS_LEN + 1));
        let over_sol_address = || Some("a".repeat(MAX_SOL_USER_TRANSACTION_ADDRESS_LEN + 1));
        vec![
            vector(
                "A batch over its cap",
                evm.clone(),
                vec![evm_tx(); MAX_SAVE_USER_TRANSACTIONS_BATCH + 1],
                false,
            ),
            vector(
                "An EVM id over its cap",
                evm.clone(),
                vec![changed(evm_tx(), |tx| {
                    tx.id = "a".repeat(MAX_EVM_USER_TRANSACTION_ID_LEN + 1);
                })],
                false,
            ),
            vector(
                "A Solana id over its cap",
                sol.clone(),
                vec![changed(sol_tx(), |tx| {
                    tx.id = "a".repeat(MAX_SOL_USER_TRANSACTION_ID_LEN + 1);
                })],
                false,
            ),
            vector(
                "An EVM sender over its cap",
                evm.clone(),
                vec![changed(evm_tx(), |tx| {
                    tx.from = over_evm_address().unwrap_or_default();
                })],
                false,
            ),
            vector(
                "An EVM recipient over its cap",
                evm.clone(),
                vec![changed(evm_tx(), |tx| {
                    tx.to = over_evm_address();
                })],
                false,
            ),
            vector(
                "A Solana recipient owner over its cap",
                sol.clone(),
                vec![sol_tx_with(|data| {
                    data.to_owner = over_sol_address();
                })],
                false,
            ),
            vector(
                "The last block",
                evm.clone(),
                vec![changed(evm_tx(), |tx| {
                    tx.block_index = u64::MAX;
                })],
                false,
            ),
            vector(
                "EVM input data over its cap",
                evm.clone(),
                vec![evm_tx_with(|data| {
                    data.data = Some("0".repeat(MAX_USER_TRANSACTION_DATA_LEN + 1));
                })],
                false,
            ),
        ]
    }

    /// One amount over 256 bits.
    fn refused_over_width() -> Vec<TestVector<SaveUserTransactionsRequest>> {
        let evm = TokenId::EvmNative(1);
        let over_width_value = |tx: &mut UserTransaction| {
            tx.value = over_width_amount();
        };
        vec![
            vector(
                "A value over 256 bits",
                evm.clone(),
                vec![changed(evm_tx(), over_width_value)],
                false,
            ),
            vector(
                "A gas price over 256 bits",
                evm.clone(),
                vec![evm_tx_with(|data| {
                    data.gas_price = Some(over_width_amount());
                })],
                false,
            ),
            vector(
                "An NFT token id over 256 bits",
                evm.clone(),
                vec![evm_tx_with(|data| {
                    data.nft_token_id = Some(over_width_amount());
                })],
                false,
            ),
            vector(
                "A Solana fee over 256 bits",
                TokenId::SolNativeMainnet,
                vec![sol_tx_with(|data| {
                    data.fee = Some(over_width_amount());
                })],
                false,
            ),
            vector(
                "One amount over 256 bits in a batch",
                evm,
                vec![evm_tx(), changed(evm_tx(), over_width_value)],
                false,
            ),
        ]
    }

    // Each refused request differs from an accepted one in one thing only, so that it is refused
    // for that thing.
    test_validate_on_deserialize!(
        SaveUserTransactionsRequest,
        [
            accepted(),
            accepted_at_caps(),
            refused_tokens_and_chains(),
            refused_over_caps(),
            refused_over_width(),
        ]
        .into_iter()
        .flatten()
        .collect::<Vec<_>>()
    );

    /// Message inspection refuses a `save_user_transactions` argument above
    /// `MAX_INGRESS_ARG_BYTES` before the backend decodes it. The frontend splits a batch until
    /// each call fits, down to a single transaction, so the largest valid transaction has to fit on
    /// its own: every field at its cap, under the longest token id of its chain.
    #[test]
    fn the_largest_valid_transaction_fits_the_ingress_cap() {
        for (vector, token_id) in accepted_at_caps().into_iter().zip([erc20(), spl()]) {
            let request = save(token_id, vector.input.transactions);
            request.validate().expect(vector.description);

            let bytes = Encode!(&request).unwrap().len();
            assert!(
                bytes <= MAX_INGRESS_ARG_BYTES,
                "{}: {bytes} bytes, above the ingress cap of {MAX_INGRESS_ARG_BYTES}.",
                vector.description
            );
        }
    }
}

mod frontend_api_keys {
    //! Tests for the requests that change the frontend API keys
    use candid::{CandidType, Decode, Encode, Principal};

    use crate::{
        types::{
            delegation::{Delegation, IIDelegationChain, SignedDelegation},
            frontend_api_keys::{
                FrontendApiKeys, GetFrontendApiKeysRequest, SetFrontendApiKeyRotatorsRequest,
                SetFrontendApiKeysRequest, StoredFrontendApiKeys, MAX_FRONTEND_API_KEY_LENGTH,
                MAX_FRONTEND_API_KEY_ROTATORS, MAX_II_DELEGATION_PUBLIC_KEY_BYTES,
                MAX_II_DELEGATION_SIGNATURE_BYTES,
            },
        },
        validate::{test_validate_on_deserialize, TestVector, Validate},
    };

    fn keys_request(etherscan_api_key: Option<String>) -> SetFrontendApiKeysRequest {
        SetFrontendApiKeysRequest {
            etherscan_api_key,
            coingecko_api_key: None,
        }
    }

    fn coingecko_keys_request(coingecko_api_key: &str) -> SetFrontendApiKeysRequest {
        SetFrontendApiKeysRequest {
            etherscan_api_key: None,
            coingecko_api_key: Some(coingecko_api_key.to_string()),
        }
    }

    /// A request whose chain has the shape II issues, at the size limits, changed by `edit`.
    fn chain_request(edit: impl FnOnce(&mut IIDelegationChain)) -> GetFrontendApiKeysRequest {
        let mut chain = IIDelegationChain {
            public_key: vec![1; MAX_II_DELEGATION_PUBLIC_KEY_BYTES],
            delegations: vec![SignedDelegation {
                delegation: Delegation {
                    pubkey: vec![2; MAX_II_DELEGATION_PUBLIC_KEY_BYTES],
                    expiration: 1,
                    targets: None,
                },
                signature: vec![3; MAX_II_DELEGATION_SIGNATURE_BYTES],
            }],
        };
        edit(&mut chain);
        GetFrontendApiKeysRequest {
            ii_delegation_chain: Some(chain),
        }
    }

    fn rotators(count: usize) -> SetFrontendApiKeyRotatorsRequest {
        SetFrontendApiKeyRotatorsRequest {
            rotators: (0..count)
                .map(|index| Principal::from_slice(&index.to_be_bytes()))
                .collect(),
        }
    }

    test_validate_on_deserialize!(
        SetFrontendApiKeysRequest,
        [
            TestVector {
                description: "no key, which keeps the stored one",
                input: keys_request(None),
                valid: true,
            },
            TestVector {
                description: "an Etherscan key",
                input: keys_request(Some("ABCDEFGHIJKLMNOPQRSTUVWXYZ12345678".to_string())),
                valid: true,
            },
            TestVector {
                description: "every kind of character a key may hold",
                input: keys_request(Some("az-AZ.09_~".to_string())),
                valid: true,
            },
            TestVector {
                description: "a key at the length limit",
                input: keys_request(Some("K".repeat(MAX_FRONTEND_API_KEY_LENGTH))),
                valid: true,
            },
            TestVector {
                description: "a key over the length limit",
                input: keys_request(Some("K".repeat(MAX_FRONTEND_API_KEY_LENGTH + 1))),
                valid: false,
            },
            TestVector {
                description: "an empty key",
                input: keys_request(Some(String::new())),
                valid: false,
            },
            TestVector {
                description: "a key that would add a parameter to the request URL",
                input: keys_request(Some("KEY&module=proxy".to_string())),
                valid: false,
            },
            TestVector {
                description: "a key with a space",
                input: keys_request(Some("KEY KEY".to_string())),
                valid: false,
            },
            TestVector {
                description: "a key with a non-ASCII letter",
                input: keys_request(Some("KÉY".to_string())),
                valid: false,
            },
            TestVector {
                description: "a CoinGecko key",
                input: coingecko_keys_request("CG-ABCDEFGHIJKLMNOPQRSTUVW"),
                valid: true,
            },
            TestVector {
                description: "an Etherscan and a CoinGecko key at once",
                input: SetFrontendApiKeysRequest {
                    etherscan_api_key: Some("ABCDEFGHIJKLMNOPQRSTUVWXYZ12345678".to_string()),
                    coingecko_api_key: Some("CG-ABCDEFGHIJKLMNOPQRSTUVW".to_string()),
                },
                valid: true,
            },
            TestVector {
                description: "a CoinGecko key over the length limit",
                input: coingecko_keys_request(&"K".repeat(MAX_FRONTEND_API_KEY_LENGTH + 1)),
                valid: false,
            },
            TestVector {
                description: "a CoinGecko key with a character a header could misread",
                input: coingecko_keys_request("KEY\r\nX-Other: 1"),
                valid: false,
            },
        ]
    );

    test_validate_on_deserialize!(
        GetFrontendApiKeysRequest,
        [
            TestVector {
                description: "no chain, as a controller may send",
                input: GetFrontendApiKeysRequest {
                    ii_delegation_chain: None,
                },
                valid: true,
            },
            TestVector {
                description: "a chain of the shape II issues, at the size limits",
                input: chain_request(|_| {}),
                valid: true,
            },
            TestVector {
                description: "a chain with no delegation",
                input: chain_request(|chain| chain.delegations.clear()),
                valid: false,
            },
            TestVector {
                description: "a chain with two delegations",
                input: chain_request(|chain| chain.delegations.push(chain.delegations[0].clone())),
                valid: false,
            },
            TestVector {
                description: "a delegation with targets",
                input: chain_request(|chain| {
                    chain.delegations[0].delegation.targets = Some(vec![Principal::anonymous()]);
                }),
                valid: false,
            },
            TestVector {
                description: "a chain public key over the limit",
                input: chain_request(|chain| chain.public_key.push(0)),
                valid: false,
            },
            TestVector {
                description: "a delegation public key over the limit",
                input: chain_request(|chain| chain.delegations[0].delegation.pubkey.push(0)),
                valid: false,
            },
            TestVector {
                description: "a signature over the limit",
                input: chain_request(|chain| chain.delegations[0].signature.push(0)),
                valid: false,
            },
        ]
    );

    test_validate_on_deserialize!(
        SetFrontendApiKeyRotatorsRequest,
        [
            TestVector {
                description: "an empty list, which leaves the keys to the controllers",
                input: rotators(0),
                valid: true,
            },
            TestVector {
                description: "a list at the size limit",
                input: rotators(MAX_FRONTEND_API_KEY_ROTATORS),
                valid: true,
            },
            TestVector {
                description: "a list over the size limit",
                input: rotators(MAX_FRONTEND_API_KEY_ROTATORS + 1),
                valid: false,
            },
            TestVector {
                description: "a list holding the anonymous principal",
                input: SetFrontendApiKeyRotatorsRequest {
                    rotators: vec![Principal::from_slice(&[1]), Principal::anonymous()],
                },
                valid: false,
            },
        ]
    );

    #[test]
    fn a_refused_key_stays_out_of_the_error() {
        let refused = "SECRET&KEY";

        let error = keys_request(Some(refused.to_string()))
            .validate()
            .unwrap_err();

        assert!(!error.to_string().contains(refused));
    }

    #[test]
    fn keys_stored_before_the_coingecko_key_existed_still_decode() {
        // The shape of the stable cell before `coingecko_api_key` was added.
        #[derive(CandidType)]
        struct OldFrontendApiKeys {
            etherscan_api_key: Option<String>,
        }
        #[derive(CandidType)]
        struct OldStoredFrontendApiKeys {
            keys: OldFrontendApiKeys,
            rotators: Vec<Principal>,
        }
        let rotator = Principal::from_slice(&[1]);
        let bytes = candid::encode_one(OldStoredFrontendApiKeys {
            keys: OldFrontendApiKeys {
                etherscan_api_key: Some("ETHERSCANKEY".to_string()),
            },
            rotators: vec![rotator],
        })
        .expect("the old shape should encode");

        let stored: StoredFrontendApiKeys =
            candid::decode_one(&bytes).expect("the old shape should decode into the new one");

        assert_eq!(
            stored,
            StoredFrontendApiKeys {
                keys: FrontendApiKeys {
                    etherscan_api_key: Some("ETHERSCANKEY".to_string()),
                    coingecko_api_key: None,
                },
                rotators: vec![rotator],
            }
        );
    }
}

mod api_keys {
    use candid::CandidType;
    use pretty_assertions::assert_eq;

    use crate::types::api_keys::ApiKeys;

    #[test]
    fn keys_stored_with_the_onramper_v1_secret_still_decode() {
        // The shape of the stable cell before the `OnRamper` V1 secret was removed.
        #[derive(CandidType)]
        struct OldApiKeys {
            etherscan_api_key: Option<String>,
            infura_api_key: Option<String>,
            alchemy_api_key: Option<String>,
            coingecko_api_key: Option<String>,
            exchange_rate_enabled: Option<bool>,
            exchange_rate_replicated: Option<bool>,
            onramper_signing_secret: Option<String>,
        }
        let bytes = candid::encode_one(OldApiKeys {
            etherscan_api_key: None,
            infura_api_key: None,
            alchemy_api_key: None,
            coingecko_api_key: Some("COINGECKOKEY".to_string()),
            exchange_rate_enabled: Some(true),
            exchange_rate_replicated: None,
            onramper_signing_secret: Some("V1SECRET".to_string()),
        })
        .expect("the old shape should encode");

        let keys: ApiKeys =
            candid::decode_one(&bytes).expect("the old shape should decode into the new one");

        assert_eq!(
            keys,
            ApiKeys {
                coingecko_api_key: Some("COINGECKOKEY".to_string()),
                exchange_rate_enabled: Some(true),
                ..ApiKeys::default()
            }
        );
    }
}
