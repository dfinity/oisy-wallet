import { PLAUSIBLE_EVENT_RESULT_STATUSES, PLAUSIBLE_EVENTS } from '$lib/enums/plausible';
import * as analytics from '$lib/services/analytics.services';
import { trackPrivateIcp } from '$lib/services/private-icp-analytics.services';

describe('private-icp-analytics.services', () => {
	beforeEach(() => {
		vi.restoreAllMocks();
	});

	it('sends the step and result, and nothing that identifies a payment', () => {
		const spy = vi.spyOn(analytics, 'trackEvent').mockImplementation(() => undefined);

		trackPrivateIcp({
			step: 'make_private',
			resultStatus: PLAUSIBLE_EVENT_RESULT_STATUSES.SUCCESS
		});

		expect(spy).toHaveBeenCalledWith({
			name: PLAUSIBLE_EVENTS.PRIVATE_ICP,
			metadata: {
				event_context: 'private_icp',
				event_modifier: 'make_private',
				source_location: 'token_details',
				result_status: 'success'
			}
		});
	});

	it('omits the result for open', () => {
		const spy = vi.spyOn(analytics, 'trackEvent').mockImplementation(() => undefined);

		trackPrivateIcp({ step: 'open' });

		expect(spy.mock.calls[0][0].metadata).not.toHaveProperty('result_status');
	});
});
