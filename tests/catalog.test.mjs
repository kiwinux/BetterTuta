import test from "node:test"
import { once } from "node:events"
import { spawn } from "node:child_process"
import assert from "node:assert/strict"
import fs from "node:fs/promises"
import { createHash } from "node:crypto"
import { readPluginMedia } from "../src/main/PluginMedia.js"
import os from "node:os"
import path from "node:path"
import { zipSync } from "fflate"
import { PluginManager } from "../src/main/PluginManager.js"
import { GitHubCatalog, defaultRepository } from "../src/main/GitHubCatalog.js"
import { readPluginSource } from "../src/main/PluginStore.js"
import { unpackPlugins } from "../src/main/PluginArchive.js"
import { blockReason, compatibilityStatus } from "../src/main/PluginCatalog.js"
import { richMetadata } from "../src/main/pluginMetadata.js"

test("Tuta compatibility mixes exact releases and inclusive numeric ranges", () => {
	const rule = { min: "v371.2.9", max: "371.10.0" }
	const policy = richMetadata({ compatible: ["v369.0", rule, { max: rule.max, min: rule.min }], strictCompatibility: true })
	assert.deepEqual(policy.compatible, ["369.0", { min: "371.2.9", max: "371.10.0" }])
	for (const version of ["369.0", "371.2.9", "v371.2.10", "371.10.0", "371.10.0.0"]) {
		assert.equal(blockReason(policy, undefined, version), "", version)
	}
	for (const version of ["369.0.0", "371.2.8", "371.10.0.1", "372", undefined]) {
		assert.equal(blockReason(policy, undefined, version), "incompatible", String(version))
	}
	assert.equal(blockReason({}, { compatible: [{ min: "371.2.0" }] }, "372.0.0"), "")
	assert.equal(blockReason({}, { compatible: [{ max: "371.2.0" }], strictCompatibility: true }, "372.0.0"), "incompatible")
	assert.equal(blockReason({ compatible: [] }, undefined, "371", "strict"), "incompatible")
	assert.equal(blockReason({}, undefined, "371"), "")
	const narrower = { version: "1", compatible: [{ max: "371.2" }] }
	assert.partialDeepStrictEqual(compatibilityStatus({ version: "1", ...policy }, narrower, "371.9"), { blocked: "incompatible", compatible: narrower.compatible, latestSupported: "371.2" })
	for (const invalid of [{}, { min: "2", max: "1.99" }, { min: null }, { max: 5 }, { min: "1", until: "2" }, { max: "1.x" }]) {
		assert.throws(() => richMetadata({ compatible: [invalid] }), /Invalid plugin compatible/)
	}
})

test("both developer defaults can be overridden and only strict checks require a version match", () => {
	const rules = ["2.9", { min: "2.11", max: "2.12" }]
	assert.throws(() => richMetadata({ strictCompatibility: "false" }), /Invalid plugin strictCompatibility/)
	for (const flag of [undefined, false, true]) {
		const manifest = richMetadata(flag === undefined ? { compatible: rules } : { compatible: rules, strictCompatibility: flag })
		const strict = flag === true
		assert.partialDeepStrictEqual(compatibilityStatus(manifest, undefined, "2.13"), {
			defaultStrictCompatibility: strict, effectiveStrictCompatibility: strict, latestSupported: "2.12", blocked: strict ? "incompatible" : "",
		})
		for (const version of ["1.0", "2.10", "2.13", "invalid", undefined]) {
			assert.equal(blockReason(manifest, undefined, version, "strict"), "incompatible")
			assert.partialDeepStrictEqual(compatibilityStatus(manifest, undefined, version, "warn"), {
				blocked: "", defaultStrictCompatibility: strict, effectiveStrictCompatibility: false, versionMismatch: true,
			})
		}
		const supported = compatibilityStatus(manifest, undefined, "2.12", "strict")
		assert.equal(supported.blocked, "")
		assert.equal(supported.latestSupported, undefined)
		assert.ok(!supported.versionMismatch)
	}
	assert.partialDeepStrictEqual(compatibilityStatus({ compatible: [] }, undefined, "2.13", "warn"), { blocked: "", versionMismatch: true })
	assert.equal(blockReason({ compatible: [{ min: "2.12" }] }, undefined, "2.13", "warn"), "")
	assert.equal(blockReason({}, undefined, "2.13", "strict"), "incompatible")
	assert.equal(blockReason({}, { compatible: rules, strictCompatibility: true }, "2.13", "warn"), "")
	for (const mode of ["warn", "strict"]) {
		assert.equal(blockReason({ compatible: rules }, { securityAdvisory: { reason: "Blocked" } }, "2.13", mode), "security")
	}
})

async function workspace(t) {
	const root = await fs.mkdtemp(path.join(os.tmpdir(), "bt-catalog-"))
	const catalog = path.join(root, "catalog")
	const profile = path.join(root, "profile")
	await fs.mkdir(catalog)
	const options = { catalogDirectory: catalog, tutaVersion: "371.2.0", revision: "core" }
	const manager = new PluginManager(profile, options)
	await manager.init()
	t.after(async () => { await manager.close(); await fs.rm(root, { recursive: true, force: true }) })
	return { root, catalog, profile, manager, options }
}

test("a failed state load requires a startup decision and safe mode preserves the original file", async t => {
	const { profile, options, manager } = await workspace(t)
	await manager.close()
	const file = path.join(profile, "state.json")
	const damaged = '{"enabled":{},"settings":{"example":{"caption":"keep"}},"pendingUpdates":[]}'
	await fs.writeFile(file, damaged)
	const normal = new PluginManager(profile, options)
	await assert.rejects(normal.init(), /Invalid pending updates/)
	assert.equal(normal.safeMode, false)
	const safe = new PluginManager(profile, { ...options, safeMode: true })
	t.after(() => safe.close())
	await safe.init()
	assert.equal(safe.snapshot().stateUnavailable, true)
	await assert.rejects(safe.command("autoUpdate", { enabled: true }), /state is unavailable/)
	await assert.rejects(safe.store.save(), /state is unavailable/)
	await safe.windowReloaded()
	assert.equal(await fs.readFile(file, "utf8"), damaged)
	await fs.writeFile(file, '{"enabled":{},"settings":{"example":{"caption":"keep"}}}')
	await normal.init()
	assert.equal(normal.store.state.settings.example.caption, "keep")
	await normal.close()
})

test("one broken package and a missing icon do not interrupt normal startup", async t => {
	const { catalog, profile, options, manager } = await workspace(t)
	await manager.close()
	const manifest = await writePackage(catalog, "unfinished", "1")
	await fs.unlink(path.join(path.dirname(manifest), "index.js"))
	await writePackage(catalog, "healthy", "1", { icon: "missing.png" })
	await writePackage(path.join(profile, "plugins"), "healthy", "1", { icon: "missing.png" })
	const broken = await writePackage(path.join(profile, "plugins"), "broken", "1")
	await fs.unlink(path.join(path.dirname(broken), "index.js"))
	await fs.writeFile(path.join(profile, "state.json"), JSON.stringify({ enabled: { healthy: true, broken: true }, settings: {} }))
	const app = new PluginManager(profile, options)
	t.after(() => app.close())
	await app.init()
	assert.equal(app.safeMode, false)
	const state = app.snapshot()
	assert.equal(state.catalog.find(p => p.id === "healthy").icon, undefined)
	assert.equal(state.plugins.find(p => p.id === "healthy").enabled, true)
	assert.partialDeepStrictEqual(state.plugins.find(p => p.id === "broken"), { enabled: false, blocked: "invalid" })
	assert.equal(app.store.state.enabled.broken, false)
	assert.equal(state.catalog.find(p => p.id === "unfinished").blocked, "invalid")
	await assert.rejects(app.command("catalogInstall", { id: "unfinished" }), /Entry file missing/)
	await writePackage(catalog, "unfinished", "1")
	const refreshed = await app.command("catalogRefresh")
	assert.equal(refreshed.catalog.find(p => p.id === "unfinished").blocked, "")
	await app.command("catalogInstall", { id: "unfinished" })
})

test("the installation directory preserves unrelated folders during discovery, deletion and replacement", async t => {
	const { manager, catalog } = await workspace(t)
	const folder = path.join(manager.store.plugins, "notes")
	await fs.mkdir(folder)
	const personalFile = path.join(folder, "personal.txt")
	await fs.writeFile(personalFile, "keep")
	await writePackage(catalog, "notes", "2")
	await manager.command("catalogRefresh")
	assert.equal(manager.plugins.has("notes"), false)
	await assert.rejects(manager.command("remove", { id: "notes" }), /Plugin not found/)
	await assert.rejects(manager.command("catalogInstall", { id: "notes" }), /installed plugin/)
	assert.equal(await fs.readFile(personalFile, "utf8"), "keep")

	const marker = await writePackage(manager.store.plugins, "notes", "1")
	await manager.refresh()
	assert.equal(manager.snapshot().plugins[0].removable, true)
	await fs.unlink(marker)
	await assert.rejects(manager.command("remove", { id: "notes" }), /installed plugin/)
	await fs.writeFile(marker, JSON.stringify({ id: "other", name: "Other", entries: { renderer: "index.js" } }))
	await manager.refresh()
	assert.equal(manager.snapshot().plugins[0].removable, false)
	await assert.rejects(manager.command("remove", { id: "notes" }), /directory and id differ/)
	assert.equal(await fs.readFile(personalFile, "utf8"), "keep")
})

