import type { QrResponse } from '$lib/types/qr-code';
import SendQrCodeScanTestHost from '$tests/lib/components/send/SendQrCodeScanTestHost.svelte';
import { fireEvent, render } from '@testing-library/svelte';

vi.mock(
	'$lib/components/qr/QrCodeScanner.svelte',
	async () => await import('./QrCodeScannerStub.svelte')
);

describe('SendQrCodeScan', () => {
	const scan = async ({ amount }: Pick<QrResponse, 'amount'>): Promise<string | null> => {
		const { getByTestId } = render(SendQrCodeScanTestHost, {
			props: { qrResponse: { status: 'success', destination: 'x', amount } }
		});

		await fireEvent.click(getByTestId('qr-code-scanner-stub'));

		return getByTestId('amount').textContent;
	};

	it('should fill in the amount of the code', async () => {
		await expect(scan({ amount: '4' })).resolves.toBe('4');
	});

	it('should keep the amount typed before for a code with no amount', async () => {
		await expect(scan({ amount: undefined })).resolves.toBe('1.23');
	});

	it('should clear the amount typed before for a code whose amount the form cannot take', async () => {
		await expect(scan({ amount: null })).resolves.toBe('undefined');
	});
});
