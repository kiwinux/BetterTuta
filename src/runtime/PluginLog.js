export const logLevels = ["debug", "log", "info", "warn", "error"]
export const messageLimit = 4096

export function logMessage(args) {
	let text = ""
	const ancestors = new Set()
	function append(value) {
		text += value.slice(0, messageLimit - text.length)
	}
	function write(value, nested = false) {
		if (text.length >= messageLimit) return
		if (typeof value === "string") {
			append(nested ? JSON.stringify(value.slice(0, messageLimit)) : value)
		} else if (value instanceof Error) {
			append(String(value.stack ?? value.message))
		} else if (value === null || typeof value !== "object") {
			append(typeof value === "function" ? "[Function " + value.name + "]" : String(value))
		} else if (ancestors.has(value) || ancestors.size >= 5) {
			append(ancestors.has(value) ? "[Circular]" : "…")
		} else {
			ancestors.add(value)
			const array = Array.isArray(value)
			append(array ? "[" : "{")
			let count = 0
			for (const key in value) {
				if (!Object.hasOwn(value, key)) continue
				if (count++) append(", ")
				if (count > 60 || text.length >= messageLimit) { append("…"); break }
				if (!array) append(JSON.stringify(key.slice(0, messageLimit)) + ": ")
				const field = Object.getOwnPropertyDescriptor(value, key)
				if (field && "value" in field) write(field.value, true)
				else append("[Accessor]")
			}
			append(array ? "]" : "}")
			ancestors.delete(value)
		}
	}
	for (const [index, arg] of args.entries()) {
		if (index) append(" ")
		try { write(arg) } catch { append("[Unprintable]") }
		if (text.length >= messageLimit) return text.slice(0, -1) + "…"
	}
	return text
}

export function pluginConsole(write) {
	const logger = Object.create(globalThis.console)
	for (const level of logLevels) {
		logger[level] = (...args) => { write(level, logMessage(args)) }
	}
	return logger
}

export function observeCallback(callback, logger) {
	if (!logger || typeof callback !== "function") return callback
	return function (...args) {
		try {
			const result = callback.apply(this, args)
			if (result?.then) return Promise.resolve(result).catch(error => logger.error(error))
			return result
		} catch (error) { logger.error(error) }
	}
}

export function logBindings(logger) {
	return {
		console: logger,
		setTimeout: (callback, ...args) => globalThis.setTimeout(observeCallback(callback, logger), ...args),
		setInterval: (callback, ...args) => globalThis.setInterval(observeCallback(callback, logger), ...args),
	}
}

export function installWebLogging(runtime, snapshot) {
	let pending = [], size = 0, dropped = 0, fileDropped = 0, sending
	async function drain() {
		while (pending.length) {
			const entries = pending
			const omitted = dropped, fileOmitted = fileDropped
			pending = []
			size = dropped = fileDropped = 0
			await runtime.request("pluginLogs", { entries, omitted, fileOmitted })
		}
	}
	function enqueue(id, revision, level, message, unknownInitiator = false) {
		const bytes = message.length * 2 + 256
		while (pending.length && size + bytes > 65536) {
			const removed = pending.shift()
			size -= removed.bytes
			dropped++
			if (removed.epoch) fileDropped++
		}
		pending.push({ id, revision, level, message, bytes, unknownInitiator, epoch: snapshot().logEpoch, time: Date.now() })
		size += bytes
		schedule()
	}
	function schedule() {
		if (sending) return
		sending = Promise.resolve().then(drain).finally(() => { sending = undefined; if (pending.length) schedule() })
		sending.catch(() => {})
	}
	runtime.logger = (id, revision) => pluginConsole((level, message) => enqueue(id, revision, level, message))
	globalThis.__betterTutaPluginBindings = (id, revision) => {
		const record = runtime.instances.get(id)
		return logBindings(record?.revision === revision ? record.api.log : runtime.logger(id, revision))
	}
	const onError = event => {
		const error = event.type === "error" ? event.error : event.reason
		const frames = typeof error?.stack === "string" ? error.stack.split("\n").filter(line => /^\s*at /.test(line)) : []
		const source = [event.filename, ...frames].join("\n")
		const match = /asset:\/\/app\/__bettertuta\/plugin\/([a-z][a-z0-9-]*)\/([\w-]+)\//.exec(source)
		if (!match) return
		enqueue(match[1], match[2], "error", logMessage([error ?? event.message]), true)
		event.preventDefault()
		event.stopImmediatePropagation()
	}
	for (const type of ["error", "unhandledrejection"]) globalThis.addEventListener(type, onError, true)
	return () => sending
}
