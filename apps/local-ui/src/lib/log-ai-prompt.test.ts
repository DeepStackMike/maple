import { describe, expect, it } from "vitest"
import { formatLogAiPrompt, isErrorLog, type AiPromptLog } from "./log-ai-prompt"

const STACK = `TypeError: Cannot read properties of undefined (reading 'id')
    at loadUser (/app/src/users.ts:42:17)
    at async handler (/app/src/routes/me.ts:10:3)`

const log: AiPromptLog = {
	timestamp: "2026-12-07 12:30:29.608000000",
	severityText: "ERROR",
	serviceName: "reef-api",
	body: "request failed",
	traceId: "c5c6b80d0185428a42f0eb588aa16b4d",
	spanId: "1d86213095a33ec0",
	logAttributes: {
		"exception.type": "TypeError",
		"exception.message": "Cannot read properties of undefined (reading 'id')",
		"exception.stacktrace": STACK,
		"http.request.method": "GET",
		"http.route": "/api/me",
		"http.response.status_code": "500",
		"custom.flag": "on",
	},
	resourceAttributes: {
		"service.version": "b0eb03e73a9c20396c7d090c4e2ac0318620ad9c",
		"vcs.ref.head.revision": "b0eb03e73a9c20396c7d090c4e2ac0318620ad9c",
		"deployment.environment.name": "production",
		"service.namespace": "reef",
		"process.runtime.name": "bun",
		"process.runtime.version": "1.3.14",
	},
}

describe("formatLogAiPrompt", () => {
	const text = formatLogAiPrompt(log, { traceUrl: "https://maple.example/#/traces/c5c6" })

	it("states the message, service, version, time, environment and trace", () => {
		expect(text).toContain("## Error in reef-api")
		expect(text).toContain("- **Service:** `reef-api` (namespace `reef`)")
		expect(text).toContain("- **Version:** `b0eb03e73a9c20396c7d090c4e2ac0318620ad9c`")
		expect(text).toContain("- **Time (UTC):** `2026-12-07 12:30:29.608000000`")
		expect(text).toContain("- **Environment:** `production`")
		expect(text).toContain("- **Runtime:** `bun 1.3.14`")
		expect(text).toContain("- **Trace ID:** `c5c6b80d0185428a42f0eb588aa16b4d`")
		expect(text).toContain("- **Span ID:** `1d86213095a33ec0`")
		expect(text).toContain("- **Trace:** https://maple.example/#/traces/c5c6")
		expect(text).toContain("- **Exception type:** `TypeError`")
		expect(text).toContain("### Message\n\n```\nCannot read properties of undefined (reading 'id')\n```")
	})

	it("does not repeat the commit when it is the version", () => {
		expect(text).not.toContain("**Commit:**")
	})

	it("quotes the key attributes first, then the rest, never the stack twice", () => {
		const attrs = text.slice(text.indexOf("### Attributes"), text.indexOf("### Stack trace"))
		expect(attrs).toContain("- `http.request.method`: `GET`")
		expect(attrs).toContain("- `http.route`: `/api/me`")
		expect(attrs).toContain("- `http.response.status_code`: `500`")
		expect(attrs.indexOf("http.route")).toBeLessThan(attrs.indexOf("custom.flag"))
		expect(attrs).not.toContain("exception.stacktrace")
		expect(attrs).not.toContain("exception.message")
	})

	it("includes the stack in a fence and the body when it differs from the message", () => {
		expect(text).toContain(`### Stack trace\n\n\`\`\`\n${STACK}\n\`\`\``)
		expect(text).toContain("### Log body\n\n```\nrequest failed\n```")
	})

	it("says when no stack was recorded, and uses the body as the message", () => {
		const plain = formatLogAiPrompt({
			...log,
			logAttributes: {},
			resourceAttributes: {},
			traceId: "",
			spanId: "",
		})
		expect(plain).toContain("### Message\n\n```\nrequest failed\n```")
		expect(plain).toContain("(none recorded on this log)")
		expect(plain).not.toContain("Trace ID")
		expect(plain).not.toContain("### Log body")
		expect(plain).not.toContain("### Attributes")
	})

	it("keeps a fence intact when the message itself holds backticks", () => {
		const tricky = formatLogAiPrompt({
			...log,
			logAttributes: { "exception.message": "bad ```js\ncode``` here" },
		})
		expect(tricky).toContain("````\nbad ```js\ncode``` here\n````")
	})

	it("quotes an inline value holding a backtick without closing it early", () => {
		const tricky = formatLogAiPrompt({ ...log, logAttributes: { "http.route": "/a`b" } })
		expect(tricky).toContain("- `http.route`: `` /a`b ``")
	})

	it("cuts a very long value with a marker", () => {
		const long = formatLogAiPrompt({ ...log, logAttributes: { "db.statement": "x".repeat(900) } })
		expect(long).toContain("… [400 more characters]")
	})
})

describe("isErrorLog", () => {
	it("is true for error levels, error severity numbers and exceptions", () => {
		expect(isErrorLog({ severityText: "error", logAttributes: {} })).toBe(true)
		expect(isErrorLog({ severityText: "FATAL", logAttributes: {} })).toBe(true)
		expect(isErrorLog({ severityText: "", logAttributes: {} }, 17)).toBe(true)
		expect(isErrorLog({ severityText: "WARN", logAttributes: { "exception.type": "X" } })).toBe(true)
		expect(isErrorLog({ severityText: "WARN", logAttributes: { "error.type": "UpstreamError" } })).toBe(
			true,
		)
		expect(isErrorLog({ severityText: "INFO", logAttributes: {} }, 9)).toBe(false)
	})
})
