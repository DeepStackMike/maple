import { AnchoredToastProvider, ToastProvider } from "@maple/ui/components/ui/toast"
import { AttributesProvider } from "@maple/ui/components/attributes"
import { SidebarInset, SidebarProvider, SidebarTrigger } from "@maple/ui/components/ui/sidebar"
import { HomeView } from "./views/home-view"
import { TraceListView } from "./views/trace-list-view"
import { TraceDetailView } from "./views/trace-detail-view"
import { LogsView } from "./views/logs-view"
import { MetricsListView } from "./views/metrics-list-view"
import { MetricDetailView } from "./views/metric-detail-view"
import { ErrorsView } from "./views/errors-view"
import { ServicesListView } from "./views/services-list-view"
import { ServiceDetailView } from "./views/service-detail-view"
import { SERVICE_TAB_ALL_PARAMS } from "./lib/service-tabs"
import { ServiceMapView } from "./views/service-map-view"
import { SessionsListView } from "./views/sessions-list-view"
import { SessionDetailView } from "./views/session-detail-view"
import { ReportsView } from "./views/reports-view"
import { AnalyticsView } from "./views/analytics-view"
import { QueryView } from "./views/query-view"
import { AiView } from "./views/ai-view"
import { AI_NONE } from "./lib/ai-page"
import { canGoBackInApp, decodeSegment, goBack, useLocation } from "./lib/router"
import { AppErrorBoundary } from "./components/app-error-boundary"
import { AppSidebar, type Section } from "./components/app-sidebar"
import { EnvironmentSelect } from "./components/environment-select"
import { LocalLockup } from "./components/local-lockup"
import { NamespaceSelect } from "./components/namespace-select"
import { DisconnectedState, RejectedState } from "./components/view-states"
import { StaleDataNotice } from "./components/stale-data-notice"
import { useLocalConnection } from "./hooks/use-local-connection"
import { useShownData } from "./hooks/use-shown-data"
import { rangeFromQuery } from "./hooks/use-range"
import { highlightJson } from "./lib/highlight"
import { useMountEffect } from "@maple/ui/hooks/use-mount-effect"
import { findPageSearch, hasOpenDialog, isFocusSearchKey } from "./lib/focus-search"

type Route =
	| { name: "home" }
	| { name: "traces" }
	| { name: "trace-detail"; traceId: string }
	| { name: "logs" }
	| { name: "metrics" }
	| { name: "metric-detail"; metricName: string }
	| { name: "services" }
	| { name: "service-detail"; serviceName: string }
	| { name: "service-map" }
	| { name: "errors" }
	| { name: "sessions" }
	| { name: "session-detail"; sessionId: string }
	| { name: "reports" }
	| { name: "analytics" }
	| { name: "query" }
	| { name: "ai" }

export function parseRoute(path: string): Route {
	const detail = (prefix: string) => {
		const match = path.match(new RegExp(`^/${prefix}/(.+)$`))
		return match ? decodeSegment(match[1]) : null
	}
	const traceId = detail("traces")
	if (traceId !== null) return { name: "trace-detail", traceId }
	const metricName = detail("metrics")
	if (metricName !== null) return { name: "metric-detail", metricName }
	const serviceName = detail("services")
	if (serviceName !== null) return { name: "service-detail", serviceName }
	const sessionId = detail("sessions")
	if (sessionId !== null) return { name: "session-detail", sessionId }
	if (path.startsWith("/traces")) return { name: "traces" }
	if (path.startsWith("/errors")) return { name: "errors" }
	if (path.startsWith("/logs")) return { name: "logs" }
	if (path.startsWith("/metrics")) return { name: "metrics" }
	if (path.startsWith("/service-map")) return { name: "service-map" }
	if (path.startsWith("/services")) return { name: "services" }
	if (path.startsWith("/sessions")) return { name: "sessions" }
	if (path.startsWith("/reports")) return { name: "reports" }
	if (path.startsWith("/analytics")) return { name: "analytics" }
	if (path.startsWith("/query")) return { name: "query" }
	// Harbr: LLM calls, tool calls and agent sessions (views/ai-view.tsx).
	if (path === "/ai" || path.startsWith("/ai/")) return { name: "ai" }
	// `/` and `/home` both land here, and so does anything unrecognized: an
	// overview is a better answer to a stale bookmark than an empty trace list.
	return { name: "home" }
}

function activeSection(route: Route): Section {
	if (route.name === "traces" || route.name === "trace-detail") return "traces"
	if (route.name === "errors") return "errors"
	if (route.name === "logs") return "logs"
	if (route.name === "metrics" || route.name === "metric-detail") return "metrics"
	if (route.name === "services" || route.name === "service-detail") return "services"
	if (route.name === "service-map") return "service-map"
	if (route.name === "sessions" || route.name === "session-detail") return "sessions"
	if (route.name === "reports") return "reports"
	if (route.name === "analytics") return "analytics"
	if (route.name === "query") return "query"
	if (route.name === "ai") return "ai"
	return "home"
}

/** Detail-page params that must not leak back into a list's filters. */
const DETAIL_ONLY_PARAMS = ["spanId", "view"]

/** Harbr: the service page's tab state too (`q` would otherwise filter the services list). */
const SERVICE_DETAIL_ONLY_PARAMS = [...DETAIL_ONLY_PARAMS, ...SERVICE_TAB_ALL_PARAMS]

