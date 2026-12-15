import path from "node:path"
import { createRequire, registerHooks } from "node:module"
import { fileURLToPath, pathToFileURL } from "node:url"
import { contained } from "./PluginStore.js"
import { bindConsole } from "./ConsoleSource.js"
import { logBindings } from "../runtime/PluginLog.js"

function moduleFormat(files, relative, fallback) {
	if (!relative.endsWith(".js")) return fallback
	for (let directory = path.posix.dirname(relative); directory !== "."; directory = path.posix.dirname(directory)) {
		if (path.posix.basename(directory) === "node_modules" || files.has(directory + "/package.json")) return fallback
	}
	return "module"
}

export class PluginModules {
	records = new Map()

	constructor(makeConsole) {
		this.makeConsole = makeConsole
		globalThis.__betterTutaNodeLogs ??= new Map()
	}

	async load(record, entry) {
		this.hooks ??= registerHooks({
			resolve: (specifier, context, next) => {
				const resolved = next(specifier, context)
				if (!context.parentURL?.startsWith("file:") || !resolved.url.startsWith("file:")) return resolved
				const revision = new URL(context.parentURL).searchParams.get("bt-revision")
				const parent = this.records.get(revision)
				if (!parent) return resolved
				const url = new URL(resolved.url)
				const relative = path.relative(parent.directory, fileURLToPath(url)).split(path.sep).join("/")
				if (!parent.files.has(relative) || !/\.(?:[cm]?js|json)$/i.test(relative)) return resolved
				url.searchParams.set("bt-revision", revision)
				return { ...resolved, url: url.href }
			},
			load: (url, context, next) => {
				if (!url.startsWith("file:")) return next(url, context)
				const record = this.records.get(new URL(url).searchParams.get("bt-revision"))
				if (!record) return next(url, context)
				const relative = path.relative(record.directory, fileURLToPath(url)).split(path.sep).join("/")
				const source = record.files.get(relative)
				if (!source) throw new Error("Plugin module not found: " + relative)
				const format = moduleFormat(record.files, relative, context.format) ?? next(url, context).format
				const js = format === "module" || format === "commonjs"
				const bound = js ? bindConsole(source.toString("utf8"),
					`__betterTutaNodeLogs.get(${JSON.stringify(record.revision)})`, format === "module" ? "module" : "script") : source
				return { format, source: bound, shortCircuit: true }
			},
		})
		const url = pathToFileURL(contained(record.directory, entry))
		if (!this.records.has(record.revision)) {
			const cache = createRequire(url).cache
			for (const filename of Object.keys(cache)) {
				if (filename.startsWith(record.directory + path.sep) && !filename.endsWith(".node")) delete cache[filename]
			}
			this.records.set(record.revision, record)
			globalThis.__betterTutaNodeLogs.set(record.revision, logBindings(this.makeConsole(record)))
		}
		url.searchParams.set("bt-revision", record.revision)
		return import(url.href)
	}

	retain(revisions) {
		for (const revision of this.records.keys()) if (!revisions.has(revision)) {
			this.records.delete(revision)
			globalThis.__betterTutaNodeLogs.delete(revision)
		}
	}

	close() {
		this.hooks?.deregister()
		this.retain(new Set())
	}
}
