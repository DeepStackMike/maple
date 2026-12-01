// Session flags: what a session's transcript and spans say happened to it.
//
// Harbr's fork. Four flags, each a read over `session_events` (and, for deaths,
// the exit spans Reef's `modules/app-exit` records), keyed by SessionId:
//
//   feedback  a `custom` event named `feedback.report`
//   crash     an `error` row `NativeExit: crash…` or `JsFatal: …`, or an exit span
//             (`app.diagnostic` / `app.js_error`) of kind `crash` / `js_fatal`
//   killed    an `error` row `NativeExit: unclean_exit | cpu_exception | disk_write…`,
//             or an exit span (`app.unclean_exit` / `app.diagnostic`) of one of those kinds
//   replay    the ingest sidecar's `maple.session.replay_trigger` marker (`error` | `feedback`)
//
// The sidecar's `maple_reports` and `maple_sessions` read the same definitions
// (harbr-apps-maple `session-ingest/src/session-flags.ts`); change both together.
//
// A native death is reported on the app's NEXT launch, so `crash` and `killed`
// mark the session that reported it. Its exit span is dated when the app died,
// which is before that session began: span reads reach back
// `EXIT_SPAN_LOOKBACK_SECONDS` before the window.
//
// Nothing is stored: the list filter is a SessionId semi-join (like
// `internalTrafficCondition`), the sidebar counts are facet branches, and a page's
// badges come from `sessionFlagMarksQuery` over that page's ids.

import * as CH from "@maple-dev/effect-orm/expr"
import * as T from "@maple-dev/effect-orm/clickhouse"
import { from, inSubquery, param } from "@maple-dev/effect-orm/clickhouse"
import { SessionEvents, SessionReplays, Traces, orgIdParam, utcSecondsParam } from "../tables"
import { resourceEnvLabel, servicesIn } from "./environment"
import { internalTrafficCondition, type InternalTrafficMode } from "./internal-traffic"

export const SESSION_FLAGS = ["feedback", "crash", "killed", "replay"] as const
export type SessionFlag = (typeof SESSION_FLAGS)[number]

export const CRASH_KINDS = ["crash", "js_fatal"] as const
export const KILL_KINDS = ["unclean_exit", "cpu_exception", "disk_write"] as const
export const EXIT_KINDS = [...CRASH_KINDS, ...KILL_KINDS] as const

export const FEEDBACK_EVENT = "feedback.report"
export const REPLAY_TRIGGER = "maple.session.replay_trigger"
export const EXIT_SPAN_NAMES = ["app.diagnostic", "app.unclean_exit", "app.js_error"] as const

/** How far before the window an exit span may be dated (a report waits for the next launch). */
export const EXIT_SPAN_LOOKBACK_SECONDS = 7 * 86_400

const quoted = (values: ReadonlyArray<string>) => values.map((v) => `'${v}'`).join(", ")

/** Each flag over unqualified `session_events` columns. Constant SQL: no input reaches it. */
export const FLAG_EVENT_SQL = {
	feedback: `(Type = 'custom' AND Message = '${FEEDBACK_EVENT}')`,
	crash: `(Type = 'error' AND (match(Message, '^NativeExit: crash(:|$)') OR startsWith(Message, 'JsFatal: ')))`,
	killed: `(Type = 'error' AND match(Message, '^NativeExit: (${KILL_KINDS.join("|")})(:|$)'))`,
	replay: `(Type = 'custom' AND Message = '${REPLAY_TRIGGER}')`,
} as const satisfies Record<SessionFlag, string>

/** A death row's kind: `crash`, `unclean_exit`…; a `JsFatal: …` row is `js_fatal`. */
export const EXIT_KIND_SQL = `if(startsWith(Message, 'JsFatal: '), 'js_fatal', extract(Message, '^NativeExit: ([a-z_]+)'))`

/** An exit span's kind: Reef's `reef.exit.kind`, or Conch's `conch.diagnostic.kind`. */
export const SPAN_KIND_SQL = `multiIf(SpanAttributes['reef.exit.kind'] != '', SpanAttributes['reef.exit.kind'], SpanAttributes['conch.diagnostic.kind'])`
const spanKindIn = (kinds: ReadonlyArray<string>) =>
	CH.rawCond(`SpanName IN (${quoted(EXIT_SPAN_NAMES)}) AND ${SPAN_KIND_SQL} IN (${quoted(kinds)})`)

const spanSessionId = CH.rawExpr("SpanAttributes['session.id']", T.string)

/** Exit spans dated from a week before the window to its end. */
const exitSpanWindow = ($: { Timestamp: CH.Expr<any> }) => [
	$.Timestamp.gte(CH.intervalSub(CH.toDateTime(utcSecondsParam("startTime")), EXIT_SPAN_LOOKBACK_SECONDS)),
	$.Timestamp.lte(param.dateTime("endTime")),
]

