import { app, BrowserWindow, ipcMain, dialog, webContents, shell } from "electron"
import fs from "node:fs/promises"
import path from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { registerHooks } from "node:module"
import { parseArgs } from "node:util"
import { ModuleRegistry } from "../runtime/ModuleRegistry.js"
import { PluginRuntime } from "../runtime/PluginRuntime.js"
import { PluginManager } from "./PluginManager.js"
import { defaultRepository, GitHubCatalog } from "./GitHubCatalog.js"
import { contained, StateReloaded } from "./PluginStore.js"
import { chooseStateChange } from "./StateConflictDialog.js"
import { readPluginMedia } from "./PluginMedia.js"
import { SettingsWindows } from "./SettingsWindows.js"
import { ConsoleWindows } from "./ConsoleWindows.js"
import { pluginConsole, logMessage } from "../runtime/PluginLog.js"

const assets = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const safeModeFlags = ["--bettertuta-safe-mode", "--disable-bettertuta"]
const safeMode = process.argv.some(arg => safeModeFlags.includes(arg))
process.argv = process.argv.filter(arg => !safeModeFlags.includes(arg))
const { values } = parseArgs({
	args: process.argv.slice(1), options: {
		"bettertuta-installed-dir": { type: "string" },
		"bettertuta-catalog": { type: "string", multiple: true },
		"bettertuta-plugin-dir": { type: "string", multiple: true },
	},
	strict: false, allowPositionals: true,
})
const installedDir = values["bettertuta-installed-dir"]
if (installedDir !== undefined && (typeof installedDir !== "string" || !installedDir.trim() || installedDir.startsWith("--") || /^\w+:\/\//.test(installedDir))) {
	throw new Error("--bettertuta-installed-dir requires a local directory path")
}
const index = {}
for (const [name, prefix] of safeMode ? [] : [["module-index-web.json", ""], ["desktop/module-index-main.json", "desktop/"]]) {
	const entries = JSON.parse(await fs.readFile(path.join(assets, name), "utf8"))
	for (const [id, value] of Object.entries(entries)) {
		index[id] ??= { files: [], symbols: value.symbols }
		index[id].files.push(prefix + value.file)
	}
}
const buildInfo = JSON.parse(await fs.readFile(path.join(assets, "bettertuta/revision.json"), "utf8"))
const catalogOverride = values["bettertuta-catalog"] ?? values["bettertuta-plugin-dir"]
const catalogSources = catalogOverride ?? (buildInfo.bundledCatalog ? [] : [defaultRepository])
let remoteCatalog, localPluginDirectories, sourceError
if (catalogSources.length) {
	try {
		if (catalogSources.some(source => typeof source !== "string" || !source.trim() || source.startsWith("--"))) {
			throw new Error("Expected a catalog directory or a GitHub URL")
		}
		if (catalogSources.some(source => /^\w+:\/\//.test(source))) {
			if (catalogSources.length !== 1) throw new Error("A GitHub catalog must be used on its own")
			remoteCatalog = new GitHubCatalog(catalogSources[0])
		} else localPluginDirectories = catalogSources.map(source => path.resolve(source))
	} catch (error) { sourceError = error.message }
}
const manager = new PluginManager(path.join(app.getPath("userData"), "bettertuta"), {
	safeMode, index, revision: buildInfo.revision, catalogRepository: buildInfo.catalogRepository,
	defaults: catalogOverride === undefined && !installedDir && !buildInfo.bundledCatalog && buildInfo.defaults
		? { plugins: buildInfo.defaults.plugins, archive: path.join(assets, "bettertuta", "default-plugins.zip") } : undefined,
	catalogDirectory: path.join(assets, "bettertuta", "catalog"), tutaVersion: buildInfo.tutaVersion, betterTutaVersion: app.getVersion(),
	localPluginDirectories, remoteCatalog, installedDirectory: installedDir && path.resolve(installedDir),
	readAsset: file => fs.readFile(contained(assets, file), "utf8"),
})
manager.store.resolveConflict = chooseStateChange
globalThis.__betterTutaUncaught = error => {
	let source = manager.nodeContext.getStore()
	const unknownInitiator = !source
	if (!source) {
		const revision = /\n\s+at [^\n]*[?&]bt-revision=([\w-]+)/.exec(error?.stack ?? "")?.[1]
		const record = manager.nodeModules.records.get(revision)
		if (!record) return false
		source = { id: record.id, area: "main" }
	}
	manager.logs.append(source.id, source.area, "error", logMessage([error]), Date.now(), manager.logs.epoch, unknownInitiator)
	return true
}
const initialized = await manager.init(() => app.hasSingleInstanceLock() || app.requestSingleInstanceLock({ betterTutaUpdateProbe: true }))
if (sourceError) manager.error ??= sourceError
const settingsWindows = new SettingsWindows(manager, assets)
const consoleWindows = new ConsoleWindows(manager.logs, assets)
globalThis.__betterTutaPanelWindow = (sender, details) => settingsWindows.openPanelWindow(sender, details)
const modules = globalThis.__betterTutaRegistry = new ModuleRegistry()
const runtime = new PluginRuntime({
	area: "main", modules, context: "main",
	run: (id, action) => manager.nodeContext.run({ id, area: "main" }, action),
	load: (plugin, entry) => manager.nodeModules.load(manager.executionRecord(plugin.id), entry),
	request: (method, data) => manager.command(method, data, "main"),
	report: (id, state, error, revision) => manager.command("report", { id, state, error, revision }, "main"),
})
runtime.logger = id => pluginConsole((level, message) => manager.logs.append(id, "main", level, message))
manager.connect("main", "main", (id, method, data) => runtime.call(id, method, data), undefined, "desktop/DesktopBootstrap.js",
	ids => runtime.quiesce(ids))
const mainGeneration = manager.transformVersion
registerHooks({
	load(url, context, nextLoad) {
		if (url.startsWith("file:")) {
			const relative = path.relative(assets, fileURLToPath(url)).split(path.sep).join("/")
			const source = manager.generations.get(mainGeneration).source
			if (source.has(relative)) return { format: "module", shortCircuit: true, source: source.get(relative) }
		}
		return nextLoad(url, context)
	},
})
globalThis.__betterTutaAsset = async url => {
	const parsed = new URL(url)
	if (parsed.hostname !== "app") return null
	if (parsed.searchParams.get("bt-worker") === "1") {
		return new Response(await fs.readFile(path.join(assets, "bettertuta/worker.js")), {
			headers: { "Content-Type": "text/javascript", "Cache-Control": "no-store" },
		})
	}
	const filename = decodeURIComponent(parsed.pathname.slice(1))
	if (filename.startsWith("__bettertuta/media/")) {
		const [, , source, id, revision, ...segments] = filename.split("/")
		const media = await readPluginMedia(manager, source, id, revision, segments.join("/"))
		return media
			? new Response(media.data, { headers: { "Content-Type": media.mime, "X-Content-Type-Options": "nosniff" } })
			: new Response(null, { status: 404 })
	}
	if (filename.startsWith("__bettertuta/plugin/")) {
		const asset = await manager.pluginAsset(url)
		const { getMimeTypeForFile } = modules.get("src/applications/common/desktop/files/DesktopFileFacade.ts")
		const mime = await getMimeTypeForFile(pathToFileURL(asset.filename))
		return new Response(asset.data, { headers: { "Content-Type": mime } })
	}
	if (parsed.searchParams.has("btv") && /\.[cm]?js$/.test(filename)) {
		const source = await manager.moduleSource(filename, parsed.searchParams.get("btv"))
		return new Response(source, { headers: { "Content-Type": "text/javascript", "Cache-Control": "no-store" } })
	}
	return null
}
const pending = new Map()
const rendererCommands = new Set([
	"snapshot", "index", "contexts", "report", "call", "style", "settings", "pluginLogs",
	"catalogDetail", "catalogBrowse", "catalogRefresh", "catalogInstall", "catalogUpdateAll",
	"autoUpdate", "setCompatibilityMode", "enable", "reload", "remove",
])
const trackedContents = new Map()
let nextCall = 0
const remoteCall = (sender, context, message) => new Promise((resolve, reject) => {
	const token = ++nextCall
	const timer = setTimeout(() => { pending.delete(token); reject(new Error("Runtime call timed out")) }, 15000)
	pending.set(token, { resolve, reject, timer, sender: sender.id })
	sender.send("bettertuta:call", { token, context, ...message })
})
app.on("browser-window-created", (_event, window) => {
	const contents = window.webContents
	contents.on("before-input-event", (event, input) => {
		if (input.type !== "keyDown" || input.code !== "KeyI" || !input.control || !input.shift || input.alt || input.meta) return
		const ownerId = settingsWindows.editorFor(contents)?.owner ?? contents.id
		if (trackedContents.get(ownerId) !== false) return
		const owner = webContents.fromId(ownerId)
		if (!owner?.getURL().startsWith("asset://app/")) return
		event.preventDefault()
		if (!input.isAutoRepeat) void remoteCall(owner, "renderer", { operation: "openConsole" }).catch(console.warn)
	})
})
ipcMain.handle("bettertuta:request", async (event, method, data = {}) => {
	try { return { value: await handleRequest(event, method, data) } }
	catch (error) {
		if (error instanceof StateReloaded) return { value: { stateReloaded: true } }
		return { error: String(error?.message ?? error) }
	}
})
async function handleRequest(event, method, data) {
	if (settingsWindows.owns(event.sender) || consoleWindows.owns(event.sender) || event.senderFrame !== event.sender.mainFrame || !event.senderFrame.url.startsWith("asset://app/")) throw new Error("Invalid runtime origin")
	const id = String(event.sender.id) + (data.context?.startsWith("worker:") ? ":" + data.context : ":renderer")
	if (method === "connect") {
		const worker = data.context?.startsWith("worker:")
		if (!worker && trackedContents.get(event.sender.id)) {
			trackedContents.set(event.sender.id, false)
			await manager.windowReloaded()
		}
		const send = message => remoteCall(event.sender, data.context, message)
		manager.connect(id, worker ? "worker" : "renderer", (id, method, value) => send({ id, method, value }), data.version, data.entry,
			ids => send({ operation: "quiesce", value: ids }))
		if (!trackedContents.has(event.sender.id)) {
			const senderId = event.sender.id
			trackedContents.set(senderId, false)
			const disconnect = () => {
				consoleWindows.close(senderId)
				settingsWindows.closeOwnedPanels(senderId)
				for (const key of manager.contexts.keys()) if (key.startsWith(senderId + ":")) manager.disconnect(key)
				for (const [token, item] of pending) if (item.sender === senderId) {
					clearTimeout(item.timer)
					item.reject(new Error("Window closed"))
					pending.delete(token)
				}
			}
			event.sender.once("destroyed", () => { trackedContents.delete(senderId); disconnect() })
			event.sender.on("did-navigate", () => { disconnect(); trackedContents.set(senderId, true) })
		}
		return manager.snapshot()
	}
	if (method === "disconnect") { manager.disconnect(id); return }
	if (method === "reply") {
		const item = pending.get(data.token)
		if (item?.sender === event.sender.id) {
			pending.delete(data.token)
			clearTimeout(item.timer)
			if (data.error) item.reject(new Error(data.error))
			else item.resolve(data.value)
		}
		return
	}
	const parent = BrowserWindow.fromWebContents(event.sender)
	if (method === "openConsole") {
		if (!trackedContents.has(event.sender.id) || data.context !== "renderer") throw new Error("Invalid console owner")
		return consoleWindows.open(event.sender, typeof data.locale === "string" ? data.locale : "en", data.palette)
	}
	if (method === "openPluginFolder") {
		if (!manager.plugins.has(data.id)) throw new Error("Plugin not found")
		const directory = contained(manager.store.plugins, data.id)
		if (!(await fs.lstat(directory)).isDirectory()) throw new Error("Plugin folder not found")
		const error = await shell.openPath(directory)
		if (error) throw new Error(error)
		return
	}
	if (method === "openSettings") {
		const launch = value => remoteCall(event.sender, "renderer", { operation: "openSettingsPanel", value })
		const { ready } = await manager.serialize(() => ({ ready: settingsWindows.open(data.id, data.locale, event.sender.id, data.palette, launch) }))
		return ready
	}
	if (method === "panelDocument") return settingsWindows.panelDocument(event.sender.id, data.token)
	if (method === "settingsTheme") {
		consoleWindows.updateTheme(event.sender.id, data.palette)
		return settingsWindows.updateTheme(event.sender.id, data.palette)
	}
	if (method === "exportSettings") return settingsWindows.exportFile(parent)
	if (method === "importSettings") return settingsWindows.importFile(parent)
	if (method === "exportPlugins" || method === "importPlugins") {
		const filters = [{ name: "ZIP", extensions: ["zip"] }]
		if (method === "exportPlugins") {
			const result = await dialog.showSaveDialog(parent, { defaultPath: "BetterTuta-plugins.zip", filters })
			if (result.canceled) return null
			return manager.command(method, { path: result.filePath }, id)
		} else {
			const result = await dialog.showOpenDialog(parent, { properties: ["openFile"], filters })
			if (result.canceled) return null
			return manager.command(method, { path: result.filePaths[0] }, id)
		}
	}
	if (method === "pick") {
		const result = await dialog.showOpenDialog(parent, { properties: ["openFile"], filters: [{ name: "JavaScript or plugin.json", extensions: ["js", "mjs", "json"] }] })
		if (result.canceled) return null
		return manager.command("install", { path: result.filePaths[0] }, id)
	}
	if (method === "restart") {
		if (manager.settingsEditors.size && Object.values(manager.store.state.pendingUpdates ?? {}).some(update => update.automatic)) {
			return { closeSettingsFirst: true }
		}
		app.relaunch({ args: process.argv.slice(1) })
		app.quit()
		return
	}
	if (!rendererCommands.has(method)) throw new Error("Unsupported renderer command")
	return manager.command(method, data, id)
}
let mainReady = false
manager.listeners.add(snapshot => {
	if (mainReady) void runtime.sync(snapshot)
	for (const sender of webContents.getAllWebContents()) {
		if (!settingsWindows.owns(sender) && !consoleWindows.owns(sender) && sender.getURL().startsWith("asset://app/")) sender.send("bettertuta:update", snapshot)
	}
})
globalThis.BetterTuta = {
	modules, runtime, manager,
	startMain: async () => {
		if (!initialized) {
			app.relaunch({ args: process.argv.slice(1) })
			app.quit()
			return
		}
		if (!manager.safeMode) await manager.store.cleanGeneratedFiles().catch(console.error)
		try {
			if (remoteCatalog && manager.store.state.autoUpdate && !manager.safeMode) {
				void manager.command("catalogRefresh").catch(error => {
					if (!manager.catalogError) { manager.updateError = error.message; manager.notify() }
				})
			} else await manager.updateEligible()
		}
		catch (error) { manager.error ??= "Automatic plugin update failed: " + error.message; manager.notify() }
		mainReady = true
		await runtime.sync(manager.snapshot())
	},
}
await runtime.preload(manager.snapshot())
let closing = false
app.on("before-quit", event => {
	if (closing) return
	event.preventDefault()
	closing = true
	settingsWindows.close()
	consoleWindows.close()
	runtime.close().finally(() => manager.close()).then(() => app.quit(), () => app.quit())
})
await import("../desktop/DesktopBootstrap.js")
