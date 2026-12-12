import type { CriterionEligibility, EligibilityReport } from '$declarations/rewards/rewards.did';
import type { RewardCampaignDescription } from '$env/types/env-reward';
import { RewardCriterionType } from '$lib/enums/reward-criterion-type';
import type {
	CampaignCriterion,
	CampaignEligibility,
	HangoverCriterion,
	MinLoginsCriterion,
	MinTotalAssetsUsdCriterion,
	MinTotalAssetsUsdInNetworkCriterion,
	MinTransactionsCriterion,
	MinTransactionsInNetworkCriterion
} from '$lib/types/reward';
import { fromNullable } from '@dfinity/utils';

export const INITIAL_REWARD_RESULT = 'initialRewardResult';

// The rewards canister rejects the calls it rate limits with a message that starts with this.
const REWARDS_RATE_LIMITED_MARKER = 'Rate limited';

export const isRewardsRateLimitedError = (err: unknown): boolean =>
	err instanceof Error && err.message.includes(REWARDS_RATE_LIMITED_MARKER);

export const isOngoingCampaign = ({ startDate, endDate }: { startDate: Date; endDate: Date }) => {
	const currentDate = new Date(Date.now());
	const startDiff = startDate.getTime() - currentDate.getTime();
	const endDiff = endDate.getTime() - currentDate.getTime();

	return startDiff <= 0 && endDiff > 0;
};

export const isUpcomingCampaign = (startDate: Date) => {
	const currentDate = new Date(Date.now());
	const startDiff = startDate.getTime() - currentDate.getTime();

	return startDiff > 0;
};

export const isEndedCampaign = (endDate: Date) => {
	const currentDate = new Date(Date.now());
	const endDiff = endDate.getTime() - currentDate.getTime();

	return endDiff <= 0;
};

export const getCampaignState = (reward: RewardCampaignDescription) =>
	isOngoingCampaign({ startDate: reward.startDate, endDate: reward.endDate })
		? 'ongoing'
		: isEndedCampaign(reward.endDate)
			? 'ended'
			: 'upcoming';

export const mapEligibilityReport = (eligibilityReport: EligibilityReport): CampaignEligibility[] =>
	eligibilityReport.campaigns.map(([campaignId, eligibility]) => {
		const criteria = eligibility.criteria.map((criterion) => mapCriterion(criterion));

		return {
			campaignId,
			available: eligibility.available,
			eligible: eligibility.eligible,
			criteria,
			probabilityMultiplierEnabled: fromNullable(eligibility.probability_multiplier_enabled),
			probabilityMultiplier: fromNullable(eligibility.probability_multiplier)
		};
	});

const mapCriterion = (criterion: CriterionEligibility): CampaignCriterion => {
	if ('MinLogins' in criterion.criterion) {
		const { duration, count } = criterion.criterion.MinLogins;
		if ('Days' in duration) {
			const days = duration.Days;
			return {
				satisfied: criterion.satisfied,
				type: RewardCriterionType.MIN_LOGINS,
				days,
				count
			} as MinLoginsCriterion;
		}
		return { satisfied: criterion.satisfied, type: RewardCriterionType.UNKNOWN };
	}
	if ('MinTransactions' in criterion.criterion) {
		const { duration, count } = criterion.criterion.MinTransactions;
		if ('Days' in duration) {
			const days = duration.Days;
			return {
				satisfied: criterion.satisfied,
				type: RewardCriterionType.MIN_TRANSACTIONS,
				days,
				count
			} as MinTransactionsCriterion;
		}
		return { satisfied: criterion.satisfied, type: RewardCriterionType.UNKNOWN };
	}
	if ('MinTransactionsInNetwork' in criterion.criterion) {
		const { duration, count } = criterion.criterion.MinTransactionsInNetwork;
		if ('Days' in duration) {
			const days = duration.Days;
			return {
				satisfied: criterion.satisfied,
				type: RewardCriterionType.MIN_TRANSACTIONS_IN_NETWORK,
				days,
				count
			} as MinTransactionsInNetworkCriterion;
		}
		return { satisfied: criterion.satisfied, type: RewardCriterionType.UNKNOWN };
	}
	if ('MinTotalAssetsUsd' in criterion.criterion) {
		const { usd } = criterion.criterion.MinTotalAssetsUsd;

		return {
			satisfied: criterion.satisfied,
			type: RewardCriterionType.MIN_TOTAL_ASSETS_USD,
			usd
		} as MinTotalAssetsUsdCriterion;
	}
	if ('MinTotalAssetsUsdInNetwork' in criterion.criterion) {
		const { usd } = criterion.criterion.MinTotalAssetsUsdInNetwork;

		return {
			satisfied: criterion.satisfied,
			type: RewardCriterionType.MIN_TOTAL_ASSETS_USD_IN_NETWORK,
			usd
		} as MinTotalAssetsUsdInNetworkCriterion;
	}
	if ('Hangover' in criterion.criterion) {
		const { duration } = criterion.criterion.Hangover;
		if ('Days' in duration) {
			const days = duration.Days;
			return {
				satisfied: criterion.satisfied,
				type: RewardCriterionType.HANGOVER,
				days
			} as HangoverCriterion;
		}
		return { satisfied: criterion.satisfied, type: RewardCriterionType.UNKNOWN };
	}

	return { satisfied: criterion.satisfied, type: RewardCriterionType.UNKNOWN };
};

export const normalizeNetworkMultiplier = (value: number): 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 => {
	if (![1, 2, 3, 4, 5, 6, 7, 8].includes(value)) {
		return 1;
	}

	return value as 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8;
};

export const sortRewards = ({
	rewards,
	sortByEndDate
}: {
	rewards: RewardCampaignDescription[];
	sortByEndDate: 'asc' | 'desc';
}): RewardCampaignDescription[] =>
	[...rewards].sort((a, b) => {
		const dateA = new Date(a.endDate).getTime();
		const dateB = new Date(b.endDate).getTime();

		return sortByEndDate === 'asc' ? dateA - dateB : dateB - dateA;
	});