/** Harbr: `/` focuses the page's search box (lib/focus-search.ts), as upstream's Local root does. */
function SlashFocusSearch() {
	useMountEffect(() => {
		const onKeyDown = (event: KeyboardEvent) => {
			if (!isFocusSearchKey(event) || hasOpenDialog(document)) return
			const main = document.querySelector("main") ?? document.body
			const input = findPageSearch(main)
			if (!input) return
			event.preventDefault()
			input.focus()
			input.select()
		}
		document.addEventListener("keydown", onKeyDown)
		return () => document.removeEventListener("keydown", onKeyDown)
	})
	return null
}

export function App() {
	const { path, query } = useLocation()
	const route = parseRoute(path)
	const section = activeSection(route)

	// Only a server that is really gone (or refusing this page) swaps the views
	// out; connecting, busy and connected all keep them. A gone server with saved
	// results keeps them too, and the notice says what they are.
	const connection = useLocalConnection()
	const { hasCache } = useShownData()
	const disconnected = connection.status === "disconnected"

	// Section links carry the cross-cutting context: the service filter, the
	// range, and the header's project (`ns`) and environment (`env`). Those two
	// are standing choices made in the header, not in the view being left, so
	// dropping them would make switching sections silently undo a selection
	// still on screen.
	const sectionQuery = new URLSearchParams({ range: rangeFromQuery(query) })
	for (const key of ["service", "ns", "env"]) {
		const value = query.get(key)
		// Harbr: the AI page's `service=(none)` names no service anywhere else.
		if (value && value !== AI_NONE) sectionQuery.set(key, value)
	}

	// Back returns to wherever the detail was opened from (Errors, a session, a
	// log...); with no in-app history it falls back to the list, filters intact.
	const back =
		(listPath: string, detailOnly: ReadonlyArray<string> = DETAIL_ONLY_PARAMS) =>
		() => {
			const fallback = new URLSearchParams(query)
			for (const key of detailOnly) fallback.delete(key)
			goBack(listPath, fallback)
		}
	const backLabel = (listLabel: string) => (canGoBackInApp() ? "Back" : listLabel)

	return (
		<AttributesProvider highlightJson={highlightJson}>
			<ToastProvider position="bottom-right">
				<AnchoredToastProvider>
					<SidebarProvider defaultOpen={readSidebarOpen()} className="min-h-dvh">
						<AppSidebar active={section} linkQuery={sectionQuery} />
						<SlashFocusSearch />
						<SidebarInset className="h-dvh text-foreground">
							{/* Harbr fork: the project and environment pickers stay in a slim
							    bar above every page rather than in the sidebar, which
							    collapses to an icon rail they cannot fit in. */}
							<header className="flex h-12 shrink-0 items-center gap-2 border-b px-4">
								<SidebarTrigger className="-ml-1 md:hidden" />
								<span className="md:hidden">
									<LocalLockup />
								</span>
								<div className="ml-auto flex min-w-0 items-center gap-2">
									<NamespaceSelect />
									<EnvironmentSelect />
								</div>
							</header>
							<div className="relative min-h-0 flex-1">
								<AppErrorBoundary resetKey={path}>
									{disconnected && !hasCache ? (
										<DisconnectedState onRetry={connection.retry} />
									) : connection.status === "rejected" && connection.rejection ? (
										<RejectedState
											rejection={connection.rejection}
											onRetry={connection.retry}
										/>
									) : route.name === "trace-detail" ? (
										<TraceDetailView
											traceId={route.traceId}
											backLabel={backLabel("Traces")}
											onBack={back("/traces")}
										/>
									) : route.name === "session-detail" ? (
										<SessionDetailView
											sessionId={route.sessionId}
											backLabel={backLabel("Sessions")}
											onBack={back("/sessions")}
										/>
									) : route.name === "metric-detail" ? (
										<MetricDetailView
											metricName={route.metricName}
											backLabel={backLabel("Metrics")}
											onBack={back("/metrics")}
										/>
									) : route.name === "metrics" ? (
										<MetricsListView />
									) : route.name === "service-detail" ? (
										<ServiceDetailView
											serviceName={route.serviceName}
											backLabel={backLabel("Services")}
											onBack={back("/services", SERVICE_DETAIL_ONLY_PARAMS)}
										/>
									) : route.name === "services" ? (
										<ServicesListView />
									) : route.name === "service-map" ? (
										<ServiceMapView />
									) : route.name === "errors" ? (
										<ErrorsView />
									) : route.name === "logs" ? (
										<LogsView />
									) : route.name === "sessions" ? (
										<SessionsListView />
									) : route.name === "reports" ? (
										<ReportsView />
									) : route.name === "analytics" ? (
										<AnalyticsView />
									) : route.name === "query" ? (
										<QueryView />
									) : route.name === "ai" ? (
										<AiView />
									) : route.name === "traces" ? (
										<TraceListView />
									) : (
										<HomeView />
									)}
								</AppErrorBoundary>
								{connection.status === "rejected" || (disconnected && !hasCache) ? null : (
									<StaleDataNotice disconnected={disconnected} onRetry={connection.retry} />
								)}
							</div>
						</SidebarInset>
					</SidebarProvider>
				</AnchoredToastProvider>
			</ToastProvider>
		</AttributesProvider>
	)
}

/** The shared provider persists the collapsed state in this cookie but leaves reading it to the app. */
function readSidebarOpen(): boolean {
	return !document.cookie.split("; ").includes("sidebar_state=false")
}
