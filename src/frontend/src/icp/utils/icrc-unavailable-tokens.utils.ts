import type { IcrcUnavailableTokenKey } from '$icp/types/icrc-custom-token';

export const toIcrcUnavailableTokenKey = ({
	standard,
	canisterId
}: IcrcUnavailableTokenKey): string => `${standard}#${canisterId}`;
