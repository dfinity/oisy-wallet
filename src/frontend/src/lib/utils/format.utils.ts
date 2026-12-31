import { USE_NATIVE_CURRENCY_LOCALE } from '$env/currency.env';
import { ETHEREUM_DEFAULT_DECIMALS } from '$env/tokens/tokens.eth.env';
import { MILLISECONDS_IN_DAY, NANO_SECONDS_IN_MILLISECOND } from '$lib/constants/app.constants';
import { Currency } from '$lib/enums/currency';
import { Languages } from '$lib/enums/languages';
import type { AmountString } from '$lib/types/amount';
import type { CurrencyExchangeData } from '$lib/types/currency';
import { getCurrencyDecimalDigits } from '$lib/utils/currency.utils';
import { isNullish, nonNullish } from '@dfinity/utils';
import Decimal from 'decimal.js';
import { formatUnits, type BigNumberish } from 'ethers/utils';

const DEFAULT_DISPLAY_DECIMALS = 4;
const MAX_DEFAULT_DISPLAY_DECIMALS = 8;

// The most decimals a token can declare: SPL and Token-2022 mints and ERC-20 contracts state them in
// one byte. ethers' `formatUnits` stops at 80, so it cannot state every such amount.
const TOKEN_MAX_DECIMALS = 255;

const isTokenDecimals = (unit: BigNumberish): unit is number | bigint =>
	typeof unit !== 'string' &&
	Number.isInteger(Number(unit)) &&
	unit >= 0 &&
	unit <= TOKEN_MAX_DECIMALS;

interface FormatTokenParams {
	value: bigint;
	unitName?: string | BigNumberish;
	displayDecimals?: number;
	trailingZeros?: boolean;
	showPlusSign?: boolean;
}

export const formatToken = ({
	value,
	unitName = ETHEREUM_DEFAULT_DECIMALS,
	displayDecimals,
	trailingZeros = false,
	showPlusSign = false
}: FormatTokenParams): AmountString => {
	const parsedUnitName: BigNumberish =
		typeof unitName === 'number' || typeof unitName === 'bigint'
			? unitName
			: /^\d+$/.test(unitName)
				? BigInt(unitName)
				: unitName;

	// An amount in a token's decimals is read from its digits, so every amount a token can state
	// is formatted exactly; a named unit such as `gwei` is left to `formatUnits`.
	const res = isTokenDecimals(parsedUnitName)
		? new Decimal(`${value}e-${parsedUnitName}`).toFixed()
		: formatUnits(value, parsedUnitName);

	const match = res.match(/^0\.0*/);
	const leadingZeros = match ? match[0].length - 2 : 0;

	if (isNullish(displayDecimals) && leadingZeros >= MAX_DEFAULT_DISPLAY_DECIMALS) {
		return '< 0.00000001';
	}

	const maxFractionDigits = Math.min(leadingZeros + 2, MAX_DEFAULT_DISPLAY_DECIMALS);
	const minFractionDigits = displayDecimals ?? DEFAULT_DISPLAY_DECIMALS;

	const dec = new Decimal(res);
	const maxDigits =
		displayDecimals ?? (leadingZeros > 2 ? maxFractionDigits : DEFAULT_DISPLAY_DECIMALS);
	const decDP = dec.toDecimalPlaces(maxDigits);
	const minDigits = trailingZeros ? Math.max(minFractionDigits, maxDigits) : undefined;

	const formatted = decDP.toFixed(minDigits) as `${number}`;

	if (trailingZeros) {
		return formatted;
	}

	return `${showPlusSign && +res > 0 ? '+' : ''}${formatted}`;
};

export const formatTokenBigintToNumber = (params: FormatTokenParams): number =>
	Number(formatToken(params));

/**
 * Shortens the text from the middle. Ex: "12345678901234567890" -> "1234567...5678901"
 * @param text
 * @param splitLength An optional length for the split. e.g. 12,345,678 becomes if splitLength = 2, 12...78
 * @returns text
 */
export const shortenWithMiddleEllipsis = ({
	text,
	splitLength = 7
}: {
	text: string;
	splitLength?: number;
}): string => {
	// Original min length was 16 to extract split 7
	const minLength = splitLength * 2 + 2;
	return text.length > minLength
		? `${text.slice(0, splitLength)}...${text.slice(-1 * splitLength)}`
		: text;
};

const DATE_FORMAT_OPTIONS: Intl.DateTimeFormatOptions = {
	month: 'short',
	day: 'numeric',
	year: 'numeric'
};

const TIME_FORMAT_OPTIONS: Intl.DateTimeFormatOptions = {
	hour: '2-digit',
	minute: '2-digit',
	hour12: false
};

