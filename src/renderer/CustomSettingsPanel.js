import { ResourceScope } from "../runtime/ResourceScope.js"
import { displayTitle } from "./pluginDetailContent.js"
import { messagesFor } from "../i18n/index.js"

export async function openCustomSettingsPanel(runtime, request, { id, revision, token, url, name, displayName, locale }) {
	const current = runtime.instances.get(id)
	await current?.task
	if (current?.revision !== revision || typeof current.instance?.getSettingsPanel !== "function") throw new Error("Plugin settings are unavailable")
	current.scope.assertActive()
	const child = window.open(url, token)
	if (!child) throw new Error("The settings window did not open")
	let scope
	let closed = false
	const close = () => {
		if (closed) return
		closed = true
		current.scope.signal.removeEventListener("abort", close)
		window.removeEventListener("pagehide", close)
		if (!child.closed) child.close()
		void scope?.close().catch(error => current.api.log.error(error))
	}
	current.scope.signal.addEventListener("abort", close, { once: true })
	window.addEventListener("pagehide", close, { once: true })
	try {
		await request("panelDocument", { token })
		current.scope.assertActive()
		if (child.closed || child.location.href !== url) throw new Error("The settings window closed")
		child.opener = null
		child.addEventListener("pagehide", close, { once: true })
		const doc = child.document
		scope = new ResourceScope(doc, current.api.log)
		const title = displayTitle({ name, displayName }, locale) + " " + messagesFor(locale).settings.title + " — Tuta Desktop"
		doc.title = title
		doc.documentElement.lang = locale
		const main = doc.querySelector("main")
		main.setAttribute("aria-label", title)
		let copies = []
		const syncSheets = () => {
			for (const copy of copies) copy.remove()
			copies = Array.from(document.head.querySelectorAll('style,link[rel~="stylesheet"]'), source => {
				const copy = doc.importNode(source, true)
				if (source.tagName === "LINK") copy.href = source.href
				return copy
			})
			doc.getElementById("panel-layout").before(...copies)
		}
		const syncPalette = () => { doc.documentElement.style.cssText = document.documentElement.style.cssText }
		syncSheets()
		syncPalette()
		const styles = new MutationObserver(syncSheets)
		styles.observe(document.head, { childList: true, subtree: true, characterData: true, attributes: true })
		const palette = new MutationObserver(syncPalette)
		palette.observe(document.documentElement, { attributes: true, attributeFilter: ["style"] })
		scope.defer(() => { styles.disconnect(); palette.disconnect() })
		const node = await current.instance.getSettingsPanel({ ...current.api, scope, document: doc, window: child })
		scope.assertActive()
		if (!(node instanceof Node || node instanceof child.Node)) throw new Error("Expected a plugin settings panel")
		main.append(node)
		main.focus()
	} catch (error) {
		close()
		throw error
	}
}
