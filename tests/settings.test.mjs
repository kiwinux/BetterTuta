import test from "node:test"
import { spawn } from "node:child_process"
import { once } from "node:events"
import assert from "node:assert/strict"
import fs from "node:fs/promises"
import path from "node:path"
import { tmpdir } from "node:os"
import { PluginSettings, isSettingsSchema, resolveSettingsPreviews } from "../src/main/PluginSettings.js"
import { PluginStore } from "../src/main/PluginStore.js"
import { PluginManager } from "../src/main/PluginManager.js"
import { ModuleRegistry } from "../src/runtime/ModuleRegistry.js"
import { PluginRuntime } from "../src/runtime/PluginRuntime.js"

const schema = [{
	id: "view", label: { en: "Display", ko: "Display [ko]" }, fields: [
		{ key: "visible", type: "boolean", label: "Visible", default: true },
		{ key: "size", type: "select", label: "Size", default: "small", apply: "reload",
			choices: [{ value: "small", label: "Small" }, { value: "large", label: "Large" }] },
		{ key: "count", type: "number", label: "Count", default: 2, apply: "restart" },
	],
}]

async function setup(t) {
	const directory = await fs.mkdtemp(path.join(tmpdir(), "bettertuta-settings-"))
	t.after(() => fs.rm(directory, { recursive: true, force: true }))
	const store = new PluginStore(directory)
	await store.init()
	const plugin = { id: "configured", revision: "one", metadata: { settingsSchema: schema } }
	const plugins = new Map([[plugin.id, plugin], ["legacy", { id: "legacy" }]])
	return { directory, plugin, plugins, settings: new PluginSettings(store, plugins) }
}

test("settings schemas reject ambiguous labels, fields, defaults and choices", () => {
	assert.equal(isSettingsSchema(schema), true)
	assert.equal(isSettingsSchema([]), false)
	assert.equal(isSettingsSchema([schema[0], { ...schema[0], id: "other" }]), false)
	const field = schema[0].fields[1]
	for (const invalid of [
		{ ...field, default: "medium" },
		{ ...field, choices: [field.choices[0], field.choices[0]] },
		{ ...field, label: { ko: "Size [ko]" } },
		{ ...field, apply: "later" },
	]) assert.equal(isSettingsSchema([{ ...schema[0], fields: [invalid] }]), false)
})

test("settings previews select declared image assets by a validated field value", () => {
	const preview = { field: "size", images: [{ value: "small", src: "./small.png" }, { value: "large", src: "large.png" }] }
	const withPreview = [{ ...schema[0], preview }]
	assert.equal(isSettingsSchema(withPreview), true)
	const resolved = resolveSettingsPreviews(withPreview, [{ src: "small.png" }, { src: "large.png" }])
	assert.deepEqual(resolved[0].preview.images.map(image => image.src), ["small.png", "large.png"])
	assert.throws(() => resolveSettingsPreviews(withPreview, [{ src: "small.png" }]), /declared image/)
	assert.equal(isSettingsSchema([{ ...schema[0], preview: { ...preview, field: "absent" } }]), false)
	assert.equal(isSettingsSchema([{ ...schema[0], preview: { ...preview, images: [{ value: "other", src: "small.png" }] } }]), false)
})

test("saved settings survive restart while reload applies only eligible changes", async t => {
	const { directory, plugin, plugins, settings } = await setup(t)
	const baseline = { visible: true, size: "small", count: 2 }
	const edited = { visible: false, size: "large", count: 3 }
	assert.deepEqual(settings.snapshot(plugin).settings, baseline)
	await settings.save(plugin.id, edited, plugin.revision)
	assert.deepEqual(settings.snapshot(plugin), {
		settings: { ...baseline, visible: false }, savedSettings: edited, settingsPending: "restart",
	})
	await settings.save(plugin.id, { count: 2 }, plugin.revision)
	assert.equal(settings.snapshot(plugin).settingsPending, "reload")
	await settings.save(plugin.id, { size: "small" }, plugin.revision)
	assert.equal(settings.snapshot(plugin).settingsPending, undefined)
	await settings.set(plugin.id, "size", "large")
	await settings.set(plugin.id, "count", 3)
	settings.applyReload()
	assert.deepEqual(settings.snapshot(plugin).settings, { ...edited, count: 2 })
	assert.equal(settings.snapshot(plugin).settingsPending, "restart")
	const restarted = new PluginStore(directory)
	await restarted.init()
	const restored = new PluginSettings(restarted, plugins).snapshot(plugin)
	assert.deepEqual(restored.settings, edited)
	assert.equal(restored.settingsPending, undefined)
})

