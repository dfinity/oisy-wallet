import type { Snapshot } from 'menese-shielded-icp';
import { writable } from 'svelte/store';

// The last private balance seen for each principal: what the Private ICP modal shows while it
// refreshes. Keyed by principal, since a sign-in in another tab switches this tab's identity
// without a reload.
export const privateIcpStore = writable<Partial<Record<string, Snapshot>>>({});
