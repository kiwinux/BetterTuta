import fs from "node:fs/promises"
import { watch } from "node:fs"
import path from "node:path"
import { pathToFileURL } from "node:url"
import crypto from "node:crypto"
import { AsyncLocalStorage } from "node:async_hooks"
import { PluginLogStore } from "./PluginLogStore.js"
import { bindConsole } from "./ConsoleSource.js"
import { logMessage, pluginConsole } from "../runtime/PluginLog.js"
import { PluginStore, StateReloaded, contained, inspectPackage, packageFile, readPackageFiles, readPluginSource } from "./PluginStore.js"
import { PluginModules } from "./PluginModules.js"
import { blockReason, compatibilityStatus, distributionBlock, isNewerVersion, loadCatalog } from "./PluginCatalog.js"
import { readPluginArchive, unpackPlugins, writePluginArchive } from "./PluginArchive.js"
import { PluginSettings } from "./PluginSettings.js"
import { transformSource } from "../runtime/SourceTransformer.js"
import { moduleLinks } from "../runtime/ModuleLinks.js"
import { isCompatibilityMode } from "../runtime/VersionCompatibility.js"
import { LocalRepositoryCatalog } from "./RepositoryCatalog.js"

function applyMode(...modes) {
	return modes.includes("restart") ? "restart" : modes.includes("reload") ? "reload" : "live"
}

function updateMode(current, pkg, activeRules, index) {
	if (!current) return "live"
	const nativeFile = file => /\.(dll|node|so|dylib)$/i.test(file)
	if ([...pkg.files.keys()].some(nativeFile) || (current.files && [...current.files.keys()].some(nativeFile))) return "restart"
	const transform = current.entries.transform || pkg.manifest.entries.transform
	const declared = pkg.manifest.apply ?? current.metadata?.apply
	const mainTransform = activeRules.some(rule => rule.owner === current.id && index[rule.module].files.some(file => file.startsWith("desktop/")))
	return applyMode(current.metadata?.apply, pkg.manifest.apply, transform && (mainTransform || declared !== "reload") ? "restart" : "live")
}

export class PluginManager {
	constructor(root, { safeMode = false, index = {}, readAsset, revision, catalogDirectory, catalogRepository, localPluginDirectories, installedDirectory, remoteCatalog, tutaVersion, betterTutaVersion, defaults }) {
		this.store = new PluginStore(root, installedDirectory)
		this.defaults = defaults
		this.safeMode = safeMode
		this.index = index
		this.readAsset = readAsset
		this.revision = revision
		this.plugins = new Map()
		this.pluginSettings = new PluginSettings(this.store, this.plugins)
		this.lifecycle = new Map()
		this.stopping = new Set()
		this.logs = new PluginLogStore(root, new Date(performance.timeOrigin))
		this.logs.onChange = () => this.notify()
		this.nodeContext = new AsyncLocalStorage()
		this.nodeModules = new PluginModules(({ id }) => pluginConsole((level, message) => {
			this.logs.append(id, this.nodeContext.getStore()?.area ?? "main", level, message)
		}))
		this.catalogDirectories = localPluginDirectories ? [...new Set(localPluginDirectories)] : [catalogDirectory]
		this.localCatalog = !!localPluginDirectories
		this.remoteCatalog = remoteCatalog
		this.repositoryCatalog = remoteCatalog
		this.blockRules = []
		this.catalogRepository = this.localCatalog ? undefined : remoteCatalog?.url ?? catalogRepository
		this.tutaVersion = tutaVersion
		this.betterTutaVersion = betterTutaVersion
		this.catalog = new Map()
		this.jobs = new Map()
		this.settingsEditors = new Set()
		this.withRemovalConfirmation = (_id, remove) => remove()
		this.batchCount = 0
		this.contexts = new Map()
		this.listeners = new Set()
		this.rules = []
		this.transformed = new Map()
		this.transformVersion = ""
		this.transformHash = ""
		this.generation = 0
		this.generations = new Map()
		this.queue = Promise.resolve()
		this.reloads = new Set()
		this.store.onReload = async previous => {
			this.pluginSettings.reload(previous.settings)
			const saved = this.store.state.remoteBlocks
			if (this.repositoryCatalog && saved?.repository === this.repositoryCatalog.key) this.blockRules = saved.rules
			for (const plugin of this.plugins.values()) {
				const enabled = !!previous.enabled[plugin.id]
				if (enabled !== !!this.store.state.enabled[plugin.id]) this.deferLifecycle(plugin, enabled, plugin.metadata?.apply)
			}
			await this.refresh()
		}
	}

	serialize(action) {
		const result = this.queue.then(action, action)
		this.queue = result.catch(() => {})
		return result
	}

