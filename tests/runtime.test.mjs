import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { pathToFileURL } from "node:url"
import { Session } from "node:inspector/promises"
import { instrument } from "../scripts/instrument.mjs"
import { FunctionPatcher } from "../src/runtime/FunctionPatcher.js"
import { ModuleRegistry } from "../src/runtime/ModuleRegistry.js"
import { ResourceScope } from "../src/runtime/ResourceScope.js"
import { PluginRuntime, pluginUrl } from "../src/runtime/PluginRuntime.js"
import { transformSource } from "../src/runtime/SourceTransformer.js"
import { PluginManager } from "../src/main/PluginManager.js"
import { validateManifest } from "../src/main/PluginStore.js"
import { moduleLinks } from "../src/runtime/ModuleLinks.js"
import { bindConsole } from "../src/main/ConsoleSource.js"
import { ConsoleResult } from "../src/main/ConsoleResult.js"
import { PluginLogStore } from "../src/main/PluginLogStore.js"
import { logBindings, logMessage, pluginConsole } from "../src/runtime/PluginLog.js"

test("prototype traversal keeps the getter receiver and ordinary properties start a new receiver", async t => {
	const session = new Session()
	session.connect()
	t.after(() => session.disconnect())
	const group = "getter-receiver-test"
	const inspector = new ConsoleResult({ sendCommand: (name, params) => session.post(name, params) }, group)
	const { result } = await session.post("Runtime.evaluate", { objectGroup: group, expression: `(() => {
		const base = { get label() { return this.tag } }
		const outer = Object.create(Object.create(base))
		outer.tag = "outer"
		outer["[[Prototype]]"] = Object.assign(Object.create(base), { tag: "inner" })
		return outer
	})()` })
	const children = async value => (await inspector.inspect(value.ref)).rows
	const rows = await children(inspector.value(result))
	const prototype = entries => entries.find(row => row.internal && row.name === "[[Prototype]]").value
	const inherited = await children(prototype(await children(prototype(rows))))
	const property = rows.find(row => !row.internal && row.name === "[[Prototype]]").value
	const nested = await children(prototype(await children(property)))
	for (const [fields, expected] of [[inherited, '"outer"'], [nested, '"inner"']]) {
		const getter = fields.find(row => row.name === "label").value
		assert.equal((await children(getter))[0].value.text, expected)
	}
})

test("preview colors follow descriptor types and stop at the visible text boundary", () => {
	const result = new ConsoleResult()
	const object = { type: "object", objectId: "item", description: "Object", preview: { properties: [
		{ name: "<field>", type: "string", value: 'true, "7"' },
		{ name: "empty", type: "object", subtype: "null", value: "null" },
	] } }
	const shown = result.value(object)
	assert.deepEqual(shown.highlights.map(({ type, start, end }) => [type, shown.text.slice(start, end)]), [
		["key", "<field>"], ["string", JSON.stringify('true, "7"')], ["key", "empty"], ["null", "null"],
	])
	const clipped = result.value({ ...object, description: "x".repeat(95) })
	assert.equal(clipped.text.length, 100)
	assert.equal(clipped.text.at(-1), "…")
	assert.deepEqual(clipped.highlights, [{ type: "key", start: 97, end: 99 }])
})

test("console binding preserves local names, destructuring and structured arguments", async () => {
	const lines = []
	const logger = pluginConsole((level, text) => lines.push([level, text]))
	const source = `"use strict"; const {console: saved} = {console}; const {warn} = saved;
		((console) => console.warn())({warn() {}});
		const cycle = {n: 1n}; cycle.self = cycle;
		globalThis.console.info("ready"); warn(cycle); saved.debug({get privateValue() {throw new Error("getter")}})`
	new Function("testBindings", bindConsole(source, "testBindings", "script"))(logBindings(logger))
	assert.deepEqual(lines, [["info", "ready"], ["warn", '{"n": 1, "self": [Circular]}'], ["debug", '{"privateValue": [Accessor]}']])
	assert.ok(logMessage(["x".repeat(100000)]).length <= 4096)
})

