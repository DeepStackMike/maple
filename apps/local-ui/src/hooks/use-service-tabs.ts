// Data for the service page's API and Dependencies tabs (Harbr's fork).
//
// Every query is keyed on the service, the header's environment and project,
// the health-check toggle where it applies, and the window (`boundsKey` last,
// as `windowed` requires). A service outside the header's project reads as
// nothing: the queries do not run and the tab says why.

import { skipToken, useQuery } from "@tanstack/react-query"
import { Effect, Schema } from "effect"
import { runLocalQuery } from "@maple/query-engine/local"
import {
	serviceApiTotalsQuery,
	serviceDbQueriesQuery,
	serviceDbQuerySpansQuery,
	serviceEndpointBreakdownQuery,
	serviceEndpointDistributionQuery,
	serviceEndpointSlowestQuery,
	serviceEndpointStatusClassesQuery,
	serviceEndpointsQuery,
	serviceExternalEdgesQuery,
	type DbQueryRef,
	type ServiceTabsQuery,
	type ServiceTabsScope,
} from "@maple/query-engine/ch/harbr-service-tabs"
import { localApiBase } from "../lib/constants"
import { healthCheckPatterns } from "../lib/health-checks"
import { projectKey, scopedPlaceholder, type ProjectScope } from "../lib/project-scope"
import { boundsKey } from "../lib/query"
import { windowed } from "../lib/query-cache"
import { toApiEndpoints } from "../lib/service-tabs"
import type { TimeBounds } from "../lib/time"

/** Run one of the tab statements and decode its rows. */
export async function runServiceTabsQuery<A>(
	query: ServiceTabsQuery<A>,
	signal?: AbortSignal,
): Promise<ReadonlyArray<A>> {
	const rows = await runLocalQuery(query.sql, localApiBase(), signal)
	return Effect.runPromise(Schema.decodeUnknownEffect(Schema.Array(query.rowSchema))(rows))
}

export interface ServiceTabsContext {
	readonly serviceName: string
	readonly bounds: TimeBounds
	readonly environment: string | undefined
	readonly project: ProjectScope
}

/** True when the header's project is known and this service belongs to it (or no project is set). */
export function inProject({ project, serviceName }: ServiceTabsContext): boolean {
	return !project.isPending && (project.services === undefined || project.services.includes(serviceName))
}

function tabsScope(ctx: ServiceTabsContext, hideHealthChecks?: boolean): ServiceTabsScope {
	return {
		serviceName: ctx.serviceName,
		environment: ctx.environment,
		startTime: ctx.bounds.startTime,
		endTime: ctx.bounds.endTime,
		excludeNamePatterns:
			hideHealthChecks === undefined ? undefined : healthCheckPatterns(hideHealthChecks),
	}
}

const keyOf = (ctx: ServiceTabsContext) =>
	[ctx.serviceName, ctx.environment ?? null, projectKey(ctx.project)] as const

/**
 * The endpoints table and the KPI strip. `windowSeconds` (the range picked,
 * unpadded) travels with the rows, so a rate shown over the previous range's
 * placeholder rows still divides by that range.
 */
export function useServiceApi(ctx: ServiceTabsContext, hideHealthChecks: boolean, windowSeconds: number) {
	return useQuery({
		...windowed(["local", "service-tabs", "api", ...keyOf(ctx), hideHealthChecks, boundsKey(ctx.bounds)]),
		placeholderData: scopedPlaceholder(ctx.project),
		queryFn: inProject(ctx)
			? async ({ signal }) => {
					const scope = tabsScope(ctx, hideHealthChecks)
					const [rows, classes, totals] = await Promise.all([
						runServiceTabsQuery(serviceEndpointsQuery(scope), signal),
						runServiceTabsQuery(serviceEndpointStatusClassesQuery(scope), signal),
						runServiceTabsQuery(serviceApiTotalsQuery(scope), signal),
					])
					return { ...toApiEndpoints(rows, classes), totals: totals[0] ?? null, windowSeconds }
				}
			: skipToken,
	})
}

/** One endpoint's detail: status × error.type, distributions, user agents, slowest requests. */
export function useServiceEndpointDetail(ctx: ServiceTabsContext, spanName: string | undefined) {
	return useQuery({
		...windowed([
			"local",
			"service-tabs",
			"endpoint",
			...keyOf(ctx),
			spanName ?? null,
			boundsKey(ctx.bounds),
		]),
		placeholderData: undefined,
		queryFn:
			spanName !== undefined && inProject(ctx)
				? async ({ signal }) => {
						const scope = tabsScope(ctx)
						const [breakdown, distribution, slowest] = await Promise.all([
							runServiceTabsQuery(serviceEndpointBreakdownQuery(scope, spanName), signal),
							runServiceTabsQuery(serviceEndpointDistributionQuery(scope, spanName), signal),
							runServiceTabsQuery(serviceEndpointSlowestQuery(scope, spanName), signal),
						])
						return { breakdown, distribution: distribution[0] ?? null, slowest }
					}
				: skipToken,
	})
}

/** Database query shapes and external hosts. */
export function useServiceDependencies(ctx: ServiceTabsContext) {
	return useQuery({
		...windowed(["local", "service-tabs", "deps", ...keyOf(ctx), boundsKey(ctx.bounds)]),
		placeholderData: scopedPlaceholder(ctx.project),
		queryFn: inProject(ctx)
			? async ({ signal }) => {
					const scope = tabsScope(ctx)
					const [dbQueries, hosts] = await Promise.all([
						runServiceTabsQuery(serviceDbQueriesQuery(scope), signal),
						runServiceTabsQuery(serviceExternalEdgesQuery(scope), signal),
					])
					return { dbQueries, hosts }
				}
			: skipToken,
	})
}

/** The slowest spans of one query shape, read from `traces` over the window. */
export function useServiceDbQuerySpans(ctx: ServiceTabsContext, dbQuery: DbQueryRef | undefined) {
	return useQuery({
		...windowed([
			"local",
			"service-tabs",
			"db-spans",
			...keyOf(ctx),
			dbQuery
				? [dbQuery.dbSystem, dbQuery.dbNamespace, dbQuery.queryKey, dbQuery.lastSeenHourMs ?? null]
				: null,
			boundsKey(ctx.bounds),
		]),
		placeholderData: undefined,
		queryFn:
			dbQuery !== undefined && inProject(ctx)
				? ({ signal }) =>
						runServiceTabsQuery(serviceDbQuerySpansQuery(tabsScope(ctx), dbQuery), signal)
				: skipToken,
	})
}