test("backup imports validate all plugins before writing and merge partial fields", async t => {
	const { plugin, plugins, settings } = await setup(t)
	await settings.set("legacy", "keybindings", { next: "j", previous: "k" })
	const before = settings.export()
	const backup = { format: before.format, settings: {
		missing: { ignored: true }, legacy: { keybindings: ["changed"] }, configured: { count: "invalid" },
	} }
	await assert.rejects(settings.import(backup), /configured\.count/)
	assert.deepEqual(settings.export(), before)
	backup.settings.configured = { size: "large", unused: 7 }
	assert.deepEqual(await settings.import(backup), { applied: 2, skipped: 1 })
	assert.deepEqual(await settings.import({ ...backup, settings: { missing: {}, configured: { obsolete: 1 } } }), { applied: 0, skipped: 2 })
	assert.deepEqual(settings.snapshot(plugins.get("legacy")).settings.keybindings, ["changed"])
	assert.deepEqual(settings.export().settings.configured, { visible: true, size: "large", count: 2 })
	assert.equal(settings.snapshot(plugin).settingsPending, "reload")
	await assert.rejects(settings.save(plugin.id, { visible: false }, "previous"), /Plugin changed/)
	await assert.rejects(settings.save(plugin.id, { other: true }, "one"), /Unknown plugin setting/)
	assert.equal(settings.snapshot(plugin).settings.visible, true)
})

test("a runtime preloads and uses the applied revision until lifecycle changes take effect", async t => {
	const loaded = []
	const runtime = new PluginRuntime({
		area: "main", context: "main", modules: new ModuleRegistry(), report() {},
		load: async (plugin, entry) => {
			loaded.push([plugin.revision, entry])
			return { default: { start() {}, messages: { revision: () => plugin.revision } } }
		},
	})
	t.after(() => runtime.close())
	const desired = { id: "deferred", enabled: true, entries: { main: "new.mjs" }, revision: "new", settings: {} }
	const old = { revision: "old", entries: { main: "original.mjs" }, enabled: true }
	const unchanged = { plugins: [{ ...desired, enabled: false, execution: old }] }
	await runtime.preload(unchanged)
	await runtime.sync(unchanged)
	assert.equal(await runtime.call("deferred", "revision"), "old")
	assert.deepEqual(loaded, [["old", "original.mjs"]])
	await runtime.sync({ plugins: [{ ...desired, execution: { ...old, enabled: false } }] })
	assert.equal(runtime.instances.size, 0)
	await runtime.sync({ plugins: [desired] })
	assert.equal(await runtime.call("deferred", "revision"), "new")
	assert.deepEqual(loaded, [["old", "original.mjs"], ["new", "new.mjs"]])
})

