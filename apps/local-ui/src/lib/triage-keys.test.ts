import { describe, expect, it } from "vitest"
import { deathTriageKey, feedbackTriageKey, triageKeyParts, triageTime } from "./triage-keys"

// The vectors of harbr-apps-maple `session-ingest/src/fixtures/triage-keys.json`, verbatim: the
// sidecar's tests pin the same ones, so a key built here addresses the row the sidecar stores.
const vectors = {
	"feedback": [
		{
			"in": {
				"sessionId": "sess-1",
				"seq": 12
			},
			"key": "feedback:sess-1:12"
		},
		{
			"in": {
				"sessionId": "sess-1",
				"seq": 12,
				"id": "fb_01HZX"
			},
			"key": "feedback:sess-1:12:fb_01HZX"
		},
		{
			"in": {
				"sessionId": "sess-1",
				"seq": 12,
				"id": "not a plain id"
			},
			"key": "feedback:sess-1:12"
		},
		{
			"in": {
				"sessionId": "a b|c:d",
				"seq": 0,
				"id": ""
			},
			"key": "feedback:a%20b%7Cc%3Ad:0"
		}
	],
	"deaths": [
		{
			"in": {
				"source": "span",
				"kind": "crash",
				"at": "2026-11-30 23:09:43.879000000",
				"service": "reef-mobile",
				"sessionId": "sess-2",
				"seq": 3
			},
			"key": "death:span:reef-mobile:crash:2026-11-30T23%3A09%3A43.879000000|death:row:sess-2:3"
		},
		{
			"in": {
				"source": "span",
				"kind": "cpu_exception",
				"at": "2026-11-30T23:09:43.879Z",
				"service": "reef-mobile",
				"sessionId": "sess-2",
				"seq": null
			},
			"key": "death:span:reef-mobile:cpu_exception:2026-11-30T23%3A09%3A43.879000000"
		},
		{
			"in": {
				"source": "span",
				"kind": "crash",
				"at": "2026-11-30 23:09:43",
				"service": "reef-mobile",
				"sessionId": null,
				"seq": null
			},
			"key": "death:span:reef-mobile:crash:2026-11-30T23%3A09%3A43.000000000"
		},
		{
			"in": {
				"source": "transcript",
				"kind": "unclean_exit",
				"at": "2026-12-01 08:00:00.000",
				"sessionId": "sess-3",
				"seq": 1
			},
			"key": "death:row:sess-3:1"
		}
	],
	"invalid": [
		"",
		"feedback:",
		"other:a:1",
		"feedback:a b:1",
		"feedback:a:1|death:row:a:1",
		"death:row:a:1|death:row:a:1",
		"death:row:a:1|death:row:a:2|death:row:a:3"
	]
} as const

describe("triage keys", () => {
	it("a feedback report is its session and seq, plus its id when it has a plain one", () => {
		for (const vector of vectors.feedback) expect(feedbackTriageKey(vector.in)).toBe(vector.key)
	})

	it("a death is its span (service, kind, time of death), its transcript row, or both", () => {
		for (const vector of vectors.deaths) expect(deathTriageKey(vector.in)).toBe(vector.key)
	})

	it("every key the builders make parses, and names one kind", () => {
		for (const vector of [...vectors.feedback, ...vectors.deaths]) {
			const parsed = triageKeyParts(vector.key)
			expect(parsed?.kind).toBe(vector.key.startsWith("feedback:") ? "feedback" : "death")
			expect(parsed?.parts.join("|")).toBe(vector.key)
		}
		for (const bad of vectors.invalid) expect(triageKeyParts(bad)).toBeNull()
	})

	it("one spelling per instant", () => {
		expect(triageTime("2026-11-30 23:09:43.879000000")).toBe("2026-11-30T23:09:43.879000000")
		expect(triageTime("2026-11-30T23:09:43.879Z")).toBe("2026-11-30T23:09:43.879000000")
	})
})