// Composed from the two halves rather than restated, so a caller that wants only
// one of them cannot drift from the app's date style.
const DATE_TIME_FORMAT_OPTIONS: Intl.DateTimeFormatOptions = {
	...DATE_FORMAT_OPTIONS,
	...TIME_FORMAT_OPTIONS
};

export const formatSecondsToDate = ({
	seconds,
	language,
	formatOptions,
	timeOnly = false
}: {
	seconds: number;
	language?: Languages;
	formatOptions?: Intl.DateTimeFormatOptions;
	timeOnly?: boolean;
}): string => {
	const date = new Date(seconds * 1000);
	return date[timeOnly ? 'toLocaleTimeString' : 'toLocaleDateString'](
		language ?? Languages.ENGLISH,
		nonNullish(formatOptions)
			? {
					...DATE_TIME_FORMAT_OPTIONS,
					...formatOptions,
					...(timeOnly && { day: undefined, month: undefined, year: undefined })
				}
			: DATE_TIME_FORMAT_OPTIONS
	);
};

export const formatNanosecondsToDate = ({
	nanoseconds,
	language
}: {
	nanoseconds: bigint;
	language?: Languages;
}): string => {
	const date = new Date(Number(nanoseconds / NANO_SECONDS_IN_MILLISECOND));
	return date.toLocaleDateString(language ?? Languages.ENGLISH, DATE_TIME_FORMAT_OPTIONS);
};

/**
 * A deadline split into its date and its time, for a sentence that joins the two with
 * a word of its own.
 *
 * One `toLocaleString` call cannot give that sentence what it needs: the separator it
 * puts between the halves belongs to the locale — a comma here, the word "at" there —
 * so a string that wants to say "at" in its own language has to be handed the halves
 * and join them itself.
 *
 * Day and month order is left to the locale rather than fixed, which is the whole
 * point of going through `Intl`. Of the fifteen languages here, twelve lead with the
 * day, three with the year, and English alone with the month.
 */
export const formatNanosecondsToDateAndTime = ({
	nanoseconds,
	language
}: {
	nanoseconds: bigint;
	language?: Languages;
}): { date: string; time: string } => {
	// Not `date`, which is what the field below is called: one of the two would have
	// been read as the other.
	const instant = new Date(Number(nanoseconds / NANO_SECONDS_IN_MILLISECOND));
	const locale = language ?? Languages.ENGLISH;

	return {
		date: instant.toLocaleDateString(locale, DATE_FORMAT_OPTIONS),
		// Seconds are not in `TIME_FORMAT_OPTIONS` and are not wanted here either:
		// this is a deadline days away, so to the second is a precision the reader
		// has no use for and one more thing to read past.
		time: instant.toLocaleTimeString(locale, TIME_FORMAT_OPTIONS)
	};
};

export const formatNanosecondsToTimestamp = (nanoseconds: bigint): number => {
	const date = new Date(Number(nanoseconds / NANO_SECONDS_IN_MILLISECOND));
	return date.getTime();
};

export const formatToShortDateString = ({ date, i18n }: { date: Date; i18n: I18n }): string =>
	date.toLocaleDateString(i18n?.lang ?? Languages.ENGLISH, { month: 'short' });

const getRelativeTimeFormatter = (language?: Languages) =>
	new Intl.RelativeTimeFormat(language ?? Languages.ENGLISH, { numeric: 'auto' });

/** Formats a number of seconds to a normalised date string.
 *
 * If the date is within the same year, it returns the day and month name.
 * If the date is in a different year, it returns the day, month, and year.
 * If the date is within 2 days, it returns a relative time format (today or yesterday).
 * It accepts an optional currentDate parameter to compare the date with. Otherwise, it uses the current date.
 *
 * @param {Object} params - The options object.
 * @param {number} params.seconds - The number of seconds to format.
 * @param {Date} [params.currentDate] - The date to compare with. Defaults to the current date.
 */
export const formatSecondsToNormalizedDate = ({
	seconds,
	currentDate,
	language
}: {
	seconds: number;
	currentDate?: Date;
	language?: Languages;
}): string => {
	const date = new Date(seconds * 1000);
	const today = currentDate ?? new Date();

	// TODO: add additional test suite for the below calculations
	const dateUTC = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
	const todayUTC = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate());
	const daysDifference = Math.ceil((dateUTC - todayUTC) / MILLISECONDS_IN_DAY);

	if (Math.abs(daysDifference) < 2) {
		// TODO: When the method is called many times with the same arguments, it is better to create a Intl.DateTimeFormat object and use its format() method, because a DateTimeFormat object remembers the arguments passed to it and may decide to cache a slice of the database, so future format calls can search for localization strings within a more constrained context.
		return getRelativeTimeFormatter(language).format(daysDifference, 'day');
	}

	// Same year, return day and month name
	if (date.getFullYear() === today.getFullYear()) {
		return date.toLocaleDateString(language ?? Languages.ENGLISH, {
			day: 'numeric',
			month: 'long'
		});
	}

	// Different year, return day, month, and year
	return date.toLocaleDateString(language ?? Languages.ENGLISH, {
		day: 'numeric',
		month: 'long',
		year: 'numeric'
	});
};

