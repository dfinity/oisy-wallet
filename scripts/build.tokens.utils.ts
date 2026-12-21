import type { EnvIcrcTokenMetadataWithIcon } from '$env/types/env-icrc-token';
import type { LedgerCanisterIdText } from '$icp/types/canister';
import { createAgent, fromDefinedNullable, isNullish, nonNullish } from '@dfinity/utils';
import {
	IcrcLedgerCanister,
	fromCandidAccount,
	mapTokenMetadata,
	type IcrcAccount,
	type IcrcTokenMetadataResponse
} from '@icp-sdk/canisters/ledger/icrc';
import { AnonymousIdentity, type HttpAgent } from '@icp-sdk/core/agent';
import { Principal } from '@icp-sdk/core/principal';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const agent: HttpAgent = await createAgent({
	identity: new AnonymousIdentity(),
	host: 'https://icp-api.io'
});

const getMetadata = async (ledgerCanisterId: Principal): Promise<IcrcTokenMetadataResponse> => {
	const { metadata } = IcrcLedgerCanister.create({
		agent,
		canisterId: ledgerCanisterId
	});

	return await metadata({ certified: true });
};

export const loadMetadata = async (
	ledgerCanisterId: LedgerCanisterIdText
): Promise<EnvIcrcTokenMetadataWithIcon | undefined> => {
	const metadata = await getMetadata(Principal.from(ledgerCanisterId));

	return mapTokenMetadata(metadata);
};

export const getIndexPrincipal = async (
	ledgerCanisterId: LedgerCanisterIdText
): Promise<Principal | undefined> => {
	const { getIndexPrincipal } = IcrcLedgerCanister.create({
		agent,
		canisterId: Principal.from(ledgerCanisterId)
	});

	try {
		return await getIndexPrincipal({ certified: true });
	} catch (_: unknown) {
		// This method is just to get the index principal if the token supports the method `icrc106_get_index_principal`.
		// So if it fails, we do not really care and consider it as not supported.
	}
};

export const getMintingAccount = async (
	ledgerCanisterId: LedgerCanisterIdText
): Promise<IcrcAccount | undefined> => {
	const { getMintingAccount } = IcrcLedgerCanister.create({
		agent,
		canisterId: Principal.from(ledgerCanisterId)
	});

	try {
		const account = await getMintingAccount({ certified: true });

		return fromCandidAccount(fromDefinedNullable(account));
	} catch (_: unknown) {
		// This method is just to get the minting account.
		// So if it fails, we do not really care and consider it as non-existent.
	}
};

const MIME_TO_EXT: Record<string, string> = {
	'image/svg+xml': 'svg',
	'image/png': 'png',
	'image/jpeg': 'jpg',
	'image/jpg': 'jpg',
	'image/webp': 'webp',
	'image/gif': 'gif'
};

// XML names may use any letter, including non-ASCII ones, so they are matched loosely. A name ends
// only at XML's own whitespace: `\s` also matches U+1680 and U+FEFF, which XML names may contain.
const XML_NAME_CHAR = `[^ \\t\\r\\n<>/=:"'!?]`;
const XML_NAME = `${XML_NAME_CHAR}+`;

// Elements that run scripts, embed other documents or navigate, in any namespace.
const ACTIVE_SVG_ELEMENTS = [
	'script',
	'foreignobject',
	'handler',
	'listener',
	'iframe',
	'frame',
	'object',
	'embed',
	'applet',
	'portal',
	'link',
	'meta',
	'base',
	'form'
];

// Attributes that load or point to other documents, or change how links resolve. A drawing needs
// only `href`, and only to point inside the file or to an embedded raster image.
const LINK_SVG_ATTRIBUTES = [
	'src',
	'srcdoc',
	'srcset',
	'action',
	'formaction',
	'data',
	'codebase',
	'archive',
	'background',
	'poster',
	'ping',
	'base',
	'http-equiv'
];

const EMBEDDED_RASTER_IMAGE = /^data:image\/(?:png|jpe?g|gif|webp);base64,[a-z0-9+/=\s]*$/i;

const XML_NAMED_REFERENCES: Record<string, string> = {
	lt: '<',
	gt: '>',
	amp: '&',
	quot: '"',
	apos: "'"
};

