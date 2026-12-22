import type { SolAddress } from '$sol/types/address';

// LI.FI's own program, which every Solana route calls once next to its fee transfer (2026-10-22),
// with no account of the user's: it cannot move the user's funds, whatever it does.
export const LIFI_SOLANA_FEE_PROGRAM: SolAddress = '3i5JeuZuUxeKtVysUnwQNGerJP2bSMX9fTFfS4Nxe3Br';

// The first of the two accounts that instruction names. The second is one it only reads and that
// does not sign, bound by that role rather than its address: LI.FI rotates it (`BHwZ…` until
// 2026-10-23, `CnmFYA…` from 2026-10-27, neither holding an account), and with nothing writable and
// no signer, the instruction cannot change any account, whatever it is passed.
export const LIFI_SOLANA_FEE_PROGRAM_CLOCK: SolAddress =
	'SysvarC1ock11111111111111111111111111111111';

// What that instruction's data starts with, and its whole length.
export const LIFI_SOLANA_FEE_PROGRAM_DISCRIMINATOR = 0;
export const LIFI_SOLANA_FEE_PROGRAM_DATA_LENGTH = 9;

// LI.FI's fee wallet on Solana (a system account), paid in SOL for a native source and into its
// associated token account for the source mint otherwise (both verified on chain, 2026-10-22).
export const LIFI_SOLANA_FEE_WALLET: SolAddress = '34FKjAdVcTax2DHqV2XnbXa9J3zmyKcFuFKWbcmgxjgm';

export const JUPITER_V6_PROGRAM: SolAddress = 'JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4';

// The Anchor discriminators of the Jupiter v6 entrypoints a LI.FI route may call, from the program's
// on-chain IDL (2026-10-22): `route_v2`, the one LI.FI's transactions call, and its shared-accounts
// form, whose arguments are the same behind an `id: u8`.
export const JUPITER_ROUTE_V2_DISCRIMINATOR = 'bb64facc31c4af14';
export const JUPITER_SHARED_ACCOUNTS_ROUTE_V2_DISCRIMINATOR = 'd19853937cfed8e9';

// How both entrypoints record the legs they ran: one `SwapsEvent` (the program's on-chain IDL,
// 2026-12-01), emitted as Anchor emits events, by an instruction of the program to itself whose data
// starts with Anchor's event tag (`EVENT_IX_TAG`, little-endian) and then the event's discriminator.
export const ANCHOR_EVENT_IX_TAG = 'e445a52e51cb9a1d';
export const JUPITER_SWAPS_EVENT_DISCRIMINATOR = '982f4eebc0606e6a';

/**
 * How many bytes the arguments of each kind of swap in a Jupiter route plan take, by the kind's index
 * in the program's `Swap` enum, from its on-chain IDL (2026-12-21, 230 kinds). They are read only to
 * find where each step of a route plan ends (`decodeJupiterRoute`).
 *
 * Eight kinds are not listed. Six take arguments whose size varies and are read by their own
 * decoders. `DynamicV1` (111) and `DynamicV2` (146) are left out on purpose: such a step carries
 * several candidate swaps and runs the one that pays the most when the transaction lands, so the
 * token it sells, and the account of the user's it sells from, depend on the pools at that moment,
 * not on any run simulated before. A route plan holding such a step, or a kind Jupiter adds after
 * this list, cannot be read, and its route is refused, which only costs that route its LI.FI offer.
 * None of 16 live LI.FI routes held a dynamic step (2026-12-21).
 */
