// Triage keys (Harbr): the stable identity of a feedback report and of a crash
// or kill, under which its triage state (new, seen, done, a note) is stored.
//
// This file exists twice, byte for byte: harbr-apps-maple
// `session-ingest/src/triage-keys.ts` (the sidecar: the store, `maple_reports`,
// `maple_triage_report`) and the dashboard fork's
// `apps/local-ui/src/lib/triage-keys.ts` (the Reports page). Change one, copy it
// to the other; `triage-keys.test.ts` in both pins the same vectors.
//
//   feedback:<sessionId>:<seq>[:<id>]       a `feedback.report` row, with its `id` attribute when it has one
//   death:span:<service>:<kind>:<at>        a death an exit span dates: what `mergeDeaths` groups by
//   death:row:<sessionId>:<seq>             a death known only from its transcript row
//
// Each component is percent-encoded, so a key never holds a space, a `|` or a
// stray `:`. A death seen both ways has two identities, and which one a reader
// sees depends on its window: the span is dated at the death, the row at the
// next launch, so one can fall out of a window before the other. Its key names
// both, the span first, joined by `|`. A write stores the state under each; a
// read takes the first that has any. So `key` is an address to pass back as
// given, not something to parse.

export const TRIAGE_KINDS = ["feedback", "death"] as const
export type TriageKind = (typeof TRIAGE_KINDS)[number]

export const TRIAGE_STATUSES = ["new", "seen", "done"] as const
export type TriageStatus = (typeof TRIAGE_STATUSES)[number]

export const TRIAGE_NOTE_MAX = 2000
/** Longest single identity; a key holds at most two. */
export const TRIAGE_KEY_MAX = 400

const part = (value: string | number): string => encodeURIComponent(String(value))

/** A report's own `id` attribute, when it is short and plain enough to be part of a key. */
const reportId = (id: string | null | undefined): string =>
	typeof id === "string" && /^[A-Za-z0-9._-]{1,64}$/.test(id) ? id : ""

/**
 * The warehouse's `2026-11-30 23:09:43.879` (any number of fraction digits) or an
 * ISO time, as `2026-11-30T23:09:43.879000000`: one spelling per instant.
 */
export function triageTime(at: string): string {
	const match = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})(?:\.(\d{1,9}))?/.exec(at.trim())
	if (!match) return at.trim()
	return `${match[1]}T${match[2]}.${(match[3] ?? "").padEnd(9, "0")}`
}

export function feedbackTriageKey(report: {
	readonly sessionId: string
	readonly seq: number
	readonly id?: string | null
}): string {
	const id = reportId(report.id)
	return `feedback:${part(report.sessionId)}:${part(report.seq)}${id ? `:${id}` : ""}`
}

/** For one item of `mergeDeaths`. */
export function deathTriageKey(death: {
	readonly source: "span" | "transcript"
	readonly kind: string
	readonly at: string
	readonly service?: string
	readonly sessionId: string | null
	readonly seq: number | null
}): string {
	const row =
		death.sessionId !== null && death.seq !== null
			? `death:row:${part(death.sessionId)}:${part(death.seq)}`
			: ""
	if (death.source !== "span") return row
	const span = `death:span:${part(death.service ?? "")}:${part(death.kind)}:${part(triageTime(death.at))}`
	return row ? `${span}|${row}` : span
}

const IDENTITY = /^(feedback|death):[A-Za-z0-9._~!*'()%:-]+$/

/** The identities a key names (one, or two for a death seen as a span and a row), or null when it is not a key. */
export function triageKeyParts(key: unknown): { kind: TriageKind; parts: Array<string> } | null {
	if (typeof key !== "string") return null
	const parts = key.split("|")
	if (parts.length === 0 || parts.length > 2 || new Set(parts).size !== parts.length) return null
	let kind: TriageKind | undefined
	for (const identity of parts) {
		const match = identity.length <= TRIAGE_KEY_MAX ? IDENTITY.exec(identity) : null
		if (!match) return null
		const found = match[1] as TriageKind
		if (kind !== undefined && kind !== found) return null
		kind = found
	}
	return kind === undefined ? null : { kind, parts }
}

export const asTriageStatus = (value: unknown): TriageStatus | undefined =>
	TRIAGE_STATUSES.find((status) => status === value)
