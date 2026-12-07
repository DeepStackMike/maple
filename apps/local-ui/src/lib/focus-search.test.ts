import { describe, expect, it } from "vitest"
import { isFocusSearchKey } from "./focus-search"

const key = (overrides: Partial<Parameters<typeof isFocusSearchKey>[0]> = {}) => ({
	key: "/",
	metaKey: false,
	ctrlKey: false,
	altKey: false,
	defaultPrevented: false,
	target: null,
	...overrides,
})

describe("isFocusSearchKey", () => {
	it("takes a bare slash outside a field", () => {
		expect(isFocusSearchKey(key())).toBe(true)
	})

	it("ignores other keys, modifiers, handled and composing events", () => {
		expect(isFocusSearchKey(key({ key: "?" }))).toBe(false)
		expect(isFocusSearchKey(key({ metaKey: true }))).toBe(false)
		expect(isFocusSearchKey(key({ ctrlKey: true }))).toBe(false)
		expect(isFocusSearchKey(key({ altKey: true }))).toBe(false)
		expect(isFocusSearchKey(key({ defaultPrevented: true }))).toBe(false)
		expect(isFocusSearchKey(key({ isComposing: true }))).toBe(false)
		expect(isFocusSearchKey(key({ keyCode: 229 }))).toBe(false)
	})
})
