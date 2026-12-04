<script lang="ts">
	import { nonNullish } from '@dfinity/utils';
	import { page } from '$app/state';
	import VipRewardStateModal from '$lib/components/vip/VipRewardStateModal.svelte';
	import { authIdentity } from '$lib/derived/auth.derived';
	import { modalVipRewardState, modalVipRewardStateData } from '$lib/derived/modal.derived';
	import { QrCodeType } from '$lib/enums/qr-code-types';
	import { claimVipReward, setPendingReferrer, setReferrer } from '$lib/services/reward.services';
	import { initialLoading } from '$lib/stores/loader.store';
	import { modalStore } from '$lib/stores/modal.store';
	import { hasUrlCode } from '$lib/stores/url-code.store';
	import { removeSearchParam } from '$lib/utils/nav.utils';

	const modalId = Symbol();

	// A referral code kept after a rate-limited call is sent again once per app start.
	let pendingReferrerChecked = false;

	$effect(() => {
		const handleSearchParams = async () => {
			if (!$initialLoading && page.url.searchParams.has('code') && nonNullish($authIdentity)) {
				const rewardCode = page.url.searchParams.get('code');
				if (nonNullish(rewardCode)) {
					hasUrlCode.set(true);

					const result = await claimVipReward({ identity: $authIdentity, code: rewardCode });

					removeSearchParam({ url: page.url, searchParam: 'code' });
					modalStore.openVipRewardState({
						id: modalId,
						data: {
							success: result.success,
							codeType: result.campaignId ?? QrCodeType.VIP
						}
					});
				}
			}

			if (!$initialLoading && page.url.searchParams.has('referrer') && nonNullish($authIdentity)) {
				const referrerCode = page.url.searchParams.get('referrer');
				if (nonNullish(referrerCode)) {
					pendingReferrerChecked = true;

					const numericalReferrerCode = Number(referrerCode);
					if (!isNaN(numericalReferrerCode)) {
						await setReferrer({ identity: $authIdentity, referrerCode: numericalReferrerCode });
					}
					removeSearchParam({ url: page.url, searchParam: 'referrer' });
				}
			}

			if (!$initialLoading && !pendingReferrerChecked && nonNullish($authIdentity)) {
				pendingReferrerChecked = true;

				await setPendingReferrer({ identity: $authIdentity });
			}
		};

		handleSearchParams();
	});
</script>

{#if $modalVipRewardState && nonNullish($modalVipRewardStateData)}
	<VipRewardStateModal
		codeType={$modalVipRewardStateData.codeType}
		isSuccessful={$modalVipRewardStateData.success}
	/>
{/if}