test("profile log consent survives restarts, orders writes and uses the local launch date", async t => {
	const root = await fs.mkdtemp(path.join(os.tmpdir(), "bt-console-"))
	t.after(() => fs.rm(root, { recursive: true, force: true }))
	const store = new PluginLogStore(root, new Date(2026, 11, 12, 23, 59))
	await store.init()
	assert.equal(store.read().enabled, false)
	const filename = path.join(root, "logs", "BetterTuta_2026-12-12.log")
	const time = new Date(2026, 11, 13, 0, 1).getTime()
	const emit = (message, epoch = store.epoch) => store.append("sample", "worker", "warn", message, time, epoch)
	emit("before")
	await assert.rejects(fs.stat(path.dirname(filename)), { code: "ENOENT" })
	await store.setDisk(true)
	const first = store.epoch
	emit("old queued message", 0)
	emit("line one\nline two")
	await store.setDisk(false)
	emit("during pause")
	await store.setDisk(true)
	emit("old interval", first)
	emit("second interval")
	await store.setDisk(false)
	const expected = store.read(0).entries.filter(e => /line one|second interval/.test(e.line)).map(e => e.line + "\n").join("")
	assert.equal(await fs.readFile(filename, "utf8"), expected)
	assert.match(expected, /\[2026:12:13 00:01:00\] \[WARN\] \[sample\/worker\] - line one\n  line two/)
	await store.close()
	const paused = new PluginLogStore(root, new Date(2026, 11, 12))
	await paused.init()
	assert.equal(paused.read().saveLogsToDisk, false)
	assert.equal(paused.read().enabled, false)
	await paused.setDisk(true)
	await paused.close()
	const restarted = new PluginLogStore(root, new Date(2026, 11, 12))
	await restarted.init()
	assert.equal(restarted.read().saveLogsToDisk, true)
	assert.equal(restarted.read().enabled, true)
	for (let i = 0; i < 600; i++) restarted.append("sample", "main", "debug", "x".repeat(4096))
	assert.ok(restarted.omitted > 0 && restarted.fileOmitted > 0)
	assert.ok(restarted.bytes <= 1024 * 1024 && restarted.file.bytes <= 1024 * 1024)
	await restarted.close()
	assert.ok((await fs.readFile(filename, "utf8")).startsWith(expected))
	const later = new PluginLogStore(root, new Date(2026, 11, 13))
	assert.equal(later.filename, "BetterTuta_2026-12-13.log")
	await later.init()
	await later.file.handle.close()
	later.append("sample", "main", "error", "write failure")
	await later.file.pending
	assert.equal(later.read(0).enabled, false)
	assert.equal(later.read(0).saveLogsToDisk, true)
	assert.ok(later.error)
	assert.match(later.read(0).entries[0].line, /write failure/)
})

test("profiles sharing installed plugins keep separate disk logging choices", async t => {
	const root = await fs.mkdtemp(path.join(os.tmpdir(), "bt-log-profiles-"))
	const options = { installedDirectory: path.join(root, "installed"), revision: "core" }
	const first = new PluginManager(path.join(root, "first"), options)
	const second = new PluginManager(path.join(root, "second"), options)
	t.after(async () => {
		await Promise.all([first.close(), second.close()])
		await fs.rm(root, { recursive: true, force: true })
	})
	await first.init()
	await first.logs.setDisk(true)
	await second.init()
	assert.equal(first.logs.read().enabled, true)
	assert.equal(second.logs.read().enabled, false)
})

test("tracked callbacks release fired or cancelled registrations and report asynchronous failures once", async () => {
	const errors = []
	const logger = pluginConsole((level, message) => errors.push([level, message]))
	const scope = new ResourceScope(undefined, logger)
	const event = new EventTarget()
	const controller = new AbortController()
	scope.on(event, "cancelled", () => { throw Error("removed listener") }, { signal: controller.signal })
	controller.abort()
	event.dispatchEvent(new Event("cancelled"))
	scope.on(event, "once", async () => { throw Error("once failed") }, { once: true })
	event.dispatchEvent(new Event("once"))
	event.dispatchEvent(new Event("once"))
	const cancel = scope.timeout(() => { throw Error("cancelled timer") }, 0)
	cancel()
	await new Promise(resolve => scope.timeout(resolve, 0))
	assert.equal(scope.cleanups.size, 0)
	assert.equal(errors.length, 1)
	assert.match(errors[0][1], /once failed/)
	await scope.close()
})

