const STRIP_WITH_CONTENT_TAGS = ['script', 'style', 'noscript', 'iframe', 'object', 'embed', 'svg'];
const STRIP_TAG_ONLY = ['form', 'input', 'button', 'textarea', 'select', 'meta', 'link', 'base'];

function isSafeUrl(raw: string): boolean {
	const trimmed = raw.trim().replace(/[\u0000-\u0020]+/g, '');
	if (!trimmed) return false;
	if (trimmed.startsWith('#') || trimmed.startsWith('/') || trimmed.startsWith('./') || trimmed.startsWith('../')) {
		return true;
	}
	const colon = trimmed.indexOf(':');
	if (colon === -1) return true;
	const scheme = trimmed.slice(0, colon).toLowerCase();
	return scheme === 'http' || scheme === 'https' || scheme === 'mailto';
}

/**
 * Lightweight HTML sanitizer for Ari-rendered README markup.
 * Removes executable/embedded tags, inline event handlers, and unsafe URL schemes.
 */
export function sanitizeHtml(html: string): string {
	let output = html;

	for (const tag of STRIP_WITH_CONTENT_TAGS) {
		const pair = new RegExp(`<${tag}\\b[^>]*>[\\s\\S]*?<\\/${tag}>`, 'gi');
		const single = new RegExp(`<${tag}\\b[^>]*\\/?>`, 'gi');
		output = output.replace(pair, '').replace(single, '');
	}

	for (const tag of STRIP_TAG_ONLY) {
		const re = new RegExp(`<\\/?${tag}\\b[^>]*>`, 'gi');
		output = output.replace(re, '');
	}

	// Remove inline event handlers (on*="...", on*='...', on*=value).
	output = output.replace(/\s+on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '');

	// Neutralize unsafe href/src/xlink:href schemes.
	output = output.replace(
		/\s+(href|src|xlink:href)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi,
		(_match, attr: string, dq?: string, sq?: string, bare?: string) => {
			const val = dq ?? sq ?? bare ?? '';
			if (!isSafeUrl(val)) return '';
			const escaped = val.replace(/"/g, '&quot;');
			return ` ${attr}="${escaped}"`;
		}
	);

	// Ensure external links open safely in a new tab.
	output = output.replace(/<a\b([^>]*)>/gi, (match, attrs: string) => {
		if (!/\bhref=/i.test(attrs)) return match;
		let next = attrs;
		if (!/\btarget=/i.test(next)) next += ' target="_blank"';
		if (!/\brel=/i.test(next)) next += ' rel="noopener noreferrer"';
		return `<a${next}>`;
	});

	return output;
}