/** Formats a timestamp to a day difference.
 *
 * It uses the current date to compare the date with.
 *
 * @param {Object} params - The option object.
 * @param {number} params.timestamp - The timestamp to format.
 * @param {number} params.language - Current language.
 */
export const formatTimestampToDaysDifference = ({
	timestamp,
	language
}: {
	timestamp: number;
	language?: Languages;
}): string => {
	const date = new Date(timestamp);
	const today = new Date();

	const dateUTC = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
	const todayUTC = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate());
	const daysDifference = Math.ceil((dateUTC - todayUTC) / MILLISECONDS_IN_DAY);

	return getRelativeTimeFormatter(language).format(daysDifference, 'day');
};

/** Formats a past nanosecond timestamp as a short narrow relative time
 * (e.g. "20m ago", "3h ago", "2d ago").
 *
 * The largest unit that fits is picked (seconds < 60s, minutes < 60m,
 * hours < 24h, otherwise days). Future timestamps (clock skew) clamp to
 * the current moment to avoid emitting "in X" for a "created at" field.
 */
export const formatNanosecondsToShortRelativeTime = ({
	nanoseconds,
	currentDate,
	language
}: {
	nanoseconds: bigint;
	currentDate?: Date;
	language?: Languages;
}): string => {
	const nowMs = currentDate?.getTime() ?? Date.now();
	const elapsedMs = Math.max(0, nowMs - Number(nanoseconds / NANO_SECONDS_IN_MILLISECOND));

	const formatter = new Intl.RelativeTimeFormat(language ?? Languages.ENGLISH, {
		numeric: 'always',
		style: 'narrow'
	});

	const seconds = Math.floor(elapsedMs / 1000);
	if (seconds < 60) {
		return formatter.format(-seconds, 'second');
	}

	const minutes = Math.floor(seconds / 60);
	if (minutes < 60) {
		return formatter.format(-minutes, 'minute');
	}

	const hours = Math.floor(minutes / 60);
	if (hours < 24) {
		return formatter.format(-hours, 'hour');
	}

	const days = Math.floor(hours / 24);
	return formatter.format(-days, 'day');
};

export const formatCurrency = ({
	value,
	currency,
	exchangeRate: { exchangeRateToUsd, currency: exchangeRateCurrency },
	language,
	notBelowThreshold = false,
	hideSymbol = false,
	normalizeSeparators = false,
	useMinSignificantDigits = false
}: {
	value: number;
	currency: Currency;
	exchangeRate: CurrencyExchangeData;
	language: Languages;
	notBelowThreshold?: boolean;
	hideSymbol?: boolean;
	normalizeSeparators?: boolean;
	useMinSignificantDigits?: boolean;
}): string | undefined => {
	if (currency !== exchangeRateCurrency) {
		// There could be a case where, after a currency switch, the exchange rate is still the one of the old currency, until the worker updates it
		return;
	}

	if (isNullish(exchangeRateToUsd) || exchangeRateToUsd === 0) {
		// If the exchange rate is not available (probably right after a currency switch), we cannot format the currency
		return;
	}

	const locale = USE_NATIVE_CURRENCY_LOCALE[language] ? language : 'en-US';

	const convertedValue = value / exchangeRateToUsd;

	const decimalDigits = getCurrencyDecimalDigits({ currency, language });

	const getSignificantOpts = (): Partial<Intl.NumberFormatOptions> => {
		if (!useMinSignificantDigits) {
			return {};
		}

		// Threshold: 2dp -> 1, 0dp (JPY) -> 100, 3dp -> 0.1, etc.
		const threshold = Math.pow(10, 2 - decimalDigits);

		if (Math.abs(convertedValue) >= threshold) {
			return {};
		}

		// Baseline: 2dp currencies => 4 fraction digits, JPY => 2 fraction digits
		const baselineFractionDigits = decimalDigits + 2;

		// Ensure at least 4 significant digits for very small numbers
		const abs = Math.abs(convertedValue);
		const fractionFor4Sig =
			abs === 0 ? baselineFractionDigits : Math.max(0, -Math.floor(Math.log10(abs)) + (4 - 1));

		const maxFractionDigits = Math.max(baselineFractionDigits, fractionFor4Sig);

		return {
			minimumFractionDigits: baselineFractionDigits,
			maximumFractionDigits: maxFractionDigits
		};
	};

	const significantOpts = getSignificantOpts();

	const currencyFormatter = new Intl.NumberFormat(locale, {
		style: 'currency',
		currency: currency.toUpperCase(),
		...(hideSymbol && { currencyDisplay: 'code' }),
		...significantOpts
	});

	if (notBelowThreshold) {
		const minThreshold = 1 / Math.pow(10, decimalDigits);

		if (Math.abs(convertedValue) < minThreshold) {
			return `< ${currencyFormatter.format(minThreshold)}`;
		}
	}

	const formatted = currencyFormatter
		.format(convertedValue)
		.replace(hideSymbol ? currency.toUpperCase() : '', '')
		.trim();

	if (normalizeSeparators) {
		const parts = currencyFormatter.formatToParts(123456.78);
		const groupSep = parts.find((p) => p.type === 'group')?.value ?? '';
		const decimalSep = parts.find((p) => p.type === 'decimal')?.value ?? '.';

		return (
			formatted
				// Remove group separators (thousands)
				.replaceAll(groupSep, '')
				// Replace the decimal separator with '.'
				.replace(decimalSep, '.')
		);
	}

	if (currency === Currency.CHF) {
		return formatted.replace(/,/g, '’');
	}

	return formatted;
};

