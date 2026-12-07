// Harbr: "Copy as AI prompt" for an error log, after upstream v0.6.3's log
// sheet (`LogSheetView.ts`, the error banner's prompt). Upstream's
// `formatErrorPrompt` gives the message, the service and a few HTTP/DB keys;
// this one is a whole incident note an agent can act on without asking back:
// message, service and version, time, environment, trace and span, the
// attributes that usually matter and the stack.

import { parseStackTrace } from "./stack-trace"
import { REDACTED, redactAttribute, scrubText } from "./redact"

export interface AiPromptLog {
	readonly timestamp: string
	readonly severityText: string
	readonly serviceName: string
	readonly body: string
	readonly traceId: string
	readonly spanId: string
	readonly logAttributes: Record<string, string>
	readonly resourceAttributes: Record<string, string>
}

/** Log attributes worth quoting, current semconv key before its old spelling. */
const KEY_ATTRIBUTES = [
	"exception.type",
	"error.type",
	"code.function",
	"code.function.name",
	"code.filepath",
	"code.file.path",
	"code.lineno",
	"code.line.number",
	"http.request.method",
	"http.method",
	"http.route",
	"url.path",
	"url.full",
	"http.url",
	"http.response.status_code",
	"http.status_code",
	"server.address",
	"db.system.name",
	"db.system",
	"db.operation.name",
	"db.collection.name",
	"db.query.text",
	"db.statement",
	"rpc.method",
	"messaging.destination.name",
	"gen_ai.request.model",
	"gen_ai.operation.name",
	"user.id",
	"session.id",
]

/** Keys the prompt states on their own lines, so they are not repeated as attributes. */
const STATED_KEYS = new Set([
	"exception.message",
	"error.message",
	"exception.stacktrace",
	"error.stack",
	"exception.stack",
])

/** Longest attribute value quoted inline; a payload past this is cut with a marker. */
const MAX_VALUE = 500
/** Longest value quoted for an attribute outside the allowlist. */
const MAX_OTHER_VALUE = 120
/** Longest stack quoted; past this it is cut with a marker. */
const MAX_STACK = 8000

const ERROR_LEVELS = new Set(["ERROR", "FATAL", "CRITICAL", "EMERGENCY", "ALERT"])

/** Whether the sheet offers the prompt: error-level logs, and logs carrying an exception or `error.type`. */
export function isErrorLog(
	log: Pick<AiPromptLog, "severityText" | "logAttributes">,
	severityNumber?: number,
): boolean {
	const level = log.severityText.trim().toUpperCase()
	return (
		ERROR_LEVELS.has(level) ||
		(severityNumber !== undefined && severityNumber >= 17) ||
		!!log.logAttributes["exception.type"] ||
		!!log.logAttributes["error.type"] ||
		!!log.logAttributes["exception.stacktrace"]
	)
}

const clip = (value: string, max: number) =>
	value.length > max ? `${value.slice(0, max)}… [${value.length - max} more characters]` : value

