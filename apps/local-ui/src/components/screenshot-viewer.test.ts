import { describe, expect, it } from "vitest"
import { nextZoom } from "./screenshot-viewer"

describe("nextZoom", () => {
	it("steps from a fitted scale to the next round step", () => {
		expect(nextZoom(0.42, 1)).toBe(0.5)
		expect(nextZoom(0.42, -1)).toBe(0.25)
	})

	it("moves off a step it is already on", () => {
		expect(nextZoom(1, 1)).toBe(1.5)
		expect(nextZoom(1, -1)).toBe(0.75)
	})

	it("stops at the ends", () => {
		expect(nextZoom(4, 1)).toBe(4)
		expect(nextZoom(0.25, -1)).toBe(0.25)
	})
})