test("removal rolls back the verified package when committing the removal fails", async t => {
	const { manager, catalog } = await workspace(t)
	await writePackage(catalog, "owned", "1")
	await manager.command("catalogRefresh")
	await manager.command("catalogInstall", { id: "owned" })
	const marker = path.join(manager.store.plugins, "owned", "plugin.json")
	const original = await fs.readFile(marker, "utf8")
	const fail = t.mock.method(manager.store, "update", async () => { throw new Error("State write failed") })
	await assert.rejects(manager.store.removePackage("owned"), /State write failed/)
	assert.equal(await fs.readFile(marker, "utf8"), original)
	fail.mock.restore()
	await fs.unlink(path.join(manager.store.plugins, "owned", "index.js"))
	await manager.refresh()
	assert.partialDeepStrictEqual(manager.snapshot().plugins[0], { blocked: "invalid", removable: true })
	await manager.command("remove", { id: "owned" })
	assert.deepEqual(manager.snapshot().plugins, [])
})

test("removal waits for shutdown and a failed stop leaves the installed files and settings alone", async t => {
	const { manager, catalog } = await workspace(t)
	await writePackage(catalog, "stopping", "1")
	await manager.command("catalogRefresh")
	await manager.command("catalogInstall", { id: "stopping" })
	await manager.command("enable", { id: "stopping", enabled: true })
	await manager.command("settings", { id: "stopping", key: "caption", value: "keep" })
	const stopping = Promise.withResolvers()
	const release = Promise.withResolvers()
	manager.connect("window", "renderer", () => {}, undefined, undefined, async () => {
		stopping.resolve()
		await release.promise
	})
	const removing = manager.command("remove", { id: "stopping" })
	await stopping.promise
	const manifest = path.join(manager.store.plugins, "stopping/plugin.json")
	assert.equal(JSON.parse(await fs.readFile(manifest)).id, "stopping")
	release.reject(new Error("Shutdown failed"))
	await assert.rejects(removing, /Shutdown failed/)
	assert.equal(manager.snapshot().plugins[0].savedSettings.caption, "keep")
	assert.ok(await fs.stat(manifest))
	manager.disconnect("window")
	await manager.command("remove", { id: "stopping" })
	assert.deepEqual(manager.snapshot().plugins, [])
})

test("a Windows file lock reports removal failure and leaves deletion to a manual retry", { skip: process.platform !== "win32" }, async t => {
	const { manager, catalog, profile, options } = await workspace(t)
	await writePackage(catalog, "locked", "1")
	await manager.command("catalogRefresh")
	await manager.command("catalogInstall", { id: "locked" })
	await manager.command("settings", { id: "locked", key: "caption", value: "keep" })
	const file = path.join(manager.store.plugins, "locked/index.js")
	const holder = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command",
		'$f=[IO.File]::Open($env:BT_QA_FILE,"Open","Read","Read"); try { [Console]::WriteLine("ready"); [Console]::ReadLine() | Out-Null } finally { $f.Dispose() }',
	], { env: { ...process.env, BT_QA_FILE: file }, stdio: ["pipe", "pipe", "inherit"], windowsHide: true })
	const exit = once(holder, "exit")
	try {
		const [ready] = await once(holder.stdout, "data", { signal: AbortSignal.timeout(12000) })
		assert.match(String(ready), /ready/)
		await assert.rejects(manager.command("remove", { id: "locked" }), e => ["EPERM","EACCES","EBUSY","ENOTEMPTY"].includes(e.code))
		assert.ok(await fs.stat(file))
		assert.equal(manager.store.state.settings.locked.caption, "keep")
		assert.equal((await fs.readdir(manager.store.root)).some(name => name.startsWith("package-batch-")), false)
	} finally {
		holder.stdin.end("\n")
		await exit
	}
	await manager.close()
	const restarted = new PluginManager(profile, options)
	try {
		await restarted.init()
		assert.equal(restarted.snapshot().plugins[0].id, "locked")
		await restarted.command("remove", { id: "locked" })
		assert.deepEqual(restarted.snapshot().plugins, [])
	} finally { await restarted.close() }
})

test("an unavailable catalog can be repaired and refreshed without restarting", async t => {
	const { profile, options, manager, catalog } = await workspace(t)
	await manager.close()
	const folder = path.join(catalog, "new-catalog")
	const app = new PluginManager(profile, { ...options, localPluginDirectories: [folder] })
	t.after(() => app.close())
	await app.init()
	assert.equal(app.safeMode, false)
	assert.match(app.snapshot().catalogError, /ENOENT/)
	await writePackage(folder, "working", "1")
	const refreshed = await app.command("catalogRefresh")
	assert.equal(refreshed.catalogError, undefined)
	assert.equal(refreshed.catalog[0].id, "working")
})

test("multiple local folders share one catalog and resolve each package at its source", async t => {
	const { root, profile, options, catalog, manager } = await workspace(t)
	await manager.close()
	const second = path.join(root, "second folder")
	const third = path.join(root, "third")
	await writePackage(catalog, "alpha", "1")
	await writePackage(second, "beta", "1", { icon: "icon.png", images: [{ src: "preview.png" }] })
	await fs.writeFile(path.join(second, "beta/icon.png"), "icon")
	await fs.writeFile(path.join(second, "beta/preview.png"), "preview")
	await writePackage(third, "gamma", "1")
	await fs.mkdir(path.join(third, "notes"))
	const app = new PluginManager(profile, { ...options, localPluginDirectories: [catalog, second, third, second] })
	t.after(() => app.close())
	await app.init()
	const initial = app.snapshot()
	assert.equal(initial.localCatalog, true)
	assert.equal(initial.remoteCatalog, false)
	assert.deepEqual(initial.catalog.map(p => p.id), ["alpha", "beta", "gamma"])
	const beta = initial.catalog[1]
	for (const name of [beta.icon, beta.images[0].src]) {
		const media = await readPluginMedia(app, "catalog", beta.id, beta.revision, name)
		assert.deepEqual(media.data, await fs.readFile(path.join(second, "beta", name)))
	}
	await app.command("catalogInstall", { id: "gamma" })
	await writePackage(third, "gamma", "2")
	await writePackage(second, "delta", "1")
	await fs.rm(path.join(catalog, "alpha"), { recursive: true })
	const updated = await app.command("catalogRefresh")
	assert.deepEqual(updated.catalog.map(p => p.id).sort(), ["beta", "delta", "gamma"])
	assert.equal(updated.plugins[0].updateAvailable, true)
	await app.command("catalogInstall", { id: "gamma" })
	assert.equal(app.snapshot().plugins[0].version, "2")
	await fs.writeFile(path.join(second, "beta/index.js"), "export default {}")
	await assert.rejects(app.command("catalogInstall", { id: "beta" }), /changed/i)
})

test("conflicting local IDs cannot replace one another or bypass a security block", async t => {
	const { root, profile, options, catalog, manager } = await workspace(t)
	await manager.close()
	const second = path.join(root, "extra")
	await writePackage(catalog, "duplicate", "1")
	await writePackage(second, "duplicate", "2", { securityAdvisory: { reason: "Blocked" } })
	await writePackage(second, "available", "1")
	const app = new PluginManager(profile, { ...options, localPluginDirectories: [catalog, second] })
	t.after(() => app.close())
	await app.init()
	const conflict = app.snapshot().catalog.filter(p => p.id === "duplicate")
	assert.equal(conflict.length, 1)
	assert.equal(conflict[0].blocked, "invalid")
	await assert.rejects(app.command("catalogInstall", { id: "duplicate" }), /Duplicate catalog ID/)
	await app.command("catalogInstall", { id: "available" })
	await fs.rm(path.join(catalog, "duplicate"), { recursive: true })
	await app.command("catalogRefresh")
	await assert.rejects(app.command("catalogInstall", { id: "duplicate" }), /security/)
})

test("an indexed repository cannot be silently treated as a second flat package folder", async t => {
	const { root, profile, options, catalog, manager } = await workspace(t)
	await manager.close()
	const repository = path.join(root, "repository")
	await fs.mkdir(repository)
	await fs.writeFile(path.join(repository, "catalog.json"), JSON.stringify({ plugins: [] }))
	const app = new PluginManager(profile, { ...options, localPluginDirectories: [catalog, repository] })
	t.after(() => app.close())
	await app.init()
	assert.match(app.snapshot().catalogError, /repository catalog/)
	assert.deepEqual(app.snapshot().catalog, [])
})