/** A fence longer than any backtick run inside the text, so the block cannot be closed early. */
function fence(text: string): string {
	const longest = Math.max(2, ...[...text.matchAll(/`+/g)].map((m) => m[0].length))
	return "`".repeat(longest + 1)
}

const block = (text: string, lang = "") => {
	const f = fence(text)
	return `${f}${lang}\n${text}\n${f}`
}

/** One line of inline code, backticks inside it kept intact. */
const inline = (value: string) => {
	const single = value.replace(/\s*\n\s*/g, " ⏎ ")
	if (!single.includes("`")) return `\`${single}\``
	const longest = Math.max(...[...single.matchAll(/`+/g)].map((m) => m[0].length))
	const f = "`".repeat(longest + 1)
	return `${f} ${single} ${f}`
}

function firstOf(attrs: Record<string, string>, ...keys: ReadonlyArray<string>): string | undefined {
	for (const key of keys) {
		const value = attrs[key]
		if (value !== undefined && value.trim() !== "") return value
	}
	return undefined
}

/**
 * The prompt, as Markdown: a heading, the facts as a list, the message and
 * the stack in fenced blocks, and the ask. Pure, so the sheet and the tests
 * read the same text.
 */
export function formatLogAiPrompt(
	log: AiPromptLog,
	options: { traceUrl?: string; logUrl?: string } = {},
): string {
	const attrs = log.logAttributes
	const resource = log.resourceAttributes
	// Everything free-form is scrubbed (lib/redact.ts) before it can reach the clipboard.
	const message = scrubText(firstOf(attrs, "exception.message", "error.message") ?? log.body)
	const body = scrubText(log.body)
	const rawStack = firstOf(attrs, "exception.stacktrace", "error.stack", "exception.stack")
	const stack = rawStack === undefined ? undefined : scrubText(rawStack)
	const type =
		firstOf(attrs, "exception.type", "error.type") ??
		(stack ? parseStackTrace(stack).header?.type : undefined)
	const version = firstOf(resource, "service.version")
	const commit = firstOf(resource, "vcs.ref.head.revision", "deployment.commit_sha")
	const environment = firstOf(resource, "deployment.environment.name", "deployment.environment")
	const namespace = firstOf(resource, "service.namespace")
	const runtime = [firstOf(resource, "process.runtime.name"), firstOf(resource, "process.runtime.version")]
		.filter(Boolean)
		.join(" ")

	const facts: string[] = [
		`- **Service:** ${inline(log.serviceName)}${namespace ? ` (namespace ${inline(namespace)})` : ""}`,
		version ? `- **Version:** ${inline(version)}` : "",
		commit && commit !== version ? `- **Commit:** ${inline(commit)}` : "",
		environment ? `- **Environment:** ${inline(environment)}` : "",
		runtime ? `- **Runtime:** ${inline(runtime)}` : "",
		`- **Time (UTC):** ${inline(log.timestamp)}`,
		`- **Severity:** ${inline(log.severityText || "unknown")}`,
		type ? `- **Exception type:** ${inline(scrubText(type))}` : "",
		log.traceId ? `- **Trace ID:** ${inline(log.traceId)}` : "",
		log.spanId ? `- **Span ID:** ${inline(log.spanId)}` : "",
		options.traceUrl ? `- **Trace:** ${options.traceUrl}` : "",
		options.logUrl ? `- **Log:** ${options.logUrl}` : "",
	].filter((line) => line !== "")

	const quoted = new Set<string>()
	const attributeLines: string[] = []
	for (const key of KEY_ATTRIBUTES) {
		const value = attrs[key]
		if (
			value === undefined ||
			value === "" ||
			quoted.has(key) ||
			key === "exception.type" ||
			key === "error.type"
		)
			continue
		quoted.add(key)
		attributeLines.push(`- ${inline(key)}: ${inline(clip(redactAttribute(key, value), MAX_VALUE))}`)
	}
	// The rest of the log's own attributes, briefly, each value redacted: a
	// secret-named key loses its value, and URLs and token shapes are masked.
	const others = Object.entries(attrs)
		.filter(
			([key, value]) =>
				!quoted.has(key) && !STATED_KEYS.has(key) && value !== "" && !KEY_ATTRIBUTES.includes(key),
		)
		.sort(([a], [b]) => a.localeCompare(b))
		.slice(0, 20)
	for (const [key, value] of others)
		attributeLines.push(`- ${inline(key)}: ${inline(clip(redactAttribute(key, value), MAX_OTHER_VALUE))}`)

	const sections = [
		`## Error in ${log.serviceName}`,
		"I'm debugging this error from production telemetry (Maple). Find the likely cause and propose a fix.",
		facts.join("\n"),
		`### Message\n\n${block(message)}`,
		attributeLines.length > 0 ? `### Attributes\n\n${attributeLines.join("\n")}` : "",
		stack
			? `### Stack trace\n\n${block(clip(stack, MAX_STACK))}`
			: "### Stack trace\n\n(none recorded on this log)",
		message !== body && body.trim() !== "" ? `### Log body\n\n${block(clip(body, MAX_STACK))}` : "",
		`_Values that looked like credentials were replaced with ${REDACTED}._`,
		"What is causing this, and what change would fix it? If you need more context (the trace's other spans, nearby logs), say which.",
	].filter((section) => section !== "")

	return `${sections.join("\n\n")}\n`
}
