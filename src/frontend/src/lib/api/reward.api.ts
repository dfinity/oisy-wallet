import type {
	ClaimedVipReward,
	EligibilityReport,
	IIDelegationChain,
	NewVipRewardResponse,
	ReferrerInfo,
	SetReferrerResponse,
	UserData,
	UserSnapshot,
	VipReward
} from '$declarations/rewards/rewards.did';
import { CanisterApi } from '$lib/api/canister.api';
import { RewardCanister } from '$lib/canisters/reward.canister';
import { REWARDS_CANISTER_ID } from '$lib/constants/app.constants';
import type { CanisterApiFunctionParams } from '$lib/types/canister';
import type { RewardClaimApiResponse } from '$lib/types/reward';
import { assertNonNullish, type Nullable, type QueryParams } from '@dfinity/utils';

const rewardApi = new CanisterApi<RewardCanister>();

export const isEligible = async ({
	identity,
	certified
}: CanisterApiFunctionParams<QueryParams>): Promise<EligibilityReport> => {
	const { isEligible } = await rewardCanister({ identity });

	return isEligible({ certified });
};

export const getUserInfo = async ({
	identity,
	certified
}: CanisterApiFunctionParams<QueryParams>): Promise<UserData> => {
	const { getUserInfo } = await rewardCanister({ identity });

	return getUserInfo({ certified });
};

export const getNewVipReward = async ({
	rewardType,
	identity
}: CanisterApiFunctionParams<{
	rewardType: ClaimedVipReward;
}>): Promise<NewVipRewardResponse> => {
	const { getNewVipReward } = await rewardCanister({ identity });

	return getNewVipReward(rewardType);
};

export const claimVipReward = async ({
	vipReward,
	identity
}: CanisterApiFunctionParams<{
	vipReward: VipReward;
}>): Promise<RewardClaimApiResponse> => {
	const { claimVipReward } = await rewardCanister({ identity });

	return claimVipReward(vipReward);
};

export const getReferrerInfo = async ({
	identity,
	certified,
	iiDelegationChain
}: CanisterApiFunctionParams<
	QueryParams & { iiDelegationChain: Nullable<IIDelegationChain> }
>): Promise<ReferrerInfo> => {
	const { getReferrerInfo } = await rewardCanister({ identity });

	return getReferrerInfo({ certified, iiDelegationChain });
};

export const setReferrer = async ({
	referrerCode,
	iiDelegationChain,
	identity
}: CanisterApiFunctionParams<{
	referrerCode: number;
	iiDelegationChain: Nullable<IIDelegationChain>;
}>): Promise<SetReferrerResponse> => {
	const { setReferrer } = await rewardCanister({ identity });

	return setReferrer({ referralCode: referrerCode, iiDelegationChain });
};

export const registerAirdropRecipient = async ({
	userSnapshot,
	iiDelegationChain,
	identity
}: CanisterApiFunctionParams<{
	userSnapshot: UserSnapshot;
	iiDelegationChain: Nullable<IIDelegationChain>;
}>): Promise<void> => {
	const { registerAirdropRecipient } = await rewardCanister({ identity });

	return registerAirdropRecipient({ userSnapshot, iiDelegationChain });
};

const rewardCanister = async ({
	identity,
	nullishIdentityErrorMessage,
	canisterId = REWARDS_CANISTER_ID
}: CanisterApiFunctionParams): Promise<RewardCanister> => {
	assertNonNullish(identity, nullishIdentityErrorMessage);

	return await rewardApi.getCanister({
		identity,
		canisterId,
		create: RewardCanister.create
	});
};
