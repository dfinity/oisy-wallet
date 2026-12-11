export const LIQUIDIUM_ENABLED = true;

// Liquidium's SOL pool. Kept as a kill switch: `false` takes the SOL markets out of the Markets list
// and every picker. It also needs ckSOL in the build (see `isLiquidiumAssetSupported`), which local
// builds don't have.
export const LIQUIDIUM_SOL_ENABLED = true as boolean;