test("a local repository and GitHub expose the same catalog and replace only the withdrawn version", async t => {
	const { manager, options, root, profile } = await workspace(t)
	await manager.close()
	const repository = path.join(root, "catalog checkout")
	const directory = path.join(repository, "plugins", "one")
	await fs.mkdir(directory, { recursive: true })
	const icon = Buffer.from("icon")
	const row = { id: "one", name: "One", version: "2", summary: "Published summary", icon: "data:image/png;base64," + icon.toString("base64") }
	const index = JSON.stringify({ repository: defaultRepository, plugins: [row] })
	const rules = { blockedPlugins: [{ id: "one", versions: ["1"], reason: "Withdrawn" }, { id: "retired", reason: "Retired" }] }
	const manifest = { ...row, icon: "icon.png", description: "Full description", apply: "reload", entries: { style: "main.css" } }
	const files = { "plugin.json": JSON.stringify(manifest), "main.css": "body {}", "icon.png": icon, "README.md": "Usage" }
	await fs.writeFile(path.join(repository, "catalog.json"), index)
	await fs.writeFile(path.join(repository, "blacklist.json"), JSON.stringify(rules))
	for (const [name, value] of Object.entries(files)) await fs.writeFile(path.join(directory, name), value)

	const sha = "a".repeat(40), tree = "b".repeat(40)
	const blob = createHash("sha1").update("blob " + Buffer.byteLength(index) + "\0").update(index).digest("hex")
	const calls = []
	const routes = new Map([
		["/HEAD/catalog.json", index],
		["/HEAD/blacklist.json", JSON.stringify(rules)],
		["/commits?path=catalog.json&per_page=1", JSON.stringify([{ sha }])],
		["/git/trees/" + sha, JSON.stringify({ tree: [{ path: "catalog.json", type: "blob", sha: blob }] })],
		["/contents/plugins/one?ref=" + sha, JSON.stringify({ path: "plugins/one", type: "dir", sha: tree })],
		["/git/trees/" + tree + "?recursive=1", JSON.stringify({ tree: Object.keys(files).map(path => ({ path, type: "blob", mode: "100644" })) })],
		...Object.entries(files).map(([name, value]) => ["/" + sha + "/plugins/one/" + name, value]),
	])
	const remote = new GitHubCatalog(defaultRepository, async (url, init) => {
		const key = url.replace(remote.api, "").replace(remote.raw, "")
		calls.push(key)
		if (key.startsWith("/contents/")) assert.equal(init.headers.Accept, "application/vnd.github.object+json")
		return new Response(routes.get(key), { status: routes.has(key) ? 200 : 404 })
	})
	for (const source of ["local", "github"]) {
		const installedDirectory = path.join(root, source + " installations")
		await writePackage(installedDirectory, "one", "1")
		const config = source === "local" ? { localPluginDirectories: [repository] } : { remoteCatalog: remote }
		const app = new PluginManager(profile, { ...options, ...config, installedDirectory })
		t.after(() => app.close())
		await fs.mkdir(app.store.root)
		await fs.writeFile(path.join(app.store.root, "state.json"), JSON.stringify({ settings: {}, enabled: { one: true } }))
		await app.init()
		assert.equal(app.blocked("retired", { version: "any" }), "security")
		assert.equal(app.executionEnabled("one"), false)
		assert.equal(app.snapshot().autoUpdate, false)
		if (source === "github") assert.deepEqual(calls, ["/HEAD/blacklist.json"])
		const list = await app.command("catalogBrowse")
		assert.partialDeepStrictEqual(list.catalog[0], { name: "One", embeddedIcon: row.icon, blocked: "", detailLoaded: false, updateAvailable: true })
		assert.equal(list.catalog[0].description, undefined)
		assert.partialDeepStrictEqual(list.plugins[0], { version: "1", blocked: "security", securityAdvisory: { reason: "Withdrawn" }, updateAvailable: true })
		await app.command("catalogBrowse")
		await app.command("catalogRefresh")
		if (source === "github") assert.deepEqual(calls, ["/HEAD/blacklist.json", "/HEAD/catalog.json", "/HEAD/catalog.json"])

		await app.command("catalogDetail", { id: "one" })
		const details = app.snapshot().catalog[0]
		assert.equal(details.description, "Full description")
		assert.deepEqual((await readPluginMedia(app, "catalog", "one", details.revision, "icon.png")).data, icon)
		await app.command("catalogInstall", { id: "one" })
		assert.partialDeepStrictEqual(app.snapshot().plugins[0], { version: "1", enabled: false, pendingUpdate: { version: "2", mode: "reload" } })
		await app.windowReloaded()
		assert.partialDeepStrictEqual(app.snapshot().plugins[0], { version: "2", blocked: "", enabled: true })
		assert.equal(await fs.readFile(path.join(installedDirectory, "one/main.css"), "utf8"), "body {}")
		assert.equal(await fs.readFile(path.join(directory, "plugin.json"), "utf8"), files["plugin.json"])
		await app.close()
	}
	assert.equal(calls.filter(url => url === "/commits?path=catalog.json&per_page=1").length, 1)
	assert.deepEqual(calls.filter(url => url.includes("recursive=")), ["/git/trees/" + tree + "?recursive=1"])
	assert.deepEqual(await fs.readdir(path.join(profile, "plugins")), [])

	const offline = new PluginManager(profile, { ...options, remoteCatalog: remote, installedDirectory: path.join(root, "github installations") })
	t.after(() => offline.close())
	routes.delete("/HEAD/catalog.json")
	routes.set("/HEAD/blacklist.json", JSON.stringify({ blockedPlugins: [{ id: "one", reason: "All releases withdrawn" }] }))
	await offline.init()
	await assert.rejects(offline.command("catalogRefresh"), /HTTP 404/)
	assert.equal(offline.executionEnabled("one"), false)
	routes.delete("/HEAD/blacklist.json")
	await offline.syncBlockRules()
	assert.match(offline.snapshot().blockListError, /HTTP 404/)
	assert.equal(offline.blocked("one", { version: "3" }), "security")
	const cached = new PluginManager(profile, { ...options, remoteCatalog: remote, installedDirectory: path.join(root, "github installations") })
	try {
		await cached.init()
		assert.equal(cached.snapshot().plugins[0].blocked, "security")
		assert.match(cached.snapshot().blockListError, /HTTP 404/)
	} finally { await cached.close() }
	routes.set("/HEAD/catalog.json", index)
	await offline.command("catalogBrowse")
	await assert.rejects(offline.command("catalogInstall", { id: "one" }), /HTTP 404/)
	routes.set("/HEAD/blacklist.json", JSON.stringify({ blockedPlugins: [] }))
	await offline.syncBlockRules()
	assert.equal(offline.snapshot().blockListError, undefined)
	routes.set("/git/trees/" + sha, JSON.stringify({ tree: [] }))
	await assert.rejects(offline.command("catalogDetail", { id: "one" }), /Catalog changed/)
})

test("enabling a plugin during the first independent rules check uses the returned policy", async t => {
	const { manager, root, profile, options } = await workspace(t)
	await manager.close()
	const rules = Promise.withResolvers()
	const remote = new GitHubCatalog(defaultRepository, async url => {
		assert.ok(url.endsWith("/HEAD/blacklist.json"))
		return new Response(JSON.stringify(await rules.promise))
	})
	const installedDirectory = path.join(root, "installed")
	await writePackage(installedDirectory, "withdrawn", "1")
	const app = new PluginManager(profile, { ...options, installedDirectory, remoteCatalog: remote })
	t.after(() => app.close())
	await app.init()
	const attempt = assert.rejects(app.command("enable", { id: "withdrawn", enabled: true }), /security/)
	rules.resolve({ blockedPlugins: [{ id: "withdrawn", reason: "Withdrawn" }] })
	await attempt
	assert.equal(app.executionEnabled("withdrawn"), false)
	assert.equal(app.catalogLoaded, undefined)
})

