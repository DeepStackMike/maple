import { useQuery } from "@tanstack/react-query"
import { CH } from "@maple/query-engine"
import type {
	ReportEventOutput,
	ReportSessionOutput,
	ReportSpanOutput,
	SessionExitKindsOutput,
	SessionFlagMarksOutput,
} from "@maple/query-engine/ch"
import { boundsKey, executeLocalCompiledQuery, localParams } from "@/lib/query"
import { projectKey, scopedPlaceholder, scopedQueryFn, type ProjectScope } from "../lib/project-scope"
import {
	mergeDeaths,
	NO_FLAGS,
	parseAttributes,
	screenshotUrlOf,
	sessionFlagsOf,
	type Death,
	type SessionFlags,
} from "../lib/session-flags"
import type { TimeBounds } from "../lib/time"
import { windowed } from "../lib/query-cache"
import { useInternalTrafficFilter } from "./use-internal-traffic"

export interface SessionMarks {
	readonly flags: SessionFlags
	/** The newest transcript row, for the idle rule. */
	readonly lastEventAt: string | undefined
}

export const NO_MARKS: SessionMarks = { flags: NO_FLAGS, lastEventAt: undefined }

/**
 * Flags and last transcript activity of the given sessions (a loaded list page,
 * or one session), by SessionId. Two small reads: `session_events` is sorted by
 * SessionId, and the exit spans are bounded to the window and a week before it.
 */
export function useSessionMarks(sessionIds: ReadonlyArray<string>, bounds: TimeBounds) {
	const ids = [...new Set(sessionIds)].sort()
	return useQuery<ReadonlyMap<string, SessionMarks>>({
		queryKey: ["local", "session-marks", ids, boundsKey(bounds)],
		enabled: ids.length > 0,
		staleTime: 30_000,
		placeholderData: (previous) => previous,
		queryFn: async ({ signal }) => {
			const params = localParams(bounds)
			const [marks, kinds] = await Promise.all([
				executeLocalCompiledQuery<SessionFlagMarksOutput>(
					CH.compile(CH.sessionFlagMarksQuery(ids), params),
					signal,
				),
				executeLocalCompiledQuery<SessionExitKindsOutput>(
					CH.compile(CH.sessionExitKindsQuery(ids), params),
					signal,
				),
			])
			const byId = new Map<string, SessionMarks>()
			const kindsById = new Map(kinds.map((row) => [row.sessionId, row.kinds]))
			for (const id of ids) {
				const row = marks.find((mark) => mark.sessionId === id)
				byId.set(id, {
					flags: sessionFlagsOf(row, kindsById.get(id)),
					lastEventAt: row?.lastEventAt || undefined,
				})
			}
			return byId
		},
	})
}

export interface FeedbackReport {
	readonly at: string
	readonly sessionId: string
	readonly seq: number
	/** The report's own `id` attribute, when the app sends one: part of its triage key. */
	readonly reportId: string
	readonly text: string
	readonly category: string
	readonly route: string
	readonly build: string
	readonly trigger: string
	/** `"yes"` when the phone attached one; `screenshotUrl` only when the event carries a link. */
	readonly screenshot: string
	readonly screenshotUrl: string | null
	readonly error: string
	readonly service: string
	readonly environment: string
	readonly internal: boolean
	readonly userId: string
	readonly traceIds: ReadonlyArray<string>
	readonly replay: string | null
}

export interface DeathReport extends Death {
	readonly internal: boolean | null
	readonly traceIds: ReadonlyArray<string>
}

export interface Reports {
	readonly feedback: ReadonlyArray<FeedbackReport>
	readonly deaths: ReadonlyArray<DeathReport>
	/** A read stopped at `REPORT_ROW_LIMIT`: the window holds older rows the page does not list. */
	readonly truncated: boolean
}

/** Rows per read. The page filters, groups and counts what it loaded, so it says when this was hit. */
export const REPORT_ROW_LIMIT = 2000

const EMPTY_REPORTS: Reports = { feedback: [], deaths: [], truncated: false }

