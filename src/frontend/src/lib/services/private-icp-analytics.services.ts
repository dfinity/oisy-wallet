import {
	PLAUSIBLE_EVENT_CONTEXTS,
	PLAUSIBLE_EVENT_SOURCE_LOCATIONS,
	PLAUSIBLE_EVENTS,
	type PLAUSIBLE_EVENT_RESULT_STATUSES
} from '$lib/enums/plausible';
import { trackEvent } from '$lib/services/analytics.services';
import { nonNullish } from '@dfinity/utils';

/**
 * The moments of Private ICP that may be tracked → `event_modifier`: the modal was opened, or ICP
 * was made private or moved out. Those two are ICP ledger transfers, public anyway.
 *
 * Deliberately no step for a private send, a claim or a take-back, on success or failure: the
 * time of such an event alone would let a reader of the analytics line a session up with one
 * entry on the shielded ledger's public log, which is what Private ICP exists to prevent. And no
 * amount, principal or payment reference on any event (`docs/ai/frontend/analytics.md` §6).
 */
export type PrivateIcpStep = 'open' | 'make_private' | 'move_out';

export interface TrackPrivateIcpParams {
	step: PrivateIcpStep;
	// Omitted for `open`, which cannot fail.
	resultStatus?: PLAUSIBLE_EVENT_RESULT_STATUSES;
}

export const trackPrivateIcp = ({ step, resultStatus }: TrackPrivateIcpParams) => {
	trackEvent({
		name: PLAUSIBLE_EVENTS.PRIVATE_ICP,
		metadata: {
			event_context: PLAUSIBLE_EVENT_CONTEXTS.PRIVATE_ICP,
			event_modifier: step,
			source_location: PLAUSIBLE_EVENT_SOURCE_LOCATIONS.TOKEN_DETAILS,
			...(nonNullish(resultStatus) && { result_status: resultStatus })
		}
	});
};