test("automatic repair checks the staged version again after a block-list-only change", async t => {
	const { manager, root, profile, options } = await workspace(t)
	await manager.close()
	const repository = path.join(root, "indexed catalog")
	const installedDirectory = path.join(root, "installed")
	const id = "repair"
	const entry = { id, name: id, version: "2" }
	await writePackage(installedDirectory, id, "1")
	await writePackage(path.join(repository, "plugins"), id, "2", { apply: "reload" })
	await fs.writeFile(path.join(repository, "catalog.json"), JSON.stringify({ plugins: [entry] }))
	const setRules = versions => fs.writeFile(path.join(repository, "blacklist.json"), JSON.stringify({
		blockedPlugins: [{ id, versions, reason: "Withdrawn" }],
	}))
	await setRules(["1"])
	const app = new PluginManager(profile, { ...options, localPluginDirectories: [repository], installedDirectory })
	t.after(() => app.close())
	await app.init()
	await app.command("autoUpdate", { enabled: true })
	await app.updateEligible()
	assert.equal(app.snapshot().plugins[0].pendingUpdate.version, "2")
	await setRules(["1", "2"])
	await app.syncBlockRules()
	assert.equal(app.snapshot().catalog[0].blocked, "security")
	await assert.rejects(app.command("catalogInstall", { id }), /security/)
	await app.windowReloaded()
	assert.equal(app.snapshot().plugins[0].version, "1")
	await setRules(["1"])
	await app.syncBlockRules()
	await app.windowReloaded()
	assert.partialDeepStrictEqual(app.snapshot().plugins[0], { version: "2", blocked: "", enabled: false })
})

test("automatic live, reload and restart updates wait for an editor to finish", async t => {
	const { manager, catalog } = await workspace(t)
	await manager.command("autoUpdate", { enabled: true })
	for (const mode of ["live", "reload", "restart"]) {
		const id = "editing-" + mode
		await writePackage(catalog, id, "1", { apply: mode })
		await manager.command("catalogRefresh")
		await manager.command("catalogInstall", { id })
		manager.settingsEditors.add(id)
		await writePackage(catalog, id, "2", { apply: mode })
		await manager.command("catalogRefresh")
		const current = () => manager.plugins.get(id).metadata.version
		assert.equal(current(), "1")
		assert.equal(manager.store.state.pendingUpdates?.[id], undefined)
		manager.settingsEditors.delete(id)
		await manager.updateEligible(id)
		if (mode !== "live") {
			assert.equal(current(), "1")
			manager.settingsEditors.add(id)
			await manager.applyUpdates(mode)
			assert.equal(current(), "1")
			manager.settingsEditors.delete(id)
			await manager.applyUpdates(mode)
		}
		assert.equal(current(), "2")
	}
})

async function writePackage(directory, id, version, fields = {}) {
	const folder = path.join(directory, id)
	await fs.mkdir(folder, { recursive: true })
	const manifest = { id, name: id, version, entries: { renderer: "index.js" }, ...fields }
	const filename = path.join(folder, "plugin.json")
	await fs.writeFile(filename, JSON.stringify(manifest, null, 2))
	await fs.writeFile(path.join(folder, "index.js"), "export const version = " + JSON.stringify(version))
	return filename
}

async function defaultPackages(t) {
	const root = await fs.mkdtemp(path.join(os.tmpdir(), "bt-defaults-"))
	t.after(() => fs.rm(root, { recursive: true, force: true, maxRetries: 3 }))
	const archive = path.join(root, "defaults.zip")
	const plugins = [{ id: "editor", enabled: true }, { id: "keys", enabled: false }]
	const files = {}
	for (const { id } of plugins) {
		const manifest = { id, name: id, version: "1", entries: { renderer: "index.js" } }
		files[id + "/plugin.json"] = Buffer.from(JSON.stringify(manifest))
		files[id + "/index.js"] = Buffer.from("export default { start() {} }")
	}
	await fs.writeFile(archive, zipSync(files))
	const catalogDirectory = path.join(root, "catalog")
	await fs.mkdir(catalogDirectory)
	const profile = path.join(root, "profile")
	const open = (options = {}) => new PluginManager(profile, { defaults: { archive, plugins }, catalogDirectory, ...options })
	return { profile, archive, catalogDirectory, open }
}

test("defaults install once and ordinary updates, settings, switches and removals survive restarts", async t => {
	const { open, archive, catalogDirectory } = await defaultPackages(t)
	const app = open()
	try {
		await app.init()
		assert.deepEqual(app.snapshot().plugins.map(p => [p.id, p.enabled, p.removable]), [["editor", true, true], ["keys", false, true]])
		await app.command("settings", { id: "editor", key: "draft", value: "text" })
		await writePackage(catalogDirectory, "editor", "2")
		await app.command("catalogRefresh")
		await app.command("catalogInstall", { id: "editor" })
		assert.equal(app.snapshot().plugins[0].enabled, true)
		await app.command("enable", { id: "editor", enabled: false })
		await app.command("remove", { id: "keys" })
	} finally { await app.close() }
	await fs.unlink(archive)
	const next = open()
	try {
		await next.init()
		assert.equal(next.snapshot().plugins.length, 1)
		assert.partialDeepStrictEqual(next.snapshot().plugins[0], { id: "editor", version: "2", enabled: false, settings: { draft: "text" } })
		await next.command("remove", { id: "editor" })
	} finally { await next.close() }
	const empty = open()
	try {
		await empty.init()
		assert.deepEqual(empty.snapshot().plugins, [])
	} finally { await empty.close() }
})

test("default setup waits for normal primary startup and retries an incomplete install", async t => {
	const { open, archive } = await defaultPackages(t)
	const safe = open({ safeMode: true })
	try {
		await safe.init()
		assert.deepEqual(safe.snapshot().plugins, [])
	} finally { await safe.close() }
	const second = open()
	try {
		assert.equal(await second.init(() => false), false)
		assert.deepEqual(second.snapshot().plugins, [])
	} finally { await second.close() }
	const bytes = await fs.readFile(archive)
	await fs.writeFile(archive, zipSync({}))
	const damaged = open()
	try {
		await assert.rejects(damaged.init(), /Default plugin archive/)
		assert.equal(damaged.store.state.defaultsInstalled, false)
	} finally { await damaged.close() }
	await fs.writeFile(archive, bytes)
	const normal = open()
	try {
		await normal.init()
		assert.equal(normal.snapshot().plugins.length, 2)
		assert.equal(normal.store.state.defaultsInstalled, true)
	} finally { await normal.close() }
})

test("existing profiles and installations are never seeded or downgraded", async t => {
	const { open, profile, archive } = await defaultPackages(t)
	await fs.unlink(archive)
	await fs.mkdir(profile)
	await fs.writeFile(path.join(profile, "state.json"), JSON.stringify({ enabled: {}, settings: {} }))
	const existing = open()
	try {
		await existing.init()
		assert.deepEqual(existing.snapshot().plugins, [])
	} finally { await existing.close() }
	await fs.unlink(path.join(profile, "state.json"))
	await writePackage(path.join(profile, "plugins"), "editor", "3")
	const newer = open()
	try {
		await newer.init()
		assert.equal(newer.snapshot().plugins.length, 1)
		assert.partialDeepStrictEqual(newer.snapshot().plugins[0], { id: "editor", version: "3", enabled: false })
	} finally { await newer.close() }
})

test("first launch checks withdrawals without fetching plugin packages and supports offline startup", async t => {
	for (const offline of [false, true]) {
		const { open } = await defaultPackages(t)
		const calls = []
		const remoteCatalog = new GitHubCatalog(defaultRepository, async url => {
			calls.push(url)
			if (offline) throw new Error("Offline")
			return Response.json({ blockedPlugins: [{ id: "editor", versions: ["1"], reason: "Withdrawn" }] })
		})
		const app = open({ remoteCatalog })
		try {
			await app.init()
			assert.deepEqual(calls, [remoteCatalog.raw + "/HEAD/blacklist.json"])
			assert.equal(app.snapshot().remoteCatalog, true)
			assert.deepEqual(app.snapshot().plugins.map(p => p.id), offline ? ["editor", "keys"] : ["keys"])
			assert.equal(app.snapshot().plugins.some(p => p.enabled), offline)
		} finally { await app.close() }
	}
})

test("catalog jobs report sequential progress, coalesce duplicates and update existing state", async t => {
	const { manager, catalog, profile, options } = await workspace(t)
	await writePackage(catalog, "alpha", "1.2.0")
	await writePackage(catalog, "beta", "2.0.0")
	await manager.command("catalogRefresh")
	assert.deepEqual(manager.snapshot().plugins, [])
	assert.equal(manager.snapshot().autoUpdate, false)
	const reports = []
	manager.listeners.add(snapshot => reports.push(snapshot.jobs))
	await Promise.all(["alpha", "alpha", "beta"].map(id => manager.command("catalogInstall", { id })))
	assert.ok(reports.some(jobs => jobs.length === 2 && jobs[0].id === "alpha" && jobs[1].position === 2))
	assert.ok(reports.some(jobs => jobs[0]?.completed > 0 && jobs[0].completed < jobs[0].total))
	assert.ok(reports.every(jobs => new Set(jobs.map(job => job.id)).size === jobs.length))
	assert.ok(manager.snapshot().plugins.every(plugin => !plugin.enabled))
	assert.equal(manager.snapshot().jobs.length, 0)

	await manager.command("enable", { id: "alpha", enabled: true })
	await manager.command("settings", { id: "alpha", key: "retained", value: 42 })
	await writePackage(catalog, "alpha", "1.10.0")
	await manager.command("catalogRefresh")
	assert.equal(manager.snapshot().plugins[0].updateAvailable, true)
	assert.equal(manager.snapshot().plugins[0].version, "1.2.0")
	await manager.command("autoUpdate", { enabled: true })
	await manager.command("catalogRefresh")
	assert.partialDeepStrictEqual(manager.snapshot().plugins[0], {
		version: "1.10.0", enabled: true, settings: { retained: 42 }, updateAvailable: false,
	})
	await writePackage(catalog, "alpha", "1.9.0")
	await manager.command("catalogRefresh")
	assert.equal(manager.snapshot().plugins[0].version, "1.10.0")
	await manager.close()
	const reopened = new PluginManager(profile, options)
	try {
		await reopened.init()
		assert.equal(reopened.snapshot().autoUpdate, true)
		assert.equal(reopened.snapshot().plugins[0].enabled, true)
	} finally { await reopened.close() }
})