/**
 * The Reports page: feedback reports, crashes and kills of the sessions that
 * started in the window, under the project, environment and internal-traffic
 * scopes the Sessions list uses.
 */
export function useLocalReports(bounds: TimeBounds, project: ProjectScope, environment: string | undefined) {
	const internalTraffic = useInternalTrafficFilter()
	const placeholder = scopedPlaceholder(project)
	return useQuery<Reports>({
		...windowed([
			"local",
			"reports",
			environment ?? null,
			internalTraffic ?? null,
			projectKey(project),
			boundsKey(bounds),
		]),
		staleTime: 30_000,
		queryFn: scopedQueryFn(project, async ({ signal }) => {
			const params = localParams(bounds)
			const scope = { services: project.services, environment, internalTraffic }
			const [events, spans] = await Promise.all([
				executeLocalCompiledQuery<ReportEventOutput>(
					CH.compile(CH.reportEventsQuery({ ...scope, limit: REPORT_ROW_LIMIT }), params),
					signal,
				),
				executeLocalCompiledQuery<ReportSpanOutput>(
					CH.compile(CH.reportSpansQuery({ ...scope, limit: REPORT_ROW_LIMIT }), params),
					signal,
				),
			])
			const ids = [
				...new Set([...events.map((row) => row.sessionId), ...spans.flatMap((row) => row.sessions)]),
			].filter((id) => id !== "")
			const sessionRows =
				ids.length === 0
					? []
					: await executeLocalCompiledQuery<ReportSessionOutput>(
							CH.compile(CH.reportSessionsQuery(ids.slice(0, REPORT_ROW_LIMIT)), params),
							signal,
						)
			const sessions = new Map(sessionRows.map((row) => [row.sessionId, row]))
			const replays = new Map<string, string>()
			for (const row of events) {
				if (row.type === "custom" && row.message === CH.REPLAY_TRIGGER) {
					replays.set(
						row.sessionId,
						parseAttributes(row.attributes)[CH.REPLAY_TRIGGER] || "unknown",
					)
				}
			}
			const feedback = events
				.filter((row) => row.type === "custom" && row.message === CH.FEEDBACK_EVENT)
				.map((row): FeedbackReport => {
					const attrs = parseAttributes(row.attributes)
					const session = sessions.get(row.sessionId)
					return {
						at: row.at,
						sessionId: row.sessionId,
						seq: Number(row.seq),
						reportId: attrs.id ?? "",
						text: attrs.text ?? "",
						category: attrs.category ?? "",
						route: attrs.route ?? "",
						build: attrs.build ?? "",
						trigger: attrs.trigger ?? "",
						screenshot: attrs.screenshot ?? "",
						screenshotUrl: screenshotUrlOf(attrs),
						error: attrs.error ?? "",
						service: session?.serviceName ?? "",
						environment: session?.environment ?? "",
						internal: Number(session?.internal ?? 0) === 1,
						userId: row.userId || session?.userId || "",
						traceIds: session?.traceIds ?? [],
						replay: replays.get(row.sessionId) ?? null,
					}
				})
			const deaths = mergeDeaths(
				events
					.filter((row) => row.type === "error" && row.kind !== "")
					.map((row) => ({
						sessionId: row.sessionId,
						seq: Number(row.seq),
						at: row.at,
						kind: row.kind,
						message: row.message,
					})),
				spans.map((row) => ({ ...row, attributes: parseAttributes(row.attributes) })),
			).map((death): DeathReport => {
				const session = death.sessionId ? sessions.get(death.sessionId) : undefined
				return {
					...death,
					service: death.service ?? session?.serviceName,
					environment: death.environment ?? session?.environment,
					internal: session ? Number(session.internal) === 1 : null,
					traceIds: session?.traceIds ?? [],
				}
			})
			return {
				feedback,
				deaths,
				truncated: events.length >= REPORT_ROW_LIMIT || spans.length >= REPORT_ROW_LIMIT,
			}
		}),
		placeholderData: (previous, previousQuery) => placeholder(previous, previousQuery) ?? EMPTY_REPORTS,
	})
}
