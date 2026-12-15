import { createHash, randomUUID } from "node:crypto"
import { createReadStream } from "node:fs"
import { lstat, rename, rm, writeFile } from "node:fs/promises"
import path from "node:path"
import { parseArgs } from "node:util"
import { dump, JSON_SCHEMA } from "js-yaml"
import { packageName, packageSuffixes, validateReleaseVersion, windowsPortableName } from "../src/main/ReleasePackages.js"

const { values, positionals } = parseArgs({ options: { "windows-only": { type: "boolean" } }, allowPositionals: true })
if (positionals.length !== 2) throw new Error("Usage: node scripts/prepare-update-manifest.mjs <version> <package-directory> [--windows-only]")
const [version, directory] = positionals
validateReleaseVersion(version)
const { GITHUB_SHA: sourceCommit, GITHUB_REPOSITORY: repository, GITHUB_SERVER_URL: server = "https://github.com" } = process.env
if (!/^[0-9a-f]{40}$/.test(sourceCommit ?? "") || !/^[\w.-]+\/[\w.-]+$/.test(repository ?? "") || server !== "https://github.com") {
	throw new Error("Expected a GitHub release repository and source commit")
}

async function describePackage(name) {
	const filename = path.join(directory, name)
	const stat = await lstat(filename)
	if (!stat.isFile() || !Number.isSafeInteger(stat.size) || stat.size <= 0) throw new Error("Invalid release package: " + name)
	const hash = createHash("sha512")
	let size = 0
	for await (const chunk of createReadStream(filename)) {
		size += chunk.length
		hash.update(chunk)
	}
	if (size !== stat.size) throw new Error("Release package changed while hashing: " + name)
	return { url: server + "/" + repository + "/releases/download/v" + version + "/" + name, sha512: hash.digest("base64"), size }
}

const windows = await describePackage(packageName(version, "win32-x64"))
const portable = await describePackage(windowsPortableName(version))
const releaseDate = new Date(process.env.BETTERTUTA_RELEASE_DATE ?? Date.now()).toISOString()
const manifest = { version, sourceCommit, files: [windows], path: windows.url, sha512: windows.sha512, portable, releaseDate }
if (!values["windows-only"]) {
	manifest.platforms = {}
	for (const target of Object.keys(packageSuffixes)) {
		if (target !== "win32-x64") manifest.platforms[target] = await describePackage(packageName(version, target))
	}
}
const output = path.join(directory, "latest.yml")
const temporary = output + "." + randomUUID() + ".tmp"
try {
	await writeFile(temporary, dump(manifest, { schema: JSON_SCHEMA, noRefs: true, lineWidth: -1 }), { flag: "wx" })
	await rename(temporary, output)
} finally {
	await rm(temporary, { force: true })
}