	async init(canApplyUpdates = () => true) {
		await this.logs.init()
		try { await this.store.init(!!this.defaults) }
		catch (error) {
			this.error = "Extension state could not be loaded: " + error.message
			if (!this.safeMode) throw new Error(this.error, { cause: error })
			await this.prepareTransforms()
			return true
		}
		const saved = this.store.state.remoteBlocks
		if (!this.remoteCatalog) {
			const [directory] = this.catalogDirectories
			if (this.catalogDirectories.length === 1 && directory && saved?.repository === pathToFileURL(directory).href) {
				this.repositoryCatalog = new LocalRepositoryCatalog(directory)
			}
			await this.readCatalog()
		}
		const pending = Object.keys(this.store.state.pendingUpdates ?? {}).length > 0
		const apply = pending && !this.safeMode
		const firstRun = this.defaults && !this.safeMode && this.store.state.defaultsInstalled === false
		if ((apply || firstRun) && !canApplyUpdates()) {
			await this.prepareTransforms()
			return false
		}
		if (this.repositoryCatalog) {
			const key = this.remoteCatalog ? saved?.repository.toLowerCase() : saved?.repository
			if (key === this.repositoryCatalog.key) this.blockRules = saved.rules
			if (!this.remoteCatalog || firstRun || pending || Object.values(this.store.state.enabled).some(Boolean)) await this.startBlockSync()
		}
		try {
			if (firstRun) await this.installDefaults()
			await this.refresh(!apply)
			if (apply) {
				await this.applyUpdates("restart")
				await this.refresh()
			}
		} catch (error) { if (!(error instanceof StateReloaded)) throw error }
		try {
			const directory = await fs.realpath(this.store.plugins)
			this.watcher = watch(directory, { recursive: true }, (_event, file) => {
				if (file?.split(path.sep)[0] === ".bettertuta") return
				clearTimeout(this.timer)
				this.timer = setTimeout(() => { void this.serialize(() => this.refresh()).catch(console.error) }, 250)
			})
		} catch (error) { this.error = error.message }
		void this.startBlockSync()
		return true
	}

	async installDefaults() {
		const selection = new Map(this.defaults.plugins.map(({ id, enabled }) => [id, enabled]))
		const packages = unpackPlugins(await fs.readFile(this.defaults.archive))
		if (packages.length !== selection.size || packages.some(({ manifest }) => !selection.has(manifest.id))) {
			throw new Error("Default plugin archive does not match the selected packages")
		}
		const allowed = packages.filter(({ manifest }) => !this.blocked(manifest.id, manifest))
		const enabled = new Set(allowed.filter(({ manifest }) => selection.get(manifest.id)).map(({ manifest }) => manifest.id))
		await this.store.installDefaults(allowed, enabled)
	}

	async readCatalog() {
		try {
			const catalog = new Map()
			if (!this.repositoryCatalog) {
				for (const directory of this.catalogDirectories) {
					const repository = await LocalRepositoryCatalog.detect(directory)
					if (repository) {
						if (this.catalogDirectories.length !== 1) throw new Error("A repository catalog must be used on its own")
						this.repositoryCatalog = repository
						break
					}
					await loadCatalog(directory, this.localCatalog, catalog)
				}
			}
			this.catalog = this.repositoryCatalog ? await this.repositoryCatalog.list() : catalog
			this.revokeBlockedTransforms()
			this.catalogLoaded = true
			this.catalogError = undefined
		} catch (error) { this.catalogError = error.message }
	}

	startBlockSync() {
		if (!this.repositoryCatalog || this.blockTimer) return
		this.blockTimer = setInterval(() => { void this.syncBlockRules() }, 60 * 60 * 1000)
		this.blockTimer.unref()
		return this.syncBlockRules()
	}

	syncBlockRules() {
		if (!this.repositoryCatalog) return
		if (!this.blockSync) {
			this.blockSync = this.repositoryCatalog.blockRules().then(rules => this.serialize(async () => {
				const blocks = { repository: this.repositoryCatalog.key, rules }
				const changed = JSON.stringify(blocks) !== JSON.stringify(this.store.state.remoteBlocks)
				this.blockRules = rules
				this.revokeBlockedTransforms()
				this.blockListError = undefined
				if (changed) {
					try {
						await this.store.update(state => { state.remoteBlocks = blocks })
						this.blockRules = rules
					}
					finally { if (this.plugins.size) await this.refresh() }
				}
				this.notify()
			})).catch(error => {
				if (error instanceof StateReloaded) return
				this.blockListError = error.message
				this.notify()
			}).finally(() => { this.blockSync = undefined })
		}
		return this.blockSync
	}

	snapshot() {
		return {
			safeMode: this.safeMode, transformVersion: this.transformVersion, error: this.error ?? this.updateError,
			stateUnavailable: !this.store.loaded,
			logEpoch: this.logs.epoch,
			catalogError: this.catalogError,
			updatingAll: !!this.updatingAll,
			blockListError: this.blockListError,
			securityRestartRequired: !!this.generations.get(this.contexts.get("main")?.transformVersion)?.revokedMain,
			securityReloadVersions: [...this.generations].filter(([, generation]) => generation.revokedWeb).map(([version]) => version),
			tutaVersion: this.tutaVersion, betterTutaVersion: this.betterTutaVersion,
			catalogRepository: this.catalogRepository, localCatalog: this.localCatalog, remoteCatalog: !!this.remoteCatalog, autoUpdate: this.store.state.autoUpdate === true,
			catalog: [...this.catalog.values()].map(({ manifest, revision, fileSize, embeddedIcon, detailLoaded }) => ({
				...manifest, revision, fileSize, embeddedIcon, detailLoaded, ...this.availability(manifest.id, manifest),
			})),
			jobs: [...this.jobs.values()].map(({ record }) => ({ ...record, count: this.batchCount })),
			plugins: [...this.plugins.values()].sort((a, b) => a.id.localeCompare(b.id)).map(p => ({
				id: p.id, name: p.name, entries: p.entries, ...p.metadata, revision: p.revision, fileSize: p.fileSize, removable: p.removable !== false,
				...this.availability(p.id, p.metadata), ...this.pluginSettings.snapshot(p),
				enabled: !!this.store.state.enabled[p.id] && !p.rejected && !this.blocked(p.id, p.metadata),
				...this.lifecycleSnapshot(p.id),
				error: p.packageError ?? p.error ?? "", contexts: [...this.contexts.values()].map(c => ({
					id: c.id, area: c.area, ...c.status[p.id],
					...(c.transformVersion !== this.transformVersion ? { state: c.area === "main" ? "Restart required" : "Reload required" } : {}),
				})),
			})),
		}
	}

