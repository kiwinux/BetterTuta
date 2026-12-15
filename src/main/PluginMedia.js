import fs from "node:fs/promises"
import { contained, packageFile } from "./PluginStore.js"
import { imageMime } from "./pluginMetadata.js"

export async function readPluginMedia(manager, source, id, revision, relative) {
	const record = source === "catalog" ? manager.catalog.get(id) : source === "installed" ? manager.plugins.get(id) : undefined
	if (!record || record.revision !== revision) return null
	const manifest = source === "catalog" ? record.manifest : record.metadata
	const mime = imageMime(relative)
	if (!mime || !(manifest?.icon === relative || manifest?.images?.some(image => image.src === relative))) return null
	if (source === "installed") return { data: packageFile(record, relative).data, mime }
	if (manager.repositoryCatalog) return { data: await manager.repositoryCatalog.file(record, relative), mime }
	const file = contained(record.directory, relative)
	return { data: await fs.readFile(file), mime }
}
