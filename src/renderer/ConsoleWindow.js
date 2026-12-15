import { messagesFor, format } from "../i18n/index.js"
import { applyPluginPalette } from "./pluginTheme.js"
import { logLevels } from "../runtime/PluginLog.js"

const host = window.pluginConsoleWindow
const find = selector => document.querySelector(selector)
const model = await host.read(0)
const text = messagesFor(model.locale).console
const lines = find("#lines"), empty = find("#empty"), output = find("main"), prompt = find("textarea")
const filter = find("#filter"), source = find("#source"), level = find("#level"), disk = find("#disk")
const entries = [], history = []
let bytes = 0, after = 0, historyIndex = 0, draft = "", pendingRead, running = false
let inspected = 0, viewGeneration = 0
let changing = false, dirty = false
let actionError = ""

document.documentElement.lang = model.locale
document.title = find("h1").textContent = text.title
find("#clear").textContent = text.clear
filter.ariaLabel = filter.placeholder = text.filter
source.ariaLabel = text.source
level.ariaLabel = text.level
source.add(new Option(text.source, ""))
level.add(new Option(text.level, ""))
for (const name of logLevels) level.add(new Option(text.levels[name], name))
prompt.ariaLabel = prompt.placeholder = text.prompt
find("label[for=disk]").textContent = text.save
find("#privacy").textContent = text.privacy
output.ariaLabel = text.title

function visible(entry) {
	return (!source.value || source.value === entry.id) && (!level.value || level.value === entry.level) &&
		(!filter.value || ((entry.prefix ?? "") + entry.line).toLowerCase().includes(filter.value.toLowerCase()))
}

function valueNode(group, value, name, internal = false) {
	const expandable = value.ref !== undefined
	const node = document.createElement(expandable ? "details" : "div")
	node.className = "console-value"
	const row = document.createElement(expandable ? "summary" : "div")
	row.className = "value-row"
	if (name !== undefined) {
		const label = document.createElement("span")
		label.className = internal ? "internal-key" : "property-key"
		label.textContent = name === "" ? '"": ' : name + ": "
		row.append(label)
	}
	const token = document.createElement("span")
	token.dataset.valueType = value.type
	const preview = value.type === "getter" ? text.readGetter : value.text
	let offset = 0
	for (const { type, start, end } of value.highlights ?? []) {
		const part = document.createElement("span")
		part.dataset.previewType = type
		part.textContent = preview.slice(start, end)
		token.append(preview.slice(offset, start), part)
		offset = end
	}
	token.append(preview.slice(offset))
	row.append(token)
	node.append(row)
	if (!expandable) return node

	const children = document.createElement("div")
	children.className = "value-children"
	node.append(children)
	let loaded = false
	async function load(offset) {
		const status = document.createElement("span")
		status.className = "inspection-status"
		status.textContent = text.loading
		children.append(status)
		try {
			const page = await host.inspect(group, value.ref, offset)
			if (page.unavailable) { status.textContent = text.unavailable; return }
			status.remove()
			if ("full" in page) {
				const full = document.createElement("pre")
				full.textContent = page.full
				children.append(full)
				return
			}
			if (!page.total) { children.textContent = text.noProperties; return }
			const fragment = document.createDocumentFragment()
			for (const item of page.rows) fragment.append(valueNode(group, item.value, item.name, item.internal))
			const next = offset + page.rows.length
			if (next < page.total) {
				const more = document.createElement("button")
				more.type = "button"
				more.className = "more-properties"
				more.textContent = format(text.moreProperties, { remaining: page.total - next })
				more.onclick = () => { more.remove(); void load(next) }
				fragment.append(more)
			}
			children.append(fragment)
		} catch { status.textContent = text.unavailable }
	}
	node.ontoggle = event => {
		if (event.target === node && node.open && !loaded) { loaded = true; void load(0) }
	}
	return node
}

function show(entry) {
	if (!visible(entry)) return
	if (entry.node) { lines.append(entry.node); return }
	const node = document.createElement("div")
	node.className = "entry"
	node.dataset.kind = entry.level ?? entry.kind
	if (entry.prefix) {
		node.classList.add("transcript-row")
		const marker = document.createElement("span")
		marker.className = "direction-marker"
		marker.textContent = entry.prefix
		node.append(marker)
	}
	if (entry.value) node.append(valueNode(entry.value.group, entry.value))
	else node.append(document.createTextNode(entry.line))
	if (entry.unknownInitiator) node.title = text.unknownInitiator
	lines.append(node)
	entry.node = node
}

function showEmpty() {
	empty.hidden = !!lines.childElementCount
	empty.textContent = entries.length ? text.noMatches : text.empty
}

