import fs from "node:fs/promises"
import path from "node:path"
import crypto from "node:crypto"
import { DatabaseSync } from "node:sqlite"
import { AsyncLocalStorage } from "node:async_hooks"
import { isDeepStrictEqual } from "node:util"
import { setTimeout as delay } from "node:timers/promises"
import { parse } from "acorn"
import { isCompatibilityMode } from "../runtime/VersionCompatibility.js"
import { isBlockList, isText, isLocalizedText, isRecord, richMetadata } from "./pluginMetadata.js"
import { isSettingsSchema, resolveSettingsPreviews } from "./PluginSettings.js"

const areas = ["renderer", "worker", "main", "transform", "style"]
const pluginId = /^[a-z][a-z0-9-]{0,63}$/
const batchName = /^package-batch-(\d+)-[A-Za-z0-9]{6}$/
const activeBatches = new Set()

function isPermissionId(value) {
	return typeof value === "string" && /^[a-z][a-z0-9]*(?:\.[a-z][a-z0-9]*){2}$/i.test(value)
}

const displayFields = {
	apply: value => ["live", "reload", "restart"].includes(value),
	version: isText,
	author: isText,
	category: isText,
	summary: isLocalizedText,
	description: isLocalizedText,
	permissions: value => Array.isArray(value) && value.every(isPermissionId),
	permissionReasons: value => isRecord(value) && Object.entries(value).every(([key, reason]) => isPermissionId(key) && isLocalizedText(reason)),
	settingsSchema: isSettingsSchema,
}

export function contained(root, relative) {
	const result = path.resolve(root, relative)
	if (!result.startsWith(path.resolve(root) + path.sep)) throw new Error("Path must stay inside the plugin directory")
	return result
}

function literal(node) {
	if (node.type === "Literal") return node.value
	if (node.type === "ArrayExpression") return node.elements.map(literal)
	if (node.type === "ObjectExpression") return Object.fromEntries(node.properties.map(p => {
		if (p.type !== "Property" || p.computed || p.method) throw new Error("Manifest must contain literal data")
		return [p.key.name ?? p.key.value, literal(p.value)]
	}))
	throw new Error("Manifest must contain literal data")
}

export function manifestFromScript(source) {
	const ast = parse(source, { ecmaVersion: "latest", sourceType: "module" })
	for (const statement of ast.body) {
		if (statement.type !== "ExportNamedDeclaration" || statement.declaration?.type !== "VariableDeclaration") continue
		const declaration = statement.declaration.declarations.find(d => d.id.name === "manifest")
		if (declaration) return literal(declaration.init)
	}
	throw new Error("A single JavaScript file must export a literal manifest")
}

export function packageMetadata(value) {
	if (!value || typeof value.id !== "string" || !pluginId.test(value.id) || !isText(value.name)) throw new Error("Expected a plugin id and name")
	const manifest = { id: value.id, name: value.name, ...richMetadata(value) }
	for (const [field, accepts] of Object.entries(displayFields)) {
		if (!Object.hasOwn(value, field)) continue
		if (!accepts(value[field])) throw new Error(`Invalid plugin ${field}`)
		manifest[field] = value[field]
	}
	if (manifest.settingsSchema) manifest.settingsSchema = resolveSettingsPreviews(manifest.settingsSchema, manifest.images)
	return manifest
}

export function validateManifest(value) {
	const metadata = packageMetadata(value)
	if (!value.entries || !Object.keys(value.entries).length) throw new Error("Expected plugin entry points")
	for (const [area, filename] of Object.entries(value.entries)) {
		if (!areas.includes(area) || typeof filename !== "string" || path.isAbsolute(filename)) throw new Error("Invalid plugin entry point")
		contained("/plugin", filename)
	}
	return { id: metadata.id, name: metadata.name, entries: value.entries, ...metadata }
}

export async function atomicJson(filename, value, beforeReplace) {
	await fs.mkdir(path.dirname(filename), { recursive: true })
	const temporary = filename + "." + crypto.randomUUID() + ".tmp"
	try {
		const contents = JSON.stringify(value, null, 2)
		await fs.writeFile(temporary, contents)
		if (beforeReplace) await beforeReplace()
		await fs.rename(temporary, filename)
		return contents
	} finally {
		await fs.rm(temporary, { force: true })
	}
}

