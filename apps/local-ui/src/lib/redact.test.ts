import { describe, expect, it } from "vitest"
import { isSecretKey, REDACTED, redactAttribute, redactUrl, scrubText } from "./redact"
import { formatLogAiPrompt } from "./log-ai-prompt"

const JWT = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U"

describe("isSecretKey", () => {
	it("flags credential keys and headers", () => {
		for (const key of [
			"http.request.header.authorization",
			"http.request.header.cookie",
			"http.response.header.set-cookie",
			"http.request.header.x-api-key",
			"http.request.header.proxy-authorization",
			"auth",
			"user.password",
			"db.password",
			"access_token",
			"refresh_token",
			"stripe.secret",
			"api_key",
			"openai.api-key",
			"apikey",
			"aws.credentials",
			"private_key",
			"session.jwt",
			"webhook.signature",
			"bearer",
		])
			expect(isSecretKey(key), key).toBe(true)
	})

	it("keeps ordinary keys, token counts included", () => {
		for (const key of [
			"http.route",
			"url.path",
			"gen_ai.usage.input_tokens",
			"cache.key",
			"user.id",
			"session.id",
			"author",
			"db.query.text",
		])
			expect(isSecretKey(key), key).toBe(false)
	})
})

describe("redactUrl", () => {
	it("drops userinfo and masks credential params, keeping the rest", () => {
		expect(redactUrl("https://bob:hunter2@api.example.com/v1/x?token=abc123&page=2&sig=zz")).toBe(
			`https://api.example.com/v1/x?token=${REDACTED}&page=2&sig=${REDACTED}`,
		)
		expect(redactUrl("/callback?code=xyz&state=ok&access_token=q")).toBe(
			`/callback?code=${REDACTED}&state=ok&access_token=${REDACTED}`,
		)
		expect(redactUrl("https://example.com/a?Password=p")).toBe(
			`https://example.com/a?Password=${REDACTED}`,
		)
	})
})

describe("scrubText", () => {
	it("masks bearer and basic credentials, JWTs and provider keys", () => {
		const text = [
			"Authorization: Bearer abcdefghijklmnop.qrstu",
			"Basic dXNlcjpwYXNzd29yZA==",
			`jwt ${JWT}`,
			"key sk-proj-ABCDEFGHIJKLMNOPQRSTUV",
			"gh ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123",
			"stripe sk_live_ABCDEFGH1234",
		].join("\n")
		const out = scrubText(text)
		expect(out).toContain(`Bearer ${REDACTED}`)
		expect(out).toContain(`Basic ${REDACTED}`)
		expect(out).not.toContain("eyJhbGci")
		expect(out).not.toContain("sk-proj-ABC")
		expect(out).not.toContain("ghp_ABC")
		expect(out).not.toContain("sk_live_ABC")
	})

	it("masks URLs, bare query params and quoted secret pairs inside text", () => {
		const out = scrubText(
			`fetch https://u:p@x.io/a?token=t1&q=1 failed; retry /b?api_key=k2 {"password": "pw3", "user": "ann"}`,
		)
		expect(out).toContain(`https://x.io/a?token=${REDACTED}&q=1`)
		expect(out).toContain(`/b?api_key=${REDACTED}`)
		expect(out).toContain(`"password": "${REDACTED}"`)
		expect(out).toContain(`"user": "ann"`)
		expect(out).not.toMatch(/t1|k2|pw3|u:p@/)
	})

	it("leaves ordinary text alone", () => {
		const text = "GET /api/me returned 500 after 3 retries (status=500)"
		expect(scrubText(text)).toBe(text)
	})
})

describe("redactAttribute", () => {
	it("blanks a secret key and cleans a URL key", () => {
		expect(redactAttribute("http.request.header.authorization", "Bearer x")).toBe(REDACTED)
		expect(redactAttribute("url.full", "https://a.io/p?token=s3cr3t")).toBe(
			`https://a.io/p?token=${REDACTED}`,
		)
	})
})

describe("formatLogAiPrompt redaction", () => {
	it("never puts a credential on the clipboard", () => {
		const prompt = formatLogAiPrompt({
			timestamp: "2026-12-07 12:00:00.000000000",
			severityText: "ERROR",
			serviceName: "explorer-api",
			body: `upstream call failed with Authorization: Bearer abcdefghijklmnopqrstu and ${JWT}`,
			traceId: "0af7651916cd43dd8448eb211c80319c",
			spanId: "b7ad6b7169203331",
			logAttributes: {
				"exception.message":
					"401 from https://user:pass@billing.example.com/v1/charge?token=tok_live_999&amount=5",
				"exception.stacktrace": `Error: 401 sk-ABCDEFGHIJKLMNOPQRSTUVWX\n    at charge (/app/billing.ts:10:3)`,
				"url.full": "https://billing.example.com/v1/charge?token=tok_live_999&amount=5",
				"http.request.header.authorization": "Bearer abcdefghijklmnopqrstu",
				"http.request.header.cookie": "sid=123",
				"db.query.text":
					"select * from users where api_key = 'k' -- ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123",
				"user.password": "hunter2",
				"custom.note": "retry with token=abc999",
			},
			resourceAttributes: { "service.version": "abc123" },
		})
		for (const secret of [
			"tok_live_999",
			"abcdefghijklmnopqrstu",
			"user:pass",
			"sid=123",
			"hunter2",
			"abc999",
			"sk-ABCDEF",
			"ghp_ABC",
			"eyJhbGci",
		])
			expect(prompt, secret).not.toContain(secret)
		expect(prompt).toContain(
			`- \`url.full\`: \`https://billing.example.com/v1/charge?token=${REDACTED}&amount=5\``,
		)
		expect(prompt).toContain(`- \`user.password\`: \`${REDACTED}\``)
		expect(prompt).toContain(`- \`http.request.header.authorization\`: \`${REDACTED}\``)
		expect(prompt).toContain("at charge (/app/billing.ts:10:3)")
		expect(prompt).toContain("`abc123`")
	})
})
