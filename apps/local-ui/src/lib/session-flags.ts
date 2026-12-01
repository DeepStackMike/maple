// Session flags (Harbr): feedback, crash, killed, replay kept. The SQL is in
// `packages/query-engine/src/ch/queries/session-flags.ts`; this is the
// vocabulary, the URL param, and the Reports page's merge of death rows and
// exit spans. The ingest sidecar's `maple_reports` does the same merge
// (harbr-apps-maple `session-ingest/src/session-flags.ts`); change both together.

import { CRASH_KINDS, KILL_KINDS, SESSION_FLAGS, type SessionFlag } from "@maple/query-engine/ch"

export { SESSION_FLAGS, type SessionFlag }

export const SESSION_FLAG_LABELS = {
	feedback: "Feedback",
	crash: "Crash",
	killed: "Killed",
	replay: "Replay kept",
} satisfies Record<SessionFlag, string>

export const SESSION_FLAG_DESCRIPTIONS = {
	feedback: "Sent a feedback report (shake or Report this)",
	crash: "Reported a native crash or a fatal JS error from the previous launch",
	killed: "Reported an unclean exit, or a CPU or disk-write kill, from the previous launch",
	replay: "Its replay was kept by a trigger (an error or a report) from the replay buffer",
} satisfies Record<SessionFlag, string>

export const SESSION_FLAG_STYLES = {
	feedback: "bg-sky-500/10 text-sky-600 dark:text-sky-400",
	crash: "bg-severity-error/10 text-severity-error",
	killed: "bg-orange-500/10 text-orange-600 dark:text-orange-400",
	replay: "bg-violet-500/10 text-violet-600 dark:text-violet-300",
} satisfies Record<SessionFlag, string>

export const SESSION_FLAG_DOTS = {
	feedback: "bg-sky-500",
	crash: "bg-severity-error",
	killed: "bg-orange-500",
	replay: "bg-violet-500",
} satisfies Record<SessionFlag, string>

export const asSessionFlag = (name: string): SessionFlag | undefined =>
	SESSION_FLAGS.find((flag) => flag === name)

/** The valid flags in the `flags` hash param (comma-separated), in display order. */
export function sessionFlagsFromParam(param: string | null | undefined): Array<SessionFlag> {
	if (!param) return []
	const names = new Set(param.split(","))
	return SESSION_FLAGS.filter((flag) => names.has(flag))
}

/** The `flags` param for a selection, or `null` to drop it from the URL. */
export const sessionFlagsToParam = (flags: ReadonlyArray<string>): string | null => {
	const valid = SESSION_FLAGS.filter((flag) => flags.includes(flag))
	return valid.length > 0 ? valid.join(",") : null
}

/** What one session's marks say. */
export interface SessionFlags {
	readonly feedback: boolean
	readonly crash: boolean
	readonly killed: boolean
	/** `error` | `feedback` (what triggered it), or null. */
	readonly replay: string | null
}

export const NO_FLAGS: SessionFlags = { feedback: false, crash: false, killed: false, replay: null }

export const flagCategoryOf = (kind: string): "crash" | "killed" | undefined =>
	(CRASH_KINDS as ReadonlyArray<string>).includes(kind)
		? "crash"
		: (KILL_KINDS as ReadonlyArray<string>).includes(kind)
			? "killed"
			: undefined

/** The flags of one session, from its marks row and its exit-span kinds. */
export function sessionFlagsOf(
	marks:
		| { feedback: number | string; crash: number | string; killed: number | string; replay: string }
		| undefined,
	spanKinds: ReadonlyArray<string> = [],
): SessionFlags {
	return {
		feedback: Number(marks?.feedback ?? 0) > 0,
		crash: Number(marks?.crash ?? 0) > 0 || spanKinds.some((kind) => flagCategoryOf(kind) === "crash"),
		killed: Number(marks?.killed ?? 0) > 0 || spanKinds.some((kind) => flagCategoryOf(kind) === "killed"),
		replay: marks?.replay ? marks.replay : null,
	}
}

export const flagsShown = (flags: SessionFlags): Array<SessionFlag> =>
	SESSION_FLAGS.filter((flag) => (flag === "replay" ? flags.replay !== null : flags[flag]))

// ---------------------------------------------------------------------------
// Deaths: one item per death, from transcript rows and exit spans
// ---------------------------------------------------------------------------

export interface DeathRow {
	readonly sessionId: string
	readonly seq: number
	readonly at: string
	readonly kind: string
	readonly message: string
}

export interface DeathSpanGroup {
	readonly service: string
	readonly environment: string
	readonly kind: string
	readonly at: string
	readonly sessions: ReadonlyArray<string>
	readonly traceId: string
	readonly version: string
	readonly attributes: Readonly<Record<string, string>>
}

