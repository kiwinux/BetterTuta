import koMessages from "../src/i18n/ko.json" with { type: "json" }
import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs/promises"
import path from "node:path"
import { tmpdir } from "node:os"
import { createRequire } from "node:module"
import { pathToFileURL } from "node:url"
import net from "node:net"
import { _electron as electron } from "playwright-core"
import { zipSync } from "fflate"
import { unpackPlugins } from "../src/main/PluginArchive.js"

async function checkMenuPosition(trigger, popup) {
	const anchor = await trigger.boundingBox()
	const bounds = await popup.boundingBox()
	const right = Math.abs(anchor.x + anchor.width - bounds.x - bounds.width)
	const left = Math.abs(anchor.x - bounds.x)
	const below = Math.abs(bounds.y - anchor.y - anchor.height)
	const above = Math.abs(anchor.y - bounds.y - bounds.height)
	assert.ok(Math.min(right, left) < 2 && Math.min(above, below) <= 8, JSON.stringify({ anchor, bounds }))
}

async function verifyUpdateAll(page, manager, catalog) {
	const button = manager.getByRole("button", { name: "Update all", exact: true })
	assert.equal(await button.isDisabled(), true)
	const ids = ["first", "second"]
	const publish = async version => {
		for (const id of ids) {
			const directory = path.join(catalog, id)
			await fs.mkdir(directory, { recursive: true })
			await fs.writeFile(path.join(directory, "plugin.json"), JSON.stringify({ id, name: id, version, entries: { style: "theme.css" } }))
			await fs.writeFile(path.join(directory, "theme.css"), "body { color: inherit }")
		}
	}
	await publish("1")
	await page.evaluate(async ids => {
		await BetterTuta.request("catalogRefresh")
		for (const id of ids) await BetterTuta.request("catalogInstall", { id })
	}, ids)
	await publish("2")
	const search = manager.getByRole("searchbox")
	await search.fill(ids[0])
	await button.click()
	const toast = manager.locator(".bt-job-toast:popover-open")
	await toast.getByText("Updated (2)", { exact: true }).waitFor()
	assert.deepEqual(await page.evaluate(() => BetterTuta.getSnapshot().plugins.map(p => [p.version, p.enabled])), [["2", false], ["2", false]])
	assert.equal(await page.evaluate(() => BetterTuta.getSnapshot().autoUpdate), false)
	await button.click()
	await toast.getByText("No updates available.", { exact: true }).waitFor()
	await search.fill("")
	for (const id of ids) {
		await page.evaluate(id => BetterTuta.request("remove", { id }), id)
		await fs.rm(path.join(catalog, id), { recursive: true })
	}
	await page.evaluate(() => BetterTuta.request("catalogRefresh"))
}

async function verifyCatalog(page, manager) {
	const menu = manager.getByRole("button", { name: "Menu", exact: true })
	const popup = manager.getByRole("menu", { name: "Menu", exact: true })
	const openMenu = async () => {
		await menu.click()
		await popup.waitFor()
		await checkMenuPosition(menu, popup)
		await popup.getByRole("menuitemcheckbox").focus()
		const labelStyles = await popup.locator("button:not(:disabled)").evaluateAll(items => items.map(item => {
			const label = item.lastElementChild
			return [getComputedStyle(label).color, getComputedStyle(item).opacity, getComputedStyle(label).opacity]
		}))
		assert.ok(labelStyles.every(values => values[0] === labelStyles[0][0] && values[1] === "1" && values[2] === "1"))
	}
	const toast = manager.locator(".bt-job-toast:popover-open")
	const search = manager.getByRole("searchbox")
	const installed = manager.getByRole("tab", { name: /Installed plugins/ })
	const browse = manager.getByRole("tab", { name: "Browse plugins" })
	for (const tab of [installed, browse]) {
		await tab.click()
		await search.focus()
		const shortcut = await page.evaluateHandle(() => {
			const handle = event => { if (["s", "c"].includes(event.key)) event.preventDefault() }
			document.addEventListener("keydown", handle)
			return handle
		})
		try {
			await page.keyboard.type("sc")
			assert.equal(await search.inputValue(), "sc")
			await page.keyboard.press("Control+a")
			await page.keyboard.press("Backspace")
			assert.equal(await search.inputValue(), "")
		} finally {
			await page.evaluate(handle => document.removeEventListener("keydown", handle), shortcut)
			await shortcut.dispose()
		}
	}
	await installed.click()
	await openMenu()
	assert.equal(await popup.getByRole("separator").count(), 3)
	await page.keyboard.press("End")
	await page.keyboard.press("Tab")
	assert.equal(await popup.getByRole("menuitemcheckbox").evaluate(node => node === document.activeElement), true)
	assert.equal(await popup.getByRole("menuitem", { name: "Compatibility settings", exact: true }).count(), 0)
	await popup.getByRole("menuitemcheckbox", { name: "Automatically update plugins" }).click()
	await page.waitForFunction(() => window.BetterTuta.getSnapshot().autoUpdate === true)
	await openMenu()
	assert.equal(await popup.getByRole("menuitemcheckbox").getAttribute("aria-checked"), "true")
	await popup.getByRole("menuitem", { name: "Refresh plugin list" }).click()
	await toast.getByText("Plugin list refreshed.", { exact: true }).waitFor()
	await search.fill("saved search")
	await browse.click()
	const catalogSearch = manager.getByRole("searchbox", { name: "Search the catalog" })
	assert.equal(await catalogSearch.inputValue(), "")
	assert.equal(await page.evaluate(() => window.BetterTuta.getSnapshot().catalog.length), 0)
	await installed.click()
	await manager.getByRole("searchbox", { name: "Search installed plugins" }).fill("")
}

