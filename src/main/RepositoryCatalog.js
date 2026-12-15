import fs from "node:fs/promises"
import path from "node:path"
import { createHash } from "node:crypto"
import { pathToFileURL } from "node:url"
import { contained, exists, inspectPackage, packageMetadata, readPackageFiles, validateManifest } from "./PluginStore.js"
import { isBlockList, isText } from "./pluginMetadata.js"

export function parseBlockRules(document) {
	if (!isBlockList(document?.blockedPlugins)) throw new Error("Invalid catalog block list")
	return document.blockedPlugins
}

function indexRevision(bytes) {
	return createHash("sha1").update("blob " + bytes.length + "\0").update(bytes).digest("hex")
}

export function parseCatalogIndex(bytes) {
	const { plugins } = JSON.parse(bytes.toString("utf8"))
	if (!Array.isArray(plugins)) throw new Error("Invalid plugin catalog")
	const revision = indexRevision(bytes)
	const catalog = new Map()
	for (const row of plugins) {
		if (!isText(row?.id)) continue
		try {
			if (catalog.has(row.id)) throw new Error("Duplicate catalog ID")
			const { icon, ...metadata } = row
			const manifest = packageMetadata(metadata)
			const embeddedIcon = typeof icon === "string" && /^data:image\/(?:png|jpeg|gif|webp|x-icon);base64,[a-z0-9+/=]+$/i.test(icon) ? icon : undefined
			catalog.set(row.id, { manifest, revision, embeddedIcon, securityBlocked: row.securityBlocked === true, detailLoaded: false })
		} catch (error) {
			catalog.set(row.id, { manifest: { id: row.id, name: row.id }, error: error.message })
		}
	}
	return catalog
}

export function checkRelease(record, manifest) {
	if (record.manifest.id !== manifest.id || record.manifest.version !== manifest.version) throw new Error("Plugin release does not match the catalog")
}

export class LocalRepositoryCatalog {
	constructor(directory) {
		this.directory = directory
		this.key = pathToFileURL(directory).href
	}

	static async detect(directory) {
		if (!directory) return
		const index = path.join(directory, "catalog.json")
		if (await exists(path.join(directory, "blacklist.json")) ||
			(await exists(index) && Object.hasOwn(JSON.parse(await fs.readFile(index, "utf8")), "plugins"))) {
			return new LocalRepositoryCatalog(directory)
		}
	}

	async list() {
		return parseCatalogIndex(await fs.readFile(path.join(this.directory, "catalog.json")))
	}

	async checkIndex(record) {
		if (record.revision !== indexRevision(await fs.readFile(path.join(this.directory, "catalog.json")))) {
			throw new Error("Catalog changed. Refresh the plugin list.")
		}
	}

	async blockRules() {
		return parseBlockRules(JSON.parse(await fs.readFile(path.join(this.directory, "blacklist.json"), "utf8")))
	}

	async packageDirectory(record) {
		const plugins = path.join(this.directory, "plugins")
		const directory = contained(plugins, record.manifest.id)
		if (!(await fs.lstat(plugins)).isDirectory() || !(await fs.lstat(directory)).isDirectory()) throw new Error("Expected a plugin directory")
		return directory
	}

	async file(record, name) {
		const directory = await fs.realpath(await this.packageDirectory(record))
		const filename = await fs.realpath(contained(directory, name))
		return fs.readFile(contained(directory, path.relative(directory, filename)))
	}

	async detail(record) {
		await this.checkIndex(record)
		const manifest = validateManifest(JSON.parse(await this.file(record, "plugin.json")))
		checkRelease(record, manifest)
		return manifest
	}

	async download(record) {
		await this.checkIndex(record)
		const pkg = inspectPackage(await readPackageFiles(await this.packageDirectory(record)), undefined, true)
		checkRelease(record, pkg.manifest)
		return pkg
	}
}