export interface Death {
	readonly category: "crash" | "killed"
	readonly kind: string
	/** When the app died (a span), else when it was reported (a transcript row). */
	readonly at: string
	readonly source: "span" | "transcript"
	readonly sessionId: string | null
	readonly seq: number | null
	readonly summary: string
	readonly service?: string
	readonly environment?: string
	readonly version?: string
	readonly traceId?: string
	readonly alsoReportedIn?: ReadonlyArray<string>
}

const spanSummary = (g: DeathSpanGroup): string => {
	const a = g.attributes
	const detail = [
		a["reef.exit.exception"] ?? a["conch.exception.type"],
		a["reef.exit.signal"] ?? a["conch.exception.signal"],
		a["reef.exit.termination"],
		a["reef.exit.activity"] ? `during ${a["reef.exit.activity"]}` : undefined,
		a["reef.exit.state"] ? `state ${a["reef.exit.state"]}` : undefined,
	]
		.filter((part) => part !== undefined && part !== "")
		.join(" ")
	return detail ? `${g.kind}: ${detail}` : g.kind
}

/**
 * One item per death. A span group (the same death re-sent on later launches is
 * one group) takes the transcript row of its kind in a session it was reported
 * in; a row left over is a death whose span never arrived.
 */
export function mergeDeaths(
	rows: ReadonlyArray<DeathRow>,
	spans: ReadonlyArray<DeathSpanGroup>,
): Array<Death> {
	const buckets = new Map<string, Array<DeathRow>>()
	for (const row of [...rows].sort((a, b) => a.seq - b.seq)) {
		if (!flagCategoryOf(row.kind)) continue
		const key = `${row.sessionId}\u0000${row.kind}`
		buckets.set(key, [...(buckets.get(key) ?? []), row])
	}
	const out: Array<Death> = []
	for (const group of [...spans].sort((a, b) => (a.at < b.at ? -1 : 1))) {
		const category = flagCategoryOf(group.kind)
		if (!category) continue
		const sessions = group.sessions.filter((id) => id !== "")
		let matched: DeathRow | undefined
		for (const id of sessions) {
			const bucket = buckets.get(`${id}\u0000${group.kind}`)
			if (bucket && bucket.length > 0) {
				matched = bucket.shift()
				break
			}
		}
		const sessionId = matched?.sessionId ?? sessions[0] ?? null
		const death: Death = {
			category,
			kind: group.kind,
			at: group.at,
			source: "span",
			sessionId,
			seq: matched?.seq ?? null,
			summary: spanSummary(group),
			service: group.service,
			environment: group.environment,
			version: group.attributes["reef.exit.build"] || group.version || undefined,
			traceId: group.traceId || undefined,
		}
		out.push(
			sessions.length > 1
				? { ...death, alsoReportedIn: sessions.filter((id) => id !== sessionId) }
				: death,
		)
	}
	for (const bucket of buckets.values()) {
		for (const row of bucket) {
			out.push({
				category: flagCategoryOf(row.kind)!,
				kind: row.kind,
				at: row.at,
				source: "transcript",
				sessionId: row.sessionId,
				seq: row.seq,
				summary: (row.message.split("\n")[0] ?? "").replace(/^(NativeExit|JsFatal): /, ""),
			})
		}
	}
	return out.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0))
}

/** An `https:` screenshot link from a feedback event, if it carries one. */
export function screenshotUrlOf(attributes: Readonly<Record<string, string>>): string | null {
	for (const key of ["screenshot_url", "screenshotUrl", "screenshot"]) {
		const value = attributes[key]
		if (value !== undefined && /^https:\/\/[^\s"'<>]+$/.test(value)) return value
	}
	return null
}

/**
 * Screenshot URLs the dashboard may load by itself (thumbnail, viewer). Anything else stays a plain
 * "Open in new tab" link. Reports come from ingest keys, which ship in apps and are public, so a
 * forged `screenshot_url` must not make an admin's browser fetch an arbitrary address on open: the
 * Reef gate's cookie is `SameSite=None` on `.sndng.co`, so an auto-loaded image there is a signed-in
 * GET. Add an app's own screenshot route here, as narrowly as Reef's.
 */
const INLINE_SCREENSHOT_URLS: ReadonlyArray<RegExp> = [
	/^https:\/\/reef\.sndng\.co\/api\/admin\/feedback\/[A-Za-z0-9-]{1,64}\/screenshot$/,
]

/** Whether the dashboard may load this screenshot URL in the page (see `INLINE_SCREENSHOT_URLS`). */
export function screenshotLoadsInline(url: string): boolean {
	return INLINE_SCREENSHOT_URLS.some((pattern) => pattern.test(url))
}

/** A warehouse `Map(String, String)` as JSON, or `{}` (the shared span-tree parser). */
export { parseAttributes } from "@maple/ui/lib/span-tree"
