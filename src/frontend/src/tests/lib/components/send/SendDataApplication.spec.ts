import SendDataApplication from '$lib/components/send/SendDataApplication.svelte';
import en from '$tests/mocks/i18n.mock';
import { render } from '@testing-library/svelte';

describe('SendDataApplication', () => {
	const props = {
		application: 'any-application'
	};

	it('renders data correctly', () => {
		const { container } = render(SendDataApplication, {
			props
		});

		expect(container).toHaveTextContent(en.wallet_connect.text.application);

		expect(container).toHaveTextContent(props.application);
	});

	it('keeps the application to one line, however long it is', () => {
		const application = `https://app.example/${'Sign in to continue. '.repeat(200)}`;

		const { getByTestId } = render(SendDataApplication, {
			props: { application }
		});

		const value = getByTestId('wallet-connect-application');

		expect(value.textContent).toBe(application);
		expect(value).toHaveClass('block', 'truncate');
	});
});