	executionRecord(id) {
		return this.lifecycle.get(id)?.record ?? this.plugins.get(id)
	}

	executionEnabled(id) {
		const record = this.executionRecord(id)
		const enabled = this.lifecycle.get(id)?.enabled ?? this.store.state.enabled[id]
		return !!record && !!enabled && !this.stopping.has(id) && !record.rejected && !this.safeMode && !this.blocked(id, record.metadata)
	}

	lifecycleSnapshot(id) {
		const pending = this.lifecycle.get(id)
		const update = this.store.state.pendingUpdates?.[id]
		const result = {}
		if (update) result.pendingUpdate = { version: update.version, mode: update.mode }
		if (update || pending) result.lifecyclePending = applyMode(update?.mode, pending?.mode)
		if (pending || this.stopping.has(id)) {
			const record = this.executionRecord(id)
			result.execution = { enabled: this.executionEnabled(id), revision: record.revision, entries: record.entries, settings: this.pluginSettings.snapshot(record).settings }
		}
		return result
	}

	deferLifecycle(record, enabled, mode) {
		if (this.safeMode || !mode || mode === "live") return
		const pending = this.lifecycle.get(record.id)
		if (pending) {
			if (mode === "restart") pending.mode = mode
		} else this.lifecycle.set(record.id, { record, enabled, mode })
	}

	compatibilityOverride(id, state = this.store.state) {
		const overrides = state.compatibilityOverrides
		return overrides && Object.hasOwn(overrides, id) ? overrides[id] : undefined
	}

	catalogPolicy(id, metadata) {
		const entry = this.catalog.get(id)
		if (!this.repositoryCatalog) return entry?.manifest
		const sameVersion = entry && entry.manifest.version === metadata?.version
		const rule = this.blockRules.find(rule => rule.id === id && (!rule.versions || rule.versions.includes(metadata?.version)))
		const advisory = rule ? { reason: rule.reason } :
			sameVersion ? entry.manifest.securityAdvisory ?? (entry.securityBlocked ? {} : undefined) : undefined
		return entry || advisory ? { ...entry?.manifest, securityAdvisory: advisory } : undefined
	}

	blocked(id, metadata) {
		if (this.catalog.get(id)?.error || this.plugins.get(id)?.packageError) return "invalid"
		return blockReason(metadata, this.catalogPolicy(id, metadata), this.tutaVersion, this.compatibilityOverride(id))
	}

	canUpdate(installed, available, automatic = false) {
		if (!installed || !isNewerVersion(available?.version, installed.metadata?.version)) return false
		const { id } = installed
		const pending = this.store.state.pendingUpdates?.[id]
		if (pending?.version && !isNewerVersion(available.version, pending.version)) return false
		if (this.blocked(id, available)) return false
		const current = compatibilityStatus(installed.metadata, this.catalogPolicy(id, installed.metadata), this.tutaVersion, this.compatibilityOverride(id))
		if (!current.blocked || current.blocked === "security") return true
		return automatic && current.blocked === "incompatible" && current.effectiveStrictCompatibility
			&& !blockReason(available, available, this.tutaVersion, "strict")
	}

	availability(id, metadata) {
		const available = this.catalog.get(id)?.manifest
		const installed = this.plugins.get(id)
		const override = this.compatibilityOverride(id)
		const policy = this.catalogPolicy(id, metadata)
		const status = compatibilityStatus(metadata, policy, this.tutaVersion, override)
		if (metadata === available && status.blocked !== "security") {
			const installedBlock = installed ? this.blocked(id, installed.metadata) : ""
			if (installedBlock !== "security") status.blocked = installedBlock
		}
		const packageError = installed?.packageError || this.catalog.get(id)?.error
		if (packageError) Object.assign(status, { blocked: "invalid", packageError })
		return {
			...status,
			...(override ? { compatibilityOverride: override } : {}), installed: !!installed, installedVersion: installed?.metadata?.version,
			updateAvailable: this.canUpdate(installed, available), availableVersion: available?.version,
			...(available?.deprecated ? { deprecated: true } : {}),
			...(policy?.securityAdvisory ? { securityAdvisory: policy.securityAdvisory } : {}),
		}
	}

