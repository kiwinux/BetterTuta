export class FunctionPatcher {
	constructor() {
		this.entries = new Map()
		this.wrappers = new WeakMap()
	}

	wrap(id, fn) {
		if (typeof fn !== "function") return fn
		if (this.wrappers.has(fn)) return fn
		const patcher = this
		const wrapped = new Proxy(fn, {
			apply(target, receiver, args) {
				return patcher.invoke(id, receiver, args, (values) => Reflect.apply(target, receiver, values))
			},
			construct(target, args, newTarget) {
				return patcher.invoke(id, undefined, args, values => Reflect.construct(target, values, newTarget))
			},
		})
		this.wrappers.set(wrapped, id)
		const constructor = fn.prototype && Object.getOwnPropertyDescriptor(fn.prototype, "constructor")
		if (constructor?.value === fn && constructor.writable) {
			Object.defineProperty(fn.prototype, "constructor", { ...constructor, value: wrapped })
		}
		return wrapped
	}

	invoke(id, receiver, args, original) {
		const patches = [...(this.entries.get(id) ?? [])].sort((a, b) => a.owner.localeCompare(b.owner))
		for (const patch of patches.filter(p => p.kind === "before")) patch.callback(receiver, args)
		const replacements = patches.filter(p => p.kind === "instead")
		let next = original
		for (const patch of replacements.toReversed()) {
			const previous = next
			next = values => patch.callback(receiver, values, previous)
		}
		let result = next(args)
		for (const patch of patches.filter(p => p.kind === "after")) {
			const replacement = patch.callback(receiver, args, result)
			if (replacement !== undefined) result = replacement
		}
		return result
	}

	add(owner, kind, id, callback) {
		if (!["before", "after", "instead"].includes(kind) || typeof callback !== "function") throw new TypeError("Invalid function patch")
		const entry = { owner, kind, callback }
		const list = this.entries.get(id) ?? []
		list.push(entry)
		this.entries.set(id, list)
		return () => {
			const current = this.entries.get(id)
			if (!current) return
			const remaining = current.filter(item => item !== entry)
			if (remaining.length) this.entries.set(id, remaining)
			else this.entries.delete(id)
		}
	}

	removeOwner(owner) {
		for (const [id, entries] of this.entries) {
			const remaining = entries.filter(p => p.owner !== owner)
			if (remaining.length) this.entries.set(id, remaining)
			else this.entries.delete(id)
		}
	}
}
