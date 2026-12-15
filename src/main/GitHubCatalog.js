import { inspectPackage, validateManifest } from "./PluginStore.js"
import { checkRelease, parseBlockRules, parseCatalogIndex } from "./RepositoryCatalog.js"

const maxBytes = 128 * 1024 * 1024
export const defaultRepository = "https://github.com/kiwinux/BetterTuta-plugins"

export class GitHubCatalog {
	constructor(url, request = fetch) {
		const repository = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+?)\/?$/i.exec(url)?.[1]
		if (!repository || repository.split("/").some(part => part === "." || part === "..")) throw new Error("Expected a GitHub repository URL")
		this.url = "https://github.com/" + repository
		this.key = this.url.toLowerCase()
		this.api = "https://api.github.com/repos/" + repository
		this.raw = "https://raw.githubusercontent.com/" + repository
		this.request = request
	}

	async bytes(url, limit = maxBytes, headers) {
		const response = await this.request(url, { headers, signal: AbortSignal.timeout(12000) })
		if (!response.ok) throw new Error("GitHub HTTP " + response.status)
		const chunks = []
		let size = 0
		for await (const chunk of response.body) {
			size += chunk.length
			if (size > limit) throw new Error("Catalog download exceeds the size limit")
			chunks.push(chunk)
		}
		return Buffer.concat(chunks, size)
	}

	async json(url, headers) {
		return JSON.parse((await this.bytes(url, maxBytes, headers)).toString("utf8"))
	}

	async blockRules() {
		return parseBlockRules(await this.json(this.raw + "/HEAD/blacklist.json"))
	}

	async list() {
		const catalog = parseCatalogIndex(await this.bytes(this.raw + "/HEAD/catalog.json"))
		const snapshot = {}
		for (const record of catalog.values()) record.snapshot = snapshot
		return catalog
	}

	async resolveCommit(revision) {
		const [publication] = await this.json(this.api + "/commits?path=catalog.json&per_page=1")
		const sha = publication?.sha
		if (!/^[0-9a-f]{40}$/.test(sha)) throw new Error("Invalid catalog revision")
		const { tree } = await this.json(this.api + "/git/trees/" + sha)
		if (!tree?.some(item => item.path === "catalog.json" && item.type === "blob" && item.sha === revision)) {
			throw new Error("Catalog changed. Refresh the plugin list.")
		}
		return sha
	}

	commit(record) {
		const snapshot = record.snapshot
		snapshot.commit ??= this.resolveCommit(record.revision).catch(error => { delete snapshot.commit; throw error })
		return snapshot.commit
	}

	async file(record, name, limit = maxBytes) {
		const commit = await this.commit(record)
		return this.bytes(this.raw + "/" + commit + "/plugins/" + record.manifest.id + "/" + name.split("/").map(encodeURIComponent).join("/"), limit)
	}

	async detail(record) {
		const manifest = validateManifest(JSON.parse(await this.file(record, "plugin.json")))
		checkRelease(record, manifest)
		return manifest
	}

	async download(record) {
		const commit = await this.commit(record)
		const directory = "plugins/" + record.manifest.id
		const folder = await this.json(this.api + "/contents/" + directory + "?ref=" + commit, { Accept: "application/vnd.github.object+json" })
		if (folder.type !== "dir" || folder.path !== directory || !/^[0-9a-f]{40}$/.test(folder.sha)) throw new Error("Invalid plugin directory")
		const { tree, truncated } = await this.json(this.api + "/git/trees/" + folder.sha + "?recursive=1")
		if (truncated || !Array.isArray(tree)) throw new Error("Incomplete plugin directory listing")
		const entries = tree.filter(item => item.type !== "tree")
		if (entries.length > 4096) throw new Error("Plugin exceeds the file count limit")
		const files = new Map()
		let remaining = maxBytes
		for (const item of entries) {
			const name = item.path
			if (item.type !== "blob" || !["100644", "100755"].includes(item.mode) || name.split("/").some(part => !part || part === "." || part === ".." || /[\\:]/.test(part))) throw new Error("Invalid package file")
			const bytes = await this.file(record, name, remaining)
			remaining -= bytes.length
			files.set(name, bytes)
		}
		const pkg = inspectPackage(files, undefined, true)
		checkRelease(record, pkg.manifest)
		return pkg
	}
}