	assertAllowed(id, metadata, operation = "run") {
		const packageError = this.plugins.get(id)?.packageError || this.catalog.get(id)?.error
		if (packageError) throw new Error(id + ": " + packageError)
		const reason = operation === "install" && !this.plugins.has(id)
			? distributionBlock(metadata, this.catalogPolicy(id, metadata)) : this.blocked(id, metadata)
		if (reason) throw new Error("Plugin " + id + " is blocked: " + reason)
	}

	async refreshCatalog(method) {
		const policy = method === "catalogUpdateAll" || (method === "catalogRefresh" && (this.localCatalog || this.blockListError))
			? this.syncBlockRules() : undefined
		try {
			await this.serialize(async () => {
				if (method === "catalogBrowse" && this.catalogLoaded) return
				await this.readCatalog()
				if (this.catalogError) { this.notify(); throw new Error(this.catalogError) }
				await this.refresh()
			})
		} finally {
			await policy
			await this.startBlockSync()
		}
	}

	async updateAll() {
		await this.refreshCatalog("catalogUpdateAll")
		if (this.blockListError) throw new Error(this.blockListError)
		return this.updateEligible(undefined, "all")
	}

	async updateEligible(onlyId, source = "automatic") {
		const automatic = source === "automatic"
		if (this.safeMode || this.catalogError || (automatic && !this.store.state.autoUpdate)) return
		const updates = [...this.catalog.values()].filter(({ manifest }) =>
			(!onlyId || onlyId === manifest.id) && this.canUpdate(this.plugins.get(manifest.id), manifest, automatic))
		const summary = { updated: 0, staged: 0, skipped: false }
		const results = await Promise.allSettled(updates.map(async ({ manifest: { id, version } }) => {
			if (this.settingsEditors.has(id)) {
				summary.skipped = true
				return
			}
			await this.installFromCatalog(id, source)
			if (this.store.state.pendingUpdates?.[id]?.version === version) summary.staged++
			else if (this.plugins.get(id)?.metadata.version === version) summary.updated++
			else if (this.settingsEditors.has(id)) summary.skipped = true
		}))
		const failure = results.find(result => result.status === "rejected")
		if (failure) throw failure.reason
		return summary
	}

	async installFromCatalog(id, source = "single") {
		if (this.jobs.has(id)) return this.jobs.get(id).promise
		if (this.repositoryCatalog) {
			if (source !== "all") await this.syncBlockRules()
			if (this.blockListError) throw new Error(this.blockListError)
		}
		const automatic = source === "automatic"
		const record = this.catalog.get(id)
		if (!record) throw new Error("Catalog plugin not found")
		if (this.repositoryCatalog && this.catalogError) throw new Error(this.catalogError)
		const { manifest, fileSize } = record
		this.assertAllowed(id, manifest, "install")
		if (this.plugins.has(id) && !this.canUpdate(this.plugins.get(id), manifest, automatic)) {
			this.assertAllowed(id, this.plugins.get(id).metadata)
			return this.snapshot()
		}
		return this.enqueuePackages([{ manifest, fileSize, load: async () => {
			if (this.repositoryCatalog) return this.repositoryCatalog.download(record)
			const files = await readPackageFiles(record.directory)
			const current = inspectPackage(files)
			if (current.revision !== record.revision || current.revision !== this.catalog.get(id)?.revision) throw new Error("Catalog plugin changed. Refresh the catalog.")
			return inspectPackage(files, current.manifest, true)
		} }], true, source)
	}

	enqueuePackages(requests, replace, source = "single") {
		const automatic = source === "automatic"
		const pending = requests.filter(({ manifest }) => !this.jobs.has(manifest.id))
		const duplicates = requests.flatMap(({ manifest }) => this.jobs.has(manifest.id) ? [this.jobs.get(manifest.id).promise] : [])
		if (pending.length) {
			const work = this.serialize(async () => {
				try {
					const downloaded = []
					for (const request of pending) downloaded.push(request.load ? await request.load() : request)
					await this.store.withWriter(async () => {
						const packages = []
						const resume = []
						const deferred = new Map()
						for (const [index, pkg] of downloaded.entries()) {
							this.jobs.get(pkg.manifest.id).record.total = pkg.fileSize
							this.assertAllowed(pkg.manifest.id, pkg.manifest, "install")
							const existing = this.plugins.get(pkg.manifest.id)
							if (source === "all" && (!existing || this.settingsEditors.has(existing.id))) continue
							if (existing && !automatic && pending[index].load && !this.canUpdate(existing, pkg.manifest)) {
								throw new Error("Installed plugin changed. Refresh the plugin list.")
							}
							if (automatic) {
								if (this.safeMode || this.settingsEditors.has(existing?.id) || !this.store.state.autoUpdate || !this.canUpdate(existing, pkg.manifest, true)) continue
								if (this.store.state.resumeAfterUpdate?.[existing.id] === true
									&& !blockReason(pkg.manifest, pkg.manifest, this.tutaVersion, "strict")) resume.push(existing.id)
							} else if (existing && !(replace && this.replacesWithdrawn(existing, pkg.manifest))) {
								this.assertAllowed(existing.id, existing.metadata)
							}
							const mode = applyMode(updateMode(existing, pkg, this.rules, this.index), this.lifecycle.get(pkg.manifest.id)?.mode)
							if (existing && replace && mode !== "live" && pkg.revision !== existing.contentHash) {
								deferred.set(existing.id, { mode, revision: pkg.revision, base: existing.contentHash, version: pkg.manifest.version, automatic })
								this.jobs.get(existing.id).record.deferred = true
							}
							packages.push(pkg)
						}
						if (packages.length) await this.replacePackages(packages, replace, (id, completed, total) => {
							const job = this.jobs.get(id).record
							const percent = Math.floor(100 * job.completed / (job.total || 1))
							job.completed = completed
							job.total = total
							if (percent !== Math.floor(100 * completed / (total || 1))) this.notify()
						}, resume, deferred)
					})
				} finally {
					for (const { manifest } of pending) this.jobs.delete(manifest.id)
					if (!this.jobs.size) this.batchCount = 0
					this.notify()
				}
				return this.snapshot()
			})
			for (const { manifest, fileSize } of pending) {
				const id = manifest.id
				const kind = this.plugins.has(id) ? "update" : "install"
				this.jobs.set(id, { promise: work, record: { id, name: manifest.name, kind, completed: 0, total: fileSize, position: ++this.batchCount } })
			}
			this.notify()
			duplicates.push(work)
		}
		return Promise.all(duplicates).then(() => this.snapshot())
	}