export async function filesIn(directory, prefix = "") {
	const files = []
	for (const entry of await fs.readdir(path.join(directory, prefix), { withFileTypes: true })) {
		if (entry.isSymbolicLink()) throw new Error("Plugin packages must contain regular files")
		const name = path.join(prefix, entry.name)
		if (entry.isDirectory()) files.push(...await filesIn(directory, name))
		else if (entry.isFile()) files.push(name)
	}
	return files.sort()
}

export async function readPackageFiles(directory) {
	const files = new Map()
	for (const name of await filesIn(directory)) {
		files.set(name.split(path.sep).join("/"), await fs.readFile(contained(directory, name)))
	}
	return files
}

export function inspectPackage(files, declaration, normalizeManifest = false) {
	if (!declaration && !files.has("plugin.json")) throw new Error("Plugin package is missing plugin.json")
	const manifest = validateManifest(declaration ?? JSON.parse(files.get("plugin.json").toString("utf8")))
	if (manifest.icon && !files.has(path.posix.normalize(manifest.icon))) delete manifest.icon
	if (normalizeManifest) files.set("plugin.json", Buffer.from(JSON.stringify(manifest, null, 2)))
	for (const entry of Object.values(manifest.entries)) {
		const name = path.posix.normalize(entry.replaceAll("\\", "/"))
		if (!files.has(name)) throw new Error("Entry file missing: " + entry)
	}
	for (const { src: asset } of manifest.images ?? []) {
		if (!files.has(path.posix.normalize(asset))) throw new Error("Plugin image missing: " + asset)
	}
	const hash = crypto.createHash("sha256")
	let fileSize = 0
	for (const name of [...files.keys()].sort()) {
		const data = files.get(name)
		if (/\.[cm]?js$/.test(name)) parse(data.toString("utf8"), { ecmaVersion: "latest", sourceType: "module" })
		hash.update(name).update("\0").update(data)
		fileSize += data.length
	}
	return { manifest, files, revision: hash.digest("hex").slice(0, 24), fileSize }
}

export async function readPluginSource(source) {
	const content = await fs.readFile(source, "utf8")
	if (source.toLowerCase().endsWith(".json")) {
		const files = await readPackageFiles(path.dirname(source))
		return inspectPackage(files, JSON.parse(content), true)
	}
	const info = manifestFromScript(content)
	const filename = path.basename(source)
	return inspectPackage(new Map([[filename, Buffer.from(content)]]), {
		...info, entries: { [info.area ?? "renderer"]: filename },
	}, true)
}

export async function exists(filename) {
	try { await fs.lstat(filename); return true }
	catch (error) { if (error.code !== "ENOENT") throw error; return false }
}

export function packageFile(record, relative) {
	const filename = contained(record.directory, relative)
	const data = record.files.get(path.relative(record.directory, filename).split(path.sep).join("/"))
	if (!data) throw new Error("Plugin file not found: " + relative)
	return { filename, data }
}

async function verifiedInstallation(directory, id) {
	const marker = path.join(directory, "plugin.json")
	if (!(await fs.lstat(directory)).isDirectory()) throw new Error("Expected an installed plugin directory")
	try {
		if (!(await fs.lstat(marker)).isFile()) throw new Error("Expected a regular plugin manifest")
	} catch (error) {
		if (error.code === "ENOENT") return false
		throw error
	}
	if (validateManifest(JSON.parse(await fs.readFile(marker, "utf8"))).id !== id) throw new Error("Plugin directory and id differ")
	return true
}

async function requireInstallation(directory, id) {
	if (!await verifiedInstallation(directory, id)) throw new Error("Folder does not contain an installed plugin")
}

