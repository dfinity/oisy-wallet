<script lang="ts">
	import { isNullish, nonNullish, notEmptyString } from '@dfinity/utils';
	import type { WalletKitTypes } from '@reown/walletkit';
	import type { TypedDataDomain } from 'ethers/hash';
	import { erc1155Tokens } from '$eth/derived/erc1155.derived';
	import { erc20Tokens } from '$eth/derived/erc20.derived';
	import { erc721Tokens } from '$eth/derived/erc721.derived';
	import { enabledEthereumNetworks } from '$eth/derived/networks.derived';
	import {
		isErc20ScaledUiAmountFresh,
		loadErc20ScaledUiAmount
	} from '$eth/services/erc20-scaled-ui-amount.services';
	import { erc20ScaledUiAmountStore } from '$eth/stores/erc20-scaled-ui-amount.store';
	import type {
		WalletConnectEthTypedDataAllowance,
		WalletConnectEthTypedDataApproval
	} from '$eth/types/wallet-connect';
	import { toErc20ScaledUiAmount } from '$eth/utils/erc20-scaled-ui-amount.utils';
	import { isTokenErc20 } from '$eth/utils/erc20.utils';
	import { getExplorerUrl } from '$eth/utils/eth.utils';
	import {
		getEthTypedDataApproval,
		getEthTypedDataMethods,
		getEthTypedDataPrimaryType,
		getSignedEthTypedData,
		getSignParamsMessageHex,
		getSignParamsMessageTypedDataV4,
		getSignParamsMessageUtf8,
		isEthSignTypedDataMethod,
		toTypedDataDomainChainId
	} from '$eth/utils/wallet-connect.utils';
	import { enabledEvmNetworks } from '$evm/derived/networks.derived';
	import SendDataApplication from '$lib/components/send/SendDataApplication.svelte';
	import AddressActions from '$lib/components/ui/AddressActions.svelte';
	import Json from '$lib/components/ui/Json.svelte';
	import LoaderSpinner from '$lib/components/ui/LoaderSpinner.svelte';
	import MessageBox from '$lib/components/ui/MessageBox.svelte';
	import Tabs from '$lib/components/ui/Tabs.svelte';
	import WalletConnectAcknowledgement from '$lib/components/wallet-connect/WalletConnectAcknowledgement.svelte';
	import { currentLanguage } from '$lib/derived/i18n.derived';
	import { i18n } from '$lib/stores/i18n.store';
	import type { TokenId } from '$lib/types/token';
	import { areAddressesEqual } from '$lib/utils/address.utils';
	import {
		formatSecondsToDate,
		formatToken,
		shortenWithMiddleEllipsis
	} from '$lib/utils/format.utils';
	import { replacePlaceholders } from '$lib/utils/i18n.utils';
	import { visibleMessageText } from '$lib/utils/wallet-connect.utils';

	interface Props {
		request: WalletKitTypes.SessionRequest;
		invalidTypedData?: boolean;
		// A raw message in any other form than `0x` hex, which the review and the signer would not
		// read alike. Resolved in the review, which gates approval on it.
		invalidSignMessage?: boolean;
		// Valid typed data whose schema OISY does not recognise, so none of the summary rows below
		// can be filled, or a Permit2 witness transfer, whose rows state the transfer but not the
		// witness. Resolved in the review beside `invalidTypedData`, which does gate approval,
		// so the two states deciding what this component renders are settled in one place. Deriving
		// it here would parse the payload a third time to reach the same answer.
		unreviewableTypedData?: boolean;
		// A raw message that is one of Liquidium's account instructions, resolved in the review for the
		// same reason.
		liquidiumMessage?: boolean;
		// Ticked by the user on the confirmation this review shows. The review holds Approve until
		// then, and signing checks it again.
		acknowledged?: boolean;
		// Set here while an amount the summary states waits on its token's scaled UI amount, being
		// read or unreadable. Only this component resolves the tokens, so it tells the review, which
		// holds Approve on it.
		scaledUiAmountsUnverified?: boolean;
	}

	let {
		request,
		invalidTypedData = false,
		invalidSignMessage = false,
		unreviewableTypedData = false,
		liquidiumMessage = false,
		acknowledged = $bindable(false),
		scaledUiAmountsUnverified = $bindable(false)
	}: Props = $props();

	let application = $derived(request.verifyContext.verified.origin);

	let method = $derived(request.params.request.method);

	// A raw message is what is signed, so it is stated on the screen Approve is on, not only in the
	// raw data. It carries no schema, which leaves the summary nothing else to say about it.
	let rawMessageMethod = $derived(!isEthSignTypedDataMethod(method));

	// The text of the payload. A request may carry nothing but the address, and then there is no
	// text to show; a raw message without one is refused at signing.
	let messageText = $derived.by(() => {
		const { params } = request.params.request;
		const message: string | undefined = getSignParamsMessageHex(params);

		return typeof message === 'string' ? visibleMessageText(getSignParamsMessageUtf8(params)) : '';
	});

	// Only a typed-data method is previewed as typed data. A raw-message request
	// whose payload happens to parse as EIP-712 is signed as a plain message, so
	// previewing it as a permit would describe something that is not signed.
	let json = $derived.by(() => {
		if (!isEthSignTypedDataMethod(method)) {
			return;
		}

		try {
			return getSignParamsMessageTypedDataV4(request.params.request.params);
		} catch (_: unknown) {
			return undefined;
		}
	});

	// The struct EIP-712 hashes. The RPC method above says how the request arrived; this says what
	// it is, which is the difference between "a typed-data signature" and "an unlimited allowance".
	// Derived as the hash derives it: the `primaryType` the request declares is never hashed.
	let primaryType = $derived(nonNullish(json) ? getEthTypedDataPrimaryType(json) : undefined);

	// Only the members the schema declares are previewed: EIP-712 hashes those and nothing else, so
	// a key the schema leaves out is not part of what the user would sign and is not shown as if it
	// were. That the request carried such keys is stated instead.
	let { typedData: signedJson, hasUnsignedKeys } = $derived(
		nonNullish(json)
			? getSignedEthTypedData(json)
			: { typedData: undefined, hasUnsignedKeys: false }
	);

	// The domain is filtered by presence, not by declaration: `TypedDataEncoder.hash` discards
	// `types.EIP712Domain` and separates the signature with whichever members the domain object
	// carries. That is the opposite of the rule the message follows above, so a member is stated
	// because the request populated it, and every member stated here is one the digest covers.
	let domain: TypedDataDomain = $derived(json?.domain ?? {});

	let { chainId } = $derived(domain);

	// The dApp's own label for what it is asking to sign. It is the request's claim, not a name OISY
	// resolved, which is why the contract it claims to be sits right under it rather than out of view.
	let domainName = $derived(
		typeof domain.name === 'string' && notEmptyString(domain.name) ? domain.name : undefined
	);

	// The contract that will check this signature, and the verifiable half of the pair above. It
	// carries the copy and explorer controls, since it is the part a user can hold the name to.
	let verifyingContract = $derived(
		typeof domain.verifyingContract === 'string' && notEmptyString(domain.verifyingContract)
			? domain.verifyingContract
			: undefined
	);

	// The summary is derived from the signed schema, never from the shape of the
	// message: a key the schema does not declare is absent from the digest, so
	// displaying it would describe an approval that is not the one being signed.
	let approval: WalletConnectEthTypedDataApproval = $derived(
		(nonNullish(json) ? getEthTypedDataApproval(json) : undefined) ?? { allowances: [] }
	);

	let { spender, recipient, allowances, hasWitness } = $derived(approval);

	// A witness transfer is described up to its witness, so its notice speaks to the rest of the
	// request instead of saying the summary describes none of it.
	let unreviewableText = $derived(
		hasWitness === true
			? $i18n.wallet_connect.text.unreviewable_typed_data_witness
			: $i18n.wallet_connect.text.unreviewable_typed_data
	);

	// EIP-712 declares `chainId` as a `uint256`, so a number, a decimal string and a hex string are
	// all the same chain and all hash alike. Comparing the text matched one form only.
	let domainChainId = $derived(toTypedDataDomainChainId(chainId));

	// The chain the domain binds the signature to, which is what makes the same struct a different
	// signature on Ethereum and on Arbitrum. It is stated whether or not the schema is one OISY can
	// summarize: a request whose contents cannot be described still says which chain it is for.
	let domainNetwork = $derived(
		nonNullish(domainChainId)
			? [...$enabledEthereumNetworks, ...$enabledEvmNetworks].find(
					({ chainId: networkChainId }) => networkChainId === domainChainId
				)
			: undefined
	);

	// Linked only where the chain is known. `getExplorerUrl` falls back to Ethereum, and a Polygon
	// contract looked up on Etherscan reads as an address that does not exist. The address itself is
	// still shown and still copyable, which is the part that does not depend on resolving the chain.
	let verifyingContractExplorerUrl = $derived(
		nonNullish(verifyingContract) && nonNullish(domainNetwork)
			? `${getExplorerUrl({ network: domainNetwork })}/address/${verifyingContract}`
			: undefined
	);

	const findToken = (address: string | undefined) => {
		if (isNullish(address) || isNullish(domainChainId)) {
			return;
		}

		const tokens = [...$erc20Tokens, ...$erc721Tokens, ...$erc1155Tokens];

		return tokens.find(
			({ address: tokenAddress, network: { id: networkId, chainId: tokenChainId } }) =>
				areAddressesEqual({
					address1: tokenAddress,
					address2: address,
					networkId
				}) && tokenChainId === domainChainId
		);
	};

	// The ERC-20 tokens the summary states an amount of. One with a scaled UI amount is stated in its
	// scaled terms, as its balance and the transaction review state it: one not read yet is read now,
	// and one that cannot be read is not stated. An unlimited allowance states no amount to scale.
	let statedErc20Tokens = $derived(
		allowances
			.filter(({ amount, unlimited }) => nonNullish(amount) && unlimited !== true)
			.map(({ token }) => findToken(token))
			.filter(nonNullish)
			.filter(isTokenErc20)
	);

	// The tokens read again on opening: one no balance load reads, as one not enabled, keeps the
	// multiplier it was once read with. Not stated until that read is in.
	let scaledUiAmountsReading = $state<TokenId[]>([]);

	let scaledUiAmountsUnread = $derived(
		statedErc20Tokens.some(
			({ id }) => $erc20ScaledUiAmountStore[id] === undefined || scaledUiAmountsReading.includes(id)
		)
	);

	let scaledUiAmountsFailed = $state(false);

	// The review's read of each token while it is pending: the effect reruns at every read the store
	// takes, and a rerun awaits the pending read rather than starting another. Settled, it is gone, so
	// a later rerun reads a token again after a failure. Not reactive: its settling must not rerun the
	// effect, or a failed read would be retried at once, again and again.
	const pendingScaledUiAmountReads: Partial<Record<TokenId, Promise<bigint | undefined>>> = {};

	const readScaledUiAmount = (token: (typeof statedErc20Tokens)[number]) => {
		const pending = pendingScaledUiAmountReads[token.id];

		if (nonNullish(pending)) {
			return pending;
		}

		const read = loadErc20ScaledUiAmount({ token }).finally(() => {
			pendingScaledUiAmountReads[token.id] = undefined;
		});

		pendingScaledUiAmountReads[token.id] = read;

		return read;
	};

	// Not read yet, or a multiplier read longer ago than a balance load would read it again.
	const needsScaledUiAmountRead = ({ id }: (typeof statedErc20Tokens)[number]): boolean => {
		const held = $erc20ScaledUiAmountStore[id];

		return held === undefined || (held !== null && !isErc20ScaledUiAmountFresh({ tokenId: id }));
	};

	$effect(() => {
		const unread = statedErc20Tokens.filter(needsScaledUiAmountRead);

		// Every read the store takes notifies it, also one finding the same multiplier: a read that
		// succeeds, this review's own or a balance load's, ends here.
		if (unread.length === 0) {
			scaledUiAmountsFailed = false;
			scaledUiAmountsReading = [];
			return;
		}

		scaledUiAmountsReading = unread.map(({ id }) => id);

		let current = true;

		Promise.all(unread.map(readScaledUiAmount))
			.then(() => {
				// A read slower than the refresh interval stores a multiplier already too old: its store
				// update reran this effect while it was pending, so no later run checks it again.
				if (current && unread.some(needsScaledUiAmountRead)) {
					scaledUiAmountsFailed = true;
				}
			})
			.catch(() => {
				if (current) {
					scaledUiAmountsFailed = true;
				}
			});

		return () => {
			current = false;
		};
	});

	$effect(() => {
		scaledUiAmountsUnverified = scaledUiAmountsUnread || scaledUiAmountsFailed;
	});

	// The allowance is stated whether or not the token is one OISY lists. An unlimited approval is
	// the one that matters most and the one whose figure is least readable: 2^256-1 written out in
	// digits is how an unlimited allowance passes for an ordinary number, so it is named instead.
	const toAmountText = ({
		token,
		amount,
		unlimited
	}: Pick<WalletConnectEthTypedDataAllowance, 'amount' | 'unlimited'> & {
		token: ReturnType<typeof findToken>;
	}): string | undefined => {
		if (unlimited === true) {
			return replacePlaceholders($i18n.core.text.unlimited, {
				$items: token?.symbol ?? ''
			}).trim();
		}

		if (isNullish(amount)) {
			return;
		}

		if (isNullish(token)) {
			// With no token there are no decimals to scale by, so the figure stays in the units the
			// struct states it in and says so, rather than posing as a token amount.
			return `${amount} ${$i18n.wallet_connect.text.token_units}`;
		}

		const multiplier = isTokenErc20(token) ? $erc20ScaledUiAmountStore[token.id] : null;

		if (multiplier === undefined || (isTokenErc20(token) && scaledUiAmountsFailed)) {
			return;
		}

		const value = isNullish(multiplier) ? amount : toErc20ScaledUiAmount({ amount, multiplier });

		return `${formatToken({ value, unitName: token.decimals, displayDecimals: token.decimals })} ${token.symbol}`;
	};

	// One row group per allowance, each resolved on its own: a single signature can cover tokens
	// OISY lists beside ones it does not, each with its own amount and expiry.
	let allowanceRows = $derived(
		allowances.map(({ token: address, amount, unlimited, expiration, neverExpires }) => {
			const token = findToken(address);

			return {
				address,
				token,
				amountText: toAmountText({ token, amount, unlimited }),
				expirationText:
					neverExpires === true
						? $i18n.wallet_connect.text.expiration_never
						: nonNullish(expiration)
							? formatSecondsToDate({ seconds: expiration, language: $currentLanguage })
							: undefined
			};
		})
	);

	// Listed only where the summary falls short. A schema OISY describes states its spender, its
	// amount and its expiry, which says more than the name of the struct they came out of; a witness
	// transfer lists its structs too, since the witness among them is what the rows leave out.
	let methods = $derived(
		unreviewableTypedData && nonNullish(json) ? getEthTypedDataMethods(json) : []
	);

	let activeTab = $state('summary');

	// Levels of indentation the list will render before it stops widening.
	const MAX_NESTING_INDENT = 4;

	// The type schema is usually longer than the rest of the payload put together, and it declares the
	// shape of what is signed rather than stating any of it. Folded, the domain, the primary type and
	// the message all fit on screen; open, they were pushed below a wall of field declarations.
	const RAW_DATA_COLLAPSED_KEYS = ['types'];