	notify() {
		const snapshot = this.snapshot()
		for (const listener of this.listeners) listener(snapshot)
	}

	replacesWithdrawn(installed, candidate) {
		return this.blocked(installed.id, installed.metadata) === "security" && isNewerVersion(candidate.version, installed.metadata.version)
	}

	async stopForPackageChange(ids) {
		for (const id of ids) this.stopping.add(id)
		this.notify()
		const acknowledgements = await Promise.allSettled([...this.contexts.values()].map(async context => {
			try { await context.quiesce(ids) }
			catch (error) { if (this.contexts.get(context.id) === context) throw error }
		}))
		const failure = acknowledgements.find(result => result.status === "rejected")
		if (failure) throw failure.reason
	}

	async replacePackages(packages, replace, progress, resume, deferred = new Map(), activate = true) {
		const ids = packages.map(pkg => pkg.manifest.id).filter(id => replace && this.plugins.has(id) && !deferred.has(id))
		try {
			if (ids.length) await this.stopForPackageChange(ids)
			await this.store.installPackages(packages, replace, progress, resume, deferred)
			for (const id of ids) this.lifecycle.delete(id)
			await this.refresh(activate, ids)
		} catch (error) {
			for (const id of ids) this.stopping.delete(id)
			this.notify()
			throw error
		}
	}

	async applyUpdates(boundary) {
		this.updateError = undefined
		for (const id of Object.keys(this.store.state.pendingUpdates ?? {})) {
			try {
				await this.store.withWriter(async () => {
					const update = this.store.state.pendingUpdates?.[id]
					if (!update || (update.automatic && this.settingsEditors.has(id))) return
					if (boundary === "reload" && update.mode === "restart") return
					const installed = this.plugins.get(id)
					if (!installed || installed.contentHash !== update.base) {
						await this.store.discardPending([id])
						return
					}
					const pkg = await this.store.readPending(id, update)
					const oldBlock = this.blocked(id, installed.metadata)
					const repair = update.automatic && oldBlock === "incompatible" && !blockReason(pkg.manifest, this.catalog.get(id)?.manifest, this.tutaVersion, "strict")
					if (!repair && !this.replacesWithdrawn(installed, pkg.manifest)) this.assertAllowed(id, installed.metadata)
					this.assertAllowed(id, pkg.manifest)
					await this.replacePackages([{ ...pkg, expectedBase: update.base }], true, undefined, repair ? [id] : [], undefined, boundary !== "restart")
				})
			} catch (error) {
				if (error instanceof StateReloaded) return
				this.updateError = "Could not apply update for " + id + ": " + error.message
			}
		}
	}

	compatibilityActivationChange(state) {
		const disabled = []
		const resume = new Set()
		for (const plugin of this.plugins.values()) {
			const id = plugin.id
			const wasSuspended = state.resumeAfterUpdate?.[id] === true
			if (!state.enabled[id] && !wasSuspended) continue
			if (plugin.packageError || this.catalog.get(id)?.error) {
				if (state.enabled[id]) disabled.push(id)
				continue
			}
			const status = compatibilityStatus(plugin.metadata, this.catalogPolicy(id, plugin.metadata), this.tutaVersion, this.compatibilityOverride(id, state))
			if (status.blocked !== "incompatible") continue
			if (state.enabled[id]) disabled.push(id)
			if (status.effectiveStrictCompatibility && !plugin.rejected && (wasSuspended || (this.lifecycle.get(id)?.enabled ?? true))) resume.add(id)
		}
		const previous = Object.keys(state.resumeAfterUpdate ?? {})
		if (!disabled.length && previous.length === resume.size && previous.every(id => resume.has(id))) return
		return draft => {
			for (const id of disabled) draft.enabled[id] = false
			draft.resumeAfterUpdate = Object.fromEntries([...resume].map(id => [id, true]))
		}
	}

