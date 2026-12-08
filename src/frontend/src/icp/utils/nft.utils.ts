import type { TokenIndex } from '$declarations/ext_v2_token/ext_v2_token.did';
import { metadata as getIcPunksMetadata } from '$icp/api/icpunks.api';
import { metadata as getIcrc7Metadata } from '$icp/api/icrc7.api';
import { getExtMetadata } from '$icp/services/ext-metadata.services';
import type { Dip721Token } from '$icp/types/dip721-token';
import type { ExtToken } from '$icp/types/ext-token';
import type { IcPunksToken } from '$icp/types/icpunks-token';
import type { Icrc7Token } from '$icp/types/icrc7-token';
import { extIndexToIdentifier, parseExtTokenIndex } from '$icp/utils/ext.utils';
import { MediaStatusEnum } from '$lib/enums/media-status';
import type { Nft, NftCollection } from '$lib/types/nft';
import { mapNftAttributes } from '$lib/utils/nft.utils';
import { getMediaStatusOrCache } from '$lib/utils/nfts.utils';
import { parseNftId } from '$lib/validation/nft.validation';
import { UrlSchema } from '$lib/validation/url.validation';
import { nonNullish, notEmptyString, type QueryParams } from '@dfinity/utils';
import type { Identity } from '@icp-sdk/core/agent';
import { Principal } from '@icp-sdk/core/principal';

const mapExtCollection = ({ canisterId, ...rest }: ExtToken): NftCollection => ({
	...rest,
	address: canisterId
});

export const mapExtNft = async ({
	index,
	token,
	identity,
	certified
}: {
	index: TokenIndex;
	token: ExtToken;
	identity: Identity;
} & QueryParams): Promise<Nft> => {
	const { canisterId, allowExternalContentSource } = token;

	const identifier = extIndexToIdentifier({ collectionId: Principal.fromText(canisterId), index });

	const defaultImageUrl = `https://${canisterId}.raw.icp0.io/?tokenid=${identifier}`;

	const {
		imageUrl: fetchedImageUrl,
		thumbnailUrl: fetchedThumbnailUrl,
		...rest
	} = (await getExtMetadata({
		canisterId,
		tokenIdentifier: identifier,
		identity,
		certified
	})) ?? {};

	const imageUrl = fetchedImageUrl ?? defaultImageUrl;
	const thumbnailUrl = fetchedThumbnailUrl ?? `${defaultImageUrl}&type=thumbnail`;

	const mediaStatus = {
		image: await getMediaStatusOrCache({ mediaUrl: imageUrl, allowExternalContentSource }),
		thumbnail: await getMediaStatusOrCache({ mediaUrl: thumbnailUrl, allowExternalContentSource })
	};

	return {
		...rest,
		id: parseNftId(identifier),
		oisyId: parseNftId(parseExtTokenIndex(index).toString()),
		imageUrl,
		thumbnailUrl,
		mediaStatus,
		collection: mapExtCollection(token)
	};
};

const mapDip721Collection = ({ canisterId, ...rest }: Dip721Token): NftCollection => ({
	...rest,
	address: canisterId
});

// TODO: Fetch metadata of the NFT
export const mapDip721Nft = ({
	index,
	token
}: { index: bigint; token: Dip721Token } & QueryParams): Nft => {
	const mediaStatus = {
		image: MediaStatusEnum.INVALID_DATA,
		thumbnail: MediaStatusEnum.INVALID_DATA
	};

	return {
		id: parseNftId(index.toString()),
		mediaStatus,
		collection: mapDip721Collection(token)
	};
};

const mapIcPunksCollection = ({ canisterId, ...rest }: IcPunksToken): NftCollection => ({
	...rest,
	address: canisterId
});

export const mapIcPunksNft = async ({
	index: tokenIdentifier,
	token,
	identity,
	certified
}: {
	index: bigint;
	token: IcPunksToken;
	identity: Identity;
} & QueryParams): Promise<Nft> => {
	const { canisterId, allowExternalContentSource } = token;

	const {
		url: rawUrl,
		desc: description,
		name,
		properties: attributes
	} = await getIcPunksMetadata({
		canisterId,
		tokenIdentifier,
		identity,
		certified
	});

	const imageUrl = `https://${canisterId}.raw.icp0.io${rawUrl}`;

	const mediaStatus = {
		image: await getMediaStatusOrCache({ mediaUrl: imageUrl, allowExternalContentSource }),
		thumbnail: MediaStatusEnum.INVALID_DATA
	};

	return {
		id: parseNftId(tokenIdentifier.toString()),
		imageUrl,
		mediaStatus,
		name,
		...(notEmptyString(description) ? { description } : {}),
		attributes: mapNftAttributes(
			attributes.map(({ name: trait_type, value }) => ({ trait_type, value }))
		),
		collection: mapIcPunksCollection(token)
	};
};

const mapIcrc7Collection = ({ canisterId, ...rest }: Icrc7Token): NftCollection => ({
	...rest,
	address: canisterId
});

const BASE64_DATA_REGEX = /^[A-Za-z0-9+/]*={0,2}$/;

const isBase64ImageDataUrl = (url: string): boolean => {
	try {
		const { protocol } = new URL(url);

		if (protocol !== 'data:') {
			return false;
		}

		const [metadata, data = ''] = url.split(',', 2);
		const [mediaType, ...parameters] = metadata.slice('data:'.length).toLowerCase().split(';');

		return (
			mediaType.startsWith('image/') &&
			parameters.includes('base64') &&
			data.length % 4 === 0 &&
			BASE64_DATA_REGEX.test(data)
		);
	} catch (_: unknown) {
		return false;
	}
};

const mapIcrc7MetadataUrl = (url: string | undefined): string | undefined => {
	if (!notEmptyString(url)) {
		return;
	}

	if (isBase64ImageDataUrl(url)) {
		return url;
	}

	const parsedUrl = UrlSchema.safeParse(url);

	return parsedUrl.success ? parsedUrl.data : undefined;
};

export const mapIcrc7Nft = async ({
	index: tokenId,
	token,
	identity,
	certified
}: {
	index: bigint;
	token: Icrc7Token;
	identity: Identity;
} & QueryParams): Promise<Nft> => {
	const { canisterId, allowExternalContentSource } = token;

	const metadata =
		(await getIcrc7Metadata({
			canisterId,
			tokenId,
			identity,
			certified
		})) ?? {};

	const { imageUrl: rawImageUrl, thumbnailUrl: rawThumbnailUrl, ...metadataRest } = metadata;
	const imageUrl = mapIcrc7MetadataUrl(rawImageUrl);
	const thumbnailUrl = mapIcrc7MetadataUrl(rawThumbnailUrl);

	const mediaStatus = {
		image: nonNullish(imageUrl)
			? await getMediaStatusOrCache({ mediaUrl: imageUrl, allowExternalContentSource })
			: MediaStatusEnum.INVALID_DATA,
		thumbnail: nonNullish(thumbnailUrl)
			? await getMediaStatusOrCache({ mediaUrl: thumbnailUrl, allowExternalContentSource })
			: MediaStatusEnum.INVALID_DATA
	};

	return {
		...metadataRest,
		...(nonNullish(imageUrl) && { imageUrl }),
		...(nonNullish(thumbnailUrl) && { thumbnailUrl }),
		id: parseNftId(tokenId.toString()),
		mediaStatus,
		collection: mapIcrc7Collection(token)
	};
};