test("Update all refreshes installed plugins once, preserves preferences and leaves deferred updates pending", async t => {
	const { manager, catalog, root } = await workspace(t)
	const ids = ["active", "off", "editing", "reload", "restart", "blocked", "unsupported", "current"]
	for (const id of ids) {
		const file = await writePackage(path.join(root, "originals"), id, "1")
		await manager.command("install", { path: file })
	}
	await manager.command("enable", { id: "active", enabled: true })
	await manager.command("settings", { id: "active", key: "retained", value: 42 })
	manager.settingsEditors.add("editing")
	for (const id of ["active", "off", "editing", "uninstalled"]) await writePackage(catalog, id, "2")
	for (const apply of ["reload", "restart"]) await writePackage(catalog, apply, "2", { apply })
	await writePackage(catalog, "current", "1")
	await writePackage(catalog, "unsupported", "2", { strictCompatibility: true, compatible: ["1"] })
	await writePackage(catalog, "blocked", "2", { securityAdvisory: { reason: "Withdrawn" } })
	const refresh = t.mock.method(manager, "readCatalog")
	const first = manager.command("catalogUpdateAll")
	assert.equal(manager.snapshot().updatingAll, true)
	const results = await Promise.all([first, manager.command("catalogUpdateAll")])
	assert.deepEqual(results, Array(2).fill({ updated: 2, staged: 2, skipped: true }))
	assert.equal(refresh.mock.callCount(), 1)
	const state = manager.snapshot()
	assert.equal(state.autoUpdate, false)
	assert.equal(state.updatingAll, false)
	assert.equal(state.plugins.length, ids.length)
	const plugin = id => state.plugins.find(item => item.id === id)
	assert.partialDeepStrictEqual(plugin("active"), { version: "2", enabled: true, settings: { retained: 42 } })
	assert.partialDeepStrictEqual(plugin("off"), { version: "2", enabled: false })
	for (const id of ["editing", "blocked", "unsupported", "current"]) assert.equal(plugin(id).version, "1")
	for (const mode of ["reload", "restart"]) {
		assert.deepEqual(plugin(mode).pendingUpdate, { version: "2", mode })
		assert.equal(manager.store.state.pendingUpdates[mode].automatic, false)
	}
	manager.settingsEditors.delete("editing")
	assert.deepEqual(await manager.command("catalogUpdateAll"), { updated: 1, staged: 0, skipped: false })
	assert.deepEqual(await manager.command("catalogUpdateAll"), { updated: 0, staged: 0, skipped: false })
})

test("Update all checks a fresh block list before downloading and continues after an individual failure", async t => {
	const { manager, root, options, profile } = await workspace(t)
	await manager.close()
	const installedDirectory = path.join(root, "installed")
	const repository = path.join(root, "repository")
	const plugins = ["blocked", "broken", "valid"].map(id => ({ id, name: id, version: "2" }))
	for (const { id } of plugins) {
		await writePackage(installedDirectory, id, "1")
		if (id !== "broken") await writePackage(path.join(repository, "plugins"), id, "2")
	}
	await fs.writeFile(path.join(repository, "catalog.json"), JSON.stringify({ plugins }))
	const rules = path.join(repository, "blacklist.json")
	await fs.writeFile(rules, JSON.stringify({ blockedPlugins: [] }))
	const app = new PluginManager(profile, { ...options, installedDirectory, localPluginDirectories: [repository] })
	t.after(() => app.close())
	await app.init()
	const download = t.mock.method(app.repositoryCatalog, "download")
	await fs.writeFile(rules, "{}")
	await assert.rejects(app.command("catalogUpdateAll"), /block list/)
	assert.equal(download.mock.callCount(), 0)
	await fs.writeFile(rules, JSON.stringify({ blockedPlugins: [{ id: "blocked", versions: ["2"], reason: "Withdrawn" }] }))
	await assert.rejects(app.command("catalogUpdateAll"), /broken/)
	assert.deepEqual(download.mock.calls.map(call => call.arguments[0].manifest.id), ["broken", "valid"])
	assert.deepEqual(app.snapshot().plugins.map(plugin => plugin.version), ["1", "1", "2"])
	assert.equal(app.snapshot().updatingAll, false)
	assert.deepEqual(app.snapshot().jobs, [])
})

test("compatibility and advisories apply to local files, archives, catalog and already enabled plugins", async t => {
	const { manager, root, catalog } = await workspace(t)
	const source = path.join(root, "source")
	const allowed = await writePackage(source, "managed", "1.0.0", { entries: { style: "index.js" } })
	await manager.command("install", { path: allowed })
	await manager.command("enable", { id: "managed", enabled: true })
	const before = manager.snapshot().plugins[0]
	const archive = path.join(root, "backup.zip")
	await manager.command("exportPlugins", { path: archive })
	const advisory = { reason: { en: "Withdrawn release" }, url: "https://github.com/bettertuta/example/issues/1" }
	await writePackage(catalog, "managed", "2.0.0", { securityAdvisory: advisory })
	await manager.command("autoUpdate", { enabled: true })
	await manager.command("catalogRefresh")
	assert.partialDeepStrictEqual(manager.snapshot().plugins[0], { version: "1.0.0", enabled: false, blocked: "security", securityAdvisory: advisory })
	await assert.rejects(manager.command("enable", { id: "managed", enabled: true }), /security/)
	await assert.rejects(manager.command("reload", { id: "managed" }), /security/)
	await assert.rejects(manager.command("catalogInstall", { id: "managed" }), /security/)
	await assert.rejects(manager.command("style", { id: "managed", revision: before.revision }), /security/)
	await assert.rejects(manager.pluginAsset("asset://app/__bettertuta/plugin/managed/" + before.revision + "/index.js"), /security/)
	await assert.rejects(manager.command("importPlugins", { path: archive }), /security/)
	await manager.command("remove", { id: "managed" })
	await assert.rejects(manager.command("install", { path: allowed }), /security/)
	assert.deepEqual(manager.snapshot().plugins, [])
})

test("an unsupported package can be installed from the catalog, a local file or a ZIP while execution stays blocked", async t => {
	const { manager, root, catalog } = await workspace(t)
	const id = "unsupported"
	const filename = await writePackage(catalog, id, "1.0", { compatible: [{ max: "370" }], strictCompatibility: true })
	const archive = path.join(root, "unsupported.zip")
	await manager.command("catalogRefresh")
	for (const [method, data] of [["catalogInstall", { id }], ["install", { path: filename }], ["importPlugins", { path: archive }]]) {
		assert.partialDeepStrictEqual(manager.snapshot().catalog[0], { installed: false, versionMismatch: true, blocked: "" })
		await manager.command(method, data)
		assert.partialDeepStrictEqual(manager.snapshot().plugins[0], { id, enabled: false, blocked: "incompatible" })
		assert.equal(manager.snapshot().catalog[0].blocked, "incompatible")
		assert.equal(manager.executionEnabled(id), false)
		await assert.rejects(manager.command("enable", { id, enabled: true }), /incompatible/)
		if (method === "catalogInstall") await manager.command("exportPlugins", { path: archive })
		await manager.command("setCompatibilityMode", { id, mode: "warn" })
		assert.equal(manager.snapshot().plugins[0].compatibilityOverride, "warn")
		await manager.command("remove", { id })
		assert.equal(manager.snapshot().catalog[0].compatibilityOverride, undefined)
	}
})

