// Harbr: the span panel's grouped blocks, after upstream v0.6.3's span panel
// (`packages/views/src/kit/traces/SpanPanel.ts` `CacheSummary` /
// `PlatformSummary`, and `traces/span-panel/platform.ts` for the database
// adapter). Upstream's platform block reads span attributes (a Cloudflare
// Worker, a database); ours adds the two our services send most: the HTTP
// exchange, and where the span ran, from its resource attributes (runtime,
// SDK, host, container, cloud, build).

export interface SummaryField {
	readonly label: string
	readonly value: string
	/** One click copies the value (addresses, ids, statements). */
	readonly copyable?: boolean
	/** Shown in place of `value` (a short SHA); the copy is always the full `value`. */
	readonly display?: string
	/** Spans both columns of the block's grid. */
	readonly wide?: boolean
}

/** A badge's colour: an error, a warning (an HTTP 4xx, a cache miss) or plain information. */
export type BadgeTone = "error" | "warn" | "info"

export interface SummaryBlock {
	readonly id: "http" | "database" | "cache" | "platform"
	readonly title: string
	/** A short badge beside the title (an HTTP status, a cache result, an error type). */
	readonly badge?: { readonly value: string; readonly tone: BadgeTone } | undefined
	readonly fields: ReadonlyArray<SummaryField>
}

type Attrs = Readonly<Record<string, string>>

const pick = (attrs: Attrs, ...keys: ReadonlyArray<string>): string | null => {
	for (const key of keys) {
		const value = attrs[key]
		if (value !== undefined && value.trim() !== "") return value
	}
	return null
}

const field = (label: string, value: string | null, extra: Omit<SummaryField, "label" | "value"> = {}) =>
	value === null ? null : { label, value, ...extra }

const present = (fields: ReadonlyArray<SummaryField | null>): SummaryField[] =>
	fields.filter((f): f is SummaryField => f !== null)

const DB_SYSTEM_LABELS = new Map(
	Object.entries({
		postgresql: "PostgreSQL",
		mysql: "MySQL",
		mariadb: "MariaDB",
		clickhouse: "ClickHouse",
		redis: "Redis",
		mongodb: "MongoDB",
		elasticsearch: "Elasticsearch",
		opensearch: "OpenSearch",
		cassandra: "Cassandra",
		cockroachdb: "CockroachDB",
		sqlite: "SQLite",
		oracle: "Oracle",
		"microsoft.sql_server": "SQL Server",
		mssql: "SQL Server",
		"aws.dynamodb": "DynamoDB",
		dynamodb: "DynamoDB",
		memcached: "Memcached",
		neo4j: "Neo4j",
		snowflake: "Snowflake",
	}),
)

/** Upstream's `humanizeDbSystem`: a known label, else the last dotted part in Title Case. */
export function humanizeDbSystem(system: string): string {
	const known = DB_SYSTEM_LABELS.get(system.toLowerCase())
	if (known) return known
	const last = system.split(".").filter(Boolean).at(-1) ?? system
	return last
		.split(/[_\s-]+/)
		.filter(Boolean)
		.map((word) => word.charAt(0).toUpperCase() + word.slice(1))
		.join(" ")
}

const hostPort = (address: string | null, port: string | null) =>
	address === null ? null : port === null ? address : `${address}:${port}`

/** The database block (upstream's `database` platform adapter). */
export function databaseBlock(attrs: Attrs): SummaryBlock | null {
	const system = pick(attrs, "db.system.name", "db.system")
	if (system === null) return null
	const error = pick(attrs, "error.type")
	return {
		id: "database",
		title: humanizeDbSystem(system),
		badge: error === null ? undefined : { value: error, tone: "error" },
		fields: present([
			field("Operation", pick(attrs, "db.operation.name", "db.operation")),
			field("Namespace", pick(attrs, "db.namespace", "db.name")),
			field("Table", pick(attrs, "db.collection.name", "db.sql.table")),
			field("Rows returned", pick(attrs, "db.response.returned_rows")),
			field("Batch size", pick(attrs, "db.operation.batch.size")),
			field(
				"Server",
				hostPort(
					pick(attrs, "server.address", "network.peer.address"),
					pick(attrs, "server.port", "network.peer.port"),
				),
				{ copyable: true },
			),
			field("Status", pick(attrs, "db.response.status_code")),
		]),
	}
}

/** The cache block (upstream's `CacheSummary`), for spans carrying `cache.*`. */
export function cacheBlock(attrs: Attrs): SummaryBlock | null {
	const system = pick(attrs, "cache.system")
	const result = pick(attrs, "cache.result")
	if (system === null && result === null) return null
	return {
		id: "cache",
		title: system ? `Cache · ${system}` : "Cache",
		badge:
			result === null
				? undefined
				: { value: result.toUpperCase(), tone: result.toLowerCase() === "miss" ? "warn" : "info" },
		fields: present([
			field("Operation", pick(attrs, "cache.operation")),
			field("Name", pick(attrs, "cache.name"), { copyable: true }),
			field("Key", pick(attrs, "cache.key"), { copyable: true, wide: true }),
		]),
	}
}

