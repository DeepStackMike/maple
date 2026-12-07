// Data for the AI page (Harbr's fork).
//
// Every query is keyed on the header's environment and project, the page's
// filters and the window (`boundsKey` last, as `windowed` requires). They wait
// for the header's project to resolve, so a page never flashes another
// project's calls.

import { useInfiniteQuery, useQuery, type QueryKey } from "@tanstack/react-query"
import { Effect, Schema } from "effect"
import { runLocalQuery } from "@maple/query-engine/local"
import {
	aiBreakdownQuery,
	aiCallsQuery,
	aiSessionCallsQuery,
	aiSessionsQuery,
	aiSummaryQuery,
	type AiCallCursor,
	type AiCallKind,
	type AiCallRow,
	type AiQuery,
	type AiScope,
	type AiSessionCursor,
	type AiSessionRow,
	type AiSessionSpans,
} from "@maple/query-engine/ch/harbr-ai"
import { AI_PAGE_SIZE, splitPage, type AiFilters } from "../lib/ai-page"
import { localApiBase } from "../lib/constants"
import { projectKey, scopedPlaceholder, scopedQueryFn, type ProjectScope } from "../lib/project-scope"
import { boundsKey, noCursor } from "../lib/query"
import { windowed } from "../lib/query-cache"
import type { TimeBounds } from "../lib/time"

/** Run one of the page's statements and decode its rows. */
export async function runAiQuery<A>(query: AiQuery<A>, signal?: AbortSignal): Promise<ReadonlyArray<A>> {
	const rows = await runLocalQuery(query.sql, localApiBase(), signal)
	return Effect.runPromise(Schema.decodeUnknownEffect(Schema.Array(query.rowSchema))(rows))
}

export interface AiContext {
	readonly bounds: TimeBounds
	readonly environment: string | undefined
	readonly project: ProjectScope
	readonly filters: AiFilters
}

function aiScope(ctx: AiContext): AiScope {
	return {
		startTime: ctx.bounds.startTime,
		endTime: ctx.bounds.endTime,
		environment: ctx.environment,
		services: ctx.project.services,
		...ctx.filters,
	}
}

const keyOf = (ctx: AiContext) => [ctx.environment ?? null, projectKey(ctx.project), ctx.filters] as const

/** The KPI strip. */
export function useAiSummary(ctx: AiContext) {
	return useQuery({
		...windowed(["local", "ai", "summary", ...keyOf(ctx), boundsKey(ctx.bounds)]),
		placeholderData: scopedPlaceholder(ctx.project),
		queryFn: scopedQueryFn(ctx.project, async ({ signal }) => {
			const rows = await runAiQuery(aiSummaryQuery(aiScope(ctx)), signal)
			return rows[0] ?? null
		}),
	})
}

/** By service, by agent and by model, fetched together. */
export function useAiBreakdowns(ctx: AiContext) {
	return useQuery({
		...windowed(["local", "ai", "breakdowns", ...keyOf(ctx), boundsKey(ctx.bounds)]),
		placeholderData: scopedPlaceholder(ctx.project),
		queryFn: scopedQueryFn(ctx.project, async ({ signal }) => {
			const scope = aiScope(ctx)
			const [service, agent, model] = await Promise.all([
				runAiQuery(aiBreakdownQuery(scope, "service"), signal),
				runAiQuery(aiBreakdownQuery(scope, "agent"), signal),
				runAiQuery(aiBreakdownQuery(scope, "model"), signal),
			])
			return { service, agent, model }
		}),
	})
}

interface CallsPage {
	readonly rows: ReadonlyArray<AiCallRow>
	readonly next: AiCallCursor | undefined
}

/** Calls newest first, a page at a time (keyset on Timestamp, SpanId). */
export function useAiCalls(ctx: AiContext, kind: AiCallKind, search: string) {
	return useInfiniteQuery({
		...windowed(["local", "ai", "calls", ...keyOf(ctx), kind, search, boundsKey(ctx.bounds)]),
		initialPageParam: noCursor<AiCallCursor>(),
		placeholderData: scopedPlaceholder(ctx.project),
		getNextPageParam: (last: CallsPage) => last.next,
		queryFn: scopedQueryFn<CallsPage, QueryKey, AiCallCursor | undefined>(
			ctx.project,
			async ({ pageParam, signal }) => {
				const fetched = await runAiQuery(
					aiCallsQuery(aiScope(ctx), { kind, search, cursor: pageParam, limit: AI_PAGE_SIZE + 1 }),
					signal,
				)
				const { rows, hasMore } = splitPage(fetched)
				const last = rows.at(-1)
				return {
					rows,
					next: hasMore && last ? { timestamp: last.timestamp, spanId: last.spanId } : undefined,
				}
			},
		),
	})
}

interface SessionsPage {
	readonly rows: ReadonlyArray<AiSessionRow>
	readonly next: AiSessionCursor | undefined
}

/** Sessions most recently active first, a page at a time (keyset on last activity, session id). */
export function useAiSessions(ctx: AiContext, search: string) {
	return useInfiniteQuery({
		...windowed(["local", "ai", "sessions", ...keyOf(ctx), search, boundsKey(ctx.bounds)]),
		initialPageParam: noCursor<AiSessionCursor>(),
		placeholderData: scopedPlaceholder(ctx.project),
		getNextPageParam: (last: SessionsPage) => last.next,
		queryFn: scopedQueryFn<SessionsPage, QueryKey, AiSessionCursor | undefined>(
			ctx.project,
			async ({ pageParam, signal }) => {
				const fetched = await runAiQuery(
					aiSessionsQuery(aiScope(ctx), { search, cursor: pageParam, limit: AI_PAGE_SIZE + 1 }),
					signal,
				)
				const { rows, hasMore } = splitPage(fetched)
				const last = rows.at(-1)
				return {
					rows,
					next:
						hasMore && last
							? { lastTimestampMs: last.lastTimestampMs, sessionId: last.sessionId }
							: undefined,
				}
			},
		),
	})
}

/** Rows one session shows at most; one more is fetched to know it was cut. */
export const AI_SESSION_SPAN_LIMIT = 500

/**
 * One session's spans in order (its LLM and tool calls, or every AI span),
 * under the header's window, environment and project.
 */
export function useAiSessionCalls(ctx: AiContext, sessionId: string, spans: AiSessionSpans, enabled = true) {
	return useQuery({
		...windowed([
			"local",
			"ai",
			"session-calls",
			ctx.environment ?? null,
			projectKey(ctx.project),
			sessionId,
			spans,
			boundsKey(ctx.bounds),
		]),
		placeholderData: undefined,
		queryFn: scopedQueryFn(
			ctx.project,
			enabled &&
				(async ({ signal }) => {
					const fetched = await runAiQuery(
						aiSessionCallsQuery(aiScope(ctx), sessionId, {
							spans,
							limit: AI_SESSION_SPAN_LIMIT + 1,
						}),
						signal,
					)
					const { rows, hasMore } = splitPage(fetched, AI_SESSION_SPAN_LIMIT)
					return { rows, truncated: hasMore }
				}),
		),
	})
}