test("installed and catalog packages honor range boundaries during updates and activation", async t => {
	const { manager, catalog } = await workspace(t)
	const compatible = [{ min: "371.2.0", max: "371.2.10" }]
	await writePackage(catalog, "bounded", "1.0.0", { compatible, strictCompatibility: true })
	await manager.command("catalogRefresh")
	await manager.command("catalogInstall", { id: "bounded" })
	await manager.command("enable", { id: "bounded", enabled: true })
	assert.deepEqual(manager.snapshot().plugins[0].compatible, compatible)
	await writePackage(catalog, "bounded", "2.0.0", { compatible: [{ min: "371.2.1" }], strictCompatibility: true })
	await manager.command("catalogRefresh")
	assert.equal(manager.snapshot().plugins[0].updateAvailable, false)
	await assert.rejects(manager.command("catalogInstall", { id: "bounded" }), /incompatible/)
	await writePackage(catalog, "bounded", "2.0.0", { compatible: [{ max: "371.2.0" }] })
	await manager.command("catalogRefresh")
	assert.equal(manager.snapshot().plugins[0].updateAvailable, true)
	await manager.command("catalogInstall", { id: "bounded" })
	assert.partialDeepStrictEqual(manager.snapshot().plugins[0], { version: "2.0.0", enabled: true, blocked: "" })
})

test("per-plugin checks persist and choosing the viewed release's default removes the override", async t => {
	const { manager, catalog, profile, options } = await workspace(t)
	const rule = { compatible: [{ max: "371.1.9" }] }
	await writePackage(catalog, "older", "1.0", rule)
	await manager.command("catalogRefresh")
	await assert.rejects(manager.command("setCompatibilityMode", { mode: "warn" }))
	await assert.rejects(manager.command("setCompatibilityMode", { id: "older", mode: "inherit" }))
	await manager.command("catalogInstall", { id: "older" })
	await manager.command("enable", { id: "older", enabled: true })
	const plugin = () => manager.snapshot().plugins[0]
	assert.partialDeepStrictEqual(plugin(), { enabled: true, latestSupported: "371.1.9", defaultStrictCompatibility: false, blocked: "" })
	assert.equal(plugin().compatibilityOverride, undefined)
	const url = `asset://app/__bettertuta/plugin/older/${plugin().revision}/index.js`
	assert.ok((await manager.pluginAsset(url)).data.length)
	await manager.command("setCompatibilityMode", { id: "older", mode: "strict" })
	assert.equal(plugin().enabled, false)
	await assert.rejects(manager.pluginAsset(url), /incompatible/)
	await manager.close()
	let reopened = new PluginManager(profile, options)
	try {
		await reopened.init()
		assert.partialDeepStrictEqual(reopened.snapshot().plugins[0], { blocked: "incompatible", compatibilityOverride: "strict" })
		await reopened.command("setCompatibilityMode", { id: "older", mode: "warn" })
		assert.partialDeepStrictEqual(reopened.snapshot().plugins[0], { blocked: "", enabled: false })
		await reopened.close()
		reopened = new PluginManager(profile, options)
		await reopened.init()
		const off = reopened.snapshot().plugins[0]
		assert.partialDeepStrictEqual(off, { blocked: "", enabled: false })
		assert.equal(off.compatibilityOverride, undefined)
		await assert.rejects(reopened.pluginAsset(`asset://app/__bettertuta/plugin/older/${off.revision}/index.js`), /not enabled/)
		await reopened.command("enable", { id: "older", enabled: true })
		assert.equal(reopened.executionEnabled("older"), true)
		await writePackage(catalog, "older", "2.0", { ...rule, strictCompatibility: true })
		await reopened.command("catalogRefresh")
		assert.equal(reopened.snapshot().plugins[0].updateAvailable, false)
		await reopened.command("setCompatibilityMode", { id: "older", mode: "warn", source: "catalog" })
		assert.partialDeepStrictEqual(reopened.snapshot().catalog[0], { blocked: "", defaultStrictCompatibility: true, compatibilityOverride: "warn" })
		assert.equal(reopened.snapshot().plugins[0].updateAvailable, true)
		await reopened.command("setCompatibilityMode", { id: "older", mode: "warn", source: "installed" })
		assert.equal(reopened.snapshot().plugins[0].compatibilityOverride, undefined)
		assert.partialDeepStrictEqual(reopened.snapshot().catalog[0], { versionMismatch: true, effectiveStrictCompatibility: true, blocked: "" })
	} finally { await reopened.close() }
})

test("older per-plugin preferences survive while a saved global policy has no effect", async t => {
	const { manager, catalog, profile, options } = await workspace(t)
	await manager.close()
	const compatible = [{ min: "372.0" }]
	await writePackage(catalog, "unchosen", "1.0", { compatible })
	await writePackage(catalog, "saved-strict", "1.0", { compatible })
	await writePackage(catalog, "saved-warn", "1.0", { compatible, strictCompatibility: true })
	await fs.writeFile(path.join(profile, "state.json"), JSON.stringify({
		enabled: {}, settings: {}, compatibilityMode: "strict",
		compatibilityOverrides: { "saved-strict": "strict", "saved-warn": "warn" },
	}))
	const reopened = new PluginManager(profile, options)
	try {
		await reopened.init()
		assert.equal(reopened.snapshot().compatibilityMode, undefined)
		const entry = id => reopened.snapshot().catalog.find(plugin => plugin.id === id)
		assert.partialDeepStrictEqual(entry("unchosen"), { blocked: "", defaultStrictCompatibility: false, effectiveStrictCompatibility: false })
		assert.partialDeepStrictEqual(entry("saved-strict"), { blocked: "", versionMismatch: true, compatibilityOverride: "strict" })
		assert.partialDeepStrictEqual(entry("saved-warn"), { blocked: "", defaultStrictCompatibility: true, compatibilityOverride: "warn" })
		await reopened.command("setCompatibilityMode", { id: "unchosen", mode: "strict" })
		const stored = JSON.parse(await fs.readFile(path.join(profile, "state.json"), "utf8"))
		assert.equal(stored.compatibilityMode, undefined)
		assert.deepEqual(stored.compatibilityOverrides, { "saved-strict": "strict", "saved-warn": "warn", unchosen: "strict" })
	} finally { await reopened.close() }
})

test("strict automatic repair restores only previously enabled legacy packages after a compatible upgrade commits", async t => {
	const { manager, catalog, profile, options } = await workspace(t)
	await manager.close()
	const ids = ["already-off", "was-on"]
	const old = { compatible: [{ max: "371.1.9" }], strictCompatibility: true }
	const compatible = { compatible: ["371.2.0"] }
	for (const id of ids) await writePackage(path.join(profile, "plugins"), id, "1.0", old)
	await fs.writeFile(path.join(profile, "state.json"), JSON.stringify({
		enabled: { "already-off": false, "was-on": true }, settings: { "was-on": { retained: 42 } },
	}))
	const publish = (version, fields) => Promise.all(ids.map(id => writePackage(catalog, id, version, fields)))
	let session = new PluginManager(profile, options)
	const assertStillBlocked = () => {
		for (const id of ids) {
			const plugin = session.snapshot().plugins.find(p => p.id === id)
			assert.partialDeepStrictEqual(plugin, { version: "1.0", enabled: false, blocked: "incompatible" })
			assert.equal(session.executionEnabled(id), false)
		}
	}
	try {
		await session.init()
		assertStillBlocked()
		await session.command("autoUpdate", { enabled: true })
		for (const [version, fields] of [["0.9", compatible], ["1.0", compatible], ["2.0", old], ["2.0", {}]]) {
			await publish(version, fields)
			await session.command("catalogRefresh")
			assertStillBlocked()
		}
		await session.command("autoUpdate", { enabled: false })
		await publish("2.0", compatible)
		await session.command("catalogRefresh")
		await assert.rejects(session.command("catalogInstall", { id: "was-on" }), /incompatible/)
		assertStillBlocked()
		await session.command("autoUpdate", { enabled: true })
		const persist = session.store.update
		session.store.update = async () => { throw new Error("Could not save restored state") }
		try {
			await assert.rejects(session.command("catalogRefresh"), /Could not save restored state/)
		} finally { session.store.update = persist }
		assert.partialDeepStrictEqual(session.snapshot().plugins.find(p => p.id === "was-on"), { version: "1.0", enabled: false, blocked: "incompatible" })
		assert.match(await fs.readFile(path.join(profile, "plugins/was-on/index.js"), "utf8"), /"1\.0"/)
		assert.equal(session.executionEnabled("already-off"), false)
		await session.close()
		session = new PluginManager(profile, options)
		await session.init()
		await session.updateEligible()
		const [off, active] = session.snapshot().plugins
		assert.partialDeepStrictEqual(off, { id: "already-off", version: "2.0", enabled: false, blocked: "" })
		assert.partialDeepStrictEqual(active, { id: "was-on", version: "2.0", enabled: true, blocked: "", settings: { retained: 42 } })
		await assert.rejects(session.pluginAsset(`asset://app/__bettertuta/plugin/already-off/${off.revision}/index.js`), /not enabled/)
		const asset = await session.pluginAsset(`asset://app/__bettertuta/plugin/was-on/${active.revision}/index.js`)
		assert.match(asset.data.toString(), /"2\.0"/)
	} finally { await session.close() }
})

