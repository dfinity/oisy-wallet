import { LOCAL, STAGING } from '$lib/constants/app.constants';

// Private ICP: holding and sending ICP privately on the Menese shielded ledger.
//
// The environments are listed here rather than carried by a `VITE_` variable, as for
// `TIPS_ENABLED`: adding `BETA` and then `PROD` is the rollout, and dropping a term is the
// kill switch.
export const PRIVATE_ICP_ENABLED = LOCAL || STAGING;

// Where the proving keys are served from: OISY's own origin (`src/frontend/static/zk-keys`), 8.9 MB,
// fetched once per device and cached. What the client checks before using them is described in
// `docs/ai/integrations/menese-shielded-icp.md#proving-keys`.
export const PRIVATE_ICP_KEYS_BASE = '/zk-keys';