function discard(entry) {
	entry.node?.remove()
	if (entry.value?.group) {
		inspected--
		void host.release(entry.value.group).catch(() => {})
	}
}

function append(entry) {
	entry.bytes = entry.line.length * 2 + 128 + (entry.value?.textBytes ?? 0)
	entries.push(entry)
	bytes += entry.bytes
	if (entry.value?.group) inspected++
	while (entries.length > 1 && (bytes > 1024 * 1024 || inspected > 100)) {
		const removed = entries.shift()
		discard(removed)
		bytes -= removed.bytes
	}
	show(entry)
}

function apply(value) {
	const follow = output.scrollHeight - output.clientHeight - output.scrollTop < 16
	applyPluginPalette(value.palette)
	const sources = new Set(Array.from(source.options, option => option.value))
	for (const entry of value.entries) {
		if (!sources.has(entry.id)) { source.add(new Option(entry.id)); sources.add(entry.id) }
		append(entry)
	}
	after = value.latest
	showEmpty()
	if (follow && value.entries.length) output.scrollTop = output.scrollHeight
	const omitted = find("#omitted")
	omitted.hidden = !value.omitted && !value.fileOmitted
	omitted.textContent = format(text.omitted, { memory: value.omitted, file: value.fileOmitted })
	disk.checked = value.saveLogsToDisk
	disk.disabled = changing
	find("#storage").textContent = value.enabled ? format(text.saving, { filename: value.filename }) : text.memory
	find("#failure").textContent = value.error || actionError
}

function refresh() {
	dirty = true
	pendingRead ??= (async () => {
		try {
			while (dirty) {
				dirty = false
				const generation = viewGeneration
				const value = await host.read(after)
				if (generation === viewGeneration) apply(value)
			}
		} finally { pendingRead = undefined }
	})()
	return pendingRead
}

apply(model)
if (!Array.from(source.options).some(option => option.value === "console")) source.add(new Option("console"))
host.onUpdate(() => refresh().catch(error => { find("#failure").textContent = error.message }))
await refresh()
function filterEntries() {
	lines.replaceChildren()
	for (const entry of entries) show(entry)
	showEmpty()
}
filter.oninput = source.onchange = level.onchange = filterEntries
find("#clear").onclick = async () => {
	viewGeneration++
	for (const entry of entries) discard(entry)
	entries.length = bytes = 0
	lines.replaceChildren()
	source.options.length = 1
	source.add(new Option("console"))
	showEmpty()
	prompt.focus()
	try { await host.clear(); await refresh() }
	catch (error) { find("#failure").textContent = error.message }
}
disk.onkeydown = event => { if (event.key === "Enter") { event.preventDefault(); disk.click() } }
disk.onchange = async () => {
	changing = disk.disabled = true
	actionError = ""
	try { await host.store(disk.checked) } catch (error) { actionError = error.message }
	finally { changing = false; await pendingRead; await refresh() }
}

async function submit() {
	const input = prompt.value
	if (running || !input.trim()) return
	running = true
	const generation = viewGeneration
	let unclaimed
	prompt.value = ""
	draft = ""
	if (history.at(-1) !== input) history.push(input)
	if (history.length > 100) history.shift()
	historyIndex = history.length
	append({ kind: "input", id: "console", prefix: "> ", line: input })
	showEmpty()
	output.scrollTop = output.scrollHeight
	try {
		const result = await host.evaluate(input)
		unclaimed = result.group
		await pendingRead
		await refresh()
		if (viewGeneration === generation) {
			append({ kind: result.error ? "error" : "result", id: "console", prefix: "< ", line: result.text, value: result.type && result })
			unclaimed = undefined
		}
	} catch (error) {
		if (viewGeneration === generation) append({ kind: "error", id: "console", prefix: "< ", line: error.message })
	} finally {
		if (unclaimed) void host.release(unclaimed).catch(() => {})
		running = false
		showEmpty()
		output.scrollTop = output.scrollHeight
	}
}

prompt.onkeydown = event => {
	if (event.isComposing) return
	if (event.key === "Enter" && !event.shiftKey) {
		event.preventDefault()
		void submit()
	} else if (event.key === "ArrowUp" && !prompt.value.slice(0, prompt.selectionStart).includes("\n") && historyIndex > 0) {
		event.preventDefault()
		if (historyIndex === history.length) draft = prompt.value
		prompt.value = history[--historyIndex]
	} else if (event.key === "ArrowDown" && !prompt.value.slice(prompt.selectionEnd).includes("\n") && historyIndex < history.length) {
		event.preventDefault()
		prompt.value = history[++historyIndex] ?? draft
	}
}
document.addEventListener("keydown", event => { if (event.key === "Escape" && !event.isComposing) window.close() })
prompt.focus()