/** SessionIds with an event of `flag`, from the window's start on. */
function eventSessions(flag: SessionFlag) {
	return from(SessionEvents)
		.select(($) => ({ SessionId: $.SessionId }))
		.where(($) => [
			$.OrgId.eq(orgIdParam),
			$.Timestamp.gte(param.dateTime("startTime")),
			CH.rawCond(FLAG_EVENT_SQL[flag]),
		])
}

/** SessionIds an exit span of these kinds was reported in. */
function spanSessions(kinds: ReadonlyArray<string>) {
	return from(Traces)
		.select(() => ({ SessionId: spanSessionId }))
		.where(($) => [
			$.OrgId.eq(orgIdParam),
			...exitSpanWindow($),
			spanKindIn(kinds),
			spanSessionId.neq(""),
		])
}

/** The session carries `flag`. */
export function sessionFlagCondition(sessionId: CH.Expr<string>, flag: SessionFlag): CH.Condition {
	const byEvent = inSubquery(sessionId, eventSessions(flag))
	if (flag === "crash") return byEvent.or(inSubquery(sessionId, spanSessions(CRASH_KINDS)))
	if (flag === "killed") return byEvent.or(inSubquery(sessionId, spanSessions(KILL_KINDS)))
	return byEvent
}

/** Any of `flags`, or `undefined` for none selected. */
export function sessionFlagsCondition(
	sessionId: CH.Expr<string>,
	flags: ReadonlyArray<SessionFlag> | undefined,
): CH.Condition | undefined {
	if (flags === undefined || flags.length === 0) return undefined
	return flags.map((flag) => sessionFlagCondition(sessionId, flag)).reduce((a, b) => a.or(b))
}

// ---------------------------------------------------------------------------
// A page's badges
// ---------------------------------------------------------------------------

export interface SessionFlagMarksOutput {
	readonly sessionId: string
	/** The newest transcript row: React Native's heartbeat lags its transcript. */
	readonly lastEventAt: string
	readonly feedback: number
	readonly crash: number
	readonly killed: number
	/** `error` | `feedback`, or `''` when no replay was kept by a trigger. */
	readonly replay: string
}

/** Flags and last activity of the given sessions, one row each. `session_events` is sorted by SessionId, so this reads only them. */
export function sessionFlagMarksQuery(sessionIds: ReadonlyArray<string>) {
	const countOf = (sql: string) => CH.rawExpr(`countIf(${sql})`, T.uint64)
	return from(SessionEvents)
		.select(($) => ({
			sessionId: $.SessionId,
			lastEventAt: CH.rawExpr("toString(max(Timestamp))", T.string),
			feedback: countOf(FLAG_EVENT_SQL.feedback),
			crash: countOf(FLAG_EVENT_SQL.crash),
			killed: countOf(FLAG_EVENT_SQL.killed),
			replay: CH.rawExpr(`anyIf(Attributes['${REPLAY_TRIGGER}'], ${FLAG_EVENT_SQL.replay})`, T.string),
		}))
		.where(($) => [
			$.OrgId.eq(orgIdParam),
			$.Timestamp.gte(param.dateTime("startTime")),
			sessionIds.length === 0 ? CH.rawCond("0") : CH.inList($.SessionId, sessionIds),
		])
		.groupBy("sessionId")
		.format("JSON")
}

export interface SessionExitKindsOutput {
	readonly sessionId: string
	readonly kinds: ReadonlyArray<string>
}

/** Exit-span kinds reported in each of the given sessions. */
export function sessionExitKindsQuery(sessionIds: ReadonlyArray<string>) {
	return from(Traces)
		.select(() => ({
			sessionId: spanSessionId,
			kinds: CH.rawExpr(`groupUniqArray(${SPAN_KIND_SQL})`, T.array(T.string)),
		}))
		.where(($) => [
			$.OrgId.eq(orgIdParam),
			...exitSpanWindow($),
			spanKindIn(EXIT_KINDS),
			sessionIds.length === 0 ? CH.rawCond("0") : CH.inList(spanSessionId, sessionIds),
		])
		.groupBy("sessionId")
		.format("JSON")
}

// ---------------------------------------------------------------------------
// The Reports page
// ---------------------------------------------------------------------------

export interface SessionScopeOpts {
	/** The header's project, as its services. An empty list matches nothing. */
	readonly services?: readonly string[]
	readonly environment?: string
	readonly internalTraffic?: InternalTrafficMode
}

/** Sessions that started in the window, under the page-wide scopes. */
function scopedSessions(opts: SessionScopeOpts) {
	return from(SessionReplays)
		.select(($) => ({ SessionId: $.SessionId }))
		.where(($) => [
			$.OrgId.eq(orgIdParam),
			$.StartTime.gte(param.dateTime("startTime")),
			$.StartTime.lte(param.dateTime("endTime")),
			servicesIn($.ServiceName, opts.services),
			CH.when(opts.environment, (v: string) => resourceEnvLabel($.ResourceAttributes).eq(v)),
			internalTrafficCondition($.SessionId, opts.internalTraffic),
		])
}

