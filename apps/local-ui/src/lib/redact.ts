// Harbr: secret scrubbing for text that leaves the dashboard (the log sheet's
// "Copy as AI prompt", pasted into an external LLM). Best effort by design: a
// key that names a secret loses its value, URLs lose userinfo and credential
// query params, and well-known token shapes are masked wherever they appear.

export const REDACTED = "[redacted]"

/** Key segments (split on `.`, `_`, `-`) that name a secret. */
const SECRET_SEGMENTS = new Set([
	"auth",
	"authorization",
	"token",
	"secret",
	"password",
	"passwd",
	"pwd",
	"cookie",
	"cookies",
	"credential",
	"credentials",
	"jwt",
	"bearer",
	"signature",
	"apikey",
	"privatekey",
])

/** Two-segment spellings (`api_key`, `private-key`, `set-cookie`, `x-api-key`). */
const SECRET_PAIRS = [
	["api", "key"],
	["private", "key"],
	["set", "cookie"],
	["access", "key"],
	["client", "secret"],
] as const

/** `http.request.header.authorization`, `http.response.header.set-cookie` and the like. */
const SECRET_HEADER =
	/^http\.(request|response)\.header\.(authorization|cookie|set-cookie|x-api-key|proxy-authorization)$/i

/** True for an attribute key whose value is a credential. */
export function isSecretKey(key: string): boolean {
	if (SECRET_HEADER.test(key)) return true
	const segments = key
		.toLowerCase()
		.split(/[._\-\s]+/)
		.filter(Boolean)
	if (segments.some((segment) => SECRET_SEGMENTS.has(segment))) return true
	return segments.some((segment, i) =>
		SECRET_PAIRS.some(([a, b]) => segment === a && segments[i + 1] === b),
	)
}

/** Query params whose value is a credential. */
const SECRET_PARAMS = new Set([
	"token",
	"access_token",
	"refresh_token",
	"id_token",
	"code",
	"key",
	"api_key",
	"apikey",
	"sig",
	"signature",
	"auth",
	"password",
	"secret",
	"client_secret",
	"x-amz-signature",
	"x-amz-credential",
	"x-amz-security-token",
])

/** A URL with userinfo removed and credential query params masked. Unparseable text is scrubbed as text. */
export function redactUrl(value: string): string {
	const query = (search: string) =>
		search.replace(/([?&])([^=&#\s]+)=([^&#\s]*)/g, (match, sep: string, name: string) =>
			SECRET_PARAMS.has(decodeSafe(name).toLowerCase()) ? `${sep}${name}=${REDACTED}` : match,
		)
	// scheme://user:pass@host → scheme://host
	const withoutUserinfo = value.replace(/^([a-z][a-z0-9+.-]*:\/\/)[^/?#@\s]*@/i, "$1")
	return query(withoutUserinfo)
}

function decodeSafe(value: string): string {
	try {
		return decodeURIComponent(value)
	} catch {
		return value
	}
}

/** Token shapes masked anywhere in free text: bearer and basic credentials, JWTs, provider keys. */
const TOKEN_PATTERNS: ReadonlyArray<readonly [RegExp, string]> = [
	[/\b(Bearer)\s+[A-Za-z0-9._~+/=-]{8,}/gi, `$1 ${REDACTED}`],
	[/\b(Basic)\s+[A-Za-z0-9+/=]{8,}/g, `$1 ${REDACTED}`],
	[/\beyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]*/g, "[redacted-jwt]"],
	[/\bsk-[A-Za-z0-9_-]{16,}/g, "[redacted-key]"],
	[/\b(sk|pk|rk)_(live|test)_[A-Za-z0-9]{8,}/g, "[redacted-key]"],
	[/\bgh[pousr]_[A-Za-z0-9]{20,}/g, "[redacted-key]"],
	[/\bgithub_pat_[A-Za-z0-9_]{20,}/g, "[redacted-key]"],
	[/\bxox[abprs]-[A-Za-z0-9-]{10,}/g, "[redacted-key]"],
	[/\bAKIA[0-9A-Z]{16}\b/g, "[redacted-key]"],
	[/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, "[redacted-private-key]"],
]

/** Free text (a message, a body, a stack) with credentials masked, URLs included. */
export function scrubText(text: string): string {
	let out = text.replace(/\b[a-z][a-z0-9+.-]*:\/\/[^\s"'<>`]+/gi, (url) => redactUrl(url))
	// Credential query params outside a full URL (`/path?token=…`, `token=…&x=1`).
	out = out.replace(/(^|[?&\s])([A-Za-z0-9_.-]+)=([^&\s"'`]+)/g, (match, sep: string, name: string) =>
		SECRET_PARAMS.has(name.toLowerCase()) || isSecretKey(name) ? `${sep}${name}=${REDACTED}` : match,
	)
	// `"password": "…"` / `secret: …` pairs inside JSON or prose.
	out = out.replace(
		/(["']?)([A-Za-z0-9_.-]+)\1(\s*[:=]\s*)(["'])([^"']*)\4/g,
		(match, q: string, name: string, sep: string, vq: string) =>
			isSecretKey(name) ? `${q}${name}${q}${sep}${vq}${REDACTED}${vq}` : match,
	)
	for (const [pattern, replacement] of TOKEN_PATTERNS) out = out.replace(pattern, replacement)
	return out
}

/** Attribute keys whose value is a URL (or a URL's query). */
const URL_KEYS = new Set(["url.full", "http.url", "http.target", "url.query", "url.original", "server.url"])

/** One attribute's value as it may leave the dashboard. */
export function redactAttribute(key: string, value: string): string {
	if (isSecretKey(key)) return REDACTED
	return scrubText(URL_KEYS.has(key) ? redactUrl(value) : value)
}