	async refresh(activate = true, applied = []) {
		const previous = new Map(this.plugins)
		const entries = await fs.readdir(this.store.plugins, { withFileTypes: true })
		const seen = new Set()
		for (const item of entries.filter(e => e.isDirectory() && e.name !== ".bettertuta").sort((a, b) => a.name.localeCompare(b.name))) {
			let verified = false
			try {
				verified = await this.store.verifiedInstallation(item.name)
				if (!verified) continue
				const record = await this.store.snapshot(contained(this.store.plugins, item.name))
				if (record.id !== item.name) throw new Error("Plugin directory and id differ")
				const previous = this.plugins.get(record.id)
				if (previous?.contentHash === record.revision && !previous.packageError && !this.reloads.has(record.id)) {
					this.plugins.set(record.id, { ...previous, error: previous.rejected ? previous.error : "" })
				} else {
					record.contentHash = record.revision
					record.revision += "-" + crypto.randomUUID()
					this.plugins.set(record.id, record)
				}
			} catch (error) {
				this.plugins.set(item.name, { id: item.name, name: item.name, entries: {}, revision: "", ...previous.get(item.name), removable: verified, packageError: error.message })
			}
			seen.add(item.name)
		}
		for (const id of this.plugins.keys()) if (!seen.has(id)) {
			await this.store.discardPending([id])
			this.plugins.delete(id)
			this.pluginSettings.forget(id)
		}
		const activationChange = this.compatibilityActivationChange(this.store.state)
		if (activationChange) await this.store.update(state => this.compatibilityActivationChange(state)?.(state))
		for (const plugin of this.plugins.values()) {
			const older = previous.get(plugin.id)
			if (older && !applied.includes(plugin.id) && older.metadata?.version !== plugin.metadata?.version) {
				const modes = [older.metadata?.apply, plugin.metadata?.apply]
				const mode = modes.includes("restart") ? "restart" : modes.find(value => value === "reload")
				this.deferLifecycle(older, !!this.store.state.enabled[plugin.id], mode)
			}
		}
		for (const [id, pending] of this.lifecycle) {
			const current = this.plugins.get(id)
			if (!current || this.blocked(id, current.metadata) || this.blocked(id, pending.record.metadata) || current.rejected) {
				this.lifecycle.delete(id)
			} else if (current.contentHash === pending.record.contentHash && pending.enabled === !!this.store.state.enabled[id]) {
				this.plugins.set(id, { ...current, revision: pending.record.revision, directory: pending.record.directory })
				this.lifecycle.delete(id)
			}
		}
		this.reloads.clear()
		for (const id of applied) this.stopping.delete(id)
		if (activate) await this.prepareTransforms(previous)
		this.nodeModules.retain(new Set([...this.plugins.values(), ...Array.from(this.lifecycle.values(), item => item.record)].map(record => record.revision)))
		this.notify()
	}

	async prepareTransforms(previous = new Map()) {
		this.revokeBlockedTransforms()
		const rules = []
		for (const id of [...this.plugins.keys()].sort()) {
			const plugin = this.executionRecord(id)
			if (!this.executionEnabled(id) || !plugin.entries.transform) continue
			try {
				const module = await this.nodeContext.run({ id, area: "transform" }, () => this.nodeModules.load(plugin, plugin.entries.transform))
				if (!Array.isArray(module.default)) throw new Error("Transform entry must export an array")
				for (const rule of module.default) {
					if (!this.index[rule.module] || typeof rule.transform !== "function") throw new Error("Unknown transform module: " + rule.module)
					rules.push({ ...rule, owner: plugin.id, revision: plugin.revision,
						transform: (...args) => this.nodeContext.run({ id, area: "transform" }, () => rule.transform(...args)) })
				}
			} catch (error) {
				this.rejectTransform(plugin.id, error, previous)
				return this.prepareTransforms(previous)
			}
		}
		const sources = new Map()
		const hash = crypto.createHash("sha256").update(JSON.stringify([this.revision, rules.map(r => [r.owner, r.revision, r.module])]))
		for (const file of new Set(rules.flatMap(r => this.index[r.module].files))) {
			const source = await this.readAsset(file)
			sources.set(file, source)
			hash.update(file).update(source)
		}
		const version = hash.digest("hex")
		if (version === this.transformHash) return
		const generated = new Map()
		for (const [file, source] of sources) {
			try {
				generated.set(file, transformSource(source, rules, this.index, file))
			} catch (error) {
				const owner = error.pluginId ?? rules.find(r => this.index[r.module].files.includes(file)).owner
				this.rejectTransform(owner, error, previous)
				return this.prepareTransforms(previous)
			}
		}
		this.rules = rules
		this.transformHash = version
		this.transformVersion = ++this.generation + "-" + version
		this.transformed = generated
		const contributors = rules.map(rule => ({
			id: rule.owner, version: this.executionRecord(rule.owner).metadata?.version, files: this.index[rule.module].files,
		}))
		this.generations.set(this.transformVersion, { source: generated, linked: new Map(), contributors })
	}

	revokeBlockedTransforms() {
		for (const [version, generation] of this.generations) {
			generation.contributors = generation.contributors.filter(contributor => {
				const installed = this.plugins.get(contributor.id)?.metadata
				const metadata = installed?.version === contributor.version ? installed : contributor
				if (!distributionBlock(metadata, this.catalogPolicy(contributor.id, contributor))) return true
				for (const file of contributor.files) {
					generation.source.delete(file)
					generation.linked.delete(file)
					if (file.startsWith("desktop/")) generation.revokedMain = true
					else generation.revokedWeb = true
				}
				if (version === this.transformVersion) this.transformHash = ""
				return false
			})
		}
	}

