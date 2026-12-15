import { observeCallback } from "./PluginLog.js"

export class ResourceScope {
	constructor(ownerDocument, log) {
		this.ownerDocument = ownerDocument
		this.log = log
		this.controller = new AbortController()
		this.cleanups = new Set()
		this.closed = false
	}

	get signal() { return this.controller.signal }

	assertActive() {
		if (this.signal.aborted) throw new Error("Plugin scope has stopped")
	}

	defer(cleanup) {
		this.assertActive()
		this.cleanups.add(() => cleanup())
		return cleanup
	}

	track(cleanup) {
		const release = () => {
			if (this.cleanups.delete(release)) return cleanup()
		}
		this.cleanups.add(release)
		return release
	}

	on(target, event, handler, options) {
		this.assertActive()
		const observed = observeCallback(handler, this.log)
		const listener = (...args) => {
			if (options?.once) release()
			if (!this.signal.aborted) return observed.apply(target, args)
		}
		target.addEventListener(event, listener, options)
		const release = this.track(() => {
			target.removeEventListener(event, listener, options)
			options?.signal?.removeEventListener("abort", release)
		})
		if (options?.signal?.aborted) release()
		else options?.signal?.addEventListener("abort", release, { once: true })
		return release
	}

	interval(callback, delay) {
		this.assertActive()
		const observed = observeCallback(callback, this.log)
		const id = setInterval(() => { if (!this.signal.aborted) observed() }, delay)
		return this.track(() => clearInterval(id))
	}

	timeout(callback, delay) {
		this.assertActive()
		const observed = observeCallback(callback, this.log)
		const id = setTimeout(() => { release(); if (!this.signal.aborted) observed() }, delay)
		const release = this.track(() => clearTimeout(id))
		return release
	}

	style(css) {
		this.assertActive()
		const target = this.ownerDocument ?? document
		const node = target.createElement("style")
		node.textContent = css
		target.head.appendChild(node)
		this.defer(() => node.remove())
		return node
	}

	mount(parent, node) {
		this.assertActive()
		parent.appendChild(node)
		this.defer(() => node.remove())
		return node
	}

	async close() {
		if (this.closed) return
		this.closed = true
		this.controller.abort(new Error("Plugin stopped"))
		const results = await Promise.allSettled([...this.cleanups].reverse().map(cleanup => Promise.resolve().then(cleanup)))
		this.cleanups.clear()
		const errors = results.filter(result => result.status === "rejected").map(result => result.reason)
		if (errors.length) throw new AggregateError(errors, "Plugin cleanup failed")
	}
}
