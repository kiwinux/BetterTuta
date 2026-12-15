import fs from "node:fs/promises"
import path from "node:path"
import { randomUUID } from "node:crypto"
import { crc32 } from "node:zlib"
import { Unzip, UnzipInflate, zipSync } from "fflate"
import { inspectPackage, readPackageFiles } from "./PluginStore.js"

const bytesLimit = 128 * 1024 * 1024
const filesLimit = 4096

function checkPath(name) {
	const parts = name.replace(/\/$/, "").split("/")
	if (name.length > 1024 || parts.some(part => !part || /[\\:*?"<>|\x00-\x1f]/.test(part) || /[ .]$/.test(part)
		|| /^(?:con|prn|aux|nul|conin\$|conout\$|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(part))) {
		throw new Error("Invalid plugin ZIP path")
	}
}

function centralDirectory(bytes) {
	let end = bytes.length - 22
	const earliest = Math.max(0, end - 65535)
	while (end >= earliest && (bytes.readUInt32LE(end) !== 0x06054b50 || end + 22 + bytes.readUInt16LE(end + 20) !== bytes.length)) end--
	if (end < earliest || bytes.readUInt32LE(end + 4) !== 0) throw new Error("Invalid plugin ZIP directory")
	const count = bytes.readUInt16LE(end + 10)
	if (count > filesLimit || bytes.readUInt16LE(end + 8) !== count) throw new Error("Invalid plugin ZIP file count")
	const entries = new Map()
	const paths = new Set()
	let offset = bytes.readUInt32LE(end + 16)
	if (offset + bytes.readUInt32LE(end + 12) !== end) throw new Error("Invalid plugin ZIP directory")
	let size = 0
	for (let i = 0; i < count; i++) {
		if (offset + 46 > end || bytes.readUInt32LE(offset) !== 0x02014b50) throw new Error("Invalid plugin ZIP entry")
		const flags = bytes.readUInt16LE(offset + 8)
		const length = bytes.readUInt32LE(offset + 24)
		const nameLength = bytes.readUInt16LE(offset + 28)
		const name = bytes.toString(flags & 2048 ? "utf8" : "latin1", offset + 46, offset + 46 + nameLength)
		checkPath(name)
		const key = name.replace(/\/$/, "").toLowerCase()
		if (paths.has(key) || (flags & 1) || (name.endsWith("/") && length)) throw new Error("Invalid or duplicate plugin ZIP entry")
		paths.add(key)
		entries.set(name, { length, crc: bytes.readUInt32LE(offset + 16) })
		size += length
		if (size > bytesLimit) throw new Error("Plugin ZIP exceeds the unpacked size limit")
		offset += 46 + nameLength + bytes.readUInt16LE(offset + 30) + bytes.readUInt16LE(offset + 32)
	}
	if (offset !== end) throw new Error("Invalid plugin ZIP directory")
	return entries
}

export function unpackPlugins(bytes) {
	if (bytes.length > bytesLimit) throw new Error("Plugin ZIP exceeds the size limit")
	const entries = centralDirectory(bytes)
	if (!entries.size) return []
	const files = new Map()
	const reader = new Unzip(file => {
		const entry = entries.get(file.name)
		if (!entry) throw new Error("Unexpected file in plugin ZIP")
		entries.delete(file.name)
		const chunks = []
		let size = 0
		let crc = 0
		file.ondata = (error, chunk, final) => {
			if (error) throw error
			size += chunk.length
			if (size > entry.length) throw new Error("Invalid plugin ZIP size")
			crc = crc32(chunk, crc)
			chunks.push(chunk)
			if (!final) return
			if (size !== entry.length || crc !== entry.crc) throw new Error("Corrupt plugin ZIP entry")
			if (!file.name.endsWith("/")) files.set(file.name, Buffer.concat(chunks, size))
		}
		file.start()
	})
	reader.register(UnzipInflate)
	for (let offset = 0; offset < bytes.length; offset += 8192) {
		reader.push(bytes.subarray(offset, offset + 8192), offset + 8192 >= bytes.length)
	}
	if (entries.size) throw new Error("Plugin ZIP is incomplete")
	if (files.has("plugin.json")) return [inspectPackage(files, undefined, true)]
	const packages = new Map()
	for (const [name, data] of files) {
		const separator = name.indexOf("/")
		if (separator < 1) throw new Error("Expected a plugin folder in ZIP")
		const id = name.slice(0, separator)
		if (!packages.has(id)) packages.set(id, new Map())
		packages.get(id).set(name.slice(separator + 1), data)
	}
	if (!packages.size) throw new Error("Plugin ZIP contains no packages")
	return [...packages].map(([id, content]) => {
		const pkg = inspectPackage(content, undefined, true)
		if (pkg.manifest.id !== id) throw new Error("Plugin ZIP folder and id differ")
		return pkg
	})
}

export async function readPluginArchive(filename) {
	const handle = await fs.open(filename)
	try {
		const { size } = await handle.stat()
		if (size > bytesLimit) throw new Error("Plugin ZIP exceeds the size limit")
		const bytes = Buffer.alloc(size)
		let offset = 0
		while (offset < size) {
			const { bytesRead } = await handle.read(bytes, offset, size - offset, offset)
			if (!bytesRead) throw new Error("Plugin ZIP is incomplete")
			offset += bytesRead
		}
		return unpackPlugins(bytes)
	} finally { await handle.close() }
}

export async function writePluginArchive(filename, store, plugins) {
	const entries = Object.create(null)
	let count = 0
	let size = 0
	for (const plugin of plugins.values()) {
		const files = await readPackageFiles(path.join(store.plugins, plugin.id))
		inspectPackage(files)
		for (const [name, data] of files) {
			const entry = plugin.id + "/" + name
			checkPath(entry)
			size += data.length
			if (++count > filesLimit || size > bytesLimit) throw new Error("Plugins exceed the ZIP limits")
			entries[entry] = data
		}
	}
	const compressed = zipSync(entries, { level: 3 })
	if (compressed.length > bytesLimit) throw new Error("Plugin ZIP exceeds the size limit")
	const temporary = filename + "." + randomUUID() + ".tmp"
	try {
		await fs.writeFile(temporary, compressed, { flag: "wx" })
		await fs.rename(temporary, filename)
	} finally { await fs.rm(temporary, { force: true }) }
}
