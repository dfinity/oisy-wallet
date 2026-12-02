import {
	checkIcrc7CollectionStatus,
	checkIcrcLedgerStatus
} from '$icp/services/icrc-canister-status.services';
import { icrcCustomTokensStore } from '$icp/stores/icrc-custom-tokens.store';
import { icrcUnavailableCustomTokensStore } from '$icp/stores/icrc-unavailable-custom-tokens.store';
import { icrc7CustomTokensStore } from '$icp/stores/icrc7-custom-tokens.store';
import type { IcrcCanisterStatus, IcrcUnavailableCustomToken } from '$icp/types/icrc-custom-token';
import * as backendApi from '$lib/api/backend.api';
import HelpUnavailableTokens from '$lib/components/help/HelpUnavailableTokens.svelte';
import {
	CONFIRMATION_POPUP_MODAL,
	HELP_UNAVAILABLE_TOKENS_CARD,
	HELP_UNAVAILABLE_TOKENS_CONFIRM_DELETE_BUTTON,
	HELP_UNAVAILABLE_TOKENS_COPY_BUTTON,
	HELP_UNAVAILABLE_TOKENS_DELETE_BUTTON,
	HELP_UNAVAILABLE_TOKENS_STATUS
} from '$lib/constants/test-ids.constants';
import { screensStore } from '$lib/stores/screens.store';
import * as toastsStore from '$lib/stores/toasts.store';
import * as clipboardUtils from '$lib/utils/clipboard.utils';
import { replaceOisyPlaceholders, replacePlaceholders } from '$lib/utils/i18n.utils';
import { mockAuthStore } from '$tests/mocks/auth.mock';
import { mockCustomTokensIcrc7 } from '$tests/mocks/custom-tokens.mock';
import en from '$tests/mocks/i18n.mock';
import { mockIcrcCustomToken } from '$tests/mocks/icrc-custom-tokens.mock';
import { mockIcrc7CanisterId, mockValidIcrc7Token } from '$tests/mocks/icrc7-tokens.mock';
import { mockIdentity } from '$tests/mocks/identity.mock';
import { toNullable } from '@dfinity/utils';
import { Principal } from '@icp-sdk/core/principal';
import { fireEvent, render, waitFor } from '@testing-library/svelte';
import * as idbKeyval from 'idb-keyval';
import { tick } from 'svelte';
import { get } from 'svelte/store';

vi.mock('$icp/services/icrc-canister-status.services', () => ({
	checkIcrcLedgerStatus: vi.fn(),
	checkIcrc7CollectionStatus: vi.fn()
}));