test("patches preserve values, promises, errors, capture, stacking and individual removal", () => {
	assert.equal(pluginUrl({ id:"unit", revision:"1" }, "nested/plugin #1.js"), "/__bettertuta/plugin/unit/1/nested/plugin%20%231.js")
	const patcher = new FunctionPatcher()
	const receiver = { value: 4 }
	const call = patcher.wrap("operation", function (n) { return this.value + n })
	const captured = call.bind(receiver)
	const trace = []
	const before = patcher.add("a", "before", "operation", (_this, args) => { trace.push("before"); args[0]++ })
	const instead = patcher.add("b", "instead", "operation", (self, args, next) => { assert.equal(self, receiver); trace.push("instead"); return next(args) * 2 })
	patcher.add("a", "after", "operation", (_this, _args, result) => { trace.push("after"); return result + 3 })
	assert.equal(captured(1), 15)
	assert.deepEqual(trace, ["before", "instead", "after"])
	patcher.removeOwner("a")
	assert.equal(captured(1), 10)
	before()
	instead()
	assert.equal(captured(1), 5)
	const promise = Promise.resolve(7)
	const asyncCall = patcher.wrap("async", () => promise)
	assert.equal(asyncCall(), promise)
	patcher.add("a", "after", "async", (_self, _args, value) => { assert.equal(value, promise) })
	assert.equal(asyncCall(), promise)
	const failure = new Error("expected")
	assert.throws(patcher.wrap("throws", () => { throw failure }), error => error === failure)
})

test("instrumentation binds real module calls, closures, callbacks and class methods", async t => {
	const directory = await fs.mkdtemp(path.join(os.tmpdir(), "bt-modules-"))
	t.after(() => fs.rm(directory, { recursive: true, force: true }))
	const registryPath = pathToFileURL(path.resolve("src/runtime/ModuleRegistry.js")).href
	await fs.writeFile(path.join(directory, "registry.mjs"), `import {ModuleRegistry} from ${JSON.stringify(registryPath)}; export const registry=new ModuleRegistry();`)
	const id = "src/independent.ts"
	const source = `
let offset = 2
export function calculate(value) { return offset + value }
export const captured = calculate
export function factory(value) { function nested(n) { return value + n }; return nested }
export function* sequence(value) { yield value; return value+1 }
export class Counter { #value=3; total(n) { return this.#value + n } }
export class Early { static total(n) { return n+1 }; static saved=Early.total }
export const counter = new Counter()
export const saved = counter.total.bind(counter)
export default function(n) { return n+5 }
`
	const transformed = instrument(source, id).code.replace("'__bettertuta_registry'", "'./registry.mjs'")
	await fs.writeFile(path.join(directory, "module.mjs"), transformed)
	const module = await import(pathToFileURL(path.join(directory, "module.mjs")))
	const { registry } = await import(pathToFileURL(path.join(directory, "registry.mjs")))
	const owner = registry.get(id)
	assert.equal(owner.calculate, module.calculate)
	assert.equal(owner.default, module.default)
	assert.equal(module.default.name, "default")
	registry.patcher.add("other", "after", id+"#default", (_self,_args,value)=>value+1)
	assert.equal(module.default(1), 7)
	registry.patcher.add("first", "after", id+"#calculate", (_self, _args, value) => value*10)
	assert.equal(module.captured(2), 40)
	registry.patcher.add("other", "before", id+"#Counter.prototype.total", (_self, args) => { args[0]++ })
	assert.equal(module.saved(4), 8)
	registry.patcher.add("other", "after", id+"#Early.total", (_self,_args,value)=>value*2)
	assert.equal(module.Early.saved(4), 10)
	assert.deepEqual(module.sequence(1).next(), { value: 1, done: false })
	const nested = module.factory(20)
	registry.patcher.add("first", "after", id+"#factory.nested", (_self, _args, value) => value+1)
	assert.equal(nested(2), 23)
	owner.offset = 10
	assert.equal(module.captured(2), 120)
	registry.patcher.removeOwner("first")
	assert.equal(module.captured(2), 12)
})