async function restorePackages(plugins, stage, journal) {
	const removal = isRecord(journal) && typeof journal.remove === "string"
	const ids = removal ? [journal.remove] : journal
	if (!Array.isArray(ids) || !ids.every(id => typeof id === "string" && pluginId.test(id))) throw new Error("Invalid plugin install journal")
	for (const id of ids) {
		const target = contained(plugins, id)
		const pending = contained(stage, id + ".new")
		const backup = contained(stage, id + ".old")
		if (!removal && !await exists(pending) && await exists(target)) {
			await requireInstallation(target, id)
			await fs.rename(target, pending)
		}
		if (await exists(backup)) {
			if (await exists(target)) throw new Error("Cannot restore over an existing folder: " + id)
			await fs.rename(backup, target)
		}
	}
}

function parseState(contents) {
	if (contents === null) return { enabled: Object.create(null), settings: Object.create(null) }
	const state = JSON.parse(contents)
	delete state.compatibilityMode
	if (state.remoteBlocks !== undefined && (!isText(state.remoteBlocks?.repository) || !isBlockList(state.remoteBlocks.rules))) throw new Error("Invalid saved catalog block list")
	if (state.packageTransaction !== undefined && !batchName.test(state.packageTransaction)) throw new Error("Invalid package transaction")
	const updates = state.pendingUpdates ?? {}
	if (!isRecord(updates)) throw new Error("Invalid pending updates")
	for (const [id, update] of Object.entries(updates)) {
		if (!pluginId.test(id) || !isRecord(update) || !["reload", "restart"].includes(update.mode)
			|| !/^[a-f0-9-]{36}$/.test(update.token) || !/^[a-f0-9]{24}$/.test(update.revision)) throw new Error("Invalid pending plugin update")
	}
	if (state.pendingUpdates) state.pendingUpdates = Object.assign(Object.create(null), updates)
	const { compatibilityOverrides } = state
	const suspended = state.resumeAfterUpdate
	if (suspended !== undefined && (!isRecord(suspended) || !Object.entries(suspended).every(([id, value]) => pluginId.test(id) && value === true))) {
		throw new Error("Invalid suspended plugin state")
	}
	if (compatibilityOverrides !== undefined) {
		if (!isRecord(compatibilityOverrides)) throw new Error("Invalid per-plugin compatibility settings")
		for (const [id, mode] of Object.entries(compatibilityOverrides)) {
			if (!pluginId.test(id) || (mode !== "inherit" && !isCompatibilityMode(mode))) throw new Error("Invalid per-plugin compatibility settings")
			if (mode === "inherit") delete compatibilityOverrides[id]
		}
	}
	for (const key of ["enabled", "settings"]) {
		const value = state[key]
		if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid extension state")
		state[key] = Object.assign(Object.create(null), value)
	}
	return state
}

class StateChanged extends Error {
	constructor(contents) {
		super("Plugin state changed on disk")
		this.contents = contents
	}
}

export class StateReloaded extends Error {}

function applyEdits(latest, before, after) {
	const result = Object.assign(Object.create(null), latest)
	for (const key of Object.keys(before)) if (!Object.hasOwn(after, key)) delete result[key]
	for (const [key, value] of Object.entries(after)) {
		if (isDeepStrictEqual(before[key], value)) continue
		result[key] = isRecord(before[key]) && isRecord(value)
			? applyEdits(result[key], before[key], value)
			: value
	}
	return result
}

export class PluginStore {
	constructor(root, installedDirectory) {
		this.loaded = false
		this.root = installedDirectory ? path.join(installedDirectory, ".bettertuta") : root
		this.plugins = installedDirectory ?? path.join(root, "plugins")
		this.pending = path.join(this.root, "pending-updates")
		this.state = { enabled: Object.create(null), settings: Object.create(null) }
		this.writer = new AsyncLocalStorage()
	}

	async readStateFile() {
		try { return await fs.readFile(path.join(this.root, "state.json"), "utf8") }
		catch (error) { if (error.code === "ENOENT") return null; throw error }
	}

