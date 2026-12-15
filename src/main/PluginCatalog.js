import fs from "node:fs/promises"
import path from "node:path"
import { exists, inspectPackage, readPackageFiles } from "./PluginStore.js"
import { compareVersionNumbers, exceededSupportLimit, matchesTutaVersion } from "../runtime/VersionCompatibility.js"

export async function loadCatalog(directory, localCatalog = false, catalog = new Map()) {
	if (!directory) return catalog
	for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
		if (!entry.isDirectory()) continue
		const folder = path.join(directory, entry.name)
		try {
			if (localCatalog && !(await exists(path.join(folder, "plugin.json")))) continue
			if (catalog.has(entry.name)) throw new Error("Duplicate catalog ID: " + entry.name)
			const { manifest, revision, fileSize } = inspectPackage(await readPackageFiles(folder))
			if (manifest.id !== entry.name) throw new Error("Catalog folder and plugin id differ")
			catalog.set(manifest.id, { manifest, revision, fileSize, directory: folder })
		} catch (error) {
			catalog.set(entry.name, { manifest: { id: entry.name, name: entry.name }, error: error.message })
		}
	}
	return catalog
}

export function distributionBlock(metadata, catalog) {
	return metadata?.securityAdvisory || catalog?.securityAdvisory ? "security" : ""
}

export function compatibilityStatus(metadata, catalog, tutaVersion, mode) {
	const declared = metadata?.compatible
	const published = !declared || metadata.version === catalog?.version ? catalog : undefined
	const defaultStrictCompatibility = metadata?.strictCompatibility ?? published?.strictCompatibility ?? false
	const effectiveStrictCompatibility = mode === undefined ? defaultStrictCompatibility : mode === "strict"
	const compatible = declared ?? published?.compatible
	const status = { defaultStrictCompatibility, effectiveStrictCompatibility, blocked: distributionBlock(metadata, catalog) }
	if (compatible) status.compatible = compatible
	if (status.blocked) return status
	const blocked = effectiveStrictCompatibility ? "incompatible" : ""
	if (!compatible && effectiveStrictCompatibility) return { ...status, compatible: [], blocked, versionMismatch: true }
	let newestSupported
	let limitingRules
	for (const policy of new Set([metadata, published])) {
		const rules = policy?.compatible
		if (!rules || rules.some(rule => matchesTutaVersion(rule, tutaVersion))) continue
		const latest = exceededSupportLimit(rules, tutaVersion)
		if (!latest) return { ...status, compatible: rules, blocked, versionMismatch: true }
		if (!newestSupported || compareVersionNumbers(latest, newestSupported) < 0) {
			limitingRules = rules
			newestSupported = latest
		}
	}
	return newestSupported
		? { ...status, compatible: limitingRules, latestSupported: newestSupported, blocked, versionMismatch: true }
		: status
}

export function blockReason(metadata, catalog, tutaVersion, mode) {
	return compatibilityStatus(metadata, catalog, tutaVersion, mode).blocked
}

const versionPattern = /^v?(\d+(?:\.\d+)*)(?:-([0-9a-z-]+(?:\.[0-9a-z-]+)*))?(?:\+[0-9a-z.-]+)?$/i

export function isNewerVersion(candidate, installed) {
	const next = versionPattern.exec(candidate ?? "")
	const previous = versionPattern.exec(installed ?? "")
	if (!next || !previous) return false
	const order = compareVersionNumbers(next[1], previous[1])
	if (order !== 0) return order > 0
	if (!next[2] || !previous[2]) return !next[2] && !!previous[2]
	const prerelease = next[2].split(".")
	const former = previous[2].split(".")
	for (let i = 0; i < Math.min(prerelease.length, former.length); i++) {
		const left = prerelease[i]
		const right = former[i]
		if (left === right) continue
		const leftNumeric = /^\d+$/.test(left)
		const rightNumeric = /^\d+$/.test(right)
		if (leftNumeric && rightNumeric) return BigInt(left) > BigInt(right)
		return leftNumeric === rightNumeric ? left > right : !leftNumeric
	}
	return prerelease.length > former.length
}