test("AST edits preserve lexical context and reject malformed output", async () => {
	const original = instrument("const offset=9; export function measure(n) { const step=2; return offset+n+step }", "src/measure.ts").code
	const index = { "src/measure.ts": { files: ["chunk.js"] } }
	const rule = {
		module: "src/measure.ts",
		transform({ find, edit }) {
			const fn = find("measure")
			edit.overwrite(fn.body.body[0].start, fn.body.body[0].end, "const step=5;")
		},
	}
	const output = transformSource(original, [rule], index, "chunk.js")
	assert.match(output, /const step=5/)
	const runtime = new ModuleRegistry()
	const runnable = output.replace(/import[^;]+;/, "").replace(/export /g, "") + "; return measure(1)"
	const name = original.match(/registry as (\w+)/)[1]
	assert.equal(new Function(name, runnable)(runtime), 15)
	assert.equal(transformSource(original, [], index, "chunk.js"), original)
	assert.throws(() => transformSource(original, [{ ...rule, transform: () => "function {" }], index, "chunk.js"))
	assert.throws(() => transformSource(original, [{ ...rule, transform: ({ find }) => find("missing") }], index, "chunk.js"))
})

test("module generations keep lazy imports on the same transformed code", async t => {
	const root = await fs.mkdtemp(path.join(os.tmpdir(), "bt-generations-"))
	const manager = new PluginManager(root, { index: {}, revision: "core", readAsset: async () => 'import "./next.js"; export const load=()=>import("./lazy.js");' })
	await manager.init()
	t.after(async () => { await manager.close(); await fs.rm(root, { recursive: true, force: true }) })
	const version = manager.transformVersion
	const linked = await manager.moduleSource("entry.js", version)
	assert.ok(linked.includes("./next.js?btv=" + version))
	assert.ok(linked.includes("./lazy.js?btv=" + version))
	assert.equal(moduleLinks("export const value=1", version), "export const value=1")
	await assert.rejects(manager.moduleSource("entry.js", "unknown"))
	await fs.writeFile(path.join(root, "dependency.mjs"), "export const marker={}")
	const consumer = 'import * as direct from "./dependency.mjs"; export {direct}; export const load=name=>import("./"+name+".mjs");'
	await fs.writeFile(path.join(root, "first.mjs"), moduleLinks(consumer, "first"))
	await fs.writeFile(path.join(root, "second.mjs"), moduleLinks(consumer, "second"))
	const first = await import(pathToFileURL(path.join(root, "first.mjs")))
	const second = await import(pathToFileURL(path.join(root, "second.mjs")))
	assert.equal(first.direct, await first.load("dependency"))
	assert.notEqual(first.direct, second.direct)
})

test("scope and runtime clean all owned resources after start and stop errors", async () => {
	const registry = new ModuleRegistry()
	const events = []
	const runtime = new PluginRuntime({
		area: "main", modules: registry, context: "main", request: async () => {},
		report: (_id, state) => events.push(state),
		load: async () => ({ default: {
			start(api) {
				api.scope.defer(() => events.push("cleanup"))
				api.patch.before("test", () => {})
				throw new Error("start failed")
			},
			stop() { throw new Error("stop failed") },
		} }),
	})
	await runtime.sync({ plugins: [{ id: "independent", revision: "1", enabled: true, entries: { main: "main.js" } }] })
	await runtime.settled()
	assert.equal(registry.patcher.entries.size, 0)
	assert.equal(runtime.instances.size, 0)
	assert.ok(events.includes("cleanup"))
	const reports = events.length
	await runtime.sync({ plugins: [{ id: "independent", revision: "1", enabled: true, entries: { main: "main.js" } }] })
	assert.equal(events.length, reports)
	const scope = new ResourceScope()
	let count=0
	scope.defer(() => { count++; throw Error("cleanup") })
	scope.defer(() => count++)
	await assert.rejects(scope.close())
	assert.equal(count, 2)
	await scope.close()
})

test("an update waits for an in-flight plugin call to finish even after the caller is cancelled", async () => {
	const entered = Promise.withResolvers()
	const released = Promise.withResolvers()
	const runtime = new PluginRuntime({
		area: "renderer", modules: new ModuleRegistry(), request: async () => {}, report: () => {},
		load: async () => ({ default: { start() {}, messages: { hold() { entered.resolve(); return released.promise } } } }),
	})
	await runtime.sync({ plugins: [{ id: "busy", revision: "one", enabled: true, entries: { renderer: "file.js" } }] })
	const call = runtime.call("busy", "hold")
	await entered.promise
	let stopped = false
	const barrier = runtime.quiesce(["busy"]).then(() => { stopped = true })
	await assert.rejects(call, /stopped/)
	assert.equal(stopped, false)
	released.resolve()
	await barrier
	assert.equal(stopped, true)
	await runtime.close()
})

