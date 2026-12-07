import { describe, expect, it } from "vitest"
import {
	cacheBlock,
	databaseBlock,
	httpBlock,
	humanizeDbSystem,
	platformBlock,
	spanSummaryBlocks,
} from "./span-summary"

describe("span summary blocks", () => {
	it("reads a reef-api HTTP span", () => {
		const block = httpBlock({
			"http.request.method": "GET",
			"http.route": "/api/me",
			"url.path": "/api/me",
			"http.response.status_code": "503",
			"server.address": "api.reef",
			"server.port": "443",
			"http.response.body.size": "2048",
		})
		expect(block?.title).toBe("HTTP GET")
		expect(block?.badge).toEqual({ value: "503", tone: "error" })
		expect(block?.fields.map((f) => [f.label, f.value])).toEqual([
			["Route", "/api/me"],
			["Path", "/api/me"],
			["Server", "api.reef:443"],
			["Response size", "2.0 KB"],
		])
	})

	it("tones HTTP 4xx as a warning", () => {
		expect(httpBlock({ "http.response.status_code": "404" })?.badge).toEqual({
			value: "404",
			tone: "warn",
		})
		expect(httpBlock({ "http.response.status_code": "200" })?.badge).toEqual({
			value: "200",
			tone: "info",
		})
	})

	it("reads a database span as upstream's adapter does", () => {
		const block = databaseBlock({
			"db.system.name": "postgresql",
			"db.operation.name": "SELECT",
			"db.namespace": "reef",
			"db.collection.name": "users",
			"server.address": "db",
			"server.port": "5432",
			"error.type": "57014",
		})
		expect(block?.title).toBe("PostgreSQL")
		expect(block?.badge).toEqual({ value: "57014", tone: "error" })
		expect(block?.fields.find((f) => f.label === "Server")).toEqual({
			label: "Server",
			value: "db:5432",
			copyable: true,
		})
		expect(humanizeDbSystem("other_sql.big-query")).toBe("Big Query")
	})

	it("reads a cache span", () => {
		expect(
			cacheBlock({ "cache.system": "redis", "cache.result": "miss", "cache.name": "users" }),
		).toMatchObject({
			title: "Cache · redis",
			badge: { value: "MISS", tone: "warn" },
		})
		expect(cacheBlock({})).toBeNull()
	})

	it("reads the platform from resource attributes, short commit, no repeat", () => {
		const sha = "b0eb03e73a9c20396c7d090c4e2ac0318620ad9c"
		const block = platformBlock({
			"service.version": sha,
			"vcs.ref.head.revision": sha,
			"deployment.environment.name": "production",
			"telemetry.sdk.name": "opentelemetry",
			"telemetry.sdk.version": "1.30.0",
			"process.runtime.name": "bun",
			"process.runtime.version": "1.3.14",
			"host.name": "web-1",
			"container.id": "abc",
			"cloud.provider": "hetzner",
		})
		expect(block?.fields.map((f) => [f.label, f.value])).toEqual([
			["Version", sha],
			["Environment", "production"],
			["Runtime", "bun 1.3.14"],
			["SDK", "opentelemetry 1.30.0"],
			["Host", "web-1"],
			["Container", "abc"],
			["Cloud", "hetzner"],
		])
		expect(block?.fields[0]?.display).toBe("b0eb03e73a9c")
		expect(platformBlock({ "service.name": "x" })).toBeNull()
	})

	it("lists only the blocks that apply", () => {
		expect(spanSummaryBlocks({}, {}).length).toBe(0)
		expect(
			spanSummaryBlocks({ "db.system": "redis" }, { "service.version": "1" }).map((b) => b.id),
		).toEqual(["database", "platform"])
	})
})
