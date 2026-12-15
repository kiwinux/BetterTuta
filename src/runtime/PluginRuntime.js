import { ResourceScope } from "./ResourceScope.js"

export function pluginUrl(plugin, filename) {
	return "/__bettertuta/plugin/" + plugin.id + "/" + plugin.revision + "/" + filename.split(/[\\/]/).map(encodeURIComponent).join("/")
}

function executionPlugins(snapshot) {
	return snapshot.plugins.map(plugin => plugin.execution ? { ...plugin, ...plugin.execution } : plugin)
}

async function bounded(task, label) {
	let timer
	try {
		return await Promise.race([task, new Promise((_, reject) => {
			timer = setTimeout(() => reject(new Error(label + " timed out")), 5000)
		})])
	} finally { clearTimeout(timer) }
}

export class PluginRuntime {
	constructor({ area, modules, load, request, report, context, run = (_id, action) => action() }) {
		Object.assign(this, { area, modules, load, request, report, context, run })
		this.instances = new Map()
		this.preloaded = new Map()
		this.failures = new Map()
		this.starting = new Set()
		this.retiring = new Map()
		this.unconfirmedStops = new Set()
		this.closed = false
		this.queue = Promise.resolve()
	}

	async preload(snapshot) {
		if (snapshot.safeMode) return
		for (const plugin of executionPlugins(snapshot).filter(p => p.enabled && p.entries[this.area])) {
			try {
				const module = await this.run(plugin.id, () => this.load(plugin, plugin.entries[this.area]))
				this.preloaded.set(plugin.id + "/" + plugin.revision, module)
			} catch (error) { await this.report(plugin.id, "Error", String(error.stack ?? error), plugin.revision) }
		}
	}

	sync(snapshot) {
		const work = () => this.closed ? undefined : this.reconcile(snapshot)
		const result = this.queue.then(work, work)
		this.queue = result.catch(() => {})
		return result
	}

	async stop(id) {
		const current = this.instances.get(id)
		if (!current) return
		this.instances.delete(id)
		let complete
		const cleanup = new Promise(resolve => { complete = resolve })
		const tasks = this.retiring.get(id) ?? new Set()
		this.retiring.set(id, tasks)
		const retired = Promise.all([Promise.allSettled([current.task, ...current.calls]), cleanup]).then(([, error]) => error)
		tasks.add(retired)
		void retired.then(error => {
			if (error) return
			tasks.delete(retired)
			if (!tasks.size) this.retiring.delete(id)
		})
		const errors = []
		this.report(id, "Stopping", "", current.revision)
		current.scope.controller.abort(new Error("Plugin stopped"))
		this.modules.patcher.removeOwner(current.owner)
		try { await bounded(Promise.resolve().then(() => this.run(id, () => current.instance?.stop?.())), "Plugin stop") } catch (error) { errors.push(error) }
		try { await bounded(current.scope.close(), "Resource cleanup") } catch (error) { errors.push(error) }
		const failure = errors.map(e => String(e?.message ?? e)).join("\n")
		complete(failure)
		if (failure) this.report(id, "Error", failure, current.revision)
		else this.report(id, "Disabled", "", current.revision)
	}

	quiesce(ids) {
		const work = (this.shutdown ?? this.queue).then(async () => {
			const results = await Promise.allSettled(ids.map(async id => {
				for (const key of this.preloaded.keys()) if (key.startsWith(id + "/")) this.preloaded.delete(key)
				await this.stop(id)
				try {
					const failures = await bounded(Promise.all(this.retiring.get(id) ?? []), "Stopping " + id)
					const error = failures.find(Boolean)
					if (error) throw new Error(error)
				} catch (error) {
					this.unconfirmedStops.add(id)
					throw new Error("Could not stop " + id + ": " + error.message)
				}
			}))
			const failed = results.find(result => result.status === "rejected")
			if (failed) throw failed.reason
		})
		this.queue = work.catch(() => {})
		return work
	}

