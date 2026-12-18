import type { Amount } from '$lib/types/send';
import type { TokenMetadata } from '$lib/types/token';
import * as z from 'zod';

export type QrStatus = 'success' | 'cancelled' | 'token_incompatible';

export type QrResponse = {
	status: QrStatus;
	destination?: string;
	// `null`: the code states an amount the form cannot take, so the amount typed before is cleared.
	amount?: Amount | null;
} & Partial<Pick<TokenMetadata, 'symbol'>>;

export const URN_NUMERIC_PARAMS = ['amount'] as const;

export const URN_STRING_PARAMS = ['address', 'to'] as const;

// EIP-681 `value` and `uint256` count the token's smallest unit, so they often have more digits
// than a JavaScript number holds exactly: they stay strings until converted with the token's decimals.
export const URN_EIP681_NUMBER_PARAMS = ['value', 'uint256'] as const;

// EIP-681 writes numbers in decimal, optionally with a leading `+` and an exponent, e.g.
// `value=2.014e18`.
const EIP681_NUMBER_REGEX = /^\+?(\d+|\d*\.\d+)([eE]\d+)?$/;

const DecodedUrnBaseSchema = z.object({
	prefix: z.string(),
	destination: z.string(),
	ethereumChainId: z.string().optional(),
	functionName: z.string().optional()
});

const NumericParamsSchema = URN_NUMERIC_PARAMS.reduce(
	(acc, param) => ({ ...acc, [param]: z.number().optional() }),
	{} as Record<(typeof URN_NUMERIC_PARAMS)[number], z.ZodOptional<z.ZodNumber>>
);

const StringParamsSchema = URN_STRING_PARAMS.reduce(
	(acc, param) => ({ ...acc, [param]: z.string().optional() }),
	{} as Record<(typeof URN_STRING_PARAMS)[number], z.ZodOptional<z.ZodString>>
);

const Eip681NumberParamsSchema = URN_EIP681_NUMBER_PARAMS.reduce(
	(acc, param) => ({ ...acc, [param]: z.string().regex(EIP681_NUMBER_REGEX).optional() }),
	{} as Record<(typeof URN_EIP681_NUMBER_PARAMS)[number], z.ZodOptional<z.ZodString>>
);

export const DecodedUrnSchema = DecodedUrnBaseSchema.extend({
	...NumericParamsSchema,
	...StringParamsSchema,
	...Eip681NumberParamsSchema
}).catchall(z.union([z.string(), z.number()]).optional());

export type DecodedUrn = z.infer<typeof DecodedUrnSchema>;