</script>

{#snippet rawMessage()}
	<p class="mb-4 font-normal">
		<output
			class="break-all whitespace-pre-wrap [unicode-bidi:isolate-override]"
			data-tid="wallet-connect-message"
			dir="ltr">{messageText}</output
		>
	</p>
{/snippet}

{#if invalidTypedData}
	<MessageBox level="warning" testId="wallet-connect-invalid-typed-data-warning">
		{$i18n.wallet_connect.text.invalid_typed_data}
	</MessageBox>
{:else if invalidSignMessage}
	<MessageBox level="warning" testId="wallet-connect-invalid-sign-message-warning">
		{$i18n.wallet_connect.text.invalid_sign_message}
	</MessageBox>
{:else if scaledUiAmountsFailed}
	<MessageBox level="warning" testId="wallet-connect-unverifiable-erc20-warning">
		{$i18n.wallet_connect.text.unverifiable_erc20_request}
	</MessageBox>
{:else if unreviewableTypedData}
	<WalletConnectAcknowledgement
		testId="wallet-connect-unreviewable-typed-data"
		text={unreviewableText}
		bind:acknowledged
	/>
{:else if liquidiumMessage}
	<WalletConnectAcknowledgement
		label={$i18n.wallet_connect.text.liquidium_message_acknowledge}
		testId="wallet-connect-liquidium-message"
		text={$i18n.wallet_connect.text.liquidium_message}
		bind:acknowledged
	/>
{:else if hasUnsignedKeys}
	<MessageBox level="info" testId="wallet-connect-unsigned-typed-data-info">
		{$i18n.wallet_connect.text.unsigned_typed_data_keys}
	</MessageBox>
{/if}

<Tabs
	contentStyleClass="mt-4"
	tabs={[
		{ label: $i18n.wallet_connect.text.tab_summary, id: 'summary' },
		{ label: $i18n.wallet_connect.text.tab_raw_data, id: 'raw' }
	]}
	bind:activeTab
>
	{#if activeTab === 'summary' && scaledUiAmountsUnread && !scaledUiAmountsFailed}
		<div class="mb-4" data-tid="wallet-connect-scaled-ui-amount-loading" role="status">
			<LoaderSpinner inline size="small" />
			<span class="sr-only">{$i18n.init.info.hold_loading}</span>
		</div>
	{:else if activeTab === 'summary'}
		<SendDataApplication {application} />

		<p class="mb-0.5 font-bold">{$i18n.wallet_connect.text.method}</p>
		<p class="mb-4 font-normal">{method}</p>

		{#if rawMessageMethod}
			<p class="mb-0.5 font-bold">{$i18n.wallet_connect.text.message}</p>
			{@render rawMessage()}
		{/if}

		<!-- The domain's two halves read as one party: the name it goes by, and the contract that will
		     actually check the signature. The name is the request's own claim and nothing binds it to
		     the address, so the address is stated under it rather than replaced by it. -->
		{#if nonNullish(domainName) || nonNullish(verifyingContract)}
			<p class="mb-0.5 font-bold">{$i18n.wallet_connect.text.interacting_with}</p>

			<div class="mb-4 flex flex-col gap-0.5 font-normal">
				{#if nonNullish(domainName)}
					<!-- The name can be any length: one line keeps the summary under it in view. -->
					<span class="truncate" data-tid="wallet-connect-domain-name">{domainName}</span>
				{/if}

				{#if nonNullish(verifyingContract)}
					<span class="flex flex-wrap items-center" data-tid="wallet-connect-verifying-contract">
						<output>{shortenWithMiddleEllipsis({ text: verifyingContract })}</output>

						<AddressActions
							copyAddress={verifyingContract}
							copyAddressText={$i18n.wallet.text.address_copied}
							externalLink={verifyingContractExplorerUrl}
							externalLinkAriaLabel={$i18n.wallet_connect.alt.open_address_block_explorer}
							inline
						/>
					</span>
				{/if}
			</div>
		{/if}

		{#if nonNullish(primaryType)}
			<p class="mb-0.5 font-bold">{$i18n.wallet_connect.text.type}</p>
			<!-- Monospaced like the struct names below it: this is the dApp's own text, not OISY's
			     copy, and it should not read as though the wallet vouched for the wording. -->
			<p class="mb-4 font-normal">
				<span class="font-mono text-sm break-all">{primaryType}</span>
			</p>
		{/if}

		<!-- The RPC method above names how the request arrived. What it would authorize is the struct being
     hashed, which is the only thing left to state once the summary rows come up empty. -->
		{#if methods.length > 0}
			<p class="mb-0.5 font-bold">{$i18n.wallet_connect.text.methods}</p>
			<ul class="mb-4 flex list-none flex-col gap-1 font-normal">
				{#each methods as { name, depth } (name)}
					<!-- Indented by how deep the struct actually sits. A single level for anything nested
					     would render a struct two deep as a member of the root, which is the reading the
					     depth exists to prevent. Clamped, because the type graph is the dApp's to shape. -->
					<li style:padding-left="{Math.min(depth, MAX_NESTING_INDENT)}rem">
						<span class="font-mono text-sm break-all">{name}</span>
					</li>
				{/each}
			</ul>
		{/if}

		<!-- Above the token rather than inside it: the token is only resolved for a schema OISY
		     recognises, while the chain is known for every domain that states one. There is no second
		     network to distinguish this one from, since a token is matched on this very chain id. -->
		{#if nonNullish(domainNetwork)}
			<p class="mb-0.5 font-bold">{$i18n.wallet_connect.text.network}</p>
			<p class="mb-4 font-normal" data-tid="wallet-connect-domain-network">
				{domainNetwork.name}
			</p>
		{/if}

		<!-- Keyed by position: a batch may list the same token twice, and each entry is signed. -->
		{#each allowanceRows as { address, token, amountText, expirationText }, index (index)}
			{#if nonNullish(token)}
				<p class="mb-0.5 font-bold">{$i18n.wallet_connect.text.token}</p>
				<p class="mb-4 font-normal">{token.symbol}</p>
			{:else if nonNullish(address)}
				<!-- A token OISY does not list is still the contract the allowance is over, so the address
				     is shown rather than the row dropped: an unnamed contract is a fact, its absence is not. -->
				<p class="mb-0.5 font-bold">{$i18n.wallet_connect.text.token}</p>
				<p class="mb-4 font-normal"><output class="break-all">{address}</output></p>
			{/if}

			{#if nonNullish(amountText)}
				<p class="mb-0.5 font-bold">{$i18n.wallet_connect.text.amount}</p>
				<p class="mb-4 font-normal" data-tid="wallet-connect-typed-data-amount">{amountText}</p>
			{/if}

			{#if nonNullish(expirationText)}
				<p class="mb-0.5 font-bold">{$i18n.wallet_connect.text.expiration}</p>
				<p class="mb-4 font-normal" data-tid="wallet-connect-typed-data-expiration"
					>{expirationText}</p
				>
			{/if}
		{/each}

		<!-- Once, after every allowance: each one the signature sets is for this same spender. -->
		{#if nonNullish(spender)}
			<p class="mb-0.5 font-bold">{$i18n.wallet_connect.text.spender}</p>
			<p class="mb-4 font-normal">{spender}</p>
		{/if}

		<!-- An ERC-3009 authorization names who receives the tokens rather than who may take them. It
		     is labelled as the send review labels the recipient of a token transfer. -->
		{#if nonNullish(recipient)}
			<p class="mb-0.5 font-bold">{$i18n.send.text.destination}</p>
			<p class="mb-4 font-normal" data-tid="wallet-connect-typed-data-recipient">{recipient}</p>
		{/if}
	{:else}
		<p class="mb-0.5 font-bold">{$i18n.wallet_connect.text.message}</p>
		{#if nonNullish(signedJson)}
			<div class="mt-4 rounded-xs bg-disabled p-4">
				<Json _collapsed={false} collapsedKeys={RAW_DATA_COLLAPSED_KEYS} json={signedJson} />
			</div>
		{:else}
			{@render rawMessage()}
		{/if}
	{/if}
</Tabs>
