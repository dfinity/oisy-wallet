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

	it('keeps an application that is not a web address to one line, however long it is', () => {
		const application = 'Sign in to continue. '.repeat(200);

		const { getByTestId } = render(SendDataApplication, {
			props: { application }
		});

		const value = getByTestId('wallet-connect-application');

		expect(value.textContent).toBe(application);
		expect(value).toHaveClass('block', 'truncate');
	});

	it('names a web address by its site, shortened in the middle so the end of the host shows', () => {
		const { getByTestId } = render(SendDataApplication, {
			props: {
				application: `https://app.uniswap.org.${'a'.repeat(60)}.example.com/${'sign-in/'.repeat(100)}`
			}
		});

		const value = getByTestId('wallet-connect-application');

		expect(value.textContent).toBe(`https://app.uniswap....${'a'.repeat(8)}.example.com`);
		expect(value).not.toHaveClass('truncate');
	});
});