test("manually allowing an incompatible plugin leaves it off through later automatic updates", async t => {
	const { manager, catalog } = await workspace(t)
	const ids = ["warning-mode", "strict-again", "manual-update"]
	for (const id of ids) await writePackage(catalog, id, "1.0", { compatible: [{ max: "371.1.9" }] })
	await manager.command("catalogRefresh")
	for (const id of ids) {
		await manager.command("catalogInstall", { id })
		await manager.command("enable", { id, enabled: true })
	}
	for (const id of ids) await manager.command("setCompatibilityMode", { id, mode: "strict" })
	assert.ok(manager.snapshot().plugins.every(plugin => plugin.blocked === "incompatible" && !plugin.enabled))
	for (const id of ids) await manager.command("setCompatibilityMode", { id, mode: "warn" })
	assert.ok(manager.snapshot().plugins.every(plugin => !plugin.blocked && !plugin.enabled))
	await manager.command("setCompatibilityMode", { id: "strict-again", mode: "strict" })
	await writePackage(catalog, "manual-update", "2.0", { compatible: ["371.2.0"] })
	await manager.command("catalogRefresh")
	await manager.command("catalogInstall", { id: "manual-update" })
	assert.partialDeepStrictEqual(manager.snapshot().plugins.find(plugin => plugin.id === "manual-update"), { version: "2.0", enabled: false })
	await manager.command("autoUpdate", { enabled: true })
	await writePackage(catalog, "warning-mode", "2.0", { compatible: [{ max: "371.1.9" }] })
	await writePackage(catalog, "strict-again", "2.0", { compatible: ["371.2.0"] })
	await manager.command("catalogRefresh")
	for (const plugin of manager.snapshot().plugins) {
		assert.partialDeepStrictEqual(plugin, { version: "2.0", blocked: "", enabled: false })
		assert.equal(manager.executionEnabled(plugin.id), false)
	}
})

test("ZIP round trips packages, rolls back a failed replacement and excludes saved settings", async t => {
	const { root, manager } = await workspace(t)
	const source = path.join(root, "packages")
	const alpha = await writePackage(source, "alpha", "1.0")
	const beta = await writePackage(source, "beta", "1.0")
	await manager.command("install", { path: alpha })
	await manager.command("install", { path: beta })
	await manager.command("enable", { id: "alpha", enabled: true })
	await manager.command("settings", { id: "alpha", key: "draft", value: "private settings" })
	const archive = path.join(root, "all.zip")
	await manager.command("exportPlugins", { path: archive })
	const packages = unpackPlugins(await fs.readFile(archive))
	assert.deepEqual(packages.map(pkg => [...pkg.files.keys()].sort()), [["index.js", "plugin.json"], ["index.js", "plugin.json"]])
	await manager.command("remove", { id: "beta" })
	await writePackage(source, "alpha", "2.0")
	await manager.store.installPackages([await readPluginSource(alpha)], true)
	await manager.refresh()
	const update = manager.store.update
	manager.store.update = async () => { throw new Error("State write failed") }
	await assert.rejects(manager.command("importPlugins", { path: archive }), /State write failed/)
	manager.store.update = update
	await manager.refresh()
	assert.deepEqual(manager.snapshot().plugins.map(plugin => plugin.version), ["2.0"])
	await manager.command("importPlugins", { path: archive })
	assert.partialDeepStrictEqual(manager.snapshot().plugins[0], { version: "1.0", enabled: true, settings: { draft: "private settings" } })
	assert.partialDeepStrictEqual(manager.snapshot().plugins[1], { id: "beta", enabled: false })
})

test("declared activation and version changes keep their running revision until reload or restart", async t => {
	const { manager, catalog, profile, options } = await workspace(t)
	await writePackage(catalog, "pending", "1.0", { apply: "reload" })
	await manager.command("catalogRefresh")
	await manager.command("catalogInstall", { id: "pending" })
	const original = manager.snapshot().plugins[0].revision
	await manager.command("enable", { id: "pending", enabled: true })
	assert.partialDeepStrictEqual(manager.snapshot().plugins[0], { enabled: true, lifecyclePending: "reload", execution: { enabled: false } })
	await manager.command("enable", { id: "pending", enabled: false })
	assert.equal(manager.snapshot().plugins[0].lifecyclePending, undefined)
	await manager.command("enable", { id: "pending", enabled: true })
	await manager.windowReloaded()
	assert.equal(manager.executionEnabled("pending"), true)
	await writePackage(catalog, "pending", "2.0", { apply: "restart" })
	await manager.command("catalogRefresh")
	await manager.command("catalogInstall", { id: "pending" })
	let plugin = manager.snapshot().plugins[0]
	assert.partialDeepStrictEqual(plugin, { version: "1.0", revision: original, enabled: true, lifecyclePending: "restart", pendingUpdate: { mode: "restart", version: "2.0" } })
	const installedManifest = path.join(profile, "plugins/pending/plugin.json")
	const staged = await fs.readdir(manager.store.pending)
	assert.equal(staged.length, 1)
	assert.equal(JSON.parse(await fs.readFile(installedManifest)).version, "1.0")
	assert.equal(JSON.parse(await fs.readFile(path.join(manager.store.pending, staged[0], "plugin.json"))).version, "2.0")
	const url = "asset://app/__bettertuta/plugin/pending/"
	assert.match((await manager.pluginAsset(url + original + "/index.js")).data.toString(), /1\.0/)
	await manager.windowReloaded()
	assert.equal(manager.executionRecord("pending").revision, original)
	assert.deepEqual(await fs.readdir(manager.store.pending), staged)
	await manager.close()
	const reopened = new PluginManager(profile, options)
	try {
		await reopened.init()
		plugin = reopened.snapshot().plugins[0]
		assert.equal(plugin.lifecyclePending, undefined)
		assert.equal(plugin.version, "2.0")
		assert.equal(JSON.parse(await fs.readFile(installedManifest)).version, "2.0")
		assert.deepEqual(await fs.readdir(reopened.store.pending), [])
		assert.equal(plugin.enabled, true)
		assert.match((await reopened.pluginAsset(url + plugin.revision + "/index.js")).data.toString(), /2\.0/)
		await reopened.command("enable", { id: "pending", enabled: false })
		assert.equal(reopened.executionEnabled("pending"), true)
		await writePackage(catalog, "pending", "2.0", { securityAdvisory: { reason: "Withdrawn" } })
		await reopened.command("catalogRefresh")
		assert.equal(reopened.executionEnabled("pending"), false)
		assert.equal(reopened.snapshot().plugins[0].lifecyclePending, undefined)
	} finally { await reopened.close() }
})

test("startup restores an interrupted package batch before loading any plugins", async t => {
	const { manager, root, profile, options } = await workspace(t)
	const source = await writePackage(path.join(root, "source"), "original", "1.0")
	await manager.command("install", { path: source })
	await manager.close()
	const stage = await fs.mkdtemp(path.join(profile, "package-batch-" + process.pid + "-"))
	const target = path.join(profile, "plugins", "original")
	await fs.rename(target, path.join(stage, "original.old"))
	await writePackage(path.join(profile, "plugins"), "original", "2.0")
	await writePackage(path.join(profile, "plugins"), "fresh", "1.0")
	await fs.writeFile(path.join(stage, "pending.json"), JSON.stringify(["original", "fresh"]))
	const recovered = new PluginManager(profile, options)
	try {
		await recovered.init()
		assert.deepEqual(recovered.snapshot().plugins.map(plugin => [plugin.id, plugin.version]), [["original", "1.0"]])
		await assert.rejects(fs.stat(stage), { code: "ENOENT" })
	} finally { await recovered.close() }
})

test("live updates wait for every runtime to release the installed version and abort on a failed stop", async t => {
	const { catalog, manager } = await workspace(t)
	await writePackage(catalog, "active", "1.0")
	await manager.command("catalogRefresh")
	await manager.command("catalogInstall", { id: "active" })
	await manager.command("enable", { id: "active", enabled: true })
	await writePackage(catalog, "active", "2.0")
	await manager.command("catalogRefresh")
	const filename = path.join(manager.store.plugins, "active/plugin.json")
	const version = async () => JSON.parse(await fs.readFile(filename)).version
	const started = Promise.withResolvers()
	const stopped = Promise.withResolvers()
	const ready = new Set()
	for (const area of ["main", "renderer", "worker"]) {
		manager.connect(area, area, () => {}, undefined, undefined, async ids => {
			assert.deepEqual(ids, ["active"])
			assert.equal(await version(), "1.0")
			assert.equal(manager.executionEnabled("active"), false)
			ready.add(area)
			if (ready.size === 3) started.resolve()
			if (area === "worker") await stopped.promise
		})
	}
	const attempt = manager.command("catalogInstall", { id: "active" })
	await started.promise
	assert.equal(await version(), "1.0")
	stopped.reject(new Error("Worker cleanup failed"))
	await assert.rejects(attempt, /Worker cleanup failed/)
	assert.equal(await version(), "1.0")
	assert.equal(manager.executionEnabled("active"), true)
	manager.disconnect("worker")
	await manager.command("catalogInstall", { id: "active" })
	assert.equal(await version(), "2.0")
	assert.equal(manager.executionEnabled("active"), true)
	await assert.rejects(fs.stat(path.join(manager.store.root, "cache")), { code: "ENOENT" })
})