async function verifyConsoleInspection(viewer, mail, other) {
	const input = viewer.getByRole("textbox", { name: "JavaScript expression" })
	const roots = viewer.locator('#lines .entry[data-kind="result"] > details')
	const member = (root, key) => root.locator("summary").filter({ has: viewer.getByText(key + ":", { exact: true }) })
	async function expand(expression) {
		const index = await roots.count()
		await input.fill(expression)
		await input.press("Enter")
		const root = roots.nth(index)
		const summary = root.locator(":scope > summary")
		await summary.waitFor()
		assert.ok((await summary.innerText()).length < 120)
		await summary.press("Enter")
		return root
	}
	async function readHistoryLength(history) {
		const prototype = history.locator(":scope > .value-children > details").filter({ has: viewer.getByText("[[Prototype]]:", { exact: true }) })
		await prototype.locator(":scope > summary").click()
		const length = member(prototype, "length")
		await length.click()
		const result = length.locator("..").locator(':scope > .value-children [data-value-type="number"]')
		assert.equal(await result.textContent(), String(await mail.evaluate(() => window.history.length)))
	}
	await readHistoryLength(await expand("window.history"))
	const global = await expand("window")
	await global.getByText("document:", { exact: true }).waitFor()
	assert.match(await member(global, "self").innerText(), /Window \{window: Window/)
	assert.match(await member(global, "history").innerText(), /History \{[^}]*length: \d+/)
	const nestedHistory = member(global, "history").locator("..")
	await nestedHistory.locator(":scope > summary").click()
	await readHistoryLength(nestedHistory)
	const heading = global.locator(":scope > summary")
	const triangle = () => heading.evaluate(node => {
		const icon = getComputedStyle(node, "::before")
		return { shape: icon.clipPath, fill: icon.backgroundColor, angle: new DOMMatrix(icon.transform).b }
	})
	const opened = await triangle()
	assert.match(opened.shape, /^polygon\(/)
	assert.notEqual(opened.fill, "rgba(0, 0, 0, 0)")
	assert.equal(opened.angle, 1)
	await heading.click()
	assert.equal((await triangle()).angle, 0)
	await input.fill('console.log("hello")')
	await input.press("Enter")
	const scalar = viewer.locator('#lines > [data-kind="result"]:has(> div.console-value > .value-row > [data-value-type="undefined"])').last()
	await scalar.waitFor()
	const command = viewer.locator('[data-kind="input"]').filter({ hasText: /^> window$/ })
	const markers = [command.locator(".direction-marker"), global.locator("..").locator(":scope > .direction-marker"), scalar.locator(":scope > .direction-marker")]
	assert.deepEqual(await Promise.all(markers.map(marker => marker.textContent())), ["> ", "< ", "< "])
	const x = node => node.getBoundingClientRect().left
	const origin = await viewer.locator(".prompt > span").evaluate(x)
	for (const marker of markers) assert.equal(await marker.evaluate(x), origin)
	assert.equal(await scalar.locator('[data-value-type="undefined"]').evaluate(x), await input.evaluate(x))
	assert.ok(await heading.evaluate(x) > origin)
	const keys = await mail.evaluate(() => Object.keys(window))
	const array = await expand("Object.keys(window)")
	if (keys.length > 256) await array.getByText(`[${Math.floor((keys.length - 1) / 256) * 256} … ${keys.length - 1}]`, { exact: true }).click()
	const last = array.locator(".value-row").filter({ has: viewer.getByText((keys.length - 1) + ":", { exact: true }) })
	await last.getByText(JSON.stringify(keys.at(-1)), { exact: true }).waitFor()
	await array.locator(":scope > summary").click()
	const object = await expand('window.inspectorReads = 0; const tree = { nested: { value: "inspection-only-value", count: 7, ready: true, get untouched() { window.inspectorReads++; return 3 } }, levels: ["warn", "error", "info", "debug"], get deferred() { window.inspectorReads++; return { status: "read once" } } }; tree.self = tree; tree')
	const nested = member(object, "nested")
	assert.match(await nested.innerText(), /Object \{value: "inspection-only-value", count: 7, ready: true, …\}/)
	const styles = await nested.locator("[data-preview-type]").evaluateAll(nodes => nodes.map(node => [node.dataset.previewType, node.textContent, getComputedStyle(node).color]))
	assert.deepEqual(styles.map(([type, value]) => [type, value]), [
		["key", "value"], ["string", '"inspection-only-value"'], ["key", "count"], ["number", "7"], ["key", "ready"], ["boolean", "true"],
	])
	assert.equal(new Set(styles.map(([, , color]) => color)).size, 4)
	assert.match(await member(object, "levels").innerText(), /Array\(4\) \["warn", "error", "info", …\]/)
	await nested.click()
	const leaf = object.locator('.value-row > [data-value-type="string"]').filter({ hasText: /^"inspection-only-value"$/ })
	await leaf.waitFor()
	assert.equal(await object.locator(".direction-marker").count(), 0)
	assert.equal(await mail.evaluate(() => window.inspectorReads), 0)
	const getter = member(object, "deferred")
	await getter.click()
	await object.getByText('Object {status: "read once"}', { exact: true }).waitFor()
	assert.equal(await mail.evaluate(() => window.inspectorReads), 1)
	const self = member(object, "self")
	await self.click()
	await self.first().locator("..").getByText("nested:", { exact: true }).waitFor()
	await viewer.getByRole("searchbox").fill("unmatched output")
	await viewer.getByRole("searchbox").fill("")
	await leaf.waitFor()
	const sparse = await expand('Object.assign(new Array(70000), {69999: {status: "last"}})')
	await sparse.getByText("[65536 … 69999]", { exact: true }).click()
	await sparse.getByText("[69888 … 69999]", { exact: true }).click()
	assert.match(await member(sparse, "69999").innerText(), /Object \{status: "last"\}/)
	await member(sparse, "69999").click()
	await sparse.getByText('"last"', { exact: true }).waitFor()
	const many = await expand('Object.fromEntries(Array.from({length: 300}, (_, i) => ["item" + i, i]))')
	await many.getByRole("button", { name: /Show more properties/ }).click()
	await many.getByText("item299:", { exact: true }).waitFor()
	const string = await expand('"x".repeat(6000) + "tail"')
	assert.equal(await string.locator("pre").textContent(), "x".repeat(6000) + "tail")
	const reference = await viewer.evaluate(() => window.pluginConsoleWindow.evaluate("({ count: 1 })"))
	const inspect = (page, value) => page.evaluate(({ group, ref }) => window.pluginConsoleWindow.inspect(group, ref, 0), value)
	assert.deepEqual(await inspect(other, reference), { unavailable: true })
	await viewer.evaluate(group => window.pluginConsoleWindow.release(group), reference.group)
	assert.deepEqual(await inspect(viewer, reference), { unavailable: true })
}

async function pressConsoleShortcut(app, page) {
	const owner = await app.browserWindow(page)
	await owner.evaluate(win => {
		win.focus()
		for (const type of ["keyDown", "keyUp"]) {
			win.webContents.sendInputEvent({ type, keyCode: "I", modifiers: ["control", "shift"] })
		}
	})
}

async function verifyConsole(app, page, manager, sibling, secondManager, profile) {
	await manager.getByRole("button", { name: "Menu", exact: true }).click()
	const [window] = await Promise.all([app.waitForEvent("window"), manager.getByRole("menuitem", { name: "View plugin logs" }).click()])
	await window.getByRole("heading", { name: "Plugin console" }).waitFor()
	const disk = window.getByRole("switch", { name: "Save logs to disk" })
	assert.equal(await disk.isChecked(), false)
	await secondManager.getByRole("button", { name: koMessages.manager.menu, exact: true }).click()
	const [second] = await Promise.all([app.waitForEvent("window"), secondManager.getByRole("menuitem", { name: koMessages.manager.openConsole }).click()])
	await second.getByRole("heading", { name: koMessages.console.title }).waitFor()
	const sources = area => window.locator("#lines .entry").filter({ hasText: "[independent/" + area + "] - bt-console-memory" })
	for (const area of ["main", "renderer", "worker"]) await sources(area).first().waitFor()
	const mark = marker => page.evaluate(async marker => {
		const api = window.BetterTuta.runtime.instances.get("independent").api
		for (const area of ["main", "renderer", "worker"]) await api.call(area, "logProbe", marker)
	}, marker)
	await mark("bt-console-memory")
	for (const area of ["main", "renderer", "worker"]) {
		await window.locator(".entry").filter({ hasText: "[independent/" + area + "] - Error: bt-console-memory-detached" }).first().waitFor()
		await window.locator(".entry").filter({ hasText: "[independent/" + area + "] - Error: bt-console-memory-unhandled" }).first().waitFor()
	}
	await assert.rejects(fs.stat(path.join(profile, "bettertuta/logs")), { code: "ENOENT" })
	await disk.click()
	await window.getByText(/Saving new entries to BetterTuta_.*\.log/).waitFor()
	await second.waitForFunction(() => document.querySelector("#disk").checked)
	await page.waitForFunction(() => window.BetterTuta.getSnapshot().logEpoch > 0)
	await mark("bt-console-disk")
	const input = window.getByRole("textbox", { name: "JavaScript expression" })
	await page.evaluate(() => { window.consoleOwnerProbe = "first" })
	await sibling.evaluate(() => { window.consoleOwnerProbe = "second" })
	const otherPrompt = second.getByRole("textbox", { name: koMessages.console.prompt })
	await otherPrompt.fill("window.consoleOwnerProbe")
	await otherPrompt.press("Enter")
	await second.getByText('< "second"', { exact: true }).waitFor()
	await input.fill("window.consoleOwnerProbe")
	await input.press("Enter")
	await window.getByText('< "first"', { exact: true }).waitFor()
	await input.fill('const consoleProbe = await Promise.resolve(21); console.log("bt-console-prompt"); consoleProbe * 2')
	await input.press("Enter")
	await window.getByText("< 42", { exact: true }).waitFor()
	await window.locator(".entry").filter({ hasText: "[console/renderer] - bt-console-prompt" }).waitFor()
	await input.fill("consoleProbe + 1")
	await input.press("Enter")
	await window.getByText("< 22", { exact: true }).waitFor()
	await input.press("ArrowUp")
	assert.equal(await input.inputValue(), "consoleProbe + 1")
	await input.fill('throw new Error("bt-console-result")')
	await input.press("Enter")
	await window.locator('[data-kind="error"]').filter({ hasText: "bt-console-result" }).waitFor()
	await input.fill('await Promise.reject("bt-console-reason")')
	await input.press("Enter")
	await window.getByText("< bt-console-reason", { exact: true }).waitFor()
	await input.fill("40 +")
	await input.press("Shift+Enter")
	await input.press("3")
	await input.press("Enter")
	await window.getByText("< 43", { exact: true }).waitFor()
	await verifyConsoleInspection(window, page, second)
	await disk.click()
	await window.getByText("New logs are stored in memory only.").waitFor()
	await mark("bt-console-paused")
	const [name] = await fs.readdir(path.join(profile, "bettertuta/logs"))
	assert.match(name, /^BetterTuta_\d{4}-\d{2}-\d{2}\.log$/)
	const file = await fs.readFile(path.join(profile, "bettertuta/logs", name), "utf8")
	for (const area of ["main", "renderer", "worker"]) assert.ok(file.includes("[independent/" + area + "] - bt-console-disk"))
	assert.match(file, /\[console\/renderer\] - bt-console-prompt/)
	assert.doesNotMatch(file, /bt-console-memory|bt-console-paused|consoleProbe|bt-console-result|bt-console-reason|inspection-only-value/)
	await window.getByRole("combobox", { name: "All levels" }).selectOption("warn")
	await window.getByRole("searchbox").fill("bt-console-disk")
	assert.equal(await window.locator(".entry").count(), 3)
	await window.getByRole("button", { name: "Clear view" }).click()
	await window.getByText("No console entries.").waitFor()
	await second.locator(".entry").filter({ hasText: "[independent/renderer] - bt-console-disk" }).first().waitFor()
	assert.equal(await fs.readFile(path.join(profile, "bettertuta/logs", name), "utf8"), file)
	await second.close()
	await disk.click()
	await page.waitForFunction(() => window.BetterTuta.getSnapshot().logEpoch > 0)
	await Promise.all([window.waitForEvent("close"), window.keyboard.down("Escape")])
	await mark("bt-console-after-clear")
	const [reopened] = await Promise.all([app.waitForEvent("window"), pressConsoleShortcut(app, page)])
	await reopened.locator(".entry").filter({ hasText: "[independent/main] - bt-console-after-clear" }).first().waitFor()
	assert.equal(await reopened.locator(".entry").filter({ hasText: /bt-console-(memory|disk|paused|prompt)/ }).count(), 0)
	await reopened.close()
	await page.bringToFront()
}

test("packaged settings manage installed plugins across windows and runtimes reload and recover", { timeout: 180000 }, async t => {
	const root = await fs.mkdtemp(path.join(tmpdir(), "bettertuta-app-"))
	let app
	t.after(async () => {
		try { await app?.close() }
		finally { await fs.rm(root, { recursive: true, force: true, maxRetries: 5 }) }
	})
	const require = createRequire(path.resolve("build/tuta/package.json"))
	const asar = await import(pathToFileURL(require.resolve("@electron/asar")))
	const appRoot = path.join(root, "app")
	const archive = path.resolve("build/tuta/artifacts/desktop/win-unpacked/resources/app.asar")
	await fs.mkdir(appRoot)
	const pkg = JSON.parse(asar.extractFile(archive, "package.json"))
	const index = JSON.parse(asar.extractFile(archive, "module-index-web.json"))
	const settingsModule = "src/applications/mail-app/settings/BetterTutaSettings.ts"
	const entry = pathToFileURL(path.join(archive, pkg.main)).href
	pkg.main = "verification.mjs"
	await fs.writeFile(path.join(appRoot, "package.json"), JSON.stringify(pkg))
	const profile = path.join(root, "profile")
	await fs.writeFile(path.join(appRoot, "verification.mjs"), `
import {app} from "electron"
app.setPath("userData",${JSON.stringify(profile)})
app.setPath("temp",${JSON.stringify(root)})
app.getAppPath=()=>${JSON.stringify(archive)}
app.setAsDefaultProtocolClient=()=>true
await import(${JSON.stringify(entry)})
`)
	const fixture = path.join(root, "independent")
	await fs.mkdir(fixture)
	const probeSummary = { en: "A packaged integration probe.", ko: "Integration probe [ko]" }
	await fs.writeFile(path.join(fixture, "plugin.json"), JSON.stringify({
		id: "independent", name: "Independent runtime probe",
		version: "1.2.3", author: "Fixture author", category: "Testing",
		summary: probeSummary, description: { en: "Renderer, worker and main fixture." },
		permissions: ["mail.draft.write", "mail.draft.modify"],
		permissionReasons: { "mail.draft.modify": { en: "Verify declared actions." } },
		entries: { main: "main.js", renderer: "renderer.js", worker: "worker.js", style: "style.css" },
	}))
	const behavior = `
import {logProbe} from "./helper.mjs"
console.debug("bt-console-memory-init")
globalThis.independentModuleLoaded = true
export default {
 async start(api) {
  this.api=api
  const utilities=await api.modules.wait("src/platform-kit/utils/ArrayUtils.ts")
  this.captured=utilities.lastThrow
  api.patch.after("src/platform-kit/utils/ArrayUtils.ts#last",(_self,args,value)=>args[0][0]==="__probe__" ? api.area : undefined)
  api.scope.defer(()=>{globalThis.probeStopped=(globalThis.probeStopped||0)+1})
 },
 messages:{
  logProbe(marker){logProbe(marker); this.api.log.info(marker); setTimeout(()=>{throw new Error(marker+"-detached")},0); void Promise.reject(new Error(marker+"-unhandled"))},
  ping(){return this.captured(["__probe__"])},
  async wasm(){const response=await fetch("./crypto_primitives_bg.wasm"); return [self.location.pathname,WebAssembly.validate(await response.arrayBuffer())]},
  setting(){return this.api.settings.get()},
  port(){return this.port},
  early(){return typeof earlyValue==="undefined" ? null : earlyValue},
 },
 getSettingsPanel({scope}){
  const node=document.createElement("p")
  node.textContent="Independent settings"
  scope.style("main { --independent-panel: active }")
  scope.defer(()=>{globalThis.closedProbePanels=(globalThis.closedProbePanels||0)+1})
  return node
 },
 stop(){}
}
`
	await fs.writeFile(path.join(fixture, "renderer.js"), behavior)
	await fs.writeFile(path.join(fixture, "helper.mjs"), 'export function logProbe(marker){console.warn(marker)}')
	await fs.writeFile(path.join(fixture, "worker.js"), behavior)
	await fs.writeFile(path.join(fixture, "main.js"), behavior.replace("this.api=api", `
this.api=api
const {createServer}=await import("node:net")
const server=createServer(socket=>socket.end("runtime"))
await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve))
this.port=server.address().port
api.scope.defer(()=>new Promise((resolve,reject)=>server.close(error=>error?reject(error):resolve())))
`) + '\nimport {app} from "electron"; const earlyValue=!app.isReady();')
	await fs.writeFile(path.join(fixture, "style.css"), "body { --independent-runtime: enabled; }")
	const transformer = path.join(root, "transformer")
	await fs.mkdir(transformer)
	await fs.writeFile(path.join(transformer, "plugin.json"), JSON.stringify({
		id: "source-probe", name: "Source probe", entries: { transform: "transform.js" },
	}))
	await fs.writeFile(path.join(transformer, "transform.js"), `
export default [{
 module:"src/platform-kit/utils/ArrayUtils.ts",
 transform({find,edit}) {
  console.debug("bt-console-transform")
  const fn=find("last")
  edit.appendLeft(fn.body.start+1,'if('+fn.params[0].name+'[0]==="__transform__") return "changed";')
 }
}]
`)
	const ready = async page => {
		await page.waitForFunction(() => {
			try { return !!window.BetterTuta.modules.get("src/applications/common/api/main/CommonLocator.ts").locator.initialized }
			catch { return false }
		}, null, { timeout: 30000 })
		await page.evaluate(() => window.BetterTuta.modules.get("src/applications/common/api/main/CommonLocator.ts").locator.initialized)
	}
	const openSettings = async (page, code = "en") => {
		await page.locator("#login-view").waitFor()
		await page.evaluate(async ({ moduleId, file, code }) => {
			const { modules, version } = window.BetterTuta
			const url = new URL("/" + file, location.href)
			url.searchParams.set("btv", version)
			await import(url.href)
			const { lang } = modules.get("src/ui/utils/LanguageViewModel.ts")
			await lang.setLanguage({ code, languageTag: code === "ko" ? "ko-KR" : "en-US" })
			const { betterTutaSettings } = modules.get(moduleId)
			const { m } = modules.get("libs/mithril.js")
			const { SettingsView } = modules.get("src/applications/mail-app/settings/SettingsView.ts")
			const { ViewColumn } = modules.get("src/ui/base/ViewColumn.ts")
			const { ViewSlider } = modules.get("src/ui/nav/ViewSlider.ts")
			const { WindowFacadeSingleton } = modules.get("src/applications/common/misc/WindowFacade.ts")
			const { layout_size } = modules.get("src/ui/size.ts")
			const { mailLocator } = modules.get("src/applications/mail-app/mailLocator.ts")
			const header = await mailLocator.appHeaderAttrs()
			const folders = new ViewColumn({ view: () => m("nav.fill-absolute.nav-bg.flex.col.justify-between", [
				lang.get("settings_label"), SettingsView.prototype._aboutThisSoftwareLink.call(settings),
			]) }, 0, {
				minWidth: layout_size.first_col_min_width, maxWidth: layout_size.first_col_max_width,
			})
			const content = new ViewColumn(betterTutaSettings.viewerCreator(), 1, { minWidth: 400, maxWidth: 600 })
			const details = new ViewColumn({ view: () => null }, 1, { minWidth: 500, maxWidth: 2400 })
			const standardViewSlider = new ViewSlider([folders, content, details], WindowFacadeSingleton.windowFacade)
			const settings = {
				_selectedFolder: betterTutaSettings, _settingsFoldersColumn: folders, _settingsColumn: content,
				standardViewSlider, viewSlider: standardViewSlider,
			}
			const host = document.createElement("section")
			host.id = "runtime-manager-test"
			Object.assign(host.style, { position: "fixed", inset: "0", overflow: "auto", zIndex: "10", background: "white" })
			document.querySelector("#root .main-view").appendChild(host)
			m.mount(host, { view: () => SettingsView.prototype.view.call(settings, { attrs: { header } }) })
		}, { moduleId: settingsModule, file: index[settingsModule].file, code })
		return page.locator("#runtime-manager-test")
	}
	const newWindow = async page => {
		const [other] = await Promise.all([
			app.waitForEvent("window"),
			page.evaluate(() => window.BetterTuta.modules.get("src/applications/common/api/main/CommonLocator.ts").locator.desktopSystemFacade.openNewWindow()),
		])
		await ready(other)
		return other
	}
	const emptyCatalog = path.join(root, "empty-catalog")
	await fs.mkdir(emptyCatalog)
	const start = async flags => {
		app = await electron.launch({
			executablePath: path.resolve("build/tuta/node_modules/electron/dist/electron.exe"),
			args: [appRoot, "--bettertuta-catalog=" + emptyCatalog, ...(flags ?? [])], env: { ...process.env, ELECTRON_DISABLE_SECURITY_WARNINGS: "true" },
			timeout: 30000,
		})
		app.process().stderr.on("data", data => console.error(data.toString().slice(0, 1800)))
		const page = await app.firstWindow()
		page.on("pageerror", error => console.error("Renderer:", error.message))
		await page.waitForFunction(() => !!window.BetterTuta && !!window.nativeApp, null, { timeout: 30000 })
		await ready(page)
		return page
	}
	const page = await start()
	const buildInfo = JSON.parse(asar.extractFile(archive, "bettertuta/revision.json"))
	const defaults = JSON.parse(await fs.readFile("default-plugins.json", "utf8"))
	assert.deepEqual(buildInfo.defaults, defaults)
	const bundled = unpackPlugins(asar.extractFile(archive, "bettertuta/default-plugins.zip"))
	assert.deepEqual(bundled.map(pkg => pkg.manifest.id).sort(), defaults.plugins.map(p => p.id).sort())
	await page.locator("#login-view").getByText("BetterTuta v" + pkg.version, { exact: true }).waitFor()
	await page.locator('#login-view input[autocomplete="email"]').focus()
	const [logs] = await Promise.all([
		app.waitForEvent("window", { timeout: 10000 }),
		pressConsoleShortcut(app, page),
	])
	await logs.locator("#lines").waitFor({ state: "attached" })
	const logWindow = await app.browserWindow(logs)
	await logWindow.evaluate(win => win.minimize())
	await page.bringToFront()
	await pressConsoleShortcut(app, page)
	await logs.waitForFunction(() => document.visibilityState === "visible", null, { timeout: 10000 })
	assert.equal(await logWindow.evaluate(win => win.isMinimized()), false)
	assert.equal(app.windows().filter(view => view.url().endsWith("/ConsoleWindow.html")).length, 1)
	assert.equal(await (await app.browserWindow(page)).evaluate(win => win.webContents.isDevToolsOpened()), false)
	await logs.close()
	await page.waitForFunction(() => window.BetterTuta.modules.modules.has("src/platform-kit/utils/ArrayUtils.ts"), null, {timeout:30000})
	const baseline = await page.evaluate(() => window.BetterTuta.modules.get("src/platform-kit/utils/ArrayUtils.ts").lastThrow(["baseline"]))
	assert.equal(baseline, "baseline")
	const manager = await openSettings(page)
	await manager.getByText("No plugins installed.", { exact: true }).waitFor()
	assert.equal(await manager.locator(".environment .bettertuta-version").innerText(), "BetterTuta v" + pkg.version)
	assert.equal(await manager.locator(".environment .tuta-version").innerText(), "Current Tuta version v" + buildInfo.tutaVersion)
	const about = manager.getByRole("button", { name: "About", exact: true })
	const versions = ["BetterTuta v" + pkg.version, "Tuta v" + buildInfo.tutaVersion]
	assert.deepEqual(await about.locator(":scope > div").allTextContents(), [...versions, "About"])
	assert.equal(await about.getAttribute("aria-description"), versions.join(", "))
	const mainWindow = await app.browserWindow(page)
	const originalSize = await mainWindow.evaluate(win => win.getContentSize())
	for (const width of [500, 720, 1262, 1920, originalSize[0]]) {
		const contentWidth = await mainWindow.evaluate((win, size) => {
			win.setContentSize(...size)
			return win.getContentSize()[0]
		}, [width, originalSize[1]])
		await page.waitForFunction(width => {
			const pane = document.querySelector("#runtime-manager-test .bt-manager")
			const column = pane.closest(".view-column")
			return window.innerWidth === width && Math.abs(column.getBoundingClientRect().right - width) <= 1
				&& Math.abs(pane.getBoundingClientRect().right + parseFloat(getComputedStyle(pane.parentElement).paddingRight) - width) <= 1
		}, contentWidth, { timeout: 5000 })
		assert.equal(await manager.evaluate(host => {
			const search = host.querySelector(".search-tools").getBoundingClientRect()
			const filters = host.querySelector(".list-filters").getBoundingClientRect()
			const besideSearch = filters.left >= search.right - 1
			const toolbarWidth = host.querySelector(".list-toolbar").clientWidth
			return (besideSearch || (toolbarWidth < 720 && filters.top >= search.bottom - 1)) && !!host.querySelector(".tabs .count")
		}), true)
		const menu = manager.getByRole("button", { name: "Menu", exact: true })
		await menu.click()
		await checkMenuPosition(menu, manager.getByRole("menu", { name: "Menu", exact: true }))
		await page.keyboard.press("Escape")
	}
	await verifyUpdateAll(page, manager, emptyCatalog)
	await verifyCatalog(page, manager)
	await app.evaluate(({ dialog }, manifest) => {
		const nativePicker = dialog.showOpenDialog
		dialog.showOpenDialog = async () => {
			dialog.showOpenDialog = nativePicker
			return { canceled: false, filePaths: [manifest] }
		}
	}, path.join(fixture, "plugin.json"))
	await manager.getByRole("button", { name: "Install local plugin", exact: true }).click()
	const title = manager.getByRole("button", { name: "Independent runtime probe", exact: true })
	await manager.locator(".bt-job-toast:popover-open").getByText("Installed", { exact: true }).waitFor()
	const disabledGroup = manager.getByRole("button", { name: /^Disabled\s*1$/ })
	await disabledGroup.waitFor()
	assert.equal(await disabledGroup.getAttribute("aria-expanded"), "false")
	await disabledGroup.press("Space")
	await title.waitFor()
	assert.equal(await manager.getByRole("switch").isChecked(), false)
	const search = manager.getByRole("searchbox", { name: "Search installed plugins" })
	await search.fill("unmatched phrase")
	await manager.getByText("No plugins match these filters.", { exact: true }).waitFor()
	assert.equal(await title.count(), 0)
	await search.fill("fixture author")
	await title.waitFor()
	const selectFilter = async (key, name) => {
		await manager.locator('[data-filter="' + key + '"]').getByRole("button").click()
		await page.getByRole("option", { name, exact: true }).click()
	}
	await selectFilter("category", "Testing")
	await selectFilter("status", "Enabled")
	await manager.getByText("No plugins match these filters.", { exact: true }).waitFor()
	await selectFilter("status", "Disabled")
	assert.equal(await manager.locator(".plugin .summary").textContent(), probeSummary.en)
	assert.equal(await manager.locator(".plugin .metadata .version").innerText(), "v1.2.3")
	const menuGear = manager.locator('[data-icon="GearWheelFilled"] svg')
	assert.equal(await menuGear.evaluate(svg => {
		const { IconsSvg } = window.BetterTuta.modules.get("src/ui/base/icons/Icons.ts")
		const source = new DOMParser().parseFromString(IconsSvg.GearWheelFilled, "image/svg+xml")
		return svg.querySelector("path").getAttribute("d") === source.querySelector("path").getAttribute("d")
			&& getComputedStyle(svg).fill === getComputedStyle(svg).color
	}), true)
	await title.click()
	const details = page.getByRole("dialog", { name: "Independent runtime probe", exact: true })
	await app.evaluate(({ shell }) => {
		const openPath = shell.openPath
		globalThis.openedPluginFolder = new Promise(resolve => {
			shell.openPath = async directory => {
				shell.openPath = openPath
				resolve(directory)
				return ""
			}
		})
	})
	await details.getByRole("button", { name: "Open folder", exact: true }).click()
	assert.equal(await app.evaluate(() => globalThis.openedPluginFolder), path.join(profile, "bettertuta", "plugins", "independent"))
	assert.equal(await details.getByRole("button", { name: "Plugin settings", exact: true }).count(), 0)
	await assert.rejects(page.evaluate(() => window.BetterTuta.request("openPluginFolder", { id: "../cache" })), /Plugin not found/)
	for (const method of ["install", "importSettingsData", "saveSettings"]) {
		await assert.rejects(page.evaluate(method => window.BetterTuta.request(method), method), /Unsupported renderer command/)
	}
	await details.getByRole("heading", { name: "Description", exact: true }).locator("..").getByRole("button", { name: "Show more", exact: true }).click()
	await details.getByText("Renderer, worker and main fixture.", { exact: true }).waitFor()
	const previousTheme = await page.evaluate(() => window.BetterTuta.modules.get("src/applications/mail-app/mailLocator.ts").mailLocator.themeController.themePreference)
	for (const preference of ["dark_secondary", "true_dark", "light", previousTheme]) {
		const palette = await page.evaluate(async preference => {
			const controller = window.BetterTuta.modules.get("src/applications/mail-app/mailLocator.ts").mailLocator.themeController
			await controller.setThemePreference(preference, false)
			const { surface, on_surface } = controller.getCurrentTheme()
			const serialized = color => { const option = new Option(); option.style.color = color; return option.style.color }
			const { getElevatedBackground } = window.BetterTuta.modules.get("src/ui/theme.ts")
			return { surface: serialized(surface), elevated: serialized(getElevatedBackground()), ink: serialized(on_surface) }
		}, preference)
		assert.equal(await manager.locator(".bt-manager").evaluate(node => getComputedStyle(node).backgroundColor), palette.surface)
		assert.equal(await details.evaluate(node => getComputedStyle(node).backgroundColor), palette.elevated)
		assert.equal(await manager.locator(".title-link").evaluate(node => getComputedStyle(node).color), palette.ink)
	}
	const drafts = details.getByRole("listitem").filter({ has: page.getByText("Drafts", { exact: true }) })
	assert.deepEqual(await drafts.locator("strong").allTextContents(), ["Drafts", "Edit"])
	await drafts.getByText("Compose", { exact: true }).waitFor()
	await drafts.getByText(/Verify declared actions\./).waitFor()
	assert.equal(await page.evaluate(() => window.independentModuleLoaded), undefined)
	assert.equal(await app.evaluate(() => globalThis.independentModuleLoaded), undefined)
	await details.getByRole("button", { name: "Enable", exact: true }).click()
	await details.getByRole("button", { name: "Disable", exact: true }).waitFor()
	await details.getByRole("button", { name: "Close", exact: true }).click()
	await manager.getByText("No plugins match these filters.", { exact: true }).waitFor()
	await selectFilter("status", "Enabled")
	await manager.getByRole("switch", { checked: true }).waitFor()
	await selectFilter("status", "All statuses")
	await page.waitForFunction(() => [...window.BetterTuta.runtime.instances.values()].some(p=>p.instance?.captured))
	assert.equal(await page.evaluate(() => window.BetterTuta.runtime.call("independent", "ping")), "renderer")
	assert.equal(await app.evaluate(() => globalThis.BetterTuta.runtime.call("independent", "ping")), "main")
	const port = await app.evaluate(() => globalThis.BetterTuta.runtime.call("independent","port"))
	assert.equal(await new Promise((resolve, reject) => {
		const socket = net.connect(port, "127.0.0.1")
		socket.once("data", data => { socket.destroy(); resolve(data.toString()) })
		socket.once("error", reject)
	}), "runtime")
	await page.waitForFunction(() => window.BetterTuta.getSnapshot().plugins.some(p=>p.contexts.some(c=>c.area==="worker"&&c.state==="Active")), null, {timeout:30000})
	assert.equal(await page.evaluate(() => window.BetterTuta.runtime.instances.get("independent").api.call("worker","ping")), "worker")
	assert.deepEqual(await page.evaluate(() => window.BetterTuta.runtime.instances.get("independent").api.call("worker","wasm")), ["/worker-bootstrap-Win32.js", true])
	const sibling = await newWindow(page)
	const secondManager = await openSettings(sibling, "ko")
	await verifyConsole(app, page, manager, sibling, secondManager, profile)
	const ko = koMessages.manager
	await secondManager.getByText(probeSummary.ko, { exact: true }).waitFor({ state: "attached" })
	const siblingWindow = await app.browserWindow(sibling)
	const siblingSize = await siblingWindow.evaluate(win => win.getContentSize())
	for (const width of [500, siblingSize[0]]) {
		const actual = await siblingWindow.evaluate((win, size) => { win.setContentSize(...size); return win.getContentSize()[0] }, [width, siblingSize[1]])
		await sibling.waitForFunction(width => innerWidth === width, actual)
		const options = secondManager.getByRole("button", { name: ko.optionsFor.replace("{name}", "Independent runtime probe"), exact: true })
		await options.click()
		const reload = secondManager.getByRole("menuitem", { name: ko.reload, exact: true })
		assert.equal(await reload.evaluate(button => {
			const range = document.createRange()
			range.selectNodeContents(button)
			const bounds = button.getBoundingClientRect()
			const popup = button.parentElement.getBoundingClientRect()
			return popup.left >= 0 && popup.right <= innerWidth + 1 && [...range.getClientRects()].every(rect =>
				rect.left >= bounds.left && rect.right <= bounds.right + 1 && rect.bottom <= bounds.bottom + 1)
		}), true)
		await sibling.keyboard.press("Escape")
	}
	await secondManager.getByRole("button", { name: "Independent runtime probe", exact: true }).click()
	const translated = sibling.getByRole("dialog", { name: "Independent runtime probe", exact: true })
	const koreanMode = translated.getByRole("combobox", { name: ko.versionMismatchSetting, exact: true })
	assert.deepEqual(await koreanMode.locator("option").allTextContents(), [ko.ignoreMismatch + ko.defaultSuffix, ko.blockMismatch])
	await translated.getByRole("heading", { name: koMessages.detail.description, exact: true }).locator("..").getByRole("button", { name: koMessages.detail.more, exact: true }).click()
	await translated.getByRole("heading", { name: koMessages.detail.permissions, exact: true }).waitFor()
	await translated.getByText("Renderer, worker and main fixture.", { exact: true }).waitFor()
	await translated.getByRole("button", { name: koMessages.detail.close, exact: true }).click()
	await secondManager.getByRole("switch", { checked: true }).waitFor()
	await sibling.waitForFunction(() => window.BetterTuta.runtime.instances.get("independent")?.instance?.captured)
	assert.equal(await sibling.evaluate(() => window.BetterTuta.runtime.call("independent","ping")), "renderer")
	assert.equal(await app.evaluate(() => globalThis.BetterTuta.runtime.call("independent","port")), port)
	await page.evaluate(() => {
		const plugin = window.BetterTuta.runtime.instances.get("independent").instance
		const original = plugin.getSettingsPanel
		plugin.getSettingsPanel = () => {
			plugin.getSettingsPanel = original
			throw new Error("Settings panel fixture failed")
		}
	})
	await manager.getByRole("button", { name: "Independent runtime probe settings", exact: true }).click()
	await manager.locator(".bt-job-toast:popover-open").getByText("Could not open settings for Independent runtime probe.", { exact: true }).waitFor()
	assert.equal(await manager.locator(".bt-plugin-panel").count(), 0)
	await title.click()
	const [customWindow] = await Promise.all([app.waitForEvent("window"), details.getByRole("button", { name: "Plugin settings", exact: true }).click()])
	const panel = await customWindow.getByText("Independent settings", { exact: true }).elementHandle()
	assert.equal(await panel.evaluate(node => getComputedStyle(node).getPropertyValue("--independent-panel").trim()), "active")
	const [panelLogs] = await Promise.all([app.waitForEvent("window", { timeout: 10000 }), pressConsoleShortcut(app, customWindow)])
	await panelLogs.getByRole("heading", { name: "Plugin console" }).waitFor()
	const consoleParent = await (await app.browserWindow(panelLogs)).evaluate(win => win.getParentWindow().id)
	assert.equal(consoleParent, await (await app.browserWindow(page)).evaluate(win => win.id))
	await panelLogs.close()
	assert.equal(await manager.getByText("Independent settings", { exact: true }).count(), 0)
	await details.getByRole("button", { name: "Close", exact: true }).click()
	await page.evaluate(() => window.BetterTuta.runtime.instances.get("independent").api.settings.set("arbitrary", { count: 7 }))
	await sibling.waitForFunction(() => window.BetterTuta.runtime.instances.get("independent")?.api.settings.get().arbitrary?.count===7)
	assert.equal(await panel.evaluate(node => node.isConnected), true)
	await panel.dispose()
	assert.deepEqual(await app.evaluate(() => globalThis.BetterTuta.runtime.call("independent","setting")), { arbitrary: { count: 7 } })
	await customWindow.close()
	await page.waitForFunction(() => window.closedProbePanels === 1)
	const [reopenedPanel] = await Promise.all([app.waitForEvent("window"),
		manager.getByRole("button", { name: "Independent runtime probe settings", exact: true }).click()])
	await reopenedPanel.getByText("Independent settings", { exact: true }).waitFor()
	await Promise.all([reopenedPanel.waitForEvent("close"), secondManager.getByRole("switch").click()])
	await manager.getByRole("switch", { checked: false }).waitFor()
	await page.waitForFunction(() => !window.BetterTuta.runtime.instances.size)
	await page.waitForFunction(() => window.closedProbePanels === 2)
	await sibling.waitForFunction(() => !window.BetterTuta.runtime.instances.size)
	await assert.rejects(new Promise((resolve, reject) => {
		const socket = net.connect(port, "127.0.0.1")
		socket.once("connect", () => { socket.destroy(); resolve() })
		socket.once("error", reject)
	}))
	assert.equal(await page.evaluate(() => window.BetterTuta.modules.get("src/platform-kit/utils/ArrayUtils.ts").lastThrow(["__probe__"])), "__probe__")
	assert.equal(await page.evaluate(() => getComputedStyle(document.body).getPropertyValue("--independent-runtime")), "")
	assert.equal(await sibling.evaluate(() => getComputedStyle(document.body).getPropertyValue("--independent-runtime")), "")
	await manager.getByRole("switch").click()
	await secondManager.getByRole("switch", { checked: true }).waitFor()
	await page.waitForFunction(() => window.BetterTuta.runtime.instances.get("independent")?.instance?.captured)
	await manager.getByRole("button", { name: "Options for Independent runtime probe", exact: true }).click()
	await manager.getByRole("menuitem", { name: "Reload", exact: true }).click()
	await manager.locator(".bt-job-toast:popover-open").getByText("Independent runtime probe · Reloaded", { exact: true }).waitFor()
	await page.waitForFunction(() => globalThis.probeStopped >= 2)
	const installed = path.join(profile, "bettertuta/plugins/independent/renderer.js")
	await fs.writeFile(installed, behavior.replace('? api.area : undefined', '? "updated:" + api.area : undefined'))
	await page.waitForFunction(() => {
		try { return window.BetterTuta.modules.get("src/platform-kit/utils/ArrayUtils.ts").lastThrow(["__probe__"]) === "updated:renderer" } catch { return false }
	})
	assert.equal(await page.evaluate(() => window.BetterTuta.runtime.call("independent","ping")), "updated:renderer")
	const packageDir = path.dirname(installed)
	const updateFiles = {}
	for (const name of await fs.readdir(packageDir)) {
		const data = await fs.readFile(path.join(packageDir, name), "utf8")
		if (name === "plugin.json") updateFiles[name] = Buffer.from(JSON.stringify({ ...JSON.parse(data), version: "1.2.4" }))
		else if (name.endsWith(".js")) updateFiles[name] = Buffer.from('import {release} from "./release.mjs";\n' + data.replace("messages:{", "messages:{ release(){return release},"))
		else updateFiles[name] = Buffer.from(data)
	}
	updateFiles["release.mjs"] = Buffer.from('export const release = "1.2.4"')
	const liveArchive = path.join(root, "live-update.zip")
	await fs.writeFile(liveArchive, zipSync(updateFiles))
	const stopped = await app.evaluate(async (_electron, archive) => {
		const { manager, runtime } = globalThis.BetterTuta
		const install = manager.store.installPackages
		let atSwap
		manager.store.installPackages = function (...args) {
			atSwap = { main: runtime.instances.has("independent"), states: [...manager.contexts.values()].map(c => [c.area, c.status.independent?.state]) }
			return install.apply(this, args)
		}
		try { await manager.command("importPlugins", { path: archive }) }
		finally { manager.store.installPackages = install }
		return atSwap
	}, liveArchive)
	assert.equal(stopped.main, false)
	assert.ok(stopped.states.filter(([area]) => area === "renderer").length >= 2)
	assert.ok(stopped.states.some(([area]) => area === "worker"))
	assert.ok(stopped.states.every(([, state]) => state === "Disabled"), JSON.stringify(stopped.states))
	for (const window of [page, sibling]) {
		await window.waitForFunction(() => window.BetterTuta.runtime.instances.get("independent")?.instance?.messages.release)
		assert.equal(await window.evaluate(() => window.BetterTuta.runtime.call("independent", "release")), "1.2.4")
	}
	assert.equal(await app.evaluate(() => globalThis.BetterTuta.runtime.call("independent", "release")), "1.2.4")
	assert.equal(await page.evaluate(() => window.BetterTuta.runtime.instances.get("independent").api.call("worker", "release")), "1.2.4")
	await app.evaluate(async (_electron, manifest) => {
		await globalThis.BetterTuta.manager.command("install", { path: manifest })
		await globalThis.BetterTuta.manager.command("enable", { id: "source-probe", enabled: true })
	}, path.join(transformer, "plugin.json"))
	const transforms = await app.evaluate(() => {
		const snapshot=globalThis.BetterTuta.manager.snapshot()
		return { count:globalThis.BetterTuta.manager.transformed.size, plugin:snapshot.plugins.find(p=>p.id==="source-probe") }
	})
	assert.ok(!transforms.plugin.error, transforms.plugin.error)
	assert.ok(transforms.count > 0)
	assert.ok(await app.evaluate(() => globalThis.BetterTuta.manager.logs.read().entries.some(e => e.area === "transform" && e.line.endsWith("bt-console-transform"))))
	assert.ok(transforms.plugin.contexts.some(c => c.state === "Restart required"))
	assert.equal(await page.evaluate(() => window.BetterTuta.modules.get("src/platform-kit/utils/ArrayUtils.ts").lastThrow(["__transform__"])), "__transform__")
	await Promise.all([page.waitForEvent("domcontentloaded"), page.evaluate(() => { void window.BetterTuta.reload() })])
	await ready(page)
	await page.waitForFunction(() => window.BetterTuta?.modules.modules.has("src/platform-kit/utils/ArrayUtils.ts"))
	assert.equal(await page.evaluate(() => window.BetterTuta.modules.get("src/platform-kit/utils/ArrayUtils.ts").lastThrow(["__transform__"])), "changed")
	assert.equal(await sibling.evaluate(() => window.BetterTuta.modules.get("src/platform-kit/utils/ArrayUtils.ts").lastThrow(["__transform__"])), "__transform__")
	await app.close()
	const restarted = await start()
	assert.ok(await restarted.evaluate(() => window.BetterTuta.getSnapshot().logEpoch > 0))
	const [restoredConsole] = await Promise.all([app.waitForEvent("window"), pressConsoleShortcut(app, restarted)])
	const restoredDisk = restoredConsole.locator("#disk")
	await restoredConsole.waitForFunction(() => document.querySelector("#disk")?.checked)
	await restarted.evaluate(async () => { window.BetterTuta.console.info("bt-persisted-on"); await window.BetterTuta.flushConsole() })
	await restoredDisk.click()
	await restarted.waitForFunction(() => window.BetterTuta.getSnapshot().logEpoch === 0)
	await restoredConsole.close()
	const nativeLog = await fs.readFile(path.join(profile, "logs/tutanota_desktop.log"), "utf8")
	assert.doesNotMatch(nativeLog, /bt-console-(memory|paused|disk|prompt|result|transform)/)
	await restarted.waitForFunction(() => window.BetterTuta?.modules.modules.has("src/platform-kit/utils/ArrayUtils.ts"))
	assert.equal(await app.evaluate(() => globalThis.BetterTuta.modules.get("src/platform-kit/utils/ArrayUtils.ts").lastThrow(["__transform__"])), "changed")
	assert.equal(await app.evaluate(() => globalThis.BetterTuta.runtime.call("independent","early")), true)
	await app.evaluate(() => globalThis.BetterTuta.manager.command("enable", { id: "source-probe", enabled: false }))
	const affectedManager = await openSettings(restarted)
	await fs.writeFile(path.join(emptyCatalog, "catalog.json"), JSON.stringify({ plugins: [] }))
	await fs.writeFile(path.join(emptyCatalog, "blacklist.json"), JSON.stringify({
		blockedPlugins: [{ id: "source-probe", reason: "Withdrawn" }],
	}))
	await restarted.evaluate(() => window.BetterTuta.request("catalogRefresh"))
	await affectedManager.locator(".bt-pending").getByText("Restart Tuta to clear code changed by a blocked plugin.", { exact: true }).waitFor()
	await affectedManager.locator(".bt-pending").getByRole("button", { name: "Restart app", exact: true }).waitFor()
	await Promise.all([restarted.waitForEvent("domcontentloaded"), restarted.evaluate(() => { void window.BetterTuta.reload() })])
	await ready(restarted)
	await restarted.waitForFunction(() => window.BetterTuta?.modules.modules.has("src/platform-kit/utils/ArrayUtils.ts"))
	assert.equal(await restarted.evaluate(() => window.BetterTuta.modules.get("src/platform-kit/utils/ArrayUtils.ts").lastThrow(["__transform__"])), "__transform__")
	await app.close()
	const recovered = await start(["--bettertuta-safe-mode"])
	assert.equal(await recovered.evaluate(() => window.BetterTuta.getSnapshot().logEpoch), 0)
	assert.equal(await recovered.evaluate(() => window.BetterTuta.getSnapshot().safeMode), true)
	assert.equal(await recovered.evaluate(() => window.BetterTuta.runtime.instances.size), 0)
	const recoveryManager = await openSettings(recovered)
	const enabledSwitch = recoveryManager.getByRole("switch", { checked: true })
	assert.equal(await enabledSwitch.isEnabled(), true)
	await enabledSwitch.click()
	await recovered.waitForFunction(() => window.BetterTuta.getSnapshot().plugins.find(p => p.id === "independent")?.enabled === false)
	await app.close()
	const normal = await start()
	assert.equal(await normal.evaluate(() => window.BetterTuta.getSnapshot().logEpoch), 0)
	await normal.evaluate(async () => { window.BetterTuta.console.info("bt-persisted-off"); await window.BetterTuta.flushConsole() })
	const logDir = path.join(profile, "bettertuta/logs")
	const persisted = (await Promise.all((await fs.readdir(logDir)).map(name => fs.readFile(path.join(logDir, name), "utf8")))).join("\n")
	assert.match(persisted, /bt-persisted-on/)
	assert.doesNotMatch(persisted, /bt-persisted-off/)
	assert.equal(await normal.evaluate(() => window.BetterTuta.getSnapshot().safeMode), false)
	assert.equal(await normal.evaluate(() => window.BetterTuta.runtime.instances.size), 0)
	const finalManager = await openSettings(normal)
	const other = await newWindow(normal)
	const otherManager = await openSettings(other)
	await finalManager.getByRole("searchbox").fill("Source probe")
	await otherManager.getByRole("searchbox").fill("Source probe")
	const sourceTitle = finalManager.getByRole("button", { name: "Source probe", exact: true })
	await sourceTitle.click()
	const legacyDetails = normal.getByRole("dialog", { name: "Source probe", exact: true })
	await legacyDetails.getByRole("heading", { name: "Source probe", exact: true }).waitFor()
	assert.equal(await legacyDetails.getByRole("heading", { name: "Permissions", exact: true }).count(), 0)
	const sourceRow = otherManager.locator(".bt-row").filter({ has: other.getByRole("button", { name: "Source probe", exact: true }) })
	await sourceRow.getByRole("button", { name: "Source probe", exact: true }).click()
	const remove = other.getByRole("dialog").getByRole("button", { name: "Remove", exact: true })
	await remove.waitFor()
	const removeStyle = () => remove.evaluate(node => {
		const css = getComputedStyle(node)
		return [css.backgroundColor, css.borderTopColor, css.color]
	})
	const idle = await removeStyle()
	assert.equal(idle[0], "rgba(0, 0, 0, 0)")
	assert.equal(idle[1], idle[2])
	await remove.hover()
	assert.equal((await removeStyle())[0], idle[1])
	await remove.click()
	await legacyDetails.waitFor({ state: "hidden" })
	await sourceTitle.waitFor({ state: "hidden" })
	await sourceRow.waitFor({ state: "hidden" })
	assert.deepEqual(await normal.evaluate(() => window.BetterTuta.getSnapshot().plugins.map(p => p.id)), ["independent"])
})