export const formatCurrencyAsNumber = ({
	value,
	currency,
	exchangeRate,
	language
}: {
	value: number;
	currency: Currency;
	exchangeRate: CurrencyExchangeData;
	language: Languages;
}): number | undefined => {
	const formatted = formatCurrency({
		value,
		currency,
		exchangeRate,
		language,
		hideSymbol: true,
		normalizeSeparators: true
	});

	if (isNullish(formatted)) {
		return;
	}

	try {
		const number = Number(formatted);

		return isNaN(number) ? undefined : number;
	} catch {
		// In case the formatted string cannot be parsed to a number, we return undefined
	}
};

export const formatStakeApyNumber = (apy: number): string => {
	if (apy === 0) {
		return '0';
	}

	const sign = apy < 0 ? '-' : '';
	const abs = Math.abs(apy);

	if (abs >= 100) {
		return `${sign}${Math.round(abs)}`;
	}

	if (abs >= 10) {
		return `${sign}${(Math.round(abs * 10) / 10).toFixed(1)}`;
	}

	return `${sign}${(Math.round(abs * 100) / 100).toFixed(2)}`;
};

export const format24hChangeInCurrency = ({
	usdChangePct,
	currency,
	exchangeRate: { exchangeRate24hChangeMultiplier, currency: exchangeRateCurrency },
	language
}: {
	usdChangePct: number;
	currency: Currency;
	exchangeRate: CurrencyExchangeData;
	language: Languages;
}): { formattedAbs: string; sign: 'positive' | 'negative' | 'zero' } | undefined => {
	if (currency !== exchangeRateCurrency) {
		// After a currency switch, the exchange rate might still be for the old currency
		return;
	}

	if (isNullish(exchangeRate24hChangeMultiplier) || exchangeRate24hChangeMultiplier === 0) {
		return;
	}

	const locale = USE_NATIVE_CURRENCY_LOCALE[language] ? language : 'en-US';

	const usdMultiplier = 1 + usdChangePct / 100;
	const currencyMultiplier = usdMultiplier / exchangeRate24hChangeMultiplier;
	const currencyChangePct = (currencyMultiplier - 1) * 100;

	const raw = Object.is(currencyChangePct, -0) ? 0 : currencyChangePct;

	const absPct = Math.abs(raw);

	// decimals rule:
	// 1) >= 100% -> 0 decimals
	// 2) >= 10%  -> 1 decimal
	// 3) < 10%   -> 2 decimals
	const fractionDigits = absPct >= 100 ? 0 : absPct >= 10 ? 1 : 2;

	const percentFormatter = new Intl.NumberFormat(locale, {
		style: 'percent',
		signDisplay: 'never',
		minimumFractionDigits: fractionDigits,
		maximumFractionDigits: fractionDigits
	});

	// Decide rounding first, then decide sign from the rounded value
	const roundedAbsPct = Number(absPct.toFixed(fractionDigits));

	// sign (treat -0 as 0)
	const sign: 'positive' | 'negative' | 'zero' =
		roundedAbsPct === 0 ? 'zero' : raw > 0 ? 'positive' : 'negative';

	return {
		formattedAbs: percentFormatter.format(absPct / 100),
		sign
	};
};