describe('HelpUnavailableTokens', () => {
	const mockUnavailableToken = (ledgerCanisterId: string): IcrcUnavailableCustomToken => ({
		standard: 'icrc',
		canisterId: ledgerCanisterId,
		customToken: {
			token: {
				Icrc: {
					ledger_id: Principal.fromText(ledgerCanisterId),
					index_id: toNullable()
				}
			},
			version: toNullable(1n),
			enabled: true,
			section: toNullable(),
			allow_external_content_source: toNullable(),
			allowed_external_content_source_urls: toNullable()
		}
	});

	const importedToken = mockUnavailableToken('aiw2p-tyaaa-aaaam-aebyq-cai');

	const curatedToken: IcrcUnavailableCustomToken = {
		...mockUnavailableToken('bw4dl-smaaa-aaaaa-qaacq-cai'),
		symbol: 'TST'
	};

	beforeEach(() => {
		vi.clearAllMocks();

		icrcCustomTokensStore.resetAll();
		icrc7CustomTokensStore.resetAll();
		icrcUnavailableCustomTokensStore.reset();

		// A phone, where the confirmation is a bottom sheet.
		screensStore.set('xs');

		mockAuthStore();

		vi.mocked(checkIcrcLedgerStatus).mockResolvedValue({ status: 'missing' });
		vi.mocked(checkIcrc7CollectionStatus).mockResolvedValue({ status: 'missing' });
	});

	const statusOf = ({ canisterId }: IcrcUnavailableCustomToken): string =>
		`${HELP_UNAVAILABLE_TOKENS_STATUS}-${canisterId}`;

	it('should render nothing when every saved token loads', () => {
		const { queryByTestId } = render(HelpUnavailableTokens);

		expect(queryByTestId(HELP_UNAVAILABLE_TOKENS_CARD)).not.toBeInTheDocument();
	});

	it('should list each unavailable token by its canister ID, under its symbol when OISY knows it', () => {
		icrcUnavailableCustomTokensStore.set({
			standard: 'icrc',
			tokens: [importedToken, curatedToken]
		});

		const { getByTestId, getAllByTestId } = render(HelpUnavailableTokens);

		const card = getByTestId(HELP_UNAVAILABLE_TOKENS_CARD);

		expect(card).toHaveTextContent(en.help.text.unavailable_tokens_title);
		expect(card).toHaveTextContent(
			replaceOisyPlaceholders(en.help.text.unavailable_tokens_description)
		);
		expect(card).toHaveTextContent('TST');
		expect(card).toHaveTextContent(curatedToken.canisterId);

		// An imported token has no symbol, so its ID is its only label and shows once.
		expect(card.textContent?.split(importedToken.canisterId)).toHaveLength(2);

		expect(getAllByTestId(HELP_UNAVAILABLE_TOKENS_DELETE_BUTTON)).toHaveLength(2);
	});

	it('should copy the canister ID of a token', async () => {
		const spyCopy = vi.spyOn(clipboardUtils, 'copyToClipboard').mockResolvedValue(true);

		icrcUnavailableCustomTokensStore.set({
			standard: 'icrc',
			tokens: [importedToken, curatedToken]
		});

		const { getByTestId } = render(HelpUnavailableTokens);

		await fireEvent.click(
			getByTestId(`${HELP_UNAVAILABLE_TOKENS_COPY_BUTTON}-${curatedToken.canisterId}`)
		);

		expect(spyCopy).toHaveBeenCalledExactlyOnceWith({
			value: curatedToken.canisterId,
			text: en.transaction.text.canister_copied,
			withToast: false
		});
	});

	it('should show the name too when it says more than the symbol', () => {
		icrcUnavailableCustomTokensStore.set({
			standard: 'icrc',
			tokens: [{ ...curatedToken, name: 'Test Token' }]
		});

		const { getByTestId } = render(HelpUnavailableTokens);

		expect(getByTestId(HELP_UNAVAILABLE_TOKENS_CARD)).toHaveTextContent('Test Token (TST)');
	});

	it('should show the symbol once when the name repeats it', () => {
		icrcUnavailableCustomTokensStore.set({
			standard: 'icrc',
			tokens: [{ ...curatedToken, name: 'TST' }]
		});

		const { getByTestId } = render(HelpUnavailableTokens);

		expect(getByTestId(HELP_UNAVAILABLE_TOKENS_CARD)).not.toHaveTextContent('TST (TST)');
	});

	it('should check each listed ledger and show what it answered', async () => {
		vi.mocked(checkIcrcLedgerStatus).mockImplementation(({ ledgerCanisterId }) =>
			Promise.resolve(
				ledgerCanisterId === importedToken.canisterId
					? { status: 'error', errorCode: 'IC0536' }
					: { status: 'missing' }
			)
		);

		icrcUnavailableCustomTokensStore.set({
			standard: 'icrc',
			tokens: [importedToken, curatedToken]
		});

		const { getByTestId } = render(HelpUnavailableTokens);

		await waitFor(() => {
			expect(getByTestId(statusOf(importedToken))).toHaveTextContent(
				`${en.help.text.unavailable_tokens_error} (IC0536)`
			);
		});

		expect(getByTestId(statusOf(curatedToken))).toHaveTextContent(
			en.help.text.unavailable_tokens_missing
		);

		expect(checkIcrcLedgerStatus).toHaveBeenCalledTimes(2);
		expect(checkIcrcLedgerStatus).toHaveBeenCalledWith({
			identity: mockIdentity,
			ledgerCanisterId: importedToken.canisterId
		});
		expect(checkIcrcLedgerStatus).toHaveBeenCalledWith({
			identity: mockIdentity,
			ledgerCanisterId: curatedToken.canisterId
		});
	});

	it('should not check a ledger again when the list changes', async () => {
		icrcUnavailableCustomTokensStore.set({
			standard: 'icrc',
			tokens: [importedToken, curatedToken]
		});

		const { getByTestId } = render(HelpUnavailableTokens);

		await waitFor(() => {
			expect(getByTestId(statusOf(curatedToken))).toHaveTextContent(
				en.help.text.unavailable_tokens_missing
			);
		});

		icrcUnavailableCustomTokensStore.set({ standard: 'icrc', tokens: [curatedToken] });

		await waitFor(() => {
			expect(getByTestId(HELP_UNAVAILABLE_TOKENS_CARD)).not.toHaveTextContent(
				importedToken.canisterId
			);
		});

		expect(checkIcrcLedgerStatus).toHaveBeenCalledTimes(2);
	});

	it('should show that a ledger is being checked', async () => {
		vi.mocked(checkIcrcLedgerStatus).mockReturnValue(new Promise(() => {}));

		icrcUnavailableCustomTokensStore.set({ standard: 'icrc', tokens: [importedToken] });

		const { getByTestId } = render(HelpUnavailableTokens);

		await waitFor(() => {
			expect(getByTestId(statusOf(importedToken))).toHaveTextContent(
				en.help.text.unavailable_tokens_checking
			);
		});
	});

	it.each<{ canisterStatus: IcrcCanisterStatus; text: string }>([
		{ canisterStatus: { status: 'responding' }, text: en.help.text.unavailable_tokens_responding },
		{
			canisterStatus: { status: 'not_responding' },
			text: en.help.text.unavailable_tokens_not_responding
		},
		{ canisterStatus: { status: 'error' }, text: en.help.text.unavailable_tokens_error }
	])('should show the status $canisterStatus.status', async ({ canisterStatus, text }) => {
		vi.mocked(checkIcrcLedgerStatus).mockResolvedValue(canisterStatus);

		icrcUnavailableCustomTokensStore.set({ standard: 'icrc', tokens: [importedToken] });

		const { getByTestId } = render(HelpUnavailableTokens);

		await waitFor(() => {
			expect(getByTestId(statusOf(importedToken))).toHaveTextContent(text);
		});
	});

	it('should show an error when the check itself fails', async () => {
		vi.mocked(checkIcrcLedgerStatus).mockRejectedValue(new Error('test'));

		icrcUnavailableCustomTokensStore.set({ standard: 'icrc', tokens: [importedToken] });

		const { getByTestId } = render(HelpUnavailableTokens);

		await waitFor(() => {
			expect(getByTestId(statusOf(importedToken))).toHaveTextContent(
				en.help.text.unavailable_tokens_error
			);
		});
	});

	it('should not check a ledger without a signed-in identity', () => {
		mockAuthStore(null);

		icrcUnavailableCustomTokensStore.set({ standard: 'icrc', tokens: [importedToken] });

		const { queryByTestId } = render(HelpUnavailableTokens);

		expect(checkIcrcLedgerStatus).not.toHaveBeenCalled();
		expect(queryByTestId(statusOf(importedToken))).not.toBeInTheDocument();
	});

	it('should ask for confirmation in a popup and delete nothing when cancelled', async () => {
		const removeCustomTokenMock = vi.spyOn(backendApi, 'removeCustomToken');

		icrcUnavailableCustomTokensStore.set({ standard: 'icrc', tokens: [importedToken] });

		const { getByTestId, getByRole, queryByTestId } = render(HelpUnavailableTokens);

		await fireEvent.click(getByTestId(HELP_UNAVAILABLE_TOKENS_DELETE_BUTTON));

		const confirmButton = getByTestId(HELP_UNAVAILABLE_TOKENS_CONFIRM_DELETE_BUTTON);

		// Over the page, not in the card.
		expect(getByTestId('bottom-sheet')).toContainElement(confirmButton);
		expect(getByTestId('bottom-sheet')).toHaveTextContent(en.tokens.text.delete_token);
		expect(getByTestId(HELP_UNAVAILABLE_TOKENS_CARD)).not.toContainElement(confirmButton);

		await fireEvent.click(getByRole('button', { name: en.core.text.cancel }));

		// The bottom sheet slides out before it leaves the page.
		await waitFor(() => {
			expect(queryByTestId(HELP_UNAVAILABLE_TOKENS_CONFIRM_DELETE_BUTTON)).not.toBeInTheDocument();
		});

		expect(getByTestId(HELP_UNAVAILABLE_TOKENS_DELETE_BUTTON)).toBeInTheDocument();

		expect(removeCustomTokenMock).not.toHaveBeenCalled();
		expect(get(icrcUnavailableCustomTokensStore)).toEqual([importedToken]);
	});

	it('should ask for confirmation in a dialog on desktop', async () => {
		screensStore.set('md');

		icrcUnavailableCustomTokensStore.set({ standard: 'icrc', tokens: [importedToken] });

		const { getByTestId } = render(HelpUnavailableTokens);

		await fireEvent.click(getByTestId(HELP_UNAVAILABLE_TOKENS_DELETE_BUTTON));

		expect(getByTestId(CONFIRMATION_POPUP_MODAL)).toContainElement(
			getByTestId(HELP_UNAVAILABLE_TOKENS_CONFIRM_DELETE_BUTTON)
		);
	});

	it('should keep the confirmation open with its buttons disabled while the delete runs', async () => {
		const backendDelete = Promise.withResolvers<void>();

		vi.spyOn(backendApi, 'removeCustomToken').mockReturnValue(backendDelete.promise);
		vi.spyOn(toastsStore, 'toastsShow').mockImplementation(vi.fn());

		icrcUnavailableCustomTokensStore.set({ standard: 'icrc', tokens: [importedToken] });

		const { getByTestId, getByRole, queryByTestId } = render(HelpUnavailableTokens);

		await fireEvent.click(getByTestId(HELP_UNAVAILABLE_TOKENS_DELETE_BUTTON));

		await fireEvent.click(getByTestId(HELP_UNAVAILABLE_TOKENS_CONFIRM_DELETE_BUTTON));

		expect(getByTestId(HELP_UNAVAILABLE_TOKENS_CONFIRM_DELETE_BUTTON)).toBeDisabled();
		expect(getByRole('button', { name: en.core.text.cancel })).toBeDisabled();

		backendDelete.resolve();

		await waitFor(() => {
			expect(queryByTestId(HELP_UNAVAILABLE_TOKENS_CONFIRM_DELETE_BUTTON)).not.toBeInTheDocument();
		});

		expect(get(icrcUnavailableCustomTokensStore)).toEqual([]);
	});

	it('should delete the saved token, its cached copy and its row', async () => {
		const removeCustomTokenMock = vi
			.spyOn(backendApi, 'removeCustomToken')
			.mockResolvedValue(undefined);
		const toastsShowMock = vi.spyOn(toastsStore, 'toastsShow').mockImplementation(vi.fn());

		vi.mocked(idbKeyval.get).mockResolvedValue([
			importedToken.customToken,
			curatedToken.customToken
		]);

		icrcUnavailableCustomTokensStore.set({
			standard: 'icrc',
			tokens: [importedToken, curatedToken]
		});

		const { getAllByTestId, getByTestId } = render(HelpUnavailableTokens);

		const [deleteImportedToken] = getAllByTestId(HELP_UNAVAILABLE_TOKENS_DELETE_BUTTON);

		await fireEvent.click(deleteImportedToken);

		await fireEvent.click(getByTestId(HELP_UNAVAILABLE_TOKENS_CONFIRM_DELETE_BUTTON));

		await waitFor(() => {
			expect(get(icrcUnavailableCustomTokensStore)).toEqual([curatedToken]);
		});

		expect(removeCustomTokenMock).toHaveBeenCalledExactlyOnceWith({
			identity: mockIdentity,
			token: importedToken.customToken
		});

		expect(idbKeyval.set).toHaveBeenCalledExactlyOnceWith(
			mockIdentity.getPrincipal().toText(),
			[curatedToken.customToken],
			expect.anything()
		);

		expect(toastsShowMock).toHaveBeenCalledExactlyOnceWith({
			text: replacePlaceholders(replaceOisyPlaceholders(en.tokens.details.deletion_confirmation), {
				$token: importedToken.canisterId
			}),
			level: 'success',
			duration: 2000
		});
	});

	it('should also remove the deleted token from the main token list', async () => {
		vi.spyOn(backendApi, 'removeCustomToken').mockResolvedValue(undefined);
		vi.spyOn(toastsStore, 'toastsShow').mockImplementation(vi.fn());

		// A token whose query answer mapped while its certified answer did not is in both lists.
		icrcCustomTokensStore.setAll([
			{
				data: { ...mockIcrcCustomToken, ledgerCanisterId: importedToken.canisterId },
				certified: true
			}
		]);

		icrcUnavailableCustomTokensStore.set({ standard: 'icrc', tokens: [importedToken] });

		const { getByTestId } = render(HelpUnavailableTokens);

		await fireEvent.click(getByTestId(HELP_UNAVAILABLE_TOKENS_DELETE_BUTTON));

		await fireEvent.click(getByTestId(HELP_UNAVAILABLE_TOKENS_CONFIRM_DELETE_BUTTON));

		await waitFor(() => {
			expect(get(icrcUnavailableCustomTokensStore)).toEqual([]);
		});

		expect(get(icrcCustomTokensStore)).toEqual([]);
	});

	it('should keep a deleted token out of a load that started before the delete', async () => {
		vi.spyOn(backendApi, 'removeCustomToken').mockResolvedValue(undefined);
		vi.spyOn(toastsStore, 'toastsShow').mockImplementation(vi.fn());

		icrcUnavailableCustomTokensStore.set({
			standard: 'icrc',
			tokens: [importedToken, curatedToken]
		});

		const { getAllByTestId, getByTestId } = render(HelpUnavailableTokens);

		const [deleteImportedToken] = getAllByTestId(HELP_UNAVAILABLE_TOKENS_DELETE_BUTTON);

		await fireEvent.click(deleteImportedToken);

		await fireEvent.click(getByTestId(HELP_UNAVAILABLE_TOKENS_CONFIRM_DELETE_BUTTON));

		await waitFor(() => {
			expect(get(icrcUnavailableCustomTokensStore)).toEqual([curatedToken]);
		});

		// The certified round of a load that read the saved tokens before the delete.
		icrcUnavailableCustomTokensStore.set({
			standard: 'icrc',
			tokens: [importedToken, curatedToken]
		});

		await tick();

		expect(get(icrcUnavailableCustomTokensStore)).toEqual([curatedToken]);
		expect(getAllByTestId(HELP_UNAVAILABLE_TOKENS_DELETE_BUTTON)).toHaveLength(1);
	});

	it('should remove the row once the backend deleted the token, even when clearing its cached copy fails', async () => {
		const err = new Error('test');

		vi.spyOn(backendApi, 'removeCustomToken').mockResolvedValue(undefined);
		const toastsErrorMock = vi.spyOn(toastsStore, 'toastsError').mockImplementation(vi.fn());

		vi.mocked(idbKeyval.get).mockRejectedValueOnce(err);

		icrcUnavailableCustomTokensStore.set({
			standard: 'icrc',
			tokens: [importedToken, curatedToken]
		});

		const { getAllByTestId, getByTestId } = render(HelpUnavailableTokens);

		const [deleteImportedToken] = getAllByTestId(HELP_UNAVAILABLE_TOKENS_DELETE_BUTTON);

		await fireEvent.click(deleteImportedToken);

		await fireEvent.click(getByTestId(HELP_UNAVAILABLE_TOKENS_CONFIRM_DELETE_BUTTON));

		await waitFor(() => {
			expect(toastsErrorMock).toHaveBeenCalledExactlyOnceWith({
				msg: { text: en.tokens.error.unexpected_error_on_token_delete },
				err
			});
		});

		expect(get(icrcUnavailableCustomTokensStore)).toEqual([curatedToken]);

		// The backend no longer has the token, so a load that read it before stays without it too.
		icrcUnavailableCustomTokensStore.set({
			standard: 'icrc',
			tokens: [importedToken, curatedToken]
		});

		expect(get(icrcUnavailableCustomTokensStore)).toEqual([curatedToken]);
	});

	it('should keep the token and show an error when deleting fails', async () => {
		const err = new Error('test');

		vi.spyOn(backendApi, 'removeCustomToken').mockRejectedValue(err);
		const toastsErrorMock = vi.spyOn(toastsStore, 'toastsError').mockImplementation(vi.fn());

		icrcUnavailableCustomTokensStore.set({ standard: 'icrc', tokens: [importedToken] });

		const { getByTestId } = render(HelpUnavailableTokens);

		await fireEvent.click(getByTestId(HELP_UNAVAILABLE_TOKENS_DELETE_BUTTON));

		await fireEvent.click(getByTestId(HELP_UNAVAILABLE_TOKENS_CONFIRM_DELETE_BUTTON));

		await waitFor(() => {
			expect(toastsErrorMock).toHaveBeenCalledExactlyOnceWith({
				msg: { text: en.tokens.error.unexpected_error_on_token_delete },
				err
			});
		});

		expect(idbKeyval.set).not.toHaveBeenCalled();
		expect(get(icrcUnavailableCustomTokensStore)).toEqual([importedToken]);
	});

	it('should delete nothing without a signed-in identity', async () => {
		mockAuthStore(null);

		const removeCustomTokenMock = vi.spyOn(backendApi, 'removeCustomToken');

		icrcUnavailableCustomTokensStore.set({ standard: 'icrc', tokens: [importedToken] });

		const { getByTestId } = render(HelpUnavailableTokens);

		await fireEvent.click(getByTestId(HELP_UNAVAILABLE_TOKENS_DELETE_BUTTON));

		await fireEvent.click(getByTestId(HELP_UNAVAILABLE_TOKENS_CONFIRM_DELETE_BUTTON));

		expect(removeCustomTokenMock).not.toHaveBeenCalled();
		expect(get(icrcUnavailableCustomTokensStore)).toEqual([importedToken]);
	});

	describe('with an ICRC-7 collection', () => {
		const [collectionCustomToken] = mockCustomTokensIcrc7;

		const collection: IcrcUnavailableCustomToken = {
			standard: 'icrc7',
			canisterId: mockIcrc7CanisterId,
			customToken: collectionCustomToken
		};

		beforeEach(() => {
			icrcUnavailableCustomTokensStore.set({ standard: 'icrc', tokens: [importedToken] });
			icrcUnavailableCustomTokensStore.set({ standard: 'icrc7', tokens: [collection] });
		});

		it('should list the collection by its canister ID, after the tokens', () => {
			const { getAllByTestId, getByTestId } = render(HelpUnavailableTokens);

			const text = getByTestId(HELP_UNAVAILABLE_TOKENS_CARD).textContent ?? '';

			expect(text.indexOf(importedToken.canisterId)).toBeGreaterThanOrEqual(0);
			expect(text.indexOf(collection.canisterId)).toBeGreaterThan(
				text.indexOf(importedToken.canisterId)
			);

			expect(getAllByTestId(HELP_UNAVAILABLE_TOKENS_DELETE_BUTTON)).toHaveLength(2);
		});

		it('should check the collection with the collection check and the token with the ledger check', async () => {
			vi.mocked(checkIcrc7CollectionStatus).mockResolvedValue({ status: 'not_responding' });

			const { getByTestId } = render(HelpUnavailableTokens);

			await waitFor(() => {
				expect(getByTestId(statusOf(collection))).toHaveTextContent(
					en.help.text.unavailable_tokens_not_responding
				);
			});

			expect(checkIcrc7CollectionStatus).toHaveBeenCalledExactlyOnceWith({
				identity: mockIdentity,
				canisterId: collection.canisterId
			});
			expect(checkIcrcLedgerStatus).toHaveBeenCalledExactlyOnceWith({
				identity: mockIdentity,
				ledgerCanisterId: importedToken.canisterId
			});
		});

		it('should delete the saved collection, its cached copy, its row and its place in the collection list', async () => {
			const removeCustomTokenMock = vi
				.spyOn(backendApi, 'removeCustomToken')
				.mockResolvedValue(undefined);
			vi.spyOn(toastsStore, 'toastsShow').mockImplementation(vi.fn());

			vi.mocked(idbKeyval.get).mockResolvedValue([
				importedToken.customToken,
				collection.customToken
			]);

			// A collection whose query answer mapped while its certified answer did not is in both lists.
			icrc7CustomTokensStore.setAll([
				{ data: { ...mockValidIcrc7Token, enabled: true }, certified: true }
			]);

			const { getAllByTestId, getByTestId } = render(HelpUnavailableTokens);

			const [, deleteCollection] = getAllByTestId(HELP_UNAVAILABLE_TOKENS_DELETE_BUTTON);

			await fireEvent.click(deleteCollection);

			await fireEvent.click(getByTestId(HELP_UNAVAILABLE_TOKENS_CONFIRM_DELETE_BUTTON));

			await waitFor(() => {
				expect(get(icrcUnavailableCustomTokensStore)).toEqual([importedToken]);
			});

			expect(removeCustomTokenMock).toHaveBeenCalledExactlyOnceWith({
				identity: mockIdentity,
				token: collection.customToken
			});

			expect(idbKeyval.set).toHaveBeenCalledExactlyOnceWith(
				mockIdentity.getPrincipal().toText(),
				[importedToken.customToken],
				expect.anything()
			);

			expect(get(icrc7CustomTokensStore)).toEqual([]);
		});
	});
});
