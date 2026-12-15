import koMessages from "../src/i18n/ko.json" with { type: "json" }
import { messagesFor } from "../src/i18n/index.js"
import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs/promises"
import path from "node:path"
import { tmpdir } from "node:os"
import { createRequire } from "node:module"
import { pathToFileURL } from "node:url"
import { execFile } from "node:child_process"
import { promisify } from "node:util"
import { _electron as electron } from "playwright-core"

test("a packaged settings window previews unsaved choices without changing the plugin", { timeout: 90000 }, async t => {
	const root = await fs.mkdtemp(path.join(tmpdir(), "bettertuta-settings-window-"))
	let app
	t.after(async () => {
		try { await app?.close() }
		finally { await fs.rm(root, { recursive: true, force: true, maxRetries: 5 }) }
	})
	const require = createRequire(path.resolve("build/tuta/package.json"))
	const asar = await import(pathToFileURL(require.resolve("@electron/asar")))
	const { flipFuses, getCurrentFuseWire, FuseVersion, FuseV1Options } = require("@electron/fuses")
	const shipped = path.resolve("build/tuta/artifacts/desktop/win-unpacked")
	const archive = path.join(shipped, "resources", "app.asar")
	const testElectron = path.join(root, "electron", "electron.exe")
	await fs.cp(path.resolve("build/tuta/node_modules/electron/dist"), path.dirname(testElectron), { recursive: true })
	const filePrivilege = FuseV1Options.GrantFileProtocolExtraPrivileges
	await flipFuses(testElectron, { version: FuseVersion.V1, [filePrivilege]: false })
	const [testFuses, shippedFuses] = await Promise.all([getCurrentFuseWire(testElectron), getCurrentFuseWire(path.join(shipped, "Tuta.exe"))])
	assert.equal(testFuses[filePrivilege], shippedFuses[filePrivilege])
	const pkg = JSON.parse(asar.extractFile(archive, "package.json").toString("utf8"))
	const appRoot = path.join(root, "host")
	await fs.mkdir(appRoot)
	await fs.writeFile(path.join(appRoot, "test-entry.mjs"), [
		'import {app, dialog} from "electron"',
		'import {writeFile} from "node:fs/promises"',
		'app.setPath("userData", ' + JSON.stringify(path.join(root, "profile")) + ')',
		'app.setPath("temp", ' + JSON.stringify(root) + ')',
		'app.getAppPath = () => ' + JSON.stringify(archive),
		'app.setAsDefaultProtocolClient = () => true',
		'if (process.argv.includes("--bettertuta-installed-dir=")) {',
		'  app.getLocale = () => "en-US"',
		'  dialog.showMessageBox = async options => { await writeFile(' + JSON.stringify(path.join(root, "startup-warning.json")) + ', JSON.stringify(options)); return {response: 2} }',
		'}',
		'await import(' + JSON.stringify(pathToFileURL(path.join(archive, pkg.main)).href) + ')',
	].join("\n"))
	await fs.writeFile(path.join(appRoot, "package.json"), JSON.stringify({ name: "settings-test-host", main: "test-entry.mjs" }))

	const fixture = path.join(root, "package")
	await fs.mkdir(fixture)
	const choices = ["left", "right"].map(value => ({ value, label: value }))
	const images = choices.map(({ value }) => ({ value, src: value + ".gif" }))
	const manifest = {
		id: "window-preview", name: "Window preview", version: "1.0.0", entries: { renderer: "entry.js" },
		images: images.map(({ src, value }) => ({ src, caption: "Preview " + value })),
		settingsSchema: [{
			id: "display", label: "Display",
			fields: [
				{ key: "corner", label: "Corner", type: "select", default: "left", apply: "reload", choices },
				{ key: "caption", label: "Caption", type: "text", default: "" },
			],
			preview: { field: "corner", images },
		}],
	}
	await fs.writeFile(path.join(fixture, "plugin.json"), JSON.stringify(manifest))
	await fs.writeFile(path.join(fixture, "entry.js"), "export default { start() {} }")
	const gif = Buffer.from("R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==", "base64")
	await fs.writeFile(path.join(fixture, "left.gif"), gif)
	gif[13] = 255
	await fs.writeFile(path.join(fixture, "right.gif"), gif)

	const catalog = path.join(root, "catalog")
	await fs.mkdir(catalog)
	app = await electron.launch({
		executablePath: testElectron,
		args: [appRoot, "--bettertuta-catalog=" + catalog], env: { ...process.env, ELECTRON_DISABLE_SECURITY_WARNINGS: "true" },
	})
	const mail = await app.firstWindow()
	await mail.waitForFunction(() => typeof window.BetterTuta?.request === "function")
	await app.evaluate((_electron, filename) => globalThis.BetterTuta.manager.command("install", { path: filename }), path.join(fixture, "plugin.json"))
	const open = async () => {
		const [editor] = await Promise.all([
			app.waitForEvent("window"),
			mail.evaluate(() => window.BetterTuta.request("openSettings", { id: "window-preview", locale: "ko" })),
		])
		return editor
	}
	const editor = await open()
	assert.equal(editor.url(), "asset://app/bettertuta/SettingsWindow.html")
	await editor.getByRole("heading", { name: "Window preview " + koMessages.settings.title, exact: true }).waitFor()
	await editor.locator(".settings-head").getByText("v1.0.0", { exact: true }).waitFor()
	assert.match(await editor.locator(".plugin-icon").evaluate(node => getComputedStyle(node, "::before").maskImage), /plugin\.svg/)
	assert.ok(await editor.evaluate(async () => {
		const image = new Image()
		image.src = "plugin.svg"
		await image.decode()
		return image.naturalWidth > 0
	}))
	assert.equal(await editor.evaluate(() => typeof window.betterTutaHost), "undefined")
	assert.equal(await editor.locator("#settings-form").evaluate(form => getComputedStyle(form).display), "grid")
	const nativeEditor = await app.browserWindow(editor)
	await nativeEditor.evaluate(window => window.setContentSize(500, 550))
	await editor.waitForFunction(() => getComputedStyle(document.querySelector(".settings-layout nav")).display === "flex")
	await nativeEditor.dispose()
	const image = editor.locator("figure img")
	await editor.getByText("Preview left", { exact: true }).waitFor()
	assert.equal(await image.evaluate(async node => { await node.decode(); return node.naturalWidth }), 1)
	await mail.evaluate(() => window.BetterTuta.request("openSettings", { id: "window-preview", locale: "ko" }))
	assert.equal(app.windows().filter(page => page.url() === editor.url()).length, 1)
	await editor.getByRole("combobox", { name: "Corner" }).selectOption("right")
	assert.equal(await editor.locator(".setting-row small:visible").count(), 0)
	await editor.getByRole("textbox", { name: "Caption" }).fill("Edited")
	assert.equal(await editor.locator(".mixed-impact .setting-row small:visible").count(), 2)
	await editor.getByText("Preview right", { exact: true }).waitFor()
	assert.ok((await image.getAttribute("src")).endsWith("/right.gif"))
	assert.equal(await image.evaluate(async node => { await node.decode(); return node.naturalWidth }), 1)
	const read = () => app.evaluate(() => globalThis.BetterTuta.manager.snapshot().plugins.find(p => p.id === "window-preview"))
	assert.equal((await read()).savedSettings.corner, "left")
	await Promise.all([editor.waitForEvent("close"), editor.getByRole("button", { name: koMessages.settings.cancel }).click()])
	const reopened = await open()
	await reopened.getByText("Preview left", { exact: true }).waitFor()
	const stateFile = path.join(root, "profile/bettertuta/state.json")
	const externalCaption = async caption => {
		const state = JSON.parse(await fs.readFile(stateFile, "utf8"))
		state.settings["window-preview"] = { ...state.settings["window-preview"], caption }
		await fs.writeFile(stateFile, JSON.stringify(state))
	}
	const chooseConflict = response => app.evaluate(({ dialog }, selected) => {
		const show = dialog.showMessageBox
		dialog.showMessageBox = async (...args) => {
			dialog.showMessageBox = show
			globalThis.conflictOptions = args.at(-1)
			return { response: selected }
		}
	}, response)
	const setMailLanguage = code => mail.evaluate(async code => {
		const modules = window.BetterTuta.modules
		const { deviceConfig } = await modules.wait("src/applications/common/misc/DeviceConfig.ts")
		const { LanguageDropdown } = await modules.wait("src/applications/common/gui/LanguageDropdown.ts")
		const dropdown = new LanguageDropdown().view({ attrs: { deviceConfig, variant: "Link" } })
		await dropdown.attrs.selectionChangedHandler(code)
	}, code)
	const caption = reopened.getByRole("textbox", { name: "Caption" })
	await setMailLanguage("en")
	await caption.fill("Unsaved draft")
	await externalCaption("External value")
	await chooseConflict(0)
	await reopened.getByRole("button", { name: koMessages.settings.save }).click()
	await reopened.waitForFunction(() => document.querySelector('[name="caption"]').value === "External value" && document.getElementById("save-settings").disabled)
	const options = await app.evaluate(() => globalThis.conflictOptions)
	assert.equal(options.cancelId, 0)
	assert.equal(options.defaultId, 0)
	const terms = messagesFor("en").stateConflict
	assert.equal(options.message, terms.message)
	assert.deepEqual(options.buttons, [terms.reload, terms.apply])
	await reopened.getByRole("combobox", { name: "Corner" }).selectOption("right")
	await reopened.getByRole("status").getByText(koMessages.settings.reload).waitFor()
	await externalCaption("Preserved value")
	await setMailLanguage("ko")
	await chooseConflict(1)
	await Promise.all([reopened.waitForEvent("close"), reopened.getByRole("button", { name: koMessages.settings.save }).click()])
	assert.equal(await app.evaluate(() => globalThis.conflictOptions.message), koMessages.stateConflict.message)
	const plugin = await read()
	assert.equal(plugin.enabled, false)
	assert.equal(plugin.savedSettings.corner, "right")
	assert.equal(plugin.savedSettings.caption, "Preserved value")
	assert.equal(plugin.settings.corner, "left")
	assert.equal(plugin.settingsPending, "reload")
	await app.evaluate(({ session }) => session.defaultSession.flushStorageData())
	await app.close()
	app = null
	await promisify(execFile)(testElectron, [appRoot, "--bettertuta-installed-dir="], { timeout: 20000 })
	const startup = JSON.parse(await fs.readFile(path.join(root, "startup-warning.json"), "utf8"))
	assert.equal(startup.message, koMessages.startup.message)
	assert.deepEqual(startup.buttons, [koMessages.startup.safe, koMessages.startup.retry, koMessages.startup.quit])
})