export const JUPITER_SWAP_ARGUMENTS_LENGTHS: Partial<Record<number, number>> = {
	0: 0, // Saber
	1: 0, // SaberAddDecimalsDeposit
	2: 0, // SaberAddDecimalsWithdraw
	3: 0, // TokenSwap
	4: 0, // Sencha
	5: 0, // Step
	6: 0, // Cropper
	7: 0, // Raydium
	8: 1, // Crema
	9: 0, // Lifinity
	10: 0, // Mercurial
	11: 0, // Cykura
	12: 1, // Serum
	13: 0, // MarinadeDeposit
	14: 0, // MarinadeUnstake
	15: 1, // Aldrin
	16: 1, // AldrinV2
	17: 1, // Whirlpool
	18: 1, // Invariant
	19: 0, // Meteora
	20: 0, // GooseFX
	21: 1, // DeltaFi
	22: 0, // Balansol
	23: 1, // MarcoPolo
	24: 1, // Dradex
	25: 0, // LifinityV2
	26: 0, // RaydiumClmm
	27: 1, // Openbook
	28: 1, // Phoenix
	29: 16, // Symmetry
	30: 0, // TokenSwapV2
	31: 0, // HeliumTreasuryManagementRedeemV0
	32: 0, // StakeDexStakeWrappedSol
	33: 4, // StakeDexSwapViaStake
	34: 0, // GooseFXV2
	35: 0, // Perps
	36: 0, // PerpsAddLiquidity
	37: 0, // PerpsRemoveLiquidity
	38: 0, // MeteoraDlmm
	39: 1, // OpenBookV2
	40: 0, // RaydiumClmmV2
	41: 4, // StakeDexPrefundWithdrawStakeAndDepositStake
	42: 3, // Clone
	43: 10, // SanctumS
	44: 5, // SanctumSAddLiquidity
	45: 5, // SanctumSRemoveLiquidity
	46: 0, // RaydiumCP
	48: 0, // OneIntro
	49: 0, // PumpWrappedBuy
	50: 0, // PumpWrappedSell
	51: 0, // PerpsV2
	52: 0, // PerpsV2AddLiquidity
	53: 0, // PerpsV2RemoveLiquidity
	54: 0, // MoonshotWrappedBuy
	55: 0, // MoonshotWrappedSell
	56: 0, // StabbleStableSwap
	57: 0, // StabbleWeightedSwap
	58: 1, // Obric
	59: 0, // FoxBuyFromEstimatedCost
	60: 1, // FoxClaimPartial
	61: 1, // SolFi
	62: 0, // SolayerDelegateNoInit
	63: 0, // SolayerUndelegateNoInit
	64: 1, // TokenMill
	65: 0, // DaosFunBuy
	66: 0, // DaosFunSell
	67: 0, // ZeroFi
	68: 0, // StakeDexWithdrawWrappedSol
	69: 0, // VirtualsBuy
	70: 0, // VirtualsSell
	71: 2, // Perena
	72: 0, // PumpSwapBuy
	73: 0, // PumpSwapSell
	74: 0, // Gamma
	76: 0, // Woofi
	77: 0, // MeteoraDammV2
	78: 0, // MeteoraDynamicBondingCurveSwap
	79: 0, // StabbleStableSwapV2
	80: 0, // StabbleWeightedSwapV2
	81: 8, // RaydiumLaunchlabBuy
	82: 8, // RaydiumLaunchlabSell
	83: 0, // BoopdotfunWrappedBuy
	84: 0, // BoopdotfunWrappedSell
	85: 1, // Plasma
	86: 2, // GoonFi
	87: 9, // HumidiFi
	88: 0, // MeteoraDynamicBondingCurveSwapWithRemainingAccounts
	89: 1, // TesseraV
	90: 0, // PumpWrappedBuyV2
	91: 0, // PumpWrappedSellV2
	92: 0, // PumpSwapBuyV2
	93: 0, // PumpSwapSellV2
	94: 1, // Heaven
	95: 1, // SolFiV2
	96: 0, // Aquifer
	97: 0, // PumpWrappedBuyV3
	98: 0, // PumpWrappedSellV3
	99: 0, // PumpSwapBuyV3
	100: 0, // PumpSwapSellV3
	101: 0, // JupiterLendDeposit
	102: 0, // JupiterLendRedeem
	104: 1, // AlphaQ
	105: 0, // RaydiumV2
	106: 1, // SarosDlmm
	107: 1, // Futarchy
	108: 0, // MeteoraDammV2WithRemainingAccounts
	109: 0, // Obsidian
	110: 1, // WhaleStreet
	112: 0, // PumpWrappedBuyV4
	113: 0, // PumpWrappedSellV4
	114: 0, // CarrotIssue
	115: 0, // CarrotRedeem
	116: 1, // Manifest
	117: 1, // BisonFi
	118: 9, // HumidiFiV2
	119: 1, // PerenaStar
	121: 1, // GoonFiV2
	122: 16, // Scorch
	123: 48, // VaultLiquidUnstake
	124: 0, // XOrca
	125: 1, // Quantum
	126: 17, // WhaleStreetV2
	127: 1, // Riptide
	128: 0, // RunnerRodeo
	129: 1, // TaurusFi
	130: 0, // Omnipair
	131: 0, // MSwap
	132: 1, // Hylo
	133: 0, // VoltrDeposit
	134: 0, // VoltrWithdraw
	135: 10, // SanctumSV2
	136: 1, // LemmingsFi
	137: 0, // ScaleVmmBuy
	138: 0, // ScaleVmmSell
	139: 0, // ScaleAmmBuy
	140: 0, // ScaleAmmSell
	141: 1, // BisonFiV2
	142: 0, // Trends
	143: 0, // HumaDeposit
	144: 0, // HumaInstantWithdraw
	145: 1, // Kipseli
	147: 0, // PumpSwapBuyV3WithCashbackClaim
	148: 0, // PumpSwapSellV3WithCashbackClaim
	149: 0, // PumpWrappedBuyV4WithCashbackClaim
	150: 0, // PumpWrappedSellV4WithCashbackClaim
	151: 1, // GoonFiV3
	152: 1, // PumpWrappedBuyV5
	153: 1, // PumpWrappedSellV5
	154: 0, // ZeroFiSwapV2
	155: 2, // BisonFiPredict
	156: 0, // ByrealDynamicV3
	157: 9, // Flux
	158: 0, // VaultLiquidSellLst
	159: 8, // VaultLiquidBuyLst
	160: 1, // KipseliV2
	161: 5, // Deriverse
	162: 1, // Hadron
	163: 0, // BinaryFi
	164: 1, // Metric
	165: 1, // JupiterLendDexSwap
	166: 1, // Gatorswap
	167: 2, // Flint
	168: 1, // Denali
	169: 0, // PerenaStarV2Deposit
	170: 1, // PerenaStarV2WithdrawFromExternal
	171: 1, // SanctumSols
	172: 1, // HyloV2
	173: 0, // SanctumPamm
	174: 1, // Archer
	175: 0, // TrenchWrappedBuy
	176: 0, // TrenchWrappedSell
	177: 1, // BisonFiMarketBacked
	178: 1, // TesseraVV2
	179: 0, // Stableswap
	180: 0, // BinaryFiV2
	181: 1, // KipseliV3
	182: 1, // PerenaStarV2TrancheDeposit
	184: 1, // Quay
	185: 57, // HumidiFiRouter
	186: 65, // HumidiFiRouterV2
	187: 2, // PumpWrappedBuyV6
	188: 0, // HyloRouter
	189: 1, // Memefun
	190: 81, // HumidiFiRouterV3
	191: 2, // PumpWrappedBuyV7
	192: 1, // PumpWrappedSellV6
	193: 1, // PumpSwapBuyV4
	194: 1, // PumpSwapSellV4
	195: 0, // ZeroFiSwapV3
	196: 1, // DenaliV2
	197: 1, // QuantumV2
	198: 0, // DrFraudsworthSolBuy
	199: 1, // DrFraudsworthSolSell
	200: 0, // DrFraudsworthSplBuy
	201: 0, // DrFraudsworthSplSell
	202: 0, // DrFraudsworthVaultConvert
	203: 1, // BisonFiMarketBackedV2
	204: 1, // GoonFiV4
	205: 1, // BisonFiMarketBackedV3
	206: 1, // KipseliV4
	207: 16, // ScorchV2
	208: 1, // TesseraVV3
	209: 1, // QuantumV3
	211: 0, // HyloRouterV2
	212: 0, // BinaryFiV3
	213: 1, // HadronV2
	214: 0, // ObsidianV2
	215: 1, // RiptideV2
	216: 0, // BinaryFiV4
	217: 0, // LendReferralDepositUnderlying
	218: 0, // LendReferralRedeemToUnderlying
	219: 0, // LendReferralDepositFToken
	220: 0, // LendReferralRedeemToFToken
	221: 0, // RiseBuy
	222: 0, // RiseSell
	223: 0, // RiseLaunchBuy
	224: 0, // RiseLaunchSell
	225: 1, // SendfunLaunchpad
	226: 1, // SendfunDex
	227: 60, // HumidiFiRouterToken
	228: 0, // ZeroFiSwapV4
	229: 1 // Magpi
};