const decodeXmlReferences = (text: string): string =>
	text.replace(
		/<!--[\s\S]*?(?:-->|$)|<!\[CDATA\[[\s\S]*?(?:\]\]>|$)|&(?:#x([0-9a-f]+)|#(\d+)|([a-z]+));/gi,
		(reference: string, hex?: string, decimal?: string, named?: string) => {
			if (reference.startsWith('<')) {
				return reference;
			}

			if (nonNullish(named)) {
				return XML_NAMED_REFERENCES[named.toLowerCase()] ?? reference;
			}

			const codePoint = nonNullish(hex) ? parseInt(hex, 16) : Number(decimal);
			const isSurrogate = codePoint >= 0xd800 && codePoint <= 0xdfff;

			// A surrogate or a code point beyond Unicode becomes U+FFFF, which XML does not allow
			// either: two surrogates side by side would otherwise decode to one valid character.
			return codePoint <= 0x10ffff && !isSurrogate ? String.fromCodePoint(codePoint) : '\uFFFF';
		}
	);

const isLocalOrEmbedded = (url: string): boolean =>
	url.startsWith('#') || EMBEDDED_RASTER_IMAGE.test(url);

/**
 * Returns what makes an SVG more than a plain drawing, or undefined if it is one: no scripts or
 * event handlers, no other documents, and nothing loaded from outside the file. Whatever the check
 * cannot read with certainty counts as more than a drawing.
 */
const findActiveSvgContent = (buffer: Buffer): string | undefined => {
	let svg: string;

	try {
		svg = new TextDecoder('utf-8', { fatal: true }).decode(buffer);
	} catch (_: unknown) {
		return 'text that is not UTF-8';
	}

	const decoded = decodeXmlReferences(svg);

	// XML allows tab, LF, CR and the characters from U+0020 up, except surrogates, U+FFFE and U+FFFF.
	// Any other character, also written as a character reference, keeps the logo from rendering.
	// eslint-disable-next-line no-control-regex
	if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uD800-\uDFFF\uFFFE\uFFFF]/u.test(decoded)) {
		return 'a character that XML does not allow';
	}

	// XML, URLs and CSS take only space, tab, CR and LF as whitespace, while `\s` and `trim()` also
	// skip other spaces such as U+00A0: a reference that starts with one would look local here and
	// point to another file in a browser.
	if (/[^\S \t\r\n]/.test(decoded)) {
		return 'a space other than space, tab, CR or LF';
	}

	const body = svg.replace(
		/^<\?xml\s+version\s*=\s*(["'])1\.0\1(?:\s+encoding\s*=\s*(["'])utf-8\2)?(?:\s+standalone\s*=\s*(["'])(?:yes|no)\3)?\s*\?>/i,
		''
	);

	if (body.includes('<?')) {
		return 'a processing instruction';
	}

	// A document type declaration can define entities and default attributes that do not appear in
	// the markup.
	if (/<!(?!--|\[CDATA\[)/.test(body)) {
		return 'a document type declaration';
	}

	const markup = body.replace(/<!--[\s\S]*?(?:-->|$)|<!\[CDATA\[[\s\S]*?(?:\]\]>|$)/g, '');

	for (const [, element] of markup.matchAll(new RegExp(`<(?:${XML_NAME}:)?(${XML_NAME})`, 'g'))) {
		if (ACTIVE_SVG_ELEMENTS.includes(element.toLowerCase())) {
			return `a <${element}> element`;
		}
	}

	// The browser reads a `<style>` element's CSS without the text of elements inside it, while the
	// joined text below keeps that text: `@im<g>x</g>port` is `@import` to the browser and `@imxport`
	// there. A start tag ends at the first `>` outside its quoted values; one that ends with `/>` has
	// no content.
	if (
		new RegExp(
			`<(?:${XML_NAME}:)?style(?:[ \\t\\r\\n](?:[^"'<>]|"[^"]*"|'[^']*')*)?(?<!/)>[^<]*<(?!/)`,
			'i'
		).test(markup)
	) {
		return 'an element inside a <style> element';
	}

	// The CSS of a `<style>` element is its child text joined together, so a comment, a CDATA marker
	// or a child element can split a keyword in the markup. The checks read the markup, for attribute
	// values, and the text as an XML parser joins it: text kept with its character references decoded,
	// CDATA content kept as it is, comments and tags dropped. A tag ends at the first `>` outside its
	// quoted attribute values. The text is collected in one scan: stripping the markup repeatedly
	// would also remove text that the parser keeps. An unclosed comment or CDATA section runs to the
	// end of the file, so its end is searched for once. The same scan collects the tags.
	let joinedText = '';
	const tags: string[] = [];

	for (const [, cdata, tag, text] of body.matchAll(
		/<!--[\s\S]*?(?:-->|$)|<!\[CDATA\[([\s\S]*?)(?:\]\]>|$)|<((?:[^"'<>]|"[^"]*"|'[^']*')*)>|([^<]+)/g
	)) {
		if (nonNullish(tag)) {
			tags.push(tag);
		}

		joinedText += cdata ?? decodeXmlReferences(text ?? '');
	}

	// Attributes are read only inside tags, each quoted value as a whole, so text that only looks like
	// an attribute, in a value or outside any tag, is not taken for one. A name is matched only where
	// it starts: trying every position inside long text would take quadratic time. For the same
	// reason, only XML's own whitespace may surround `=`: `\s` also matches name characters such as
	// U+FEFF.
	const attributePattern = new RegExp(
		`"[^"]*"|'[^']*'|(?<!${XML_NAME_CHAR})(?:${XML_NAME}:)?(${XML_NAME})[ \\t\\r\\n]*=[ \\t\\r\\n]*(?:"([^"]*)"|'([^']*)')`,
		'g'
	);

	const attributes = tags.flatMap((tag) =>
		[...tag.matchAll(attributePattern)].filter(([, name]) => nonNullish(name))
	);

	for (const [, name, doubleQuoted, singleQuoted] of attributes) {
		const value = decodeXmlReferences(doubleQuoted ?? singleQuoted ?? '').trim();

		const attribute = name.toLowerCase();

		if (attribute.startsWith('on') || LINK_SVG_ATTRIBUTES.includes(attribute)) {
			return `the ${name} attribute`;
		}

		if (attribute === 'href' && !isLocalOrEmbedded(value)) {
			return 'a link outside the file';
		}

		if (attribute === 'attributename' && /href|^on/i.test(value)) {
			return 'an animation of a link or an event handler';
		}
	}

	for (const css of [decodeXmlReferences(body), joinedText]) {
		// CSS escapes can spell any function or keyword.
		if (css.includes('\\')) {
			return 'a backslash';
		}

		if (/@import|image-set\s*\(/i.test(css)) {
			return 'a stylesheet or image loaded from outside the file';
		}

		// Each `url(` is checked on its own, its address read in a lookahead: a consumed address
		// could run on into the next `url(` and hide it, as after `/*url(#a*/`. Ending the address
		// at `(`, which an unquoted one cannot hold, keeps the scan linear.
		for (const [, url] of css.matchAll(/url\((?=\s*["']?\s*([^"'()\s]*))/gi)) {
			if (!isLocalOrEmbedded(url)) {
				return 'a reference outside the file';
			}
		}
	}
};

/**
 * Saves an icon from a base64-encoded data URI (SVG, PNG, JPEG, WebP, GIF) to the
 * given directory. Returns the file extension on success, or undefined if the
 * data URI is invalid, not base64-encoded, has an unsupported MIME type, or is a new
 * SVG that is more than a plain drawing. An existing file is kept as it is.
 */
export const saveIcon = ({
	logoData,
	destDir,
	fileName,
	name
}: {
	logoData: string;
	destDir: string;
	fileName: string;
	name: string;
}): string | undefined => {
	const mimeMatch = logoData.match(/^data:([^;]+);base64,/);

	if (isNullish(mimeMatch)) {
		console.error(`Invalid or non-base64 data URI for ${name}: ${logoData.substring(0, 60)}...`);

		return;
	}

	const [, mime] = mimeMatch;

	const ext = MIME_TO_EXT[mime];

	if (isNullish(ext)) {
		console.warn(`Unsupported image MIME type for ${name}: ${mime}`);

		return;
	}

	if (!existsSync(destDir)) {
		mkdirSync(destDir, { recursive: true });
	}

	const filePath = join(destDir, `${fileName}.${ext}`);

	const [, encodedStr] = logoData.split(',');

	const buffer = Buffer.from(encodedStr, 'base64');

	if (ext === 'svg' && !existsSync(filePath)) {
		const activeContent = findActiveSvgContent(buffer);

		if (nonNullish(activeContent)) {
			console.warn(`Refusing the SVG logo for ${name}: it contains ${activeContent}`);

			return;
		}
	}

	try {
		writeFileSync(filePath, buffer, { flag: 'wx' });
	} catch (err: unknown) {
		if (typeof err === 'object' && err !== null && 'code' in err && err.code === 'EEXIST') {
			// File already exists
			return ext;
		}

		throw err;
	}

	return ext;
};
