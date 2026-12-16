import { SOLANA_TOKEN } from '$env/tokens/tokens.sol.env';
import LiquidiumPayoutFee from '$lib/components/liquidium/LiquidiumPayoutFee.svelte';
import en from '$tests/mocks/i18n.mock';
import { render } from '@testing-library/svelte';

describe('LiquidiumPayoutFee', () => {
	// The ckSOL minter's 0.001 SOL withdrawal fee and two 500-lamport ledger fees.
	const props = {
		payoutFee: 1_001_000n,
		amount: 0.01,
		token: SOLANA_TOKEN,
		price: 150
	};

	it('shows the fee and what arrives at full precision', () => {
		const { container } = render(LiquidiumPayoutFee, { props });

		expect(container).toHaveTextContent(en.liquidium.text.payout_fee);
		expect(container).toHaveTextContent('0.001001 SOL');
		expect(container).toHaveTextContent(en.liquidium.text.you_receive);
		expect(container).toHaveTextContent('0.008999 SOL');
	});

	// 0.001001 SOL and 0.008999 SOL at $150.
	it('shows what the fee and what arrives are worth', () => {
		const { container } = render(LiquidiumPayoutFee, { props });

		expect(container).toHaveTextContent('$0.15');
		expect(container).toHaveTextContent('$1.35');
	});

	it('shows the fee alone before an amount is entered', () => {
		const { container } = render(LiquidiumPayoutFee, { props: { ...props, amount: undefined } });

		expect(container).toHaveTextContent('0.001001 SOL');
		expect(container).not.toHaveTextContent(en.liquidium.text.you_receive);
	});

	it('shows no received amount when the fee would take it all', () => {
		const { container } = render(LiquidiumPayoutFee, { props: { ...props, amount: 0.001001 } });

		expect(container).toHaveTextContent(en.liquidium.text.payout_fee);
		expect(container).not.toHaveTextContent(en.liquidium.text.you_receive);
	});

	it('renders nothing without a fee', () => {
		const { container } = render(LiquidiumPayoutFee, { props: { ...props, payoutFee: undefined } });

		expect(container).not.toHaveTextContent(en.liquidium.text.payout_fee);
		expect(container).not.toHaveTextContent(en.liquidium.text.you_receive);
	});

	it('renders nothing without a token', () => {
		const { container } = render(LiquidiumPayoutFee, { props: { ...props, token: undefined } });

		expect(container).not.toHaveTextContent(en.liquidium.text.payout_fee);
	});
});