/** The HTTP exchange: method, route, status, URL and peer. */
export function httpBlock(attrs: Attrs): SummaryBlock | null {
	const method = pick(attrs, "http.request.method", "http.method")
	const status = pick(attrs, "http.response.status_code", "http.status_code")
	const route = pick(attrs, "http.route", "url.template")
	const url = pick(attrs, "url.full", "http.url")
	const path = pick(attrs, "url.path", "http.target")
	if (method === null && status === null && route === null && url === null) return null
	const code = status === null ? Number.NaN : Number.parseInt(status, 10)
	return {
		id: "http",
		title: method ? `HTTP ${method.toUpperCase()}` : "HTTP",
		badge: status === null ? undefined : { value: status, tone: httpTone(code) },
		fields: present([
			field("Route", route, { copyable: true }),
			field("URL", url, { copyable: true, wide: true }),
			url === null ? field("Path", path, { copyable: true, wide: route === null }) : null,
			field(
				"Server",
				hostPort(
					pick(attrs, "server.address", "net.peer.name"),
					pick(attrs, "server.port", "net.peer.port"),
				),
				{ copyable: true },
			),
			field("Client", pick(attrs, "client.address", "http.client_ip"), { copyable: true }),
			field(
				"Response size",
				bytes(pick(attrs, "http.response.body.size", "http.response_content_length")),
			),
			field(
				"Request size",
				bytes(pick(attrs, "http.request.body.size", "http.request_content_length")),
			),
			field("User agent", pick(attrs, "user_agent.original", "http.user_agent"), { wide: true }),
		]),
	}
}

function bytes(value: string | null): string | null {
	if (value === null) return null
	const n = Number(value)
	if (!Number.isFinite(n)) return value
	if (n < 1024) return `${n} B`
	if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`
	return `${(n / 1024 / 1024).toFixed(1)} MB`
}

const joined = (...parts: ReadonlyArray<string | null>) => {
	const kept = parts.filter((p): p is string => p !== null)
	return kept.length > 0 ? kept.join(" ") : null
}

/** 5xx an error, 4xx a warning, anything else plain. */
const httpTone = (code: number): BadgeTone =>
	!Number.isFinite(code) ? "info" : code >= 500 ? "error" : code >= 400 ? "warn" : "info"

/** A build field: a full SHA shows 12 characters and copies all 40. */
function shaField(label: string, value: string | null): SummaryField | null {
	if (value === null) return null
	if (!/^[0-9a-f]{40}$/i.test(value)) return { label, value, copyable: true }
	return { label, value, copyable: true, display: value.slice(0, 12) }
}

/**
 * Where the span ran, from its resource attributes: build, runtime, SDK,
 * host, container and cloud. `null` when the service sent none of them.
 */
export function platformBlock(resource: Attrs): SummaryBlock | null {
	const version = pick(resource, "service.version")
	const commit = pick(resource, "vcs.ref.head.revision", "deployment.commit_sha")
	const fields = present([
		shaField("Version", version),
		commit !== null && commit !== version ? shaField("Commit", commit) : null,
		field("Environment", pick(resource, "deployment.environment.name", "deployment.environment")),
		field(
			"Runtime",
			joined(pick(resource, "process.runtime.name"), pick(resource, "process.runtime.version")),
		),
		field(
			"SDK",
			joined(pick(resource, "telemetry.sdk.name"), pick(resource, "telemetry.sdk.version")) ??
				pick(resource, "telemetry.sdk.language"),
		),
		field("Host", pick(resource, "host.name", "host.id"), { copyable: true }),
		field("OS", joined(pick(resource, "os.type"), pick(resource, "host.arch"))),
		field("Container", pick(resource, "container.name", "container.id"), { copyable: true }),
		field(
			"Image",
			joined(pick(resource, "container.image.name"), pick(resource, "container.image.tag")),
			{
				wide: true,
			},
		),
		field("Pod", pick(resource, "k8s.pod.name"), { copyable: true }),
		field("Cloud", joined(pick(resource, "cloud.provider"), pick(resource, "cloud.platform"))),
		field("Region", joined(pick(resource, "cloud.region"), pick(resource, "cloud.availability_zone"))),
		field("Process", pick(resource, "process.pid"), { copyable: true }),
	])
	if (fields.length === 0) return null
	return { id: "platform", title: "Platform", fields }
}

/** Every block that applies to this span, in panel order. */
export function spanSummaryBlocks(spanAttributes: Attrs, resourceAttributes: Attrs): SummaryBlock[] {
	return [
		httpBlock(spanAttributes),
		databaseBlock(spanAttributes),
		cacheBlock(spanAttributes),
		platformBlock(resourceAttributes),
	].filter((block): block is SummaryBlock => block !== null)
}