	async reconcile(snapshot) {
		const wanted = snapshot.safeMode ? [] : executionPlugins(snapshot).filter(p => p.enabled && (p.entries[this.area] || (this.area === "renderer" && p.entries.style)))
		for (const [id, revision] of this.failures) {
			if (!wanted.some(p => p.id === id && p.revision === revision)) this.failures.delete(id)
		}
		for (const [id, value] of this.instances) {
			if (!wanted.some(p => p.id === id && p.revision === value.revision)) await this.stop(id)
		}
		for (const plugin of wanted) {
			if (this.closed) break
			if (this.unconfirmedStops.has(plugin.id)) {
				if (this.retiring.has(plugin.id)) continue
				this.unconfirmedStops.delete(plugin.id)
			}
			if (this.failures.get(plugin.id) === plugin.revision) continue
			const current = this.instances.get(plugin.id)
			if (current) {
				const changed = JSON.stringify(current.settings) !== JSON.stringify(plugin.settings)
				current.settings = plugin.settings
				if (changed) for (const listener of [...current.settingsListeners]) {
					try {
						const result = listener(plugin.settings)
						if (result?.then) result.catch(error => this.fail(plugin.id, plugin.revision, error))
					} catch (error) { void this.fail(plugin.id, plugin.revision, error); break }
				}
				continue
			}
			const log = this.logger?.(plugin.id, plugin.revision)
			const scope = new ResourceScope(undefined, log)
			const record = { scope, revision: plugin.revision, owner: plugin.id + "/" + plugin.revision, settings: plugin.settings, settingsListeners: new Set(), calls: new Set(), instance: null }
			this.instances.set(plugin.id, record)
			const patch = kind => (target, callback) => {
				scope.assertActive()
				const id = typeof target === "string" ? target : this.modules.patcher.wrappers.get(target)
				if (!id) throw new Error("Function has no registered dispatch reference")
				return scope.defer(this.modules.patcher.add(record.owner, kind, id, callback))
			}
			const api = {
				id: plugin.id, area: this.area, context: this.context, scope, log,
				modules: {
					get: id => this.modules.get(id),
					find: query => this.modules.find(query),
					on: (id, callback) => {
						scope.assertActive()
						return scope.defer(this.modules.on(id, module => {
							try {
								const result = callback(module)
								if (result?.then) result.catch(error => this.fail(plugin.id, plugin.revision, error))
							}
							catch (error) { void this.fail(plugin.id, plugin.revision, error) }
						}))
					},
					wait: id => this.modules.wait(id, scope.signal),
					catalog: () => this.request("index"),
				},
				patch: { before: patch("before"), after: patch("after"), instead: patch("instead") },
				settings: {
					get: () => record.settings,
					set: (key, value) => {
						scope.assertActive()
						return this.request("settings", { id: plugin.id, key, value })
					},
					subscribe: callback => {
						scope.assertActive()
						record.settingsListeners.add(callback)
						return scope.defer(() => record.settingsListeners.delete(callback))
					},
				},
				call: (area, method, value) => {
					scope.assertActive()
					return this.request("call", { id: plugin.id, area, method, value })
				},
				contexts: () => this.request("contexts"),
			}
			record.api = api
			this.report(plugin.id, "Starting", "", plugin.revision)
			record.task = this.run(plugin.id, () => this.start(plugin, record))
			this.starting.add(record.task)
			void record.task.finally(() => this.starting.delete(record.task))
		}
	}

	async start(plugin, record) {
		const { scope, api } = record
		try {
			if (plugin.entries[this.area]) {
				const key = plugin.id + "/" + plugin.revision
				const module = this.preloaded.get(key) ?? await this.load(plugin, plugin.entries[this.area])
				this.preloaded.delete(key)
				if (scope.signal.aborted) return
				record.instance = typeof module.default === "function" ? new module.default() : module.default
				if (!record.instance || typeof record.instance.start !== "function") throw new Error("Expected start(api)")
				await record.instance.start(api)
			}
			if (this.area === "renderer" && plugin.entries.style) {
				const css = await this.request("style", { id: plugin.id, revision: plugin.revision })
				scope.style(css)
			}
			if (!scope.signal.aborted) this.report(plugin.id, "Active", "", plugin.revision)
		} catch (error) {
			if (!scope.signal.aborted) await this.fail(plugin.id, plugin.revision, error)
		}
	}

	async settled() {
		await this.queue
		await Promise.allSettled([...this.starting])
	}

	async fail(id, revision, error) {
		if (this.instances.get(id)?.revision !== revision) return
		this.failures.set(id, revision)
		await this.stop(id)
		this.report(id, "Error", String(error.stack ?? error), revision)
	}

	async call(id, method, value) {
		const current = this.instances.get(id)
		if (!current) throw new Error("Plugin is not running: " + id)
		const { signal } = current.scope
		const task = Promise.resolve(current.task).then(() => {
			current.scope.assertActive()
			const handler = current.instance?.messages?.[method]
			if (typeof handler !== "function") throw new Error("Plugin handler unavailable: " + id + "." + method)
			return this.run(id, () => handler.call(current.instance, value, current.api))
		})
		current.calls.add(task)
		const release = () => current.calls.delete(task)
		task.then(release, release)
		let abort
		try {
			return await Promise.race([
				task,
				new Promise((_, reject) => {
					abort = () => reject(signal.reason)
					signal.addEventListener("abort", abort, { once: true })
				}),
			])
		} catch (error) {
			if (!signal.aborted) current.api.log?.error(error)
			throw error
		} finally { signal.removeEventListener("abort", abort) }
	}

	async close() {
		if (this.closed) return this.shutdown
		this.closed = true
		this.shutdown = (async () => {
			await this.queue
			for (const id of [...this.instances.keys()]) await this.stop(id)
		})()
		return this.shutdown
	}
}