	async moduleSource(file, version) {
		const generation = this.generations.get(version)
		if (!generation) throw new Error("Module generation is unavailable. Reload the window.")
		if (!generation.linked.has(file)) {
			const source = generation.source.get(file) ?? await this.readAsset(file)
			generation.linked.set(file, moduleLinks(source, version))
		}
		return generation.linked.get(file)
	}

	rejectTransform(id, error, previous) {
		this.logs.append(id, "transform", "error", logMessage([error]))
		const current = this.plugins.get(id)
		if (this.lifecycle.delete(id)) {
			this.plugins.set(id, { ...current, rejected: true, error: String(error.message) })
			return
		}
		const original = previous.get(id)
		if (original && current.revision !== original.revision) {
			this.plugins.set(id, { ...original, error: String(error.message) })
			previous.delete(id)
		} else {
			this.plugins.set(id, { ...current, rejected: true, error: String(error.message) })
		}
	}

	connect(id, area, call, version, entry, quiesce) {
		const existing = this.contexts.get(id)
		this.contexts.set(id, { id, area, entry, call, quiesce, transformVersion: version ?? this.transformVersion, status: existing?.status ?? {} })
	}

	disconnect(id) {
		this.contexts.delete(id)
	}

	async windowReloaded() {
		if (!this.store.loaded) return this.snapshot()
		if (!this.safeMode && Object.values(this.store.state.pendingUpdates ?? {}).some(update => update.mode === "reload")) {
			await this.syncBlockRules()
		}
		return this.serialize(async () => {
			if (!this.safeMode) await this.applyUpdates("reload")
			this.pluginSettings.applyReload()
			for (const [id, pending] of this.lifecycle) if (pending.mode === "reload") this.lifecycle.delete(id)
			await this.refresh()
			return this.snapshot()
		})
	}