	async lock(work) {
		if (this.writer.getStore()?.active) return work()
		const db = new DatabaseSync(path.join(this.root, "state.lock.sqlite"))
		const owner = { active: true }
		try {
			const deadline = Date.now() + 5000
			for (;;) {
				try { db.exec("BEGIN IMMEDIATE"); break }
				catch (error) {
					if (error.errcode !== 5 || Date.now() >= deadline) throw error
					await delay(40)
				}
			}
			return await this.writer.run(owner, work)
		} finally { owner.active = false; db.close() }
	}

	async checkState() {
		const contents = await this.readStateFile()
		if (contents !== this.expectedContents) {
			parseState(contents)
			throw new StateChanged(contents)
		}
	}

	async withWriter(work) {
		this.assertLoaded()
		if (this.writer.getStore()?.active) return work()
		let approval
		for (;;) {
			let previous
			try {
				const result = await this.lock(async () => {
					const contents = await this.readStateFile()
					if (!approval && contents === this.expectedContents) return work()
					const latest = parseState(contents)
					if (!approval || approval.contents !== contents) throw new StateChanged(contents)
					previous = this.state
					this.state = latest
					this.expectedContents = contents
				})
				if (!previous) return result
				await this.onReload?.(previous)
				if (approval.choice !== "apply") throw new StateReloaded("Loaded the latest plugin state. The requested change was not saved.")
				approval = undefined
			} catch (error) {
				if (!(error instanceof StateChanged)) throw error
				approval = { contents: error.contents, choice: await this.resolveConflict?.() ?? "reload" }
			}
		}
	}

	async init(prepareDefaults = false) {
		this.loaded = false
		const created = await fs.mkdir(this.plugins, { recursive: true })
		await fs.mkdir(this.root, { recursive: true })
		return this.lock(async () => {
			const contents = await this.readStateFile()
			const state = parseState(contents)
			for (const entry of await fs.readdir(this.root, { withFileTypes: true })) {
				const match = batchName.exec(entry.name)
				if (!entry.isDirectory() || !match) continue
				const stage = contained(this.root, entry.name)
				if (activeBatches.has(stage)) continue
				if (Number(match[1]) !== process.pid) {
					try { process.kill(Number(match[1]), 0); continue }
					catch (error) { if (error.code !== "ESRCH") continue }
				}
				const journal = path.join(stage, "pending.json")
				if (state.packageTransaction !== entry.name && await exists(journal)) {
					await restorePackages(this.plugins, stage, JSON.parse(await fs.readFile(journal, "utf8")))
				}
				await fs.rm(stage, { recursive: true, force: true })
			}
			this.state = state
			this.expectedContents = contents
			if (prepareDefaults && created && contents === null) await this.persist({ ...state, defaultsInstalled: false })
			this.loaded = true
		})
	}

	assertLoaded() {
		if (!this.loaded) throw new Error("Plugin state is unavailable. Restore state.json and restart BetterTuta.")
	}

	async save() {
		this.assertLoaded()
		const before = JSON.parse(JSON.stringify(parseState(this.expectedContents)))
		const after = JSON.parse(JSON.stringify(this.state))
		return this.withWriter(() => this.persist(applyEdits(this.state, before, after)))
	}

	async persist(state) {
		this.expectedContents = await atomicJson(path.join(this.root, "state.json"), state, () => this.checkState())
		this.state = state
	}

	update(change) {
		return this.withWriter(async () => {
			const draft = JSON.parse(JSON.stringify(this.state))
			draft.enabled = Object.assign(Object.create(null), draft.enabled)
			draft.settings = Object.assign(Object.create(null), draft.settings)
			if (draft.pendingUpdates) draft.pendingUpdates = Object.assign(Object.create(null), draft.pendingUpdates)
			change(draft)
			await this.persist(draft)
		})
	}

	verifiedInstallation(id) {
		return verifiedInstallation(contained(this.plugins, id), id)
	}

	withPackageBatch(work) {
		return this.withWriter(() => this.runPackageBatch(work))
	}