test("concurrent backup and editor saves preserve changes to separate fields", async t => {
	const root = await fs.mkdtemp(path.join(tmpdir(), "bettertuta-settings-queue-"))
	const manager = new PluginManager(path.join(root, "profile"), { revision: "fixture" })
	t.after(async () => {
		await manager.close()
		await fs.rm(root, { recursive: true, force: true })
	})
	await manager.init()
	const filename = path.join(root, "configured.js")
	const manifest = { id: "configured", name: "Configured", settingsSchema: schema }
	await fs.writeFile(filename, "export const manifest = " + JSON.stringify(manifest) + "\nexport default { start() {} }")
	const installed = await manager.command("install", { path: filename })
	const { revision } = installed.plugins[0]
	await Promise.all([
		manager.command("importSettingsData", { format: "bettertuta-plugin-settings", settings: { configured: { count: 8 } } }),
		manager.command("saveSettings", { id: "configured", revision, values: { visible: false } }),
	])
	const plugin = manager.snapshot().plugins[0]
	assert.deepEqual(plugin.savedSettings, { visible: false, size: "small", count: 8 })
	assert.deepEqual(plugin.settings, { visible: false, size: "small", count: 2 })
	assert.equal(plugin.settingsPending, "restart")
})
test("two processes committing from the same baseline preserve independent settings", async t => {
	const directory = await fs.mkdtemp(path.join(tmpdir(), "bt-shared-state-"))
	const stores = []
	t.after(async () => {
		for (const child of stores) if (child.exitCode === null && !child.signalCode) child.kill()
		await fs.rm(directory, { recursive: true, force: true, maxRetries: 5 })
	})
	const script = `
		import { PluginStore } from "./src/main/PluginStore.js"
		const store = new PluginStore(process.env.BT_STATE_TEST_DIR)
		await store.init()
		let conflicts = 0
		store.resolveConflict = () => { conflicts++; return "apply" }
		process.once("message", async key => {
			await store.update(state => { state.settings[key] = { label: key } })
			process.send({ conflicts }, () => process.disconnect())
		})
		process.send("ready")
	`
	const start = async () => {
		const child = spawn(process.execPath, ["--input-type=module", "-e", script], {
			env: { ...process.env, BT_STATE_TEST_DIR: directory }, stdio: ["ignore", "ignore", "inherit", "ipc"], windowsHide: true,
		})
		stores.push(child)
		await once(child, "message", { signal: AbortSignal.timeout(10000) })
		return child
	}
	const writers = await Promise.all([start(), start()])
	const results = await Promise.all(writers.map(async (child, i) => {
		const response = once(child, "message", { signal: AbortSignal.timeout(10000) })
		const exit = once(child, "exit")
		child.send(i === 0 ? "alpha" : "beta")
		const [result] = await response
		assert.equal((await exit)[0], 0)
		return result.conflicts
	}))
	assert.equal(results[0] + results[1], 1)
	assert.deepEqual(JSON.parse(await fs.readFile(path.join(directory, "state.json"))).settings, { alpha: { label: "alpha" }, beta: { label: "beta" } })
})

test("state conflict choices recheck the observed file and preserve corrupt external edits", async t => {
	const directory = await fs.mkdtemp(path.join(tmpdir(), "bt-state-choice-"))
	t.after(() => fs.rm(directory, { recursive: true, force: true }))
	const file = path.join(directory, "state.json")
	const store = new PluginStore(directory)
	await store.init()
	const external = value => fs.writeFile(file, JSON.stringify({ settings: { existing: value }, enabled: {} }))
	await external(1)
	store.resolveConflict = () => "reload"
	await assert.rejects(store.update(state => { state.autoUpdate = true }), /not saved/)
	assert.equal(store.state.settings.existing, 1)
	assert.equal(JSON.parse(await fs.readFile(file)).autoUpdate, undefined)
	await external(2)
	let prompts = 0
	store.resolveConflict = async () => {
		if (++prompts === 1) {
			const peer = new PluginStore(directory)
			await peer.init()
			await peer.update(state => { state.settings.existing = 3 })
		}
		return "apply"
	}
	await store.update(state => { state.autoUpdate = true })
	assert.equal(prompts, 2)
	assert.deepEqual(JSON.parse(await fs.readFile(file)), { settings: { existing: 3 }, enabled: {}, autoUpdate: true })
	await fs.writeFile(file, "{")
	await assert.rejects(store.update(state => { state.autoUpdate = false }), SyntaxError)
	assert.equal(await fs.readFile(file, "utf8"), "{")
	assert.equal(prompts, 2)
})
