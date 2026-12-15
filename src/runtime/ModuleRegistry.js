import { FunctionPatcher } from "./FunctionPatcher.js"

export class ModuleRegistry {
	constructor() {
		this.modules = new Map()
		this.listeners = new Set()
		this.patcher = new FunctionPatcher()
	}

	wrap(id, fn) {
		return this.patcher.wrap(id, fn)
	}

	class(id, value) {
		this.object(id, value)
		this.object(id + ".prototype", value.prototype)
		return value
	}

	object(id, value) {
		for (const key of Reflect.ownKeys(value)) {
			if (key === "constructor") continue
			const descriptor = Object.getOwnPropertyDescriptor(value, key)
			for (const kind of ["value", "get", "set"]) {
				if (typeof descriptor[kind] === "function") {
					descriptor[kind] = this.wrap(id + "." + String(key) + (kind === "value" ? "" : "." + kind), descriptor[kind])
				}
			}
			Object.defineProperty(value, key, descriptor)
		}
		return value
	}

	register(path, bindings) {
		const module = Object.create(null)
		for (const [name, binding] of Object.entries(bindings)) {
			Object.defineProperty(module, name, { enumerable: true, get: binding[0], set: binding[1] })
		}
		this.modules.set(path, module)
		for (const listener of [...this.listeners]) listener(path, module)
		return module
	}

	get(path) {
		const module = this.modules.get(path)
		if (!module) throw new Error("Module has not loaded: " + path)
		return module
	}

	find(predicate) {
		return [...this.modules].filter(([path, module]) => predicate(module, path))
	}

	on(path, callback) {
		const listener = (id, module) => { if (id === path) callback(module) }
		this.listeners.add(listener)
		if (this.modules.has(path)) callback(this.modules.get(path))
		return () => this.listeners.delete(listener)
	}

	wait(path, signal) {
		if (signal?.aborted) return Promise.reject(signal.reason)
		if (this.modules.has(path)) return Promise.resolve(this.modules.get(path))
		return new Promise((resolve, reject) => {
			if (signal?.aborted) return reject(signal.reason)
			const abort = () => { off(); reject(signal.reason) }
			const off = this.on(path, module => {
				signal?.removeEventListener("abort", abort)
				off()
				resolve(module)
			})
			signal?.addEventListener("abort", abort, { once: true })
		})
	}
}