test("a failed update stop cannot start a second copy in the same runtime", async () => {
	let starts = 0
	const runtime = new PluginRuntime({
		area: "main", modules: new ModuleRegistry(), request: async () => {}, report: () => {},
		load: async () => ({ default: { start() { starts++ }, stop() { throw new Error("Still in use") } } }),
	})
	const snapshot = { plugins: [{ id: "locked", revision: "one", enabled: true, entries: { main: "file.js" } }] }
	await runtime.sync(snapshot)
	await runtime.settled()
	await assert.rejects(runtime.quiesce(["locked"]), /Still in use/)
	await runtime.sync(snapshot)
	await runtime.settled()
	assert.equal(starts, 1)
	await runtime.close()
})

test("pending initialization can be disabled while other plugins remain responsive", async () => {
	const registry = new ModuleRegistry()
	const released = []
	const runtime = new PluginRuntime({
		area: "worker", modules: registry, context: "worker", report() {}, request: async () => {},
		load: async plugin => ({ default: {
			async start(api) {
				api.scope.defer(() => released.push(plugin.id))
				if (plugin.id === "waiting") await api.modules.wait("src/lazy.ts")
			},
			messages: { ping() { return plugin.id } },
		} }),
	})
	const plugins = ["waiting", "ready"].map(id => ({ id, revision:"1", enabled:true, entries:{worker:"worker.js"}, settings:{} }))
	await runtime.sync({ plugins })
	assert.equal(await runtime.call("ready", "ping"), "ready")
	const request = runtime.call("waiting", "ping")
	const stopped = assert.rejects(request, /stopped/)
	await runtime.sync({ plugins:[plugins[1]] })
	await stopped
	assert.ok(released.includes("waiting"))
	assert.equal(await runtime.call("ready","ping"),"ready")
	await runtime.close()
	assert.ok(released.includes("ready"))
	await runtime.sync({ plugins })
	assert.equal(runtime.instances.size, 0)
})

test("cleanup from a failed generation preserves a newly loaded instance", async () => {
	const registry = new ModuleRegistry()
	const call = registry.wrap("operation", () => 0)
	let release
	const gate = new Promise(resolve => { release = resolve })
	const runtime = new PluginRuntime({
		area: "main", modules: registry, context: "main", report() {}, request: async () => {},
		load: async plugin => ({ default: {
			start(api) { api.patch.after("operation", () => Number(plugin.revision)) },
			stop() { if (plugin.revision === "1") return gate },
		} }),
	})
	const plugin = revision => ({ id:"independent", revision, enabled:true, entries:{main:"main.js"}, settings:{} })
	await runtime.sync({ plugins:[plugin("1")] })
	await runtime.settled()
	const stopping = runtime.fail("independent", "1", new Error("failure"))
	await runtime.sync({ plugins:[plugin("2")] })
	await runtime.settled()
	assert.equal(call(), 2)
	release()
	await stopping
	assert.equal(call(), 2)
	assert.equal(runtime.instances.get("independent").revision, "2")
	await runtime.close()
	assert.equal(call(), 0)
})