	async runPackageBatch(work) {
		if (this.state.packageTransaction) {
			await fs.rm(path.join(contained(this.root, this.state.packageTransaction), "pending.json"), { force: true })
		}
		const stage = await fs.mkdtemp(path.join(this.root, "package-batch-" + process.pid + "-"))
		activeBatches.add(stage)
		const journal = path.join(stage, "pending.json")
		let cleanup = true
		try {
			await work(stage, journal)
		} catch (error) {
			cleanup = false
			if (this.state.packageTransaction !== path.basename(stage) && await exists(journal)) {
				await restorePackages(this.plugins, stage, JSON.parse(await fs.readFile(journal, "utf8")))
			}
			cleanup = true
			throw error
		} finally {
			activeBatches.delete(stage)
			if (cleanup) {
				try { await fs.rm(stage, { recursive: true, force: true }) }
				catch (error) {
					if (this.state.packageTransaction !== path.basename(stage)) throw error
					console.error("Could not remove committed package transaction", error)
				}
			}
		}
	}

	async removePackage(id) {
		const target = contained(this.plugins, id)
		await this.withPackageBatch(async (stage, journal) => {
			await requireInstallation(target, id)
			const previous = this.state
			const obsolete = previous.pendingUpdates?.[id]
			const backup = contained(stage, id + ".old")
			await atomicJson(journal, { remove: id })
			await fs.rename(target, backup)
			await requireInstallation(backup, id)
			await this.update(state => {
				delete state.enabled[id]
				delete state.settings[id]
				if (state.resumeAfterUpdate) delete state.resumeAfterUpdate[id]
				if (state.compatibilityOverrides) delete state.compatibilityOverrides[id]
				if (obsolete) {
					delete state.pendingUpdates[id]
					if (!Object.keys(state.pendingUpdates).length) delete state.pendingUpdates
				}
			})
			try {
				for (const name of await fs.readdir(backup)) {
					if (name !== "plugin.json") await fs.rm(contained(backup, name), { recursive: true })
				}
				const marker = path.join(backup, "plugin.json")
				const manifest = await fs.readFile(marker)
				await fs.unlink(marker)
				try { await fs.rmdir(backup) }
				catch (error) { await fs.writeFile(marker, manifest, { flag: "wx" }); throw error }
			} catch (error) {
				await this.persist(previous)
				throw error
			}
			if (obsolete) await fs.rm(contained(this.pending, obsolete.token), { recursive: true, force: true })
		})
	}

	installPackages(packages, replace, progress = () => {}, resume = [], deferred = new Map()) {
		return this.withWriter(() => this.installBatch(packages, replace, progress, resume, deferred))
	}

	installDefaults(packages, enabled) {
		return this.withWriter(async () => {
			if (this.state.defaultsInstalled !== false) return
			if ((await fs.readdir(this.plugins)).length || !packages.length) {
				return this.update(state => { state.defaultsInstalled = true })
			}
			await this.installBatch(packages, false, () => {}, [], new Map(), enabled)
		})
	}