/**
 * The programs a LI.FI Solana route may call, top-level or nested, besides
 * `SOLANA_KNOWN_PROGRAM_ADDRESSES`: LI.FI's fee program, and every venue Jupiter publishes
 * (`/swap/v1/program-id-to-label`, 2026-10-23) that the known list leaves out, plus two internal
 * programs of JupLend AMM's that Jupiter does not publish. Each is an executable account on chain
 * (2026-10-23).
 *
 * Only a pinned top-level instruction can reach them: Jupiter's own route entrypoint, whose minimum
 * output is bound, calls the venues of its route plan by cross-program invocation, and every one of
 * those calls lands here. Live LI.FI routes reached seven programs outside the known list, in 12 of
 * 33 sampled routes (2026-10-23); all are below. A venue Jupiter adds later is refused until it is
 * added here, which only costs that route its LI.FI offer.
 */
export const LIFI_SOLANA_PROGRAM_ADDRESSES: SolAddress[] = [
	LIFI_SOLANA_FEE_PROGRAM, // LI.FI fee

	// Jupiter's venues.
	'DEXYosS6oEGvk8uCDayvwEZz4qEyDJRf9nFgYCaqPMTm', // 1DEX
	'AMM55ShdkoGRB5jVYPjWziwk8m5MpwyDgsMWHaMSQWH6', // Aldrin
	'CURVGoZn8zycx6FXwwevgBTB2gVvdbGTEpvMJDbgs2t4', // Aldrin V2
	'AQU1FRd7papthgdrwPTTq5JacJh8YtwEXaBfKU3bTz45', // Aquifer
	'Archer8kgiavM61GyusMzaaS2ft5sALtNsD1HxkUPMhy', // Archer
	'B72M6nyCLFgWiJtAN4naUTminMiTmyGcEqQHXwVeRdht', // BinaryFi
	'2DNbzPochEcyCcWMbL4d9S3u9QqQEj5bbe6cSZFvKsbh', // BisonFi Predict
	'BSwp6bEBihVLdqJRKGgzjcGLHkcTuzmSo1TQkHepzH8p', // Bonkswap
	'boop8hVGQGqehUK2iVEMEnMrL5RbjywRzHKBmBE7ry4', // Boop.fun
	'CarrotwivhMpDnm27EHmRLeQ683Z1PufuqEmBZvD282s', // Carrot
	'CLMM9tUoggJu2wagPkkqs9eFG4BWhVBZWkP1qv3Sp7tR', // Crema
	'H8W3ctz92svYg6mkn1UtGfu2aQr2fnUFHM1RhScEtQDt', // Cropper
	'DNL1tgEj3nJovHw9jtyCCQD3arssCJzkmpDizknwzey4', // Denali
	'DRVSpZ2YUYYKgZP8XtLhAGtT1zYSCKzeHfb4DgRnrgqD', // Deriverse
	'DSwpgjMvXhtGn6BsbqmacdBZyfLj6jSWf3HJpdJtmg6N', // DexLab
	'FLiNTXPwppyoJabCoxc2uiiRygAHpmMXajiDXo2Ub1z', // Flint
	'FLUXubRmkEi2q6K3Y9kBPg9248ggaZVsoSFhtJHSrm1X', // FluxBeam
	'gatorLx9aC1e5ZWAXscv5QRKiLXnLPLXjftVc81h1Hr', // GatorSwap
	'srAMMzfVHVAtgSJc8iH6CfKzuWuUTzLHVCE81QU1rgi', // Gavel
	'GAMMA7meSFWaBXF25oSUgmGRwaW6sCMFLmBNiMSdbHVT', // GooseFX GAMMA
	'Gswppe6ERWKpUTXvRPfXdzHhiCyJvLadVvXGfdpBqcE1', // Guacswap
	'HADRoNbLovyqhCsocfYQYB7QdfCAAinN9HTePvBCVDQ8', // Hadron
	'HEAVENoP2qxoeuF8Dj2oT1GHEnu49U5mJYkdeC8BAX2o', // Heaven
	'treaf4wWBBty3fHdyBpo35Mz84M8k3heKXmjmi9vFt5', // Helium Network
	'HumaXepHnjaRCpjYTokxY4UtaJcmx41prQ8cxGmFC5fn', // Huma
	'HYEXCHtHkBagdStcJCp3xbbb9B7sdMdWXFNj6mdsG4hn', // Hylo Exchange
	'HyaB3W9q6XdA5xwpU4XnSZV94htfmbmqJXZcEbRaJutt', // Invariant
	'jup3YeL8QhtSx1e253b2FDvsMNC87fDrgQZivbrndc9', // Jupiter Lend Earn
	'fd3nMFYTQjX1yr5ER8u7tPdHJB7qt8RpDpNtLQX2Br5', // JupiterRfqV2
	'jupZ4m2GqUCJ5iueMfzQf8khFfH31d4XAQt3RzCT9Vd', // JupLend AMM
	'jupeiUmn818Jg1ekPURTpr4mFo29p46vygyykFJ3wZC', // JupLend AMM, internal (no published label or IDL)
	'jupnw4B6Eqs7ft6rxpzYLJZYSnrpRgPcr589n5Kv4oc', // JupLend AMM, internal (no published label or IDL)
	'BQEJZUB4CzoT6UhRffoCkqCyqQNrCPCSGHcPEmsdbEsX', // LemmingsFi
	'MSwapi3WhNKMUGm9YrxGhypgUEt7wYQH3ZgG32XoWzH', // M Swap
	'MNFSTqtC93rEfYHB6hF82sKdZpUDFWkViLByLd1k1Ms', // Manifest
	'MEME4gfGe6itEpxgM1xaBVmiFF5XuCTc4oVXUE5w56F', // MemeFun
	'MERLuDFBMmsHnsBPZw2sDQZHvXFMwp8EdjudcU2HKky', // Mercurial
	'FUTARELBfJfQ8RDGhg1wdhddq1odMAJUePHFuBYfUxKq', // MetaDAO
	'Bvs46DPFxiFE6YHxLDLD6QAUcmy51FyRVPZJusPxLk3j', // Metric
	'MoonCVVNZFSYkqNXP6bxHLPL6QQJiMagDL3qcqUQTrG', // Moonit
	'obriQD1zbpyLz95G5n7nJe6a4DPjpFwa5XYPoNm113y', // Obric V2
	'HBVw6bZtcCaezhcBrmfyXBSBRWCdv72271xQ4GPvms2z', // Obsidian
	'omnixgS8fnqHfCcTGKWj6JtKjzpJZ1Y5y9pyFkQDkYE', // Omnipair
	'opnb2LAfJYbRMAHHvqjCwQxanZn7ReEHp1k81EohpZb', // OpenBook V2
	'PSwapMdSai8tjrEXcxFeQth87xC4rRsa4VA5mhGhXkP', // Penguin
	'NUMERUNsFCP3kuNmWZuXtm1AaQCPj9uw6Guv2Ekoi5P', // Perena
	'save8RQVPMWNTzU18t3GBvBkN9hT7jsGjiCQ28FpD9H', // Perena Star V2
	'PERPHjGBqRHArX4DySjwM6UJHiR3sWAatqfdBS2qQJu', // Perps
	'PhoeNiXZ8ByJGLkxNfZRnkUfjvmuYqLR89jjFHGqdXY', // Phoenix
	'QUayE6nexQWYNZAEqfN8FxoNwQDSu3CAzT2qq9J1ArG', // Quay
	'riptK81hDxhe5pW5jSzSM9iRA8azgEgLJ4dXkPtBS7j', // Riptide
	'runnrXXdsSRkdueCRYxKDvSWfv6nAnrG5dcM29qj1HA', // RunnerRodeo
	'SSwpkEEcbUqx4vtoEByFjSkhKdCT862DNVb52nZg1UZ', // Saber
	'DecZY86MU5Gj7kppfUCEmd4LbXXuyZH1yHaP2NTqdiZB', // Saber (Decimals)
	'SP12tWFxD9oJsVWNavTTBZvMbA6gkAmxtVgxdqvyvhY', // Sanctum
	'SPMBzsVUuoHA4Jm6KunbsotaahvVikZs1JyTW6iJvbn', // Sanctum
	'SPoo1Ku8WFXoNDMHPsrGSTSG1Y47rzgn41SLUNakuHy', // Sanctum
	'stkitrT1Uoy18Dk1fTrgPw8W6MVzoCfYoAFT4MLsmhq', // Sanctum
	'5ocnV1qiCgaQR8Jb8xWnVbApfaygJ8tNoZfgPwsgx9kx', // Sanctum Infinity
	'pegVkBpfR9GFi5Jaa9YXAHACyM9CzCNvhc5bf8GWNyW', // Sanctum Prop S
	'so1f7APRw5pJ5iNJrM9g5X9tQgXzk8kMUnXxDNdt99b', // Sanctum SOLS
	'SSwapUtytfBdBn1b9NUGG6foMVPtcWgpRU32HToDUZr', // Saros
	'1qbkdrr3z4ryLA7pZykqxvxWPoeifcVKo6ZG9CfkvVE', // Saros DLMM
	'SCALEwAvEK5gtkdHiFzXfPgtk2YwJxPDzaV3aDmR7tA', // Scale Amm
	'SCALEWoRSpVZpMRqHEcDfNvBh3nUSe34jDr9r689gLa', // Scale Vmm
	'endoLNCKTqDn8gSVnN2hDdpgACUPWHZTwoYnnMybpAT', // Solayer
	'SoLFiHG9TfgtdUXUjWAxi3LtvYuFyDLVhBWxdMZxyCe', // SolFi
	'6dMXqGZ3ga2dikrYS9ovDXgHGh5RUsb2RTUj6hrQXhk6', // Stabble CLMM
	'swapNyd8XiQwJ6ianp9snpu4brUqFxadzvHebnAXjJZ', // Stabble Stable Swap
	'swapFpHZwjELNnjvThjajtiVmkz3yPQEHjLtka2fwHW', // Stabble Weighted Swap
	'ghosty4ZU1Qk1HN7Ymz4pZ15QfspzJZgSYFkdKN6ZLK', // Stableswap
	'Dooar9JkhdZ7J3LHN3A7YCuoGRUggXhQaG4kijfLGU2j', // StepN
	'9VX8EKBg6vM6tA68xaDsPkbrx26XConZjkQmhVApUptc', // TaurusFi
	'SwaPpA9LAaLfeLi3a68M4DjnLqgtticKg6CnyNwgAC8', // Token Swap
	'8ZoPDsvLWXthQaZz6aJJEWNFBZKk2ePuygi6LHT7F7Hh', // Trench
	'CURVEmPpijXDTNdqrA9PGP1io2rkgiVXH26xdXVGLLfz', // Trends
	'2rU1oCHtQ7WJUvy15tKtFvxdYNNSc3id7AzUcjeFSddo', // VaultLiquidUnstake
	'5U3EU2ubXtK84QcRjWVmYt9RaDyA8gKxdUrPFXmZyaki', // Virtuals
	'vVoLTRjQmtFpiYoegx285Ze4gsLJ8ZxgFKVcuvmG1a8', // Voltr
	'FW6zUqn4iKRaeopwwhwsquTY6ABWLLgjxtrC3VPnaWBf', // WhaleStreet
	'WooFif76YGRNjk1pA8wCsN67aQsD9f9iLsz4NcJ1AVb', // Woofi
	'StaKE6XNKVVhG8Qu9hDJBqCW3eRe7MDGLz17nJZetLT' // XOrca
];