test("installed JS, package and legacy manifests expose their own metadata after reopening", async t => {
	const root = await fs.mkdtemp(path.join(os.tmpdir(), "bt-metadata-"))
	const profile = path.join(root, "profile")
	let manager = new PluginManager(profile, { revision: "core" })
	t.after(async () => { await manager.close(); await fs.rm(root, { recursive: true, force: true }) })
	const legacy = { id: "legacy", name: "Legacy", entries: { renderer: "index.js" } }
	const installed = path.join(profile, "plugins", legacy.id)
	await fs.mkdir(installed, { recursive: true })
	await fs.writeFile(path.join(installed, "plugin.json"), JSON.stringify(legacy))
	await fs.writeFile(path.join(installed, "index.js"), "")

	const script = {
		id: "script", name: "Script", author: "Script author", version: "2.1", category: "Writing",
		summary: { en: "Short summary", ko: "Short summary [ko]" }, description: "Long description",
		permissions: ["mail.draft.modify"], permissionReasons: { "mail.draft.modify": { en: "Edit the draft" } },
	}
	const scriptFile = path.join(root, "script.js")
	await fs.writeFile(scriptFile, `export const manifest = ${JSON.stringify(script)}\nthrow new Error("Disabled script ran")`)
	const packaged = {
		id: "packaged", name: "Packaged", entries: { main: "index.js" }, summary: "Summary",
		description: { en: "Details", ko: "Details [ko]" }, permissionReasons: { "system.file.read": "Read a file" },
		permissions: ["system.file.read", "future.item.read"],
	}
	const directory = path.join(root, "package")
	await fs.mkdir(directory)
	const packageFile = path.join(directory, "plugin.json")
	await fs.writeFile(packageFile, JSON.stringify({ ...packaged, enabled: true, directory: "private" }))
	await fs.writeFile(path.join(directory, "index.js"), 'throw new Error("Disabled package ran")')

	function checkSnapshot() {
		const manifests = [legacy, packaged, { ...script, entries: { renderer: "script.js" } }]
		const plugins = manager.snapshot().plugins
		assert.equal(plugins.length, manifests.length)
		for (const [index, plugin] of plugins.entries()) {
			assert.partialDeepStrictEqual(plugin, { ...manifests[index], enabled: false, error: "" })
			assert.equal(Object.hasOwn(plugin, "directory"), false)
			assert.equal(Object.hasOwn(plugin, "contentHash"), false)
		}
		assert.equal(Object.hasOwn(plugins[0], "permissions"), false)
	}
	await manager.init()
	await manager.command("install", { path: scriptFile })
	await manager.command("install", { path: packageFile })
	checkSnapshot()
	await manager.close()
	manager = new PluginManager(profile, { revision: "core" })
	await manager.init()
	checkSnapshot()
})

test("manifest validation rejects malformed display fields", () => {
	const manifest = { id: "invalid", name: "Invalid metadata", entries: { renderer: "index.js" } }
	for (const [field, value] of [
		["version", 1], ["author", []], ["category", {}], ["summary", { ko: "Summary [ko]" }],
		["description", { en: "Details", ko: false }], ["permissions", "mail.body.read"],
		["permissions", ["constructor"]], ["permissionReasons", { "mail.body.read": {} }],
		["permissionReasons", JSON.parse('{"__proto__":"reason"}')],
	]) {
		assert.throws(() => validateManifest({ ...manifest, [field]: value }), new RegExp(field))
	}
})

test("store, reload, settings and source transforms use installed packages independently", async t => {
	const root = await fs.mkdtemp(path.join(os.tmpdir(), "bt-manager-"))
	t.after(() => fs.rm(root, { recursive: true, force: true }))
	const sample = path.join(root, "independent.js")
	await fs.writeFile(sample, 'export const manifest={id:"independent", name:"Independent",area:"main"}; export default {start(){},stop(){}}')
	const manager = new PluginManager(path.join(root, "profile"), { index: {}, revision: "source", readAsset: async () => "" })
	await manager.init()
	t.after(() => manager.close())
	await manager.command("install", { path: sample })
	await manager.command("enable", { id: "independent", enabled: true })
	const first = manager.snapshot().plugins[0].revision
	await manager.command("settings", { id: "independent", key: "arbitrary", value: { count: 2 } })
	assert.equal(manager.snapshot().plugins[0].revision, first)
	await manager.command("reload", { id: "independent" })
	assert.notEqual(manager.snapshot().plugins[0].revision, first)
	await fs.writeFile(path.join(manager.store.plugins, "independent", "independent.js"), "invalid {")
	const last = manager.snapshot().plugins[0].revision
	await manager.refresh()
	assert.equal(manager.snapshot().plugins[0].revision, last)
	assert.ok(manager.snapshot().plugins[0].error)
	assert.deepEqual(manager.snapshot().plugins[0].settings, { arbitrary: { count: 2 } })
	await assert.rejects(manager.command("settings", { id:"independent", key:"invalid", value:1n }))
	assert.deepEqual(manager.snapshot().plugins[0].settings, { arbitrary: { count: 2 } })
	await Promise.all([
		manager.command("settings", { id:"independent", key:"first", value:1 }),
		manager.command("settings", { id:"independent", key:"second", value:2 }),
	])
	assert.deepEqual(manager.snapshot().plugins[0].settings, { arbitrary: { count: 2 }, first:1, second:2 })
	await manager.command("remove", { id: "independent" })
	assert.equal(manager.snapshot().plugins.length, 0)
})

