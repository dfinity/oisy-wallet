import { CONFUSABLES } from '$lib/constants/confusables.constants';
import { nonNullish, notEmptyString } from '@dfinity/utils';

// Accents, invisible characters and spaces: none of them is something a reader tells apart at a
// glance.
const UNSEEN = /[\p{M}\p{Default_Ignorable_Code_Point}\s]/gu;

/**
 * The form a text takes once every character is replaced by the Latin letter or digit it looks like,
 * per Unicode's list of lookalike characters (UTS #39), and accents, invisible characters, spaces and
 * case are dropped. Two texts with the same key look alike: `USDC`, for example, and `USDC` with a
 * Cyrillic C (U+0421) in place of the last letter, or in full-width letters.
 *
 * The case is lowered last, because the list maps some letters in one case only (`I` to `l`, `m` to
 * `rn`), so two texts that differ only in case can get different keys. `findLookalike` covers that.
 */
export const toLookalikeKey = (text: string): string =>
	[...text.normalize('NFD').replace(UNSEEN, '')]
		.map((char) => CONFUSABLES[char] ?? char)
		.join('')
		.normalize('NFKC')
		.toLowerCase();

// The ways a reader can take one character, each as a key: as written and in lower case, since
// case alone never makes two labels different, while a lookalike such as a capital I for a
// lowercase l only shows in the case it is written in. In NFKC form and lower case, for a
// mathematical capital, which has no lower case of its own: there its I reads as an i, not only as
// the l the list maps it to. And mapped once more, for a character that only turns into a letter
// with a lookalike after the mapping: a circled m (NFKC) or a mathematical capital M (lower case)
// becomes an m, which maps to rn.
const toReadings = (char: string): string[] => [
	...new Set([
		toLookalikeKey(char),
		toLookalikeKey(char.toLowerCase()),
		toLookalikeKey(char.normalize('NFKC').toLowerCase()),
		toLookalikeKey(toLookalikeKey(char))
	])
];

// Labels repeat the same few characters, so the readings of each are worked out once.
const readingsByChar = new Map<string, string[]>();

const readingsOf = (char: string): string[] => {
	const known = readingsByChar.get(char);

	if (nonNullish(known)) {
		return known;
	}

	const readings = toReadings(char);
	readingsByChar.set(char, readings);

	return readings;
};

// A label as the readings of each character a reader sees in it.
const toSlots = (label: string): string[][] =>
	[...label.normalize('NFD').replace(UNSEEN, '')].map(readingsOf);

// How far two labels have been read: the characters of `a` and of `b` read so far, the text one has
// spelled beyond the other, and whether that one is `a`.
type Position = [number, number, string, boolean];

// Where reading one more character can lead, from a position.
const nextPositions = ({
	a,
	b,
	at: [i, j, rest, aAhead]
}: {
	a: string[][];
	b: string[][];
	at: Position;
}): Position[] => {
	// Level: the label with characters left reads on, and the other has to catch up.
	if (rest === '') {
		if (i < a.length) {
			return a[i].map((reading): Position => [i + 1, j, reading, true]);
		}

		return j < b.length ? b[j].map((reading): Position => [i, j + 1, reading, false]) : [];
	}

	// The label behind reads its next character, which has to agree with the rest.
	const [slots, k] = aAhead ? [b, j] : [a, i];
	const [nextI, nextJ] = aAhead ? [i, j + 1] : [i + 1, j];

	if (k === slots.length) {
		return [];
	}

	return slots[k].flatMap((reading): Position[] =>
		rest.startsWith(reading)
			? [[nextI, nextJ, rest.slice(reading.length), aAhead]]
			: reading.startsWith(rest)
				? [[nextI, nextJ, reading.slice(rest.length), !aAhead]]
				: []
	);
};

/**
 * Whether one reading per character spells the same text in both labels. Each character is read on
 * its own, so a label can take an l for one I and an i for the next. A reading can be longer than
 * one letter (m reads as rn), so the label that has spelled more keeps the rest, which the other
 * has to match next.
 */
const spellAlike = ({ a, b }: { a: string[][]; b: string[][] }): boolean => {
	const open: Position[] = [[0, 0, '', true]];
	const seen = new Set<string>();

	for (let at = open.pop(); nonNullish(at); at = open.pop()) {
		const [i, j, rest, aAhead] = at;

		if (rest === '' && i === a.length && j === b.length) {
			return true;
		}

		const key = `${i} ${j} ${aAhead} ${rest}`;

		if (!seen.has(key)) {
			seen.add(key);
			open.push(...nextPositions({ a, b, at }));
		}
	}

	return false;
};

interface Labels {
	symbol: string;
	name: string;
}

// The symbol and name OISY shows for a token in place of its ledger's own, where it has one.
interface ShownLabels {
	oisySymbol?: { oisySymbol: string };
	oisyName?: { oisyName: string };
}

/**
 * The first of `among` whose symbol or name, its ledger's own or the one OISY shows, looks like the
 * symbol or name of `token`, if any.
 */
export const findLookalike = <T extends Labels & ShownLabels>({
	token: { symbol, name },
	among
}: {
	token: Partial<Labels>;
	among: readonly T[];
}): T | undefined => {
	const own = [symbol, name]
		.filter(notEmptyString)
		.map(toSlots)
		.filter(({ length }) => length > 0);

	if (own.length === 0) {
		return undefined;
	}

	return among.find(({ symbol, name, oisySymbol, oisyName }) =>
		[symbol, name, oisySymbol?.oisySymbol, oisyName?.oisyName].some((label) => {
			if (!notEmptyString(label)) {
				return false;
			}

			const b = toSlots(label);

			return b.length > 0 && own.some((a) => spellAlike({ a, b }));
		})
	);
};
