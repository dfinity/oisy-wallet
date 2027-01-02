import { metadata } from '$icp/api/icrc-ledger.api';
import TipClaim from '$lib/components/tip/TipClaim.svelte';
import { ZERO } from '$lib/constants/app.constants';
import {
	LOGIN_BUTTON,
	TIP_CLAIM_BUTTON,
	TIP_TOKEN_WARNING
} from '$lib/constants/test-ids.constants';
import * as authDerived from '$lib/derived/auth.derived';
import * as tipServices from '$lib/services/tip.services';
import { i18n } from '$lib/stores/i18n.store';
import { modalStore } from '$lib/stores/modal.store';
import type { PendingTipClaim } from '$lib/types/tip';
import * as consoleUtils from '$lib/utils/console.utils';
import { replacePlaceholders } from '$lib/utils/i18n.utils';
import { mockAuthStore } from '$tests/mocks/auth.mock';
import { mockIdentity } from '$tests/mocks/identity.mock';
import { IcrcMetadataResponseEntries } from '@icp-sdk/canisters/ledger/icrc';
import type { Identity } from '@icp-sdk/core/agent';
import { Principal } from '@icp-sdk/core/principal';
import { render, waitFor, within } from '@testing-library/svelte';
import { get, writable } from 'svelte/store';

// Handing the tip to the wallet is now what this page does last, so the
// navigation is part of its behaviour and has to be observable.
const goto = vi.fn();
vi.mock('$app/navigation', () => ({
	goto: (path: string) => goto(path),
	// The page warms the wallet route on mount; the test only needs it to exist.
	preloadData: vi.fn()
}));

vi.mock('$icp/api/icrc-ledger.api', () => ({ metadata: vi.fn() }));

// The tests run as a local build, which lists none of the additional ICRC tokens, so BITCAT, which
// OISY shows under a symbol of its own, is added here.
vi.mock(import('$env/tokens/tokens.listed.env'), async (importOriginal) => {
	const actual = await importOriginal();

	return {
		...actual,
		LISTED_TOKEN_LABELS: [
			...actual.LISTED_TOKEN_LABELS,
			{
				symbol: 'BITCAT\u{2022}ID\u{2022}YRMO\u{2022}ODIN',
				name: 'BITCAT\u{2022}ID\u{2022}YRMO\u{2022}ODIN',
				oisySymbol: { oisySymbol: 'BITCAT' }
			}
		]
	};
});