	async installBatch(packages, replace, progress, resume, deferred, defaults) {
		const ids = []
		const fresh = []
		const staged = new Map()
		const obsolete = []
		try {
			await this.withPackageBatch(async (stage, journal) => {
				for (const { manifest, files, fileSize, expectedBase } of packages) {
					const id = manifest.id
					const target = contained(this.plugins, id)
					if (await exists(target)) {
						if (!replace) throw new Error("A plugin with this id is already installed")
						await requireInstallation(target, id)
					} else {
						if (expectedBase || deferred.has(id)) throw new Error("Installed plugin disappeared: " + id)
						fresh.push(id)
					}
					if (!deferred.has(id)) ids.push(id)
					const pending = contained(stage, id + ".new")
					await fs.mkdir(pending)
					let written = 0
					for (const [name, data] of files) {
						const destination = contained(pending, name)
						await fs.mkdir(path.dirname(destination), { recursive: true })
						await fs.writeFile(destination, data, { flag: "wx" })
						progress(id, written += data.length, fileSize)
					}
				}
				await atomicJson(journal, ids)
				for (const [id, update] of deferred) {
					const token = crypto.randomUUID()
					await fs.mkdir(this.pending, { recursive: true })
					await fs.rename(contained(stage, id + ".new"), contained(this.pending, token))
					staged.set(id, { ...update, token })
				}
				for (const { manifest: { id }, expectedBase } of packages) {
					if (deferred.has(id)) continue
					const target = contained(this.plugins, id)
					if (!fresh.includes(id)) {
						const backup = contained(stage, id + ".old")
						await fs.rename(target, backup)
						await requireInstallation(backup, id)
						if (expectedBase && (await this.snapshot(backup)).revision !== expectedBase) throw new Error("Installed plugin changed: " + id)
					}
					await fs.rename(contained(stage, id + ".new"), target)
				}
				await this.update(state => {
					state.packageTransaction = path.basename(stage)
					const updates = Object.assign(Object.create(null), state.pendingUpdates)
					for (const { manifest: { id } } of packages) {
						if (updates[id]) obsolete.push(updates[id].token)
						if (staged.has(id)) updates[id] = staged.get(id)
						else delete updates[id]
					}
					if (Object.keys(updates).length) state.pendingUpdates = updates
					else delete state.pendingUpdates
					for (const id of fresh) {
						delete state.enabled[id]
						if (state.resumeAfterUpdate) delete state.resumeAfterUpdate[id]
					}
					if (defaults) {
						for (const id of fresh) state.enabled[id] = defaults.has(id)
						state.defaultsInstalled = true
					}
					for (const id of resume) {
						if (staged.has(id) || state.resumeAfterUpdate?.[id] !== true) continue
						state.enabled[id] = true
						delete state.resumeAfterUpdate[id]
					}
				})
			})
		} catch (error) {
			for (const { token } of staged.values()) await fs.rm(contained(this.pending, token), { recursive: true, force: true })
			throw error
		}
		for (const token of obsolete) await fs.rm(contained(this.pending, token), { recursive: true, force: true }).catch(console.error)
	}

	async readPending(id, update) {
		try {
			const pkg = inspectPackage(await readPackageFiles(contained(this.pending, update.token)))
			if (pkg.manifest.id !== id || pkg.revision !== update.revision) throw new Error("Staged package changed")
			return pkg
		} catch (error) {
			if (!error.code || error.code === "ENOENT") await this.discardPending([id])
			throw error
		}
	}

	discardPending(ids) {
		if (!ids.some(id => this.state.pendingUpdates?.[id])) return
		return this.withWriter(async () => {
			const obsolete = ids.map(id => this.state.pendingUpdates?.[id]).filter(Boolean)
			if (!obsolete.length) return
			await this.update(state => {
				for (const id of ids) delete state.pendingUpdates[id]
				if (!Object.keys(state.pendingUpdates).length) delete state.pendingUpdates
			})
			for (const { token } of obsolete) await fs.rm(contained(this.pending, token), { recursive: true, force: true })
		})
	}

	async cleanGeneratedFiles() {
		return this.withWriter(() => this.cleanUnusedFiles())
	}

	async cleanUnusedFiles() {
		const cache = path.join(this.root, "cache")
		if (await exists(cache) && (await fs.lstat(cache)).isDirectory()) {
			for (const folder of ["plugins", "transforms"]) await fs.rm(path.join(cache, folder), { recursive: true, force: true })
			if (!(await fs.readdir(cache)).length) await fs.rmdir(cache)
		}
		if (!await exists(this.pending)) return
		const keep = new Set(Object.values(this.state.pendingUpdates ?? {}).map(update => update.token))
		for (const entry of await fs.readdir(this.pending, { withFileTypes: true })) {
			if (entry.isDirectory() && /^[a-f0-9-]{36}$/.test(entry.name) && !keep.has(entry.name)) {
				await fs.rm(contained(this.pending, entry.name), { recursive: true })
			}
		}
	}

	async install(source) {
		const pkg = await readPluginSource(source)
		await this.installPackages([pkg], false)
		return pkg.manifest.id
	}

	async snapshot(directory) {
		const content = await readPackageFiles(directory)
		const { manifest, revision, fileSize } = inspectPackage(content)
		const { id, name, entries, ...metadata } = manifest
		return { id, name, entries, metadata, revision, fileSize, directory, files: content }
	}
}