test("reload applies the saved payload, retries a failed swap and discards superseded or removed packages", async t => {
	const { manager, catalog } = await workspace(t)
	const id = "reloadable"
	const install = () => manager.command("catalogInstall", { id })
	const release = async version => {
		await writePackage(catalog, id, version, { apply: "reload" })
		await manager.command("catalogRefresh")
		await install()
	}
	await release("1.0")
	await release("2.0")
	const [superseded] = await fs.readdir(manager.store.pending)
	await release("3.0")
	const staged = await fs.readdir(manager.store.pending)
	assert.equal(staged.length, 1)
	assert.notEqual(staged[0], superseded)
	assert.equal(manager.snapshot().plugins[0].version, "1.0")
	await fs.rm(path.join(catalog, id), { recursive: true })
	await manager.command("catalogRefresh")
	const save = manager.store.update
	manager.store.update = async () => { throw new Error("Cannot commit package") }
	try {
		const failed = await manager.windowReloaded()
		assert.match(failed.error, /Cannot commit package/)
		assert.equal(failed.plugins[0].version, "1.0")
		assert.deepEqual(await fs.readdir(manager.store.pending), staged)
	} finally { manager.store.update = save }
	await manager.windowReloaded()
	assert.partialDeepStrictEqual(manager.snapshot().plugins[0], { version: "3.0", enabled: false })
	assert.deepEqual(await fs.readdir(manager.store.pending), [])
	await release("4.0")
	await manager.command("remove", { id })
	assert.deepEqual(await fs.readdir(manager.store.pending), [])
	await manager.windowReloaded()
	assert.deepEqual(manager.snapshot().plugins, [])
})

test("a live Node update refreshes relative ESM dependencies while retaining real package paths", async t => {
	const { manager, catalog } = await workspace(t)
	for (const version of ["1.0", "2.0"]) {
		const manifest = await writePackage(catalog, "modules", version, { entries: { main: "index.js" } })
		const folder = path.dirname(manifest)
		await fs.writeFile(path.join(folder, "dep.mjs"), "export default " + JSON.stringify(version))
		await fs.mkdir(path.join(folder, "helpers"), { recursive: true })
		await fs.writeFile(path.join(folder, "helpers/package.json"), '{"type":"commonjs"}')
		await fs.writeFile(path.join(folder, "helpers/version.js"), "module.exports = " + JSON.stringify(version))
		await fs.writeFile(path.join(folder, "index.js"), 'export { default } from "./dep.mjs"; export { default as helper } from "./helpers/version.js"; export const file = new URL("./plugin.json", import.meta.url)')
		await manager.command("catalogRefresh")
		await manager.command("catalogInstall", { id: "modules" })
		const record = manager.executionRecord("modules")
		const mod = await manager.nodeModules.load(record, record.entries.main)
		assert.equal(mod.default, version)
		assert.equal(mod.helper, version)
		assert.equal(JSON.parse(await fs.readFile(mod.file)).version, version)
	}
})

test("native payloads wait for the primary startup and a withdrawn release stays blocked", async t => {
	const { manager, catalog, options, profile } = await workspace(t)
	const id = "native-package"
	const first = await writePackage(catalog, id, "1.0")
	await fs.writeFile(path.join(path.dirname(first), "library.dll"), "old native payload")
	await manager.command("catalogRefresh")
	await manager.command("catalogInstall", { id })
	await writePackage(catalog, id, "2.0")
	await fs.writeFile(path.join(path.dirname(first), "library.dll"), "new native payload")
	await manager.command("catalogRefresh")
	await manager.command("catalogInstall", { id })
	const installed = path.join(manager.store.plugins, id, "library.dll")
	assert.equal(await fs.readFile(installed, "utf8"), "old native payload")
	assert.equal(manager.snapshot().plugins[0].pendingUpdate.mode, "restart")
	await manager.windowReloaded()
	assert.equal(await fs.readFile(installed, "utf8"), "old native payload")
	const second = new PluginManager(profile, options)
	try {
		await second.init(() => false)
		assert.equal(await fs.readFile(installed, "utf8"), "old native payload")
	} finally { await second.close() }
	await manager.close()
	await writePackage(catalog, id, "2.0", { securityAdvisory: { reason: "Withdrawn" } })
	const next = new PluginManager(profile, options)
	try {
		await next.init()
		assert.match(next.snapshot().error, /security/)
		assert.equal(await fs.readFile(installed, "utf8"), "old native payload")
		await next.command("remove", { id })
		assert.deepEqual(await fs.readdir(next.store.pending), [])
	} finally { await next.close() }
})

test("automatic staged repair respects a manual switch change before the reload", async t => {
	const { manager, catalog, profile, options } = await workspace(t)
	await manager.close()
	const ids = ["kept", "manual"]
	for (const id of ids) {
		await writePackage(path.join(profile, "plugins"), id, "1.0", { strictCompatibility: true, compatible: ["1.0"] })
		await writePackage(catalog, id, "2.0", { strictCompatibility: true, compatible: [options.tutaVersion], apply: "reload" })
	}
	await fs.writeFile(path.join(profile, "state.json"), JSON.stringify({ enabled: { kept: true, manual: true }, settings: {}, autoUpdate: true }))
	const session = new PluginManager(profile, options)
	try {
		await session.init()
		await session.updateEligible()
		assert.ok(session.snapshot().plugins.every(p => p.version === "1.0" && !p.enabled && p.pendingUpdate.mode === "reload"))
		await session.command("setCompatibilityMode", { id: "manual", mode: "warn" })
		await session.windowReloaded()
		const [kept, manual] = session.snapshot().plugins
		assert.partialDeepStrictEqual(kept, { version: "2.0", enabled: true })
		assert.partialDeepStrictEqual(manual, { version: "2.0", enabled: false })
		assert.deepEqual(await fs.readdir(session.store.pending), [])
	} finally { await session.close() }
})

test("a damaged staged update can be downloaded again without touching the installed release", async t => {
	const { manager, catalog } = await workspace(t)
	for (const version of ["1.0", "2.0"]) {
		await writePackage(catalog, "damaged", version, { apply: "reload" })
		await manager.command("catalogRefresh")
		await manager.command("catalogInstall", { id: "damaged" })
	}
	const [folder] = await fs.readdir(manager.store.pending)
	await fs.writeFile(path.join(manager.store.pending, folder, "index.js"), "invalid {")
	const failed = await manager.windowReloaded()
	assert.ok(failed.error)
	assert.partialDeepStrictEqual(failed.plugins[0], { version: "1.0", updateAvailable: true })
	assert.deepEqual(await fs.readdir(manager.store.pending), [])
	await manager.command("catalogInstall", { id: "damaged" })
	assert.equal((await manager.windowReloaded()).plugins[0].version, "2.0")
})

test("ZIP import rejects unsafe names, duplicate paths, corrupt data, excessive sizes and invalid batches", async t => {
	const { manager, root } = await workspace(t)
	const manifest = Buffer.from(JSON.stringify({ id: "one", name: "One", entries: { renderer: "entry.js" } }))
	const entry = Buffer.from("export const message = 'unique archive payload'")
	const files = { "one/plugin.json": manifest, "one/entry.js": entry }
	const pack = values => Buffer.from(zipSync(values, { level: 0 }))
	assert.equal(unpackPlugins(pack({ "plugin.json": manifest, "entry.js": entry }))[0].manifest.id, "one")
	for (const name of ["../escape", "one/../../escape", "one/C:/file", "one/data:stream", "one/CON", "one/package."]) {
		assert.throws(() => unpackPlugins(pack({ ...files, [name]: entry })), /path/)
	}
	assert.throws(() => unpackPlugins(pack({ ...files, "one/Entry.js": entry })), /duplicate/)
	const corrupt = pack(files)
	corrupt[corrupt.indexOf(entry)] ^= 1
	assert.throws(() => unpackPlugins(corrupt), /Corrupt/)
	const excessive = pack(files)
	const central = excessive.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]))
	excessive.writeUInt32LE(200 * 1024 * 1024, central + 24)
	assert.throws(() => unpackPlugins(excessive), /size limit/)
	const archive = path.join(root, "invalid.zip")
	await fs.writeFile(archive, pack({ ...files, "two/plugin.json": Buffer.from("{}") }))
	await assert.rejects(manager.command("importPlugins", { path: archive }), /plugin id/)
	assert.deepEqual(manager.snapshot().plugins, [])
})