describe('TipClaim', () => {
	const tipId = 'the-tip-id';
	const claimCode = 'the-claim-code';
	const ledgerCanisterId = Principal.fromText('ryjl3-tyaaa-aaaaa-aaaba-cai');

	const setFragment = (hash: string) => {
		window.location.hash = hash;
	};

	const pendingClaim = (): PendingTipClaim | undefined => {
		const modal = get(modalStore);
		return modal?.type === 'tip-claim' ? (modal.data as PendingTipClaim) : undefined;
	};

	const mockPreview = () =>
		vi.spyOn(tipServices, 'loadTipPreview').mockResolvedValue({
			amount: 500_000n,
			ledger_canister_id: ledgerCanisterId,
			expires_at_ns: 1_800_000_000_000_000_000n,
			claim_by_signature: [true]
		});

	const claimButton = (container: HTMLElement) =>
		container.querySelector<HTMLButtonElement>(`button[data-tid=${TIP_CLAIM_BUTTON}]`);

	beforeEach(() => {
		vi.restoreAllMocks();
		goto.mockReset();
		modalStore.close();
		setFragment('');
	});

	describe('a link that cannot be claimed', () => {
		it('shows the unavailable state without asking the backend anything', async () => {
			// A fragment-less link is unclaimable by anyone, so there is nothing to
			// look up — and looking it up anyway would turn a truncated link into a
			// probe that confirms the tip exists.
			const previewSpy = vi.spyOn(tipServices, 'loadTipPreview');
			mockAuthStore(null);

			const { getByText } = render(TipClaim, { props: { tipId } });

			await waitFor(() =>
				expect(getByText(get(i18n).tip.text.unavailable_title)).toBeInTheDocument()
			);

			expect(previewSpy).not.toHaveBeenCalled();
		});

		it('says it is working while the wallet route loads', async () => {
			// Leaving for the wallet is a cold route fetch, measured at about four
			// seconds. Without this the button takes the click and sits there, which
			// is indistinguishable from a broken one.
			setFragment(`#c=${claimCode}`);
			vi.spyOn(tipServices, 'loadTipPreview').mockRejectedValue({ NotFound: null });
			mockAuthStore(null);
			goto.mockReturnValue(new Promise(() => {}));
			vi.spyOn(consoleUtils, 'consoleWarn').mockImplementation(() => {});

			const { container, getByText } = render(TipClaim, { props: { tipId } });

			await waitFor(() =>
				expect(getByText(get(i18n).tip.text.unavailable_title)).toBeInTheDocument()
			);

			const button = container.querySelector<HTMLButtonElement>('button');
			button?.click();

			await waitFor(() => expect(button).toBeDisabled());
		});

		it('collapses a rejected lookup into the same unavailable state', async () => {
			// Unknown, expired, cancelled and already-claimed all arrive here as one
			// error, and all must look identical to whoever opened the link.
			setFragment(`#c=${claimCode}`);
			vi.spyOn(tipServices, 'loadTipPreview').mockRejectedValue({ NotFound: null });
			mockAuthStore(null);

			const { getByText } = render(TipClaim, { props: { tipId } });
			vi.spyOn(consoleUtils, 'consoleWarn').mockImplementation(() => {});

			await waitFor(() =>
				expect(getByText(get(i18n).tip.text.unavailable_title)).toBeInTheDocument()
			);
		});
	});

	// Only the canister saying a link is dead may be reported as dead. Anything
	// else is this end failing, and "this tip is no longer available" is then a
	// false statement about someone's money — one they cannot act on, because the
	// unavailable screen offers no retry.
	describe('when this end is what failed', () => {
		it('offers a retry instead of calling a live tip unavailable', async () => {
			setFragment(`#c=${claimCode}`);
			vi.spyOn(tipServices, 'loadTipPreview').mockRejectedValue(new Error('boundary node'));
			mockAuthStore(null);
			vi.spyOn(consoleUtils, 'consoleWarn').mockImplementation(() => {});

			const { getByText, queryByText } = render(TipClaim, { props: { tipId } });

			await waitFor(() =>
				expect(getByText(get(i18n).tip.text.unreachable_title)).toBeInTheDocument()
			);

			expect(queryByText(get(i18n).tip.text.unavailable_title)).not.toBeInTheDocument();
			expect(getByText(get(i18n).core.text.retry)).toBeInTheDocument();
		});

		it('reads the preview again when the retry is taken', async () => {
			setFragment(`#c=${claimCode}`);
			const previewSpy = vi
				.spyOn(tipServices, 'loadTipPreview')
				.mockRejectedValueOnce(new Error('boundary node'))
				.mockResolvedValueOnce({
					amount: 1n,
					ledger_canister_id: ledgerCanisterId,
					expires_at_ns: ZERO
				} as Awaited<ReturnType<typeof tipServices.loadTipPreview>>);
			mockAuthStore(null);
			vi.spyOn(consoleUtils, 'consoleWarn').mockImplementation(() => {});

			const { getByText } = render(TipClaim, { props: { tipId } });

			await waitFor(() =>
				expect(getByText(get(i18n).tip.text.unreachable_title)).toBeInTheDocument()
			);

			getByText(get(i18n).core.text.retry).click();

			// A transient failure should cost one tap, not the tip.
			await waitFor(() => expect(previewSpy).toHaveBeenCalledTimes(2));
			await waitFor(() =>
				expect(getByText(get(i18n).tip.text.claim_ready_title_plain)).toBeInTheDocument()
			);
		});

		it('does not leave the recipient on a spinner when the wallet will not open', async () => {
			// `handing-off` renders a bare spinner with no way out, so a rejected
			// navigation used to strand the recipient until they reloaded the page.
			setFragment(`#c=${claimCode}`);
			mockPreview();
			mockAuthStore();
			goto.mockRejectedValue(new Error('navigation blew up'));
			vi.spyOn(consoleUtils, 'consoleWarn').mockImplementation(() => {});

			const { container, getByText } = render(TipClaim, { props: { tipId } });

			await waitFor(() => expect(claimButton(container)).toBeInTheDocument());

			claimButton(container)?.click();

			await waitFor(() =>
				expect(getByText(get(i18n).tip.text.unreachable_title)).toBeInTheDocument()
			);

			expect(getByText(get(i18n).core.text.retry)).toBeInTheDocument();
		});
	});

	describe('signed out', () => {
		const renderPreview = () => {
			setFragment(`#c=${claimCode}`);
			vi.spyOn(tipServices, 'loadTipPreview').mockResolvedValue({
				amount: 500_000n,
				ledger_canister_id: ledgerCanisterId,
				expires_at_ns: 1_800_000_000_000_000_000n,
				claim_by_signature: [true]
			});
			mockAuthStore(null);

			return render(TipClaim, { props: { tipId } });
		};

		it('leads with what there is to claim, not with a sign-in prompt', async () => {
			// The whole point of the landing page: someone who has never heard of
			// OISY has to learn what they have been given before being asked to
			// create anything.
			const { getByText } = renderPreview();

			await waitFor(() => expect(getByText(/Tip is Ready/)).toBeInTheDocument());

			expect(getByText(get(i18n).tip.text.claim_ready_description)).toBeInTheDocument();
		});

		it('gives the deadline to the minute, in the app language', async () => {
			// It was a bare `toLocaleString()`: no locale, so it followed the browser
			// rather than the language the rest of the page is in, and it printed the
			// seconds of a deadline weeks away. "21/09/2026, 13:25:35" on the one
			// screen a stranger reads to decide whether to bother claiming.
			//
			// Matched on shape rather than on an exact string: the hour depends on
			// where this runs, and the shape is what broke.
			const { getByText } = renderPreview();

			const line = await waitFor(() => getByText(/Claim by/));

			// No numeric date, no seconds.
			expect(line.textContent).not.toMatch(/\d{1,2}\/\d{1,2}\/\d{4}/);
			expect(line.textContent).not.toMatch(/\d\d:\d\d:\d\d/);

			expect(line.textContent).toMatch(/^Claim by \w+ \d{1,2}, \d{4} at \d\d:\d\d$/);
		});

		it('never prints raw base units when the ledger will not say how to format them', async () => {
			// 1 ICP is 100_000_000 base units. Printing the integer because the
			// metadata lookup came back empty is not a degraded label, it is a wrong
			// number eight orders of magnitude out — on the one line the whole page
			// exists to deliver.
			const { getByText, queryByText } = renderPreview();

			await waitFor(() =>
				expect(getByText(get(i18n).tip.text.claim_ready_title_plain)).toBeInTheDocument()
			);

			expect(queryByText(/500000/)).not.toBeInTheDocument();
		});

		it('discloses that the sender learns who claimed before asking anyone to sign in', async () => {
			// The claim now follows straight from sign-in, so this line is the last
			// point at which the recipient can still walk away — and it has to be
			// readable by someone who has not identified themselves to anyone yet.
			const { container, getByText } = renderPreview();

			await waitFor(() =>
				expect(getByText(get(i18n).tip.text.claimer_disclosure)).toBeInTheDocument()
			);

			expect(container.querySelector(`button[data-tid=${LOGIN_BUTTON}]`)).toBeInTheDocument();
		});

		describe('the token logo', () => {
			const renderWithLogo = (logo: string) => {
				vi.mocked(metadata).mockResolvedValue([
					[IcrcMetadataResponseEntries.SYMBOL, { Text: 'TOK' }],
					[IcrcMetadataResponseEntries.NAME, { Text: 'Token' }],
					[IcrcMetadataResponseEntries.DECIMALS, { Nat: 8n }],
					[IcrcMetadataResponseEntries.FEE, { Nat: 10_000n }],
					[IcrcMetadataResponseEntries.LOGO, { Text: logo }]
				]);

				return renderPreview();
			};

			afterEach(() => {
				vi.mocked(metadata).mockReset();
			});

			it('shows a logo the ledger carries inline', async () => {
				const logo = 'data:image/png;base64,iVBORw0KGgo=';

				const { container, getByText } = renderWithLogo(logo);

				await waitFor(() => expect(getByText(/0\.005 TOK Tip is Ready/)).toBeInTheDocument());

				expect(container.querySelector(`img[src="${logo}"]`)).toBeInTheDocument();
			});

			it.each(['//host.example/logo.png', '/icons/icrc/logo.png'])(
				'spells out the symbol instead of loading a logo the ledger does not embed: %s',
				async (logo) => {
					const { container, getByText } = renderWithLogo(logo);

					await waitFor(() => expect(getByText(/0\.005 TOK Tip is Ready/)).toBeInTheDocument());

					expect(container.querySelector(`img[src="${logo}"]`)).not.toBeInTheDocument();

					const hero = container.querySelector(
						`[aria-label="${get(i18n).tip.alt.claim_illustration}"]`
					) as HTMLElement;

					expect(within(hero).getByText('TOK')).toBeInTheDocument();
				}
			);
		});

		describe('the token warning', () => {
			const unlistedLedger = Principal.fromText('rrkah-fqaaa-aaaaa-aaaaq-cai');

			const renderWithToken = ({
				ledger,
				symbol,
				name
			}: {
				ledger: Principal;
				symbol: string;
				name: string;
			}) => {
				vi.mocked(metadata).mockResolvedValue([
					[IcrcMetadataResponseEntries.SYMBOL, { Text: symbol }],
					[IcrcMetadataResponseEntries.NAME, { Text: name }],
					[IcrcMetadataResponseEntries.DECIMALS, { Nat: 8n }],
					[IcrcMetadataResponseEntries.FEE, { Nat: 10_000n }]
				]);
				setFragment(`#c=${claimCode}`);
				vi.spyOn(tipServices, 'loadTipPreview').mockResolvedValue({
					amount: 500_000n,
					ledger_canister_id: ledger,
					expires_at_ns: 1_800_000_000_000_000_000n,
					claim_by_signature: [true]
				});
				mockAuthStore(null);

				return render(TipClaim, { props: { tipId } });
			};

			const warning = (container: HTMLElement) =>
				container.querySelector(`[data-tid=${TIP_TOKEN_WARNING}]`);

			afterEach(() => {
				vi.mocked(metadata).mockReset();
			});

			it('shows none for a token OISY lists', async () => {
				const { container, getByText } = renderWithToken({
					ledger: ledgerCanisterId,
					symbol: 'ICP',
					name: 'Internet Computer'
				});

				await waitFor(() => expect(getByText(/0\.005 ICP Tip is Ready/)).toBeInTheDocument());

				expect(warning(container)).not.toBeInTheDocument();
			});

			it('names the listed token whose symbol another ledger copies', async () => {
				// A Cyrillic C in place of the Latin one.
				const { container } = renderWithToken({
					ledger: unlistedLedger,
					symbol: 'I\u{421}P',
					name: 'Mine'
				});

				await waitFor(() =>
					expect(warning(container)).toHaveTextContent(
						replacePlaceholders(get(i18n).tip.text.token_copies_listed, { $token: 'ICP' })
					)
				);
			});

			// The BITCAT ledger names itself BITCAT•ID•YRMO•ODIN; OISY shows it as BITCAT.
			it.each([
				{ copy: 'the symbol OISY shows', symbol: 'BITCAT' },
				{ copy: 'the ledger symbol', symbol: 'BITCAT\u{2022}ID\u{2022}YRMO\u{2022}ODIN' }
			])(
				'names a listed token by the symbol OISY shows, for a copy of $copy',
				async ({ symbol }) => {
					const { container } = renderWithToken({ ledger: unlistedLedger, symbol, name: 'Mine' });

					await waitFor(() =>
						expect(warning(container)).toHaveTextContent(
							replacePlaceholders(get(i18n).tip.text.token_copies_listed, { $token: 'BITCAT' })
						)
					);
				}
			);

			it('says OISY does not list a token that copies none', async () => {
				const { container, getByText } = renderWithToken({
					ledger: unlistedLedger,
					symbol: 'TOK',
					name: 'Token'
				});

				await waitFor(() => expect(getByText(/0\.005 TOK Tip is Ready/)).toBeInTheDocument());

				expect(warning(container)).toHaveTextContent(get(i18n).tip.text.token_not_listed);
			});

			it('warns about a token OISY does not list even when its ledger does not answer', async () => {
				vi.mocked(metadata).mockRejectedValue(new Error('ledger down'));
				setFragment(`#c=${claimCode}`);
				vi.spyOn(tipServices, 'loadTipPreview').mockResolvedValue({
					amount: 500_000n,
					ledger_canister_id: unlistedLedger,
					expires_at_ns: 1_800_000_000_000_000_000n,
					claim_by_signature: [true]
				});
				mockAuthStore(null);

				const { container } = render(TipClaim, { props: { tipId } });

				await waitFor(() =>
					expect(warning(container)).toHaveTextContent(get(i18n).tip.text.token_not_listed)
				);
			});
		});

		it('hands the tip over once the visitor signs in from this screen', async () => {
			// Signing in with the disclosure on screen is the go-ahead, so no second
			// step follows it.
			const identity = writable<Identity | null>(null);
			vi.spyOn(authDerived, 'authIdentity', 'get').mockImplementation(() => identity);
			setFragment(`#c=${claimCode}`);
			mockPreview();

			const { container } = render(TipClaim, { props: { tipId } });

			await waitFor(() =>
				expect(container.querySelector(`button[data-tid=${LOGIN_BUTTON}]`)).toBeInTheDocument()
			);

			identity.set(mockIdentity);

			await waitFor(() => expect(pendingClaim()).toEqual({ tipId, claimCode }));

			expect(claimButton(container)).not.toBeInTheDocument();
		});

		it('offers sign-in but never the message', async () => {
			const detailsSpy = vi.spyOn(tipServices, 'loadTipDetails');

			const { container } = renderPreview();

			await waitFor(() =>
				expect(container.querySelector(`button[data-tid=${LOGIN_BUTTON}]`)).toBeInTheDocument()
			);

			// The message belongs to whoever claims: the anonymous preview must not
			// fetch it, let alone show it.
			expect(detailsSpy).not.toHaveBeenCalled();
		});
	});

	describe('signed in', () => {
		beforeEach(() => {
			setFragment(`#c=${claimCode}`);
			mockPreview();
			mockAuthStore();
		});

		const renderAndClaim = async () => {
			const result = render(TipClaim, { props: { tipId } });

			await waitFor(() => expect(claimButton(result.container)).toBeInTheDocument());

			claimButton(result.container)?.click();

			return result;
		};

		it('shows the tip and the disclosure before handing anything over', async () => {
			// Arriving signed in is not a choice to claim: the visitor reads who learns
			// of it first, as someone signing in here does, and then decides.
			const { container, getByText, queryByText } = render(TipClaim, { props: { tipId } });

			await waitFor(() => expect(claimButton(container)).toBeInTheDocument());

			expect(getByText(get(i18n).tip.text.claimer_disclosure)).toBeInTheDocument();
			expect(getByText(get(i18n).tip.text.claim_title)).toBeInTheDocument();
			// The sign-in prompt has nothing to say to someone already signed in.
			expect(queryByText(get(i18n).tip.text.claim_ready_description)).not.toBeInTheDocument();
			expect(container.querySelector(`button[data-tid=${LOGIN_BUTTON}]`)).not.toBeInTheDocument();

			expect(goto).not.toHaveBeenCalled();
			expect(pendingClaim()).toBeUndefined();
		});

		it('hands the tip to the wallet instead of claiming here', async () => {
			// A claim is something that happens to your wallet, so it is watched from
			// your wallet. This page's last act is to pass the tip over.
			const detailsSpy = vi.spyOn(tipServices, 'loadTipDetails');
			const claimSpy = vi.spyOn(tipServices, 'claimTip');

			await renderAndClaim();

			await waitFor(() => expect(pendingClaim()).toEqual({ tipId, claimCode }));
			await waitFor(() => expect(goto).toHaveBeenCalledWith('/'));

			expect(detailsSpy).not.toHaveBeenCalled();
			expect(claimSpy).not.toHaveBeenCalled();
		});

		it('opens the claim only once the navigation is done', async () => {
			// The bug this closes: `ModalExitHandler` sits in the root layout and
			// closes whatever modal is open on *every* navigation, this one included.
			// A modal opened before `goto` was wiped on the way out, so the wallet
			// arrived with nothing to show and no claim to make — which is exactly
			// what "nothing happened" looked like.
			goto.mockImplementation(() => {
				modalStore.close();
			});

			await renderAndClaim();

			await waitFor(() => expect(pendingClaim()).toEqual({ tipId, claimCode }));
		});

		it('keeps the claim code out of the URL the wallet lands on', async () => {
			// The code travels in memory as the modal's data. Putting it in the URL
			// would leave the whole authorisation in the wallet's history.
			await renderAndClaim();

			await waitFor(() => expect(goto).toHaveBeenCalled());

			expect(goto.mock.calls.flat().join(' ')).not.toContain(claimCode);
		});

		it('hands nothing over when the link lost its fragment', async () => {
			setFragment('');

			const { getByText } = render(TipClaim, { props: { tipId } });

			await waitFor(() =>
				expect(getByText(get(i18n).tip.text.unavailable_title)).toBeInTheDocument()
			);

			expect(pendingClaim()).toBeUndefined();
			expect(goto).not.toHaveBeenCalled();
		});
	});
});
