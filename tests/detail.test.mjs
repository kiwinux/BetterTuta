import koMessages from "../src/i18n/ko.json" with { type: "json" }
import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { build } from "esbuild"
import { _electron as electron } from "playwright-core"
import { richMetadata } from "../src/main/pluginMetadata.js"

test("rich manifest metadata preserves declared media and validates dates, links, and localized content", () => {
	assert.deepEqual(richMetadata({ icon: "./icons/100% #.ICO", compatible: ["v20.1", "20.1"], fileSize: 123 }), {
		icon: "icons/100% #.ICO", compatible: ["20.1"],
	})
	for (const fields of [
		{ icon: "../icon.png" }, { images: [{ src: "https://example.org/file.png" }] }, { icon: "page.html" },
		{ profile: "https://example.org/a" }, { source: "file:///app" }, { created: "2026-02-30" },
		{ updated: "2026-01" }, { securityAdvisory: { reason: { ko: "Reason [ko]" } } }, { compatible: ["twenty"] },
		{ releases: [{ version: "1", date: "2026-01-02" }] },
		{ privacy: {} }, { privacy: false }, { privacy: { linked: [] } }, { privacy: { unlinked: [{ purpose: "Diagnostics", items: [] }] } },
		{ privacy: { linked: [{ purpose: "Sync", items: [{ name: { ko: "ID" }, description: "Matches accounts." }] }] } },
	]) assert.throws(() => richMetadata(fields), /Invalid plugin/)
})

