// Harbr: `/` focuses the page's search box, as upstream v0.6.3's Local root
// binds it (`apps/local-ui/src/root/LocalRoot.ts`): only outside text fields,
// without modifiers, and never behind an open dialog or sheet.

export interface SlashKeyEvent {
	readonly key: string
	readonly metaKey: boolean
	readonly ctrlKey: boolean
	readonly altKey: boolean
	readonly defaultPrevented: boolean
	readonly isComposing?: boolean
	/** 229 while an IME is composing, on browsers that do not set `isComposing`. */
	readonly keyCode?: number
	readonly target: EventTarget | null
}

/** True for a field the key would type into: inputs, textareas, selects, contenteditable. */
export function isEditableTarget(target: EventTarget | null): boolean {
	if (typeof HTMLElement === "undefined" || !(target instanceof HTMLElement)) return false
	if (target.isContentEditable) return true
	const role = target.getAttribute("role")
	if (role === "textbox" || role === "combobox" || role === "searchbox") return true
	const tag = target.tagName
	if (tag === "TEXTAREA" || tag === "SELECT") return true
	if (tag !== "INPUT") return false
	const type = (target as HTMLInputElement).type
	return !["checkbox", "radio", "button", "submit", "reset", "range", "color", "file"].includes(type)
}

/** Whether this keydown is the `/` shortcut. */
export function isFocusSearchKey(event: SlashKeyEvent): boolean {
	return (
		event.key === "/" &&
		!event.metaKey &&
		!event.ctrlKey &&
		!event.altKey &&
		!event.defaultPrevented &&
		!event.isComposing &&
		event.keyCode !== 229 &&
		!isEditableTarget(event.target)
	)
}

/** The page's search box marker; pages that have one in a non-standard place set it. */
export const PAGE_SEARCH_ATTR = "data-page-search"

const visible = (el: HTMLElement) => el.offsetParent !== null || el.getClientRects().length > 0

/**
 * The page's search box inside `root`: the toolbar search (`ToolbarSearch`
 * marks itself with `data-page-search`), else the widest visible text input
 * whose placeholder starts with "Search" and is not a facet's own search.
 * `null` on a page with none.
 */
export function findPageSearch(root: ParentNode): HTMLInputElement | null {
	for (const marked of root.querySelectorAll<HTMLInputElement>(
		`input[${PAGE_SEARCH_ATTR}], [${PAGE_SEARCH_ATTR}] input`,
	)) {
		if (visible(marked) && !marked.disabled) return marked
	}
	let best: HTMLInputElement | null = null
	let bestWidth = -1
	for (const input of root.querySelectorAll<HTMLInputElement>("input[placeholder]")) {
		if (input.disabled || input.readOnly) continue
		const placeholder = input.placeholder.trim()
		if (!/^search\b/i.test(placeholder)) continue
		// A filter sidebar's facet search (`Search service...`).
		if (placeholder.endsWith("...")) continue
		if (input.closest('[role="dialog"]')) continue
		if (!visible(input)) continue
		const width = input.getBoundingClientRect().width
		if (width > bestWidth) {
			best = input
			bestWidth = width
		}
	}
	return best
}

/** True while a dialog, sheet or popover is open: `/` belongs to it, not the page behind. */
export function hasOpenDialog(doc: Document): boolean {
	return (
		doc.querySelector(
			'[role="dialog"], [role="alertdialog"], [data-slot$="popup"][data-open], [data-open][role="menu"], [data-open][role="listbox"]',
		) !== null
	)
}
