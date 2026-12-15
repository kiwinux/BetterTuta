import { normalizeCompatibility } from "../runtime/VersionCompatibility.js"

export function isText(value) {
	return typeof value === "string" && value.trim() !== ""
}

export function isRecord(value) {
	return value !== null && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype
}

export function isLocalizedText(value) {
	return isText(value) || (isRecord(value) && Object.hasOwn(value, "en") && Object.values(value).every(isText))
}

export function isBlockList(rules) {
	return Array.isArray(rules) && rules.every(rule => isText(rule?.id) && isLocalizedText(rule.reason)
		&& (rule.versions === undefined || (Array.isArray(rule.versions) && rule.versions.every(isText))))
}

function checked(field, value, accepts) {
	if (!accepts(value)) throw new Error(`Invalid plugin ${field}`)
	return value
}

const mediaTypes = new Map([
	["png", "image/png"], ["jpg", "image/jpeg"], ["jpeg", "image/jpeg"],
	["ico", "image/x-icon"], ["gif", "image/gif"], ["webp", "image/webp"],
])

export function imageMime(relative) {
	return mediaTypes.get(/\.([a-z]+)$/i.exec(relative)?.[1].toLowerCase())
}

function imagePath(field, value) {
	checked(field, value, isText)
	const relative = value.replace(/^\.\//, "")
	if (/[\\:\u0000-\u001f]/u.test(relative) || !imageMime(relative) ||
		relative.split("/").some(part => !part || part === "." || part === "..")) throw new Error(`Invalid plugin ${field}`)
	return relative
}

function httpsUrl(value) {
	if (!isText(value)) return false
	const url = URL.parse(value)
	return url?.protocol === "https:" && !url.username && !url.password
}

function githubProfile(value) {
	if (!httpsUrl(value)) return false
	const url = new URL(value)
	return url.host === "github.com" && /^\/[\w-]+\/?$/.test(url.pathname)
}

function isoDate(value) {
	if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
	const date = new Date(value)
	return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value
}

function isPrivacyDeclaration(value) {
	if (value === "none") return true
	if (!isRecord(value) || !Object.keys(value).length) return false
	return Object.entries(value).every(([group, purposes]) =>
		(group === "linked" || group === "unlinked") && Array.isArray(purposes) && purposes.length > 0 &&
		purposes.every(p => isRecord(p) && isLocalizedText(p.purpose) && Array.isArray(p.items) && p.items.length > 0 &&
			p.items.every(item => isRecord(item) && isLocalizedText(item.name) && isLocalizedText(item.description) &&
				(item.icon === undefined || isText(item.icon)))))
}

export function richMetadata(value) {
	const result = {}
	const fields = {
		displayName: isLocalizedText, categoryLabel: isLocalizedText, source: httpsUrl, profile: githubProfile,
		created: isoDate, updated: isoDate, deprecated: v => typeof v === "boolean",
		strictCompatibility: v => typeof v === "boolean",
		features: value => Array.isArray(value) && value.every(isLocalizedText),
		privacy: isPrivacyDeclaration,
	}
	for (const [field, accepts] of Object.entries(fields)) {
		if (Object.hasOwn(value, field)) result[field] = checked(field, value[field], accepts)
	}
	if (Object.hasOwn(value, "icon")) result.icon = imagePath("icon", value.icon)
	if (Object.hasOwn(value, "compatible")) result.compatible = normalizeCompatibility(value.compatible)
	if (Object.hasOwn(value, "images")) {
		result.images = checked("images", value.images, Array.isArray).map(image => {
			checked("image", image, isRecord)
			const record = { src: imagePath("image path", image.src) }
			if (Object.hasOwn(image, "caption")) record.caption = checked("image caption", image.caption, isLocalizedText)
			return record
		})
	}
	if (Object.hasOwn(value, "releases")) {
		result.releases = checked("releases", value.releases, Array.isArray).map(release => {
			checked("release", release, isRecord)
			return {
				version: checked("release version", release.version, isText),
				date: checked("release date", release.date, isoDate),
				notes: checked("release notes", release.notes, isLocalizedText),
			}
		}).sort((a, b) => b.date.localeCompare(a.date))
	}
	if (Object.hasOwn(value, "securityAdvisory")) {
		const advisory = checked("security advisory", value.securityAdvisory, isRecord)
		result.securityAdvisory = { reason: checked("security advisory reason", advisory.reason, isLocalizedText) }
		if (Object.hasOwn(advisory, "url")) result.securityAdvisory.url = checked("security advisory URL", advisory.url, httpsUrl)
	}
	return result
}
