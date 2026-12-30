import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { saveIcon } from '../../../../../scripts/build.tokens.utils';

vi.mock('@dfinity/utils', async () => {
	const mod = await vi.importActual<object>('@dfinity/utils');

	return {
		...mod,
		createAgent: vi.fn()
	};
});

const PNG =
	'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

const svg = ({ inner, attributes = '' }: { inner: string; attributes?: string }): string =>
	`<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"${attributes}>${inner}</svg>`;

describe('build.tokens.utils', () => {
	describe('saveIcon', () => {
		let destDir: string;

		beforeEach(() => {
			destDir = mkdtempSync(join(tmpdir(), 'oisy-icons-'));
		});

		afterEach(() => {
			rmSync(destDir, { recursive: true, force: true });
		});

		const save = ({
			content,
			mime = 'image/svg+xml'
		}: {
			content: string | Buffer;
			mime?: string;
		}): string | undefined =>
			saveIcon({
				logoData: `data:${mime};base64,${Buffer.from(content).toString('base64')}`,
				destDir,
				fileName: 'logo',
				name: 'TOKEN'
			});

		describe('plain SVG drawings', () => {
			it.each([
				{
					description: 'gradients, styles, local references and an embedded raster image',
					content: `<?xml version="1.0" encoding="UTF-8" standalone="no"?>
${svg({
	inner: `<!-- Generator: an editor -->
	<title>Token &amp; logo&#10;</title>
	<defs>
		<linearGradient id="g"><stop offset="0" stop-color="#fff"/></linearGradient>
		<style><![CDATA[ .a { fill: url(#g); } ]]></style>
	</defs>
	<circle id="c" class="a" cx="16" cy="16" r="16" style="stroke:url( '#g' )" data-name="Layer 1"/>
	<use xlink:href="#c"/>
	<a href="#c"><image href="data:image/png;base64,${PNG}" width="1" height="1"/></a>
	<animateTransform attributeName="transform" type="rotate" from="0" to="360" dur="2s"/>`,
	attributes: ' viewBox="0 0 32 32" xml:space="preserve"'
})}`
				},
				{
					description: 'editor metadata',
					content: svg({
						inner: `<sodipodi:namedview id="base" inkscape:zoom="1"/>
	<metadata><rdf:RDF><cc:Work rdf:about=""><dc:format>image/svg+xml</dc:format><dc:type rdf:resource="http://purl.org/dc/dcmitype/StillImage"/></cc:Work></rdf:RDF></metadata>
	<path d="M0 0h1v1z"/>`,
						attributes:
							' xmlns:sodipodi="http://sodipodi.sourceforge.net/DTD/sodipodi-0.dtd" xmlns:inkscape="http://www.inkscape.org/namespaces/inkscape" xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#" xmlns:cc="http://creativecommons.org/ns#" xmlns:dc="http://purl.org/dc/elements/1.1/"'
					})
				},
				{
					description: 'an emoji written as a character reference',
					content: svg({ inner: '<title>Token &#x1F600;</title><path d="M0 0h1v1z"/>' })
				},
				{
					description: 'reference-like text in a CDATA section',
					content: svg({ inner: '<text><![CDATA[&#1; &#160;]]></text><path d="M0 0h1v1z"/>' })
				},
				{
					description: 'reference-like text in a comment',
					content: svg({ inner: '<!-- &#1; &#160; --><path d="M0 0h1v1z"/>' })
				},
				{
					description: 'an element tag in a CDATA section',
					content: svg({ inner: '<text><![CDATA[<script/>]]></text><path d="M0 0h1v1z"/>' })
				},
				{
					description: 'an element tag in a comment',
					content: svg({ inner: '<!-- <script/> --><path d="M0 0h1v1z"/>' })
				},
				{
					description: 'a processing instruction and a document type in a CDATA section',
					content: svg({
						inner: '<text><![CDATA[<?x?><!DOCTYPE svg>]]></text><path d="M0 0h1v1z"/>'
					})
				},
				{
					description: 'a processing instruction and a document type in a comment',
					content: svg({ inner: '<!-- <?x?><!DOCTYPE svg> --><path d="M0 0h1v1z"/>' })
				},
				{
					description: 'an embedded image whose data ends like an event handler',
					content: svg({
						inner:
							'<image href="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAAR0ZVN0/onAAFFZicIAAAAASUVORK5CYII=" width="1" height="1"/>'
					})
				},
				{
					description: 'an attribute value that holds text like an event handler',
					content: svg({ inner: '<rect data-name="a onclick=\'x\'" width="1" height="1"/>' })
				},
				{
					description: 'text like an event handler',
					content: svg({ inner: '<title>onclick="x"</title><path d="M0 0h1v1z"/>' })
				}
			])('writes one with $description unchanged', ({ content }) => {
				expect(save({ content })).toBe('svg');
				expect(readFileSync(join(destDir, 'logo.svg'), 'utf8')).toBe(content);
			});

			it('writes the ICRC logos OISY ships unchanged', () => {
				const shippedDir = join(process.cwd(), 'src/frontend/static/icons/icrc');
				const shipped = readdirSync(shippedDir).filter((file) => file.endsWith('.svg'));

				expect(shipped.length).toBeGreaterThan(0);

				for (const file of shipped) {
					const content = readFileSync(join(shippedDir, file));

					rmSync(join(destDir, 'logo.svg'), { force: true });

					expect(save({ content })).toBe('svg');
					expect(readFileSync(join(destDir, 'logo.svg'))).toEqual(content);
				}
			});
		});

		describe('SVGs that are more than a drawing', () => {
			it.each<{ description: string; content: string | Buffer }>([
				{ description: 'a script', content: svg({ inner: '<script>alert(1)</script>' }) },
				{
					description: 'a prefixed script',
					content: svg({
						inner: '<s:script xmlns:s="http://www.w3.org/2000/svg">alert(1)</s:script>'
					})
				},
				{
					description: 'a script with a non-ASCII prefix',
					content: svg({
						inner: '<ѕ:script xmlns:ѕ="http://www.w3.org/2000/svg">alert(1)</ѕ:script>'
					})
				},
				{
					description: 'a script with a prefix that ends with U+FEFF',
					content: svg({
						inner:
							'<s\uFEFF:script xmlns:s\uFEFF="http://www.w3.org/2000/svg">alert(1)</s\uFEFF:script>'
					})
				},
				{
					description: 'a script with a prefix that ends with U+1680',
					content: svg({
						inner:
							'<s\u1680:script xmlns:s\u1680="http://www.w3.org/2000/svg">alert(1)</s\u1680:script>'
					})
				},
				{
					description: 'an XHTML script',
					content: svg({
						inner: '<h:script xmlns:h="http://www.w3.org/1999/xhtml">alert(1)</h:script>'
					})
				},
				{
					description: 'an event handler',
					content: svg({ inner: '<rect/>', attributes: ' onload="alert(1)"' })
				},
				{
					description: 'an event handler with spaces around the equals sign',
					content: svg({ inner: "<rect onclick = 'alert(1)'/>" })
				},
				{
					description: 'an event handler after text that looks like an attribute',
					content: svg({ inner: '<title>a="</title><rect onclick="alert(1)"/>' })
				},
				{
					description: 'a foreignObject',
					content: svg({ inner: '<foreignObject><p>text</p></foreignObject>' })
				},
				{
					description: 'an embedded frame',
					content: svg({
						inner: '<h:iframe xmlns:h="http://www.w3.org/1999/xhtml" src="https://example.com"/>'
					})
				},
				{
					description: 'a refresh',
					content: svg({
						inner:
							'<h:meta xmlns:h="http://www.w3.org/1999/xhtml" http-equiv="refresh" content="0;url=https://example.com"/>'
					})
				},
				{
					description: 'a script link',
					content: svg({ inner: '<a href="javascript:alert(1)"><rect/></a>' })
				},
				{
					description: 'a script link written with character references',
					content: svg({ inner: '<a xlink:href="&#106;avascript:alert(1)"><rect/></a>' })
				},
				{
					description: 'a link to another site',
					content: svg({ inner: '<a href="https://example.com"><rect/></a>' })
				},
				{
					description: 'an image from another site',
					content: svg({ inner: '<image href="https://example.com/a.png"/>' })
				},
				{
					description: 'an embedded SVG image',
					content: svg({ inner: '<image href="data:image/svg+xml;base64,PHN2Zy8+"/>' })
				},
				{
					description: 'a use of another file',
					content: svg({ inner: '<use href="https://example.com/a.svg#a"/>' })
				},
				{
					description: 'a link that starts with a no-break space',
					content: svg({ inner: '<use href="\u00A0#a"/>' })
				},
				{
					description: 'a link that starts with a no-break space written as a character reference',
					content: svg({ inner: '<use href="&#160;#a"/>' })
				},
				{
					description: 'an animated link',
					content: svg({
						inner: '<a href="#a"><set attributeName="href" to="javascript:alert(1)"/></a>'
					})
				},
				{
					description: 'an animated link written with character references',
					content: svg({
						inner:
							'<a href="#a"><set attributeName="xlink:hr&#101;f" to="javascript:alert(1)"/></a>'
					})
				},
				{
					description: 'a base URL',
					content: svg({
						inner: '<a href="#a"><rect/></a>',
						attributes: ' xml:base="javascript:alert(1)//"'
					})
				},
				{
					description: 'a document type',
					content: `<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd">${svg({ inner: '<rect/>' })}`
				},
				{
					description: 'a document type with an internal subset',
					content: `<!DOCTYPE svg [<!ATTLIST svg onload CDATA "alert(1)">]>${svg({ inner: '<rect/>' })}`
				},
				{
					description: 'a script between comments that read as a document type',
					content: svg({
						inner: `<!-- <!DOCTYPE svg SYSTEM ' --><script>alert(1)</script><!-- '> --><rect/>`
					})
				},
				{
					description: 'a processing instruction',
					content: `<?xml-stylesheet type="text/xsl" href="a.xsl"?>${svg({ inner: '<rect/>' })}`
				},
				{
					description: 'an encoding other than UTF-8',
					content: `<?xml version="1.0" encoding="UTF-16"?>${svg({ inner: '<rect/>' })}`
				},
				{
					description: 'a stylesheet import',
					content: svg({ inner: '<style>@import url(https://example.com/a.css);</style>' })
				},
				{
					description: 'a CSS reference to another site',
					content: svg({ inner: '<rect style="fill:url(https://example.com/a.svg#g)"/>' })
				},
				{
					description: 'a CSS reference written with an escape',
					content: svg({
						inner: '<style>rect { fill: u\\72l(https://example.com/a.svg#g) }</style>'
					})
				},
				{
					description: 'a CSS reference that starts with a no-break space',
					content: svg({ inner: '<rect style="fill:url(\u00A0#g)"/>' })
				},
				{
					description: 'a CSS reference written with a character reference in a CDATA section',
					content: svg({ inner: '<style><![CDATA[rect { fill: url(&#35;g) }]]></style><rect/>' })
				},
				{
					description: 'a CSS reference after a CSS comment that holds a local one',
					content: svg({
						inner: '<style>/*url(#a*/rect{fill:url(https://example.com/a.svg#g)}</style><rect/>'
					})
				},
				{
					description: 'a quoted CSS reference after a CSS comment that holds a local one',
					content: svg({
						inner: '<rect style="/*url(#a*/fill:url(\'https://example.com/a.svg#g\')"/>'
					})
				},
				{
					description: 'an image set',
					content: svg({
						inner: '<rect style="background: image-set(\'https://example.com/a.png\' 1x)"/>'
					})
				},
				{
					description: 'a stylesheet import split by a CDATA section',
					content: svg({
						inner: '<style>@im<![CDATA[port "https://example.com/a.css";]]></style>'
					})
				},
				{
					description: 'a stylesheet import split by a comment',
					content: svg({ inner: '<style>@im<!-- -->port "https://example.com/a.css";</style>' })
				},
				{
					description: 'a stylesheet import split by a child element',
					content: svg({ inner: '<style>@im<x/>port "https://example.com/a.css";</style>' })
				},
				{
					description: 'a stylesheet import split by a child element that holds text',
					content: svg({ inner: '<style>@im<g>x</g>port "https://example.com/a.css";</style>' })
				},
				{
					description: 'a CSS reference split by a CDATA section',
					content: svg({
						inner: '<style>rect { fill: u<![CDATA[rl(https://example.com/a.svg#g) }]]></style>'
					})
				},
				{
					description: 'a stylesheet import split by an element with a > in a quoted value',
					content: svg({
						inner: '<style>@im<g data-name=">"/>port "https://example.com/a.css";</style>'
					})
				},
				{
					description: 'a stylesheet import split by an element with a > in a single-quoted value',
					content: svg({
						inner: "<style>@im<g data-name='>'/>port 'https://example.com/a.css';</style>"
					})
				},
				{
					description: 'a CSS reference split by an element with a > in a quoted value',
					content: svg({
						inner:
							'<style>rect { fill: u<g data-name=">"/>rl(https://example.com/a.svg#g) }</style>'
					})
				},
				{
					description: 'a stylesheet import between CSS comments that hold < and >',
					content: svg({
						inner: '<style><![CDATA[/*<*/]]>@im<x/>port "https://example.com/a.css";/*>*/</style>'
					})
				},
				{
					description: 'a control character written as a character reference',
					content: svg({ inner: '<title>a&#1;b</title>' })
				},
				{
					description: 'a surrogate written as a character reference',
					content: svg({ inner: '<title>a&#xD800;b</title>' })
				},
				{
					description: 'two surrogate references side by side',
					content: svg({ inner: '<title>a&#xD83D;&#xDE00;b</title>' })
				},
				{
					description: 'two surrogate references side by side in decimal',
					content: svg({ inner: '<title>a&#55357;&#56832;b</title>' })
				},
				{
					description: 'a code point beyond Unicode written as a character reference',
					content: svg({ inner: '<title>a&#x110000;b</title>' })
				},
				{
					description: 'the noncharacter U+FFFE',
					content: svg({ inner: '<title>a\uFFFEb</title>' })
				},
				{
					description: 'text that is not UTF-8',
					content: Buffer.concat([
						Buffer.from('<svg>'),
						Buffer.from([0xc0, 0xbc]),
						Buffer.from('</svg>')
					])
				},
				{
					description: 'UTF-16 text',
					content: Buffer.from(svg({ inner: '<script>alert(1)</script>' }), 'utf16le')
				}
			])('does not write one with $description', ({ content }) => {
				expect(save({ content })).toBeUndefined();
				expect(readdirSync(destDir)).toEqual([]);
				expect(console.warn).toHaveBeenCalledWith(
					expect.stringContaining('Refusing the SVG logo for TOKEN')
				);
			});
		});

		it('keeps an existing SVG file as it is', () => {
			const existing = svg({ inner: '<rect/>' });

			writeFileSync(join(destDir, 'logo.svg'), existing);

			expect(save({ content: svg({ inner: '<script>alert(1)</script>' }) })).toBe('svg');
			expect(readFileSync(join(destDir, 'logo.svg'), 'utf8')).toBe(existing);
		});

		it('writes raster logos as they are', () => {
			const content = Buffer.from(PNG, 'base64');

			expect(save({ content, mime: 'image/png' })).toBe('png');
			expect(readFileSync(join(destDir, 'logo.png'))).toEqual(content);
		});

		it.each([
			{
				description: 'a long text',
				content: svg({ inner: `<title>${'a'.repeat(100_000)}</title>` })
			},
			{ description: 'unclosed comments', content: svg({ inner: '<!--'.repeat(100_000) }) },
			{
				description: 'unclosed CDATA sections',
				content: svg({ inner: '<![CDATA['.repeat(100_000) })
			},
			{
				description: 'a long run of local CSS references',
				content: svg({ inner: `<style>${'url(#a'.repeat(100_000)}</style>` })
			}
		])('checks a long SVG logo with $description in under a second', ({ content }) => {
			const start = performance.now();

			expect(save({ content })).toBe('svg');
			expect(performance.now() - start).toBeLessThan(1_000);
		});

		it.each([
			{
				description: 'a long run of U+FEFF',
				content: svg({ inner: `<title>${'\uFEFF'.repeat(100_000)}</title>` })
			},
			{
				description: 'a long run of U+1680',
				content: svg({ inner: `<title>${'\u1680'.repeat(100_000)}</title>` })
			}
		])('refuses a long SVG logo with $description in under a second', ({ content }) => {
			const start = performance.now();

			expect(save({ content })).toBeUndefined();
			expect(performance.now() - start).toBeLessThan(1_000);
		});
	});
});