export interface ReportEventOutput {
	readonly sessionId: string
	readonly seq: number
	readonly at: string
	readonly type: string
	readonly message: string
	/** `Map(String, String)` as JSON. */
	readonly attributes: string
	readonly kind: string
	readonly userId: string
}

/** Feedback reports, death rows and replay markers of the sessions in scope, newest first. */
export function reportEventsQuery(opts: SessionScopeOpts & { readonly limit?: number }) {
	return from(SessionEvents)
		.select(($) => ({
			sessionId: $.SessionId,
			seq: $.Seq,
			at: CH.rawExpr("toString(Timestamp)", T.string),
			type: $.Type,
			message: $.Message,
			attributes: CH.toJSONString($.Attributes),
			kind: CH.rawExpr(EXIT_KIND_SQL, T.string),
			userId: $.UserId,
		}))
		.where(($) => [
			$.OrgId.eq(orgIdParam),
			$.Timestamp.gte(param.dateTime("startTime")),
			CH.rawCond(
				`(${FLAG_EVENT_SQL.feedback} OR ${FLAG_EVENT_SQL.crash} OR ${FLAG_EVENT_SQL.killed} OR ${FLAG_EVENT_SQL.replay})`,
			),
			inSubquery($.SessionId, scopedSessions(opts)),
		])
		.orderBy(["at", "desc"])
		.limit(opts.limit ?? 1000)
		.format("JSON")
}

export interface ReportSpanOutput {
	readonly service: string
	readonly environment: string
	readonly kind: string
	readonly at: string
	readonly sessions: ReadonlyArray<string>
	readonly traceId: string
	readonly version: string
	/** The span's `reef.exit.*` / `conch.*` attributes, as JSON. */
	readonly attributes: string
}

/**
 * Exit spans, one row per death: the same death re-sent on later launches has the
 * same service, kind and timestamp. Kept when it was reported in a session in
 * scope, or (a span with no `session.id`) when it is dated in the window and its
 * service is in the project; such a span cannot be placed by traffic, so it shows
 * only under "All traffic".
 */
export function reportSpansQuery(opts: SessionScopeOpts & { readonly limit?: number }) {
	return from(Traces)
		.select(($) => ({
			service: $.ServiceName,
			environment: resourceEnvLabel($.ResourceAttributes),
			kind: CH.rawExpr(SPAN_KIND_SQL, T.string),
			at: CH.rawExpr("toString(Timestamp)", T.string),
			sessions: CH.rawExpr("groupUniqArray(SpanAttributes['session.id'])", T.array(T.string)),
			traceId: CH.rawExpr("any(TraceId)", T.string),
			version: CH.rawExpr("any(ResourceAttributes['service.version'])", T.string),
			attributes: CH.rawExpr(
				"toJSONString(any(mapFilter((k, v) -> startsWith(k, 'reef.exit.') OR startsWith(k, 'conch.'), SpanAttributes)))",
				T.string,
			),
		}))
		.where(($) => [
			$.OrgId.eq(orgIdParam),
			...exitSpanWindow($),
			spanKindIn(EXIT_KINDS),
			servicesIn($.ServiceName, opts.services),
			CH.when(opts.environment, (v: string) => resourceEnvLabel($.ResourceAttributes).eq(v)),
			inSubquery(spanSessionId, scopedSessions(opts)).or(
				opts.internalTraffic === undefined
					? spanSessionId.eq("").and($.Timestamp.gte(param.dateTime("startTime")))
					: CH.rawCond("0"),
			),
		])
		.groupBy("service", "environment", "kind", "at")
		.orderBy(["at", "desc"])
		.limit(opts.limit ?? 1000)
		.format("JSON")
}

export interface ReportSessionOutput {
	readonly sessionId: string
	readonly serviceName: string
	readonly environment: string
	readonly internal: number
	readonly userId: string
	readonly traceIds: ReadonlyArray<string>
}

/** Service, environment, traffic and trace ids of the given sessions. */
export function reportSessionsQuery(sessionIds: ReadonlyArray<string>) {
	return from(SessionReplays)
		.select(($) => ({
			sessionId: $.SessionId,
			serviceName: CH.argMax($.ServiceName, $.Version),
			environment: CH.argMax(resourceEnvLabel($.ResourceAttributes), $.Version),
			internal: CH.rawExpr("max(ResourceAttributes['harbr.traffic'] = 'internal')", T.uint8),
			userId: CH.argMax($.UserId, $.Version),
			traceIds: CH.rawExpr("arraySlice(argMax(TraceIds, Version), 1, 10)", T.array(T.string)),
		}))
		.where(($) => [
			$.OrgId.eq(orgIdParam),
			sessionIds.length === 0 ? CH.rawCond("0") : CH.inList($.SessionId, sessionIds),
		])
		.groupBy("sessionId")
		.format("JSON")
}