test("shared details render and update real metadata, disclosures and lifecycle actions", { timeout: 60000 }, async () => {
	const root = await fs.mkdtemp(path.join(os.tmpdir(), "bt-detail-"))
	let app
	try {
		await build({
			stdin: { resolveDir: process.cwd(), contents: `
				import { IconsSvg } from "./build/tuta/src/ui/base/icons/Icons.ts"
				globalThis.BetterTuta = { modules: new Map([["src/ui/base/icons/Icons.ts", { IconsSvg }]]) }
				export * from "./src/renderer/pluginDetail.js"
			` },
			outfile: path.join(root, "detail.js"), bundle: true, format: "iife", globalName: "detailView",
		})
		await fs.writeFile(path.join(root, "index.html"), '<!doctype html><meta charset="utf-8"><main></main><script src="detail.js"></script>')
		await fs.writeFile(path.join(root, "main.cjs"), `
const { app, BrowserWindow, nativeImage } = require("electron")
const path = require("node:path")
const fs = require("node:fs")
app.setPath("userData", path.join(__dirname, "profile"))
app.whenReady().then(() => {
	for (let i = 1; i <= 3; i++) {
		const image = nativeImage.createFromBitmap(Buffer.from([64 * i, 32, 16, 255]), { width: 1, height: 1 })
		fs.writeFileSync(path.join(__dirname, i + ".png"), image.toPNG())
	}
	const win = new BrowserWindow({ width: 1000, height: 800, show: false })
	win.loadFile(path.join(__dirname, "index.html"))
})
`)
		app = await electron.launch({ executablePath: path.resolve("build/tuta/node_modules/electron/dist/electron.exe"), args: [path.join(root, "main.cjs")] })
		const page = await app.firstWindow()
		await page.waitForFunction(() => !!window.detailView)
		const plugin = {
			id: "detail-probe", name: "Detail probe", revision: "a", installed: true, version: "1", updateAvailable: true, availableVersion: "2",
			dataSource: "installed", effectiveStrictCompatibility: false,
			summary: "Inspect the current installation.", features: [{ en: "Read the declared actions", ko: "Read the declared actions [ko]" }],
			description: "An **important** detail. [Guide](https://example.org/guide) <img src=file:///invalid> <script>window.untrusted=true</script>",
			permissions: ["mail.draft.write", "mail.draft.modify"], fileSize: 1200, contexts: [],
			...richMetadata({
				profile: "https://github.com/probe-author", source: "https://github.com/probe-author/probe",
				compatible: ["2.9", "11.0", "2.10", "11.0"], displayName: { en: "Detail probe", ko: "Detail probe [ko]" },
				images: [1, 2, 3].map(i => ({ src: i + ".png", caption: "Capture " + i })),
				releases: Array.from({ length: 7 }, (_, i) => ({ version: String(i + 1), date: "2026-01-0" + (i + 1), notes: "Change " + (i + 1) })),
			}), author: "Probe author",
		}
		await page.evaluate(plugin => {
			window.record = plugin
			window.openDetail = (language = "en") => {
				window.controller?.dispose()
				window.controller = detailView.createPluginDetail(document.querySelector("main"), {
					language, locale: language === "en" ? "en-US" : "ko-KR", onClose() {}, tutaVersion: "v2.10",
					assetUrl: (_record, relative) => new URL(relative, location.href).href,
					command: (method, data) => { window.lastCommand = { method, data } },
					showSettings: id => { window.settingsId = id },
					onCompatibilityMode: (id, mode, source) => { window.modeChange = { id, mode, source } },
				})
				controller.show(record)
			}
			openDetail()
		}, plugin)
		const dialog = page.getByRole("dialog")
		const region = name => dialog.getByRole("heading", { name, exact: true }).locator("..")
		const update = changes => page.evaluate(changes => controller.update(Object.assign(record, changes)), changes)
		const byButton = (parent, name) => parent.getByRole("button", { name, exact: true })
		assert.equal(await dialog.getByRole("link", { name: "GitHub profile of Probe author (opens in a new window)" }).getAttribute("href"), plugin.profile)
		assert.equal(await dialog.locator(".close-detail").evaluate(node => node === document.activeElement), true)
		assert.equal(await dialog.locator(".privacy").count(), 0)
		await update({ revision: "no-data", privacy: richMetadata({ privacy: "none" }).privacy })
		const privacy = page.locator(".privacy-dialog")
		const privacyButton = page.getByRole("button", { name: "View details", exact: true })
		await privacyButton.click()
		assert.deepEqual(await privacy.locator(":scope > *").allTextContents(), ["", "Data not collected", "The developer does not collect any data through this plugin."])
		await page.keyboard.press("Escape")
		await privacy.waitFor({ state: "hidden" })
		assert.equal(await privacyButton.evaluate(node => node === document.activeElement), true)
		const idItem = { name: "Account ID", description: "Connects your devices.", icon: "PersonOutline" }
		await update({ revision: "privacy", privacy: richMetadata({ privacy: {
			linked: [{ purpose: "Sync settings", items: [idItem] }, { purpose: "Share settings", items: [idItem] }],
			unlinked: [{ purpose: "Diagnostics", items: [{ name: "Error type", description: "Sent when sharing is enabled." }] }],
		} }).privacy })
		assert.equal(await dialog.locator(".privacy-card").count(), 2)
		assert.deepEqual(await dialog.locator(".privacy-items li").allTextContents(), ["Account ID", "Error type"])
		await privacyButton.click()
		assert.equal(await privacy.getByRole("heading", { name: "Sync settings" }).count(), 1)
		await privacy.getByText("Sent when sharing is enabled.").waitFor()
		await privacy.getByRole("button", { name: "Close" }).click()
		await update({ revision: "a", privacy: undefined })
		assert.equal(Math.round((await dialog.locator(".thumb").first().boundingBox()).width), 132)
		assert.equal(Math.round((await byButton(dialog, "Close").boundingBox()).width), 104)
		await byButton(dialog, "Next image").click()
		await dialog.getByRole("img", { name: "Capture 2" }).waitFor()
		await byButton(dialog, "Image 3: Capture 3").click()
		await page.keyboard.press("ArrowRight")
		assert.equal(await byButton(dialog, "Image 1: Capture 1").evaluate(node => node === document.activeElement && node.ariaCurrent === "true"), true)
		await page.keyboard.press("ArrowLeft")
		assert.equal(await dialog.getByRole("img", { name: "Capture 3" }).evaluate(img => img.decode().then(() => img.naturalWidth)), 1)
		const description = region("Description")
		await description.getByText(plugin.summary, { exact: true }).waitFor()
		await description.getByRole("listitem").filter({ hasText: "Read the declared actions" }).waitFor()
		assert.equal(await dialog.locator(".permission-groups > .permission-group").count(), 1)
		await byButton(description, "Show more").click()
		assert.equal(await description.locator("strong").textContent(), "important")
		assert.equal(await description.locator("img,script").count(), 0)
		assert.equal(await description.getByRole("link", { name: "Guide" }).getAttribute("rel"), "noopener noreferrer")
		const releases = region("Release notes")
		assert.equal(await releases.locator(".release").count(), 3)
		assert.equal(await releases.locator("time").first().getAttribute("datetime"), "2026-01-07")
		await byButton(releases, "Load earlier releases (3)").click()
		assert.equal(await releases.locator(".release").count(), 6)
		await byButton(releases, "Load earlier releases (1)").click()
		assert.equal(await releases.locator(".release").count(), 7)
		await byButton(releases, "Collapse").click()
		assert.equal(await releases.locator(".release").count(), 1)
		const versions = dialog.getByText("Compatible Tuta versions", { exact: true }).locator("..")
		await versions.locator("summary").click()
		assert.deepEqual(await versions.locator(".version-number").allTextContents(), ["v11.0", "v2.10", "v2.9"])
		assert.equal(await versions.locator(".tuta-version").filter({ has: page.getByRole("img", { name: "Currently running version" }) }).textContent(), "v2.10")
		const ranges = [{ min: "2.9", max: "2.11" }, { max: "1.9" }, { min: "12" }, "2.10"]
		await update({ revision: "ranges", compatible: ranges })
		await versions.locator("summary").click()
		assert.deepEqual(await versions.locator(".version-number").allTextContents(), ["v12 or later", "v2.9 – v2.11", "v2.10", "v1.9 or earlier"])
		assert.equal(await versions.locator(".tuta-version").filter({ has: page.getByRole("img", { name: "Currently running version" }) }).textContent(), "v2.9 – v2.11")
		assert.equal(await dialog.getByText("v1 → v2", { exact: true }).isVisible(), true)
		const footer = dialog.locator("footer")
		const labels = () => footer.locator("button:visible").allTextContents()
		assert.deepEqual(await labels(), ["Open folder", "Enable", "Remove", "Close"])
		await byButton(footer, "Open folder").click()
		assert.deepEqual(await page.evaluate(() => lastCommand), { method: "openPluginFolder", data: { id: plugin.id } })
		await byButton(footer, "Enable").click()
		assert.deepEqual(await page.evaluate(() => lastCommand), { method: "enable", data: { id: plugin.id, enabled: true } })
		await update({ enabled: true, configurable: true, settingsSchema: [{}] })
		assert.deepEqual(await labels(), ["Open folder", "Plugin settings", "Disable", "Remove", "Close"])
		await byButton(footer, "Plugin settings").click()
		assert.equal(await page.evaluate(() => settingsId), plugin.id)
		await byButton(footer, "Disable").click()
		assert.deepEqual(await page.evaluate(() => lastCommand), { method: "enable", data: { id: plugin.id, enabled: false } })
		await update({ enabled: false })
		await page.setViewportSize({ width: 390, height: 500 })
		assert.equal(await footer.evaluate(node => node.scrollWidth <= node.clientWidth), true)
		await byButton(footer, "Remove").click()
		assert.deepEqual(await page.evaluate(() => lastCommand), { method: "remove", data: { id: plugin.id } })
		await page.setViewportSize({ width: 1000, height: 800 })
		const mode = dialog.getByRole("combobox", { name: "When the Tuta version does not match", exact: true })
		assert.deepEqual(await mode.locator("option").allTextContents(), ["Ignore and use (default)", "Block execution"])
		assert.equal(await mode.inputValue(), "warn")
		await mode.focus()
		await mode.selectOption("strict")
		assert.deepEqual(await page.evaluate(() => modeChange), { id: plugin.id, mode: "strict", source: "installed" })
		const warning = dialog.getByText("This plugin supports Tuta through v2.9. It has not been verified on Tuta v2.10.", { exact: true })
		await update({ revision: "capped", compatible: ["2.9"], latestSupported: "2.9", versionMismatch: true, blocked: "incompatible", effectiveStrictCompatibility: true })
		await warning.waitFor()
		assert.equal(await mode.evaluate(node => document.activeElement === node), true)
		assert.equal(await mode.inputValue(), "strict")
		assert.deepEqual(await mode.locator("option").allTextContents(), ["Ignore and use (default)", "Block execution"])
		assert.equal(await byButton(footer, "Enable").isDisabled(), true)
		await update({ dataSource: "catalog", defaultStrictCompatibility: true })
		assert.deepEqual(await labels(), ["Close", "Update"])
		assert.equal(await byButton(footer, "Update").isDisabled(), true)
		assert.deepEqual(await mode.locator("option").allTextContents(), ["Ignore and use", "Block execution (default)"])
		await mode.selectOption("warn")
		assert.deepEqual(await page.evaluate(() => modeChange), { id: plugin.id, mode: "warn", source: "catalog" })
		await update({ blocked: "", effectiveStrictCompatibility: false })
		assert.equal(await mode.inputValue(), "warn")
		assert.equal(await warning.isVisible(), true)
		assert.equal(await byButton(dialog, "Update").isEnabled(), true)
		await byButton(footer, "Update").click()
		assert.deepEqual(await page.evaluate(() => lastCommand), { method: "catalogInstall", data: { id: plugin.id } })
		await update({ compatible: [{ min: "4" }], latestSupported: undefined })
		const mismatch = dialog.getByText("This Tuta version is outside the plugin's declared support.", { exact: true })
		await mismatch.waitFor()
		assert.equal(await warning.count(), 0)
		assert.equal(await byButton(dialog, "Update").isEnabled(), true)
		await update({ compatible: [], latestSupported: undefined })
		await region("Additional information").getByText("No supported versions", { exact: true }).waitFor()
		await update({ compatible: undefined, blocked: "", versionMismatch: undefined })
		assert.equal(await region("Additional information").getByText("Compatible Tuta versions", { exact: true }).count(), 0)
		await update({ revision: "open", compatible: ranges, blocked: undefined })
		assert.equal(await mismatch.count(), 0)
		assert.equal(await warning.count(), 0)
		assert.equal(await mode.isEnabled(), true)
		await update({ securityAdvisory: { reason: "**Access revoked**" }, blocked: "security", incompatible: true, error: "diagnostic", deprecated: true })
		const notice = dialog.locator("aside")
		await notice.getByText("Security blocked", { exact: true }).waitFor()
		await notice.getByText("This version can’t be installed for security reasons.", { exact: true }).waitFor()
		await notice.locator("summary").click()
		assert.equal(await notice.locator("strong").last().textContent(), "Access revoked")
		assert.equal(await byButton(dialog, "Update").isDisabled(), true)
		await update({ securityAdvisory: undefined, blocked: undefined })
		await notice.getByText("Disabled because this version is incompatible with your Tuta version.", { exact: true }).waitFor()
		await notice.locator("summary").click()
		await notice.getByText("v2.9 – v2.11", { exact: true }).waitFor()
		await update({ incompatible: false, dataSource: "installed" })
		await notice.locator("summary").click()
		await notice.getByRole("code").getByText("diagnostic", { exact: true }).waitFor()
		await byButton(notice, "Run again").click()
		assert.deepEqual(await page.evaluate(() => lastCommand), { method: "enable", data: { id: plugin.id, enabled: true } })
		await update({ error: "" })
		await notice.getByText("Deprecated", { exact: true }).waitFor()
		await update({ deprecated: false, dataSource: "catalog", installed: false, job: { kind: "install", phase: "queued" } })
		assert.equal(await notice.isVisible(), false)
		assert.equal(await byButton(dialog, "Install queued").isDisabled(), true)
		await update({ job: null })
		assert.equal(await byButton(dialog, "Install").isEnabled(), true)
		await page.setViewportSize({ width: 390, height: 500 })
		await page.evaluate(() => { delete record.profile; openDetail("ko") })
		const ko = koMessages.manager
		await dialog.getByRole("heading", { name: plugin.displayName.ko, exact: true }).waitFor()
		const koreanMode = dialog.getByRole("combobox", { name: ko.versionMismatchSetting, exact: true })
		assert.deepEqual(await koreanMode.locator("option").allTextContents(), [ko.ignoreMismatch, ko.blockMismatch + ko.defaultSuffix])
		assert.equal(await koreanMode.inputValue(), "warn")
		await update({ defaultStrictCompatibility: false })
		assert.deepEqual(await koreanMode.locator("option").allTextContents(), [ko.ignoreMismatch + ko.defaultSuffix, ko.blockMismatch])
		const supported = dialog.getByText(koMessages.detail.compatible, { exact: true }).locator("..")
		await supported.locator("summary").click()
		assert.deepEqual(await supported.locator(".version-number").allTextContents(), [koMessages.detail.atLeast.replace("{version}", "v12"), "v2.9 – v2.11", "v2.10", koMessages.detail.atMost.replace("{version}", "v1.9")])
		assert.equal(await dialog.locator(".author a").count(), 0)
		await dialog.locator(".author").getByText("Probe author", { exact: true }).waitFor()
		assert.equal(Math.round((await dialog.boundingBox()).width), 366)
		for (const label of [koMessages.detail.close, ko.installCatalog]) assert.equal(Math.round((await byButton(dialog, label).boundingBox()).width), 151)
		await byButton(region(koMessages.detail.description), koMessages.detail.more).click()
		await dialog.getByText("important", { exact: true }).waitFor()
		assert.equal(await dialog.evaluate(n => n.scrollWidth <= n.clientWidth), true)
		assert.equal(await page.evaluate(() => window.untrusted), undefined)
		await page.keyboard.press("Escape")
		await dialog.waitFor({ state: "hidden" })
	} finally {
		try { await app?.close() }
		finally { await fs.rm(root, { recursive: true, force: true }) }
	}
})

test("feature bullets accept text and translations with an English fallback", () => {
	const features = ["Focus", { en: "Change width", ko: "Change width [ko]" }]
	assert.deepEqual(richMetadata({ features }).features, features)
	assert.throws(() => richMetadata({ features: [{ ko: features[1].ko }] }), /Invalid plugin features/)
})