	async command(method, data = {}, contextId) {
		if (method === "pluginLogs") {
			const context = this.contexts.get(contextId)
			if (!context || !Array.isArray(data.entries)) return
			if (Number.isSafeInteger(data.omitted) && data.omitted > 0) this.logs.omitted += data.omitted
			if (Number.isSafeInteger(data.fileOmitted) && data.fileOmitted > 0) this.logs.fileOmitted += data.fileOmitted
			for (const entry of data.entries) {
				const interactive = entry.id === "console" && entry.revision === null && context.area === "renderer"
				if (!interactive && (!entry.revision || this.executionRecord(entry.id)?.revision !== entry.revision)) continue
				this.logs.append(entry.id, context.area, entry.level, entry.message, entry.time, entry.epoch ?? 0, entry.unknownInitiator === true)
			}
			return
		}
		if (method === "snapshot") return this.snapshot()
		if (method === "index") return this.index
		if (method === "contexts") return [...this.contexts.values()].map(({ id, area, entry }) => ({ id, area, entry }))
		if (method === "report") {
			const context = this.contexts.get(contextId)
			if (!context || (data.revision && this.executionRecord(data.id)?.revision !== data.revision)) return
			if (data.state === "Error") this.logs.append(data.id, context.area, "error", data.error, data.time, data.epoch ?? (context.area === "main" ? this.logs.epoch : 0))
			if (data.state === "Error" && this.store.state.enabled[data.id]) {
				return this.serialize(async () => {
					if (this.contexts.get(contextId) !== context || this.executionRecord(data.id)?.revision !== data.revision) return
					context.status[data.id] = { state: data.state, error: data.error, revision: data.revision }
					await this.store.update(state => { state.enabled[data.id] = false })
					this.lifecycle.delete(data.id)
					await this.prepareTransforms()
					this.notify()
				})
			}
			context.status[data.id] = { state: data.state, error: data.error, revision: data.revision }
			this.notify()
			return
		}
		if (method === "call") {
			this.assertAllowed(data.id, this.plugins.get(data.id)?.metadata)
			const caller = this.contexts.get(contextId)
			const candidates = [...this.contexts.values()].filter(c => c.area === data.area)
			const local = candidates.filter(c => c.id.split(":")[0] === caller?.id.split(":")[0])
			const available = local.length ? local : candidates
			const context = this.contexts.get(data.area) ?? (available.length === 1 ? available[0] : undefined)
			if (!context) throw new Error("Select an available runtime context")
			return context.call(data.id, data.method, data.value)
		}
		if (method === "style") {
			const plugin = this.executionRecord(data.id)
			if (!plugin || plugin.revision !== data.revision) throw new Error("Plugin changed")
			this.assertAllowed(data.id, plugin.metadata)
			return packageFile(plugin, plugin.entries.style).data.toString("utf8")
		}
		this.store.assertLoaded()
		if (method === "install" || method === "importPlugins" || (method === "enable" && data.enabled)) await this.blockSync
		if (method === "catalogDetail") return this.serialize(async () => {
			const record = this.catalog.get(data.id)
			if (this.repositoryCatalog && record && !record.detailLoaded && !record.error) {
				record.manifest = await this.repositoryCatalog.detail(record)
				record.detailLoaded = true
				if (record.manifest.securityAdvisory) await this.refresh()
				else this.notify()
			}
		})
		if (method === "catalogUpdateAll") {
			if (this.safeMode || !this.plugins.size) return
			if (!this.updatingAll) {
				this.updatingAll = this.updateAll().finally(() => {
					this.updatingAll = undefined
					this.notify()
				})
				this.notify()
			}
			return this.updatingAll
		}
		if (method === "catalogRefresh" || method === "catalogBrowse") {
			await this.refreshCatalog(method)
			await this.updateEligible()
			return this.snapshot()
		}
		if (method === "catalogInstall") return this.installFromCatalog(data.id)
		if (method === "install") return this.enqueuePackages([await readPluginSource(data.path)], false)
		if (method === "importPlugins") return this.enqueuePackages(await readPluginArchive(data.path), true)
		if (method === "remove") return this.serialize(() => this.withRemovalConfirmation(data.id, () => this.store.withWriter(async () => {
			if (!this.plugins.has(data.id)) throw new Error("Plugin not found")
			try {
				await this.stopForPackageChange([data.id])
				await this.store.removePackage(data.id)
				this.lifecycle.delete(data.id)
				await this.refresh(true, [data.id])
			} catch (error) {
				this.stopping.delete(data.id)
				await this.refresh().catch(refreshError => { console.error(refreshError); this.notify() })
				throw error
			}
			return this.snapshot()
		})))
		if (method === "exportPlugins") return this.serialize(async () => {
			await this.store.lock(() => writePluginArchive(data.path, this.store, this.plugins))
			return this.snapshot()
		})
		return this.serialize(() => this.store.withWriter(async () => {
			switch (method) {
				case "setCompatibilityMode": {
					const { id, mode, source } = data
					if (!isCompatibilityMode(mode)) throw new Error("Invalid compatibility mode")
					const available = this.catalog.get(id)?.manifest
					const installed = this.plugins.get(id)
					if (!installed && !available) throw new Error("Plugin not found")
					const metadata = source === "catalog" || !installed ? available : installed.metadata
					const { defaultStrictCompatibility } = compatibilityStatus(metadata, available, this.tutaVersion)
					await this.store.update(state => {
						if ((mode === "strict") === defaultStrictCompatibility) {
							if (state.compatibilityOverrides) delete state.compatibilityOverrides[id]
						} else {
							state.compatibilityOverrides ??= {}
							state.compatibilityOverrides[id] = mode
						}
						const activationChange = this.compatibilityActivationChange(state)
						if (activationChange) activationChange(state)
					})
					break
				}
				case "autoUpdate":
					if (typeof data.enabled !== "boolean") throw new Error("Expected an automatic update preference")
					await this.store.update(state => { state.autoUpdate = data.enabled })
					this.notify()
					return this.snapshot()
				case "saveSettings":
					await this.pluginSettings.save(data.id, data.values, data.revision)
					break
				case "importSettingsData": {
					const counts = await this.pluginSettings.import(data)
					await this.refresh()
					return { ...this.snapshot(), ...counts }
				}
				case "enable": {
					const plugin = this.plugins.get(data.id)
					if (!plugin) throw new Error("Plugin not found")
					const enabled = !!data.enabled
					if (enabled) this.assertAllowed(data.id, plugin.metadata)
					const previous = !!this.store.state.enabled[data.id]
					await this.store.update(state => {
						state.enabled[data.id] = enabled
						if (state.resumeAfterUpdate) delete state.resumeAfterUpdate[data.id]
					})
					if (enabled !== previous) this.deferLifecycle(plugin, previous, plugin.metadata?.apply)
					if (enabled && !this.lifecycle.has(data.id)) this.reloads.add(data.id)
					break
				}
				case "settings":
					await this.pluginSettings.set(data.id, data.key, data.value)
					break
				case "reload":
					if (!this.plugins.has(data.id)) throw new Error("Plugin not found")
					this.assertAllowed(data.id, this.plugins.get(data.id).metadata)
					this.reloads.add(data.id)
					break
				default:
					throw new Error("Unknown manager command")
			}
			await this.refresh()
			return this.snapshot()
		}))
	}

	async pluginAsset(url) {
		const parts = new URL(url).pathname.split("/").slice(3).map(decodeURIComponent)
		const [id, revision, ...rest] = parts
		const plugin = this.executionRecord(id)
		this.assertAllowed(id, plugin?.metadata)
		if (!this.executionEnabled(id) || plugin.revision !== revision) throw new Error("Plugin is not enabled")
		const asset = packageFile(plugin, rest.join("/"))
		if (/\.[cm]?js$/i.test(asset.filename)) {
			const source = asset.data.toString("utf8")
			const binding = `__betterTutaPluginBindings(${JSON.stringify(id)},${JSON.stringify(revision)})`
			return { ...asset, data: Buffer.from(bindConsole(source, binding)) }
		}
		return asset
	}

	async close() {
		clearTimeout(this.timer)
		clearInterval(this.blockTimer)
		this.blockTimer = undefined
		this.watcher?.close()
		await this.blockSync
		await this.queue
		this.nodeModules.close()
		await this.logs.close()
	}
}