test("a security withdrawal revokes cached and lazy transformed modules in existing generations", async t => {
	const root = await fs.mkdtemp(path.join(os.tmpdir(), "bt-transform-withdrawal-"))
	const policy = path.join(root, "blacklist.json")
	await fs.writeFile(path.join(root, "catalog.json"), '{"plugins":[]}')
	const block = version => fs.writeFile(policy, JSON.stringify({ blockedPlugins: [
		{ id: "labels", versions: [version], reason: "Withdrawn" },
	] }))
	await block("2")
	const original = "export const label = 'Tuta';"
	const manager = new PluginManager(path.join(root, "profile"), {
		localPluginDirectories: [root], revision: "core", readAsset: async () => original,
		index: { labels: { files: ["view.js", "lazy.js", "desktop/menu.js"] } },
	})
	t.after(async () => { await manager.close(); await fs.rm(root, { recursive: true, force: true }) })
	await manager.init()
	const clean = manager.transformVersion
	const sample = path.join(root, "labels.js")
	await fs.writeFile(sample, `export const manifest = { id: "labels", name: "Labels", version: "1", area: "transform" }
export default [{ module: "labels", transform({ edit }) { edit.append("export const changed = true;") } }]`)
	await manager.command("install", { path: sample })
	await manager.command("enable", { id: "labels", enabled: true })
	const used = manager.transformVersion
	manager.connect("main", "main", () => {}, used, undefined, async () => {})
	manager.connect("window", "renderer", () => {}, used, undefined, async () => {})
	assert.match(await manager.moduleSource("view.js", used), /changed/)
	assert.equal(manager.snapshot().securityRestartRequired, false)
	await manager.command("remove", { id: "labels" })
	assert.match(await manager.moduleSource("view.js", used), /changed/)
	await block("1")
	await manager.syncBlockRules()
	assert.equal(await manager.moduleSource("view.js", used), original)
	assert.equal(await manager.moduleSource("lazy.js", used), original)
	assert.equal(manager.generations.get(used).source.has("desktop/menu.js"), false)
	assert.equal(manager.snapshot().securityRestartRequired, true)
	assert.deepEqual(manager.snapshot().securityReloadVersions, [used])
	manager.connect("main", "main", () => {}, clean)
	assert.equal(manager.snapshot().securityRestartRequired, false)
	assert.ok(manager.snapshot().securityReloadVersions.includes(used))
	assert.equal(await manager.moduleSource("view.js", clean), original)
	await block("2")
	await manager.syncBlockRules()
	assert.equal(await manager.moduleSource("view.js", used), original)
})

test("source transforms keep plugin order and preserve earlier module generations", async t => {
	const root = await fs.mkdtemp(path.join(os.tmpdir(), "bt-transform-order-"))
	const original = "export const result=[];"
	const manager = new PluginManager(path.join(root, "profile"), {
		index: { "src/module.js": { files:["target.js"] } }, revision:"core", readAsset:async()=>original,
	})
	await manager.init()
	t.after(async () => { await manager.close(); await fs.rm(root, {recursive:true,force:true}) })
	for (const id of ["zeta", "alpha"]) {
		const directory = path.join(root, id)
		await fs.mkdir(directory)
		await fs.writeFile(path.join(directory,"plugin.json"), JSON.stringify({id,name:id,entries:{transform:"transform.js"}}))
		await fs.writeFile(path.join(directory,"transform.js"), "export default [{module:'src/module.js',transform({edit}){edit.append('result.push(\"" + id + "\");')}}]")
		await manager.command("install", {path:path.join(directory,"plugin.json")})
		await manager.command("enable", {id,enabled:true})
	}
	const version = manager.transformVersion
	const combined = manager.transformed.get("target.js")
	assert.ok(combined.indexOf('result.push("alpha")') < combined.indexOf('result.push("zeta")'))
	await manager.command("remove", {id:"alpha"})
	assert.equal(manager.transformed.get("target.js"), original+'result.push("zeta");')
	assert.equal(await manager.moduleSource("target.js", version), combined)
	await manager.command("remove", {id:"zeta"})
	assert.equal(await manager.moduleSource("target.js", manager.transformVersion), original)
})
