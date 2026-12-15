const versionNumber = /^v?\d+(?:\.\d+)*$/

export function isCompatibilityMode(value) {
	return value === "strict" || value === "warn"
}

export function compareVersionNumbers(a, b) {
	const left = a.split(".").map(BigInt)
	const right = b.split(".").map(BigInt)
	for (let i = 0; i < Math.max(left.length, right.length); i++) {
		const x = left[i] ?? 0n
		const y = right[i] ?? 0n
		if (x !== y) return x < y ? -1 : 1
	}
	return 0
}

function normalizeVersion(value) {
	if (typeof value !== "string" || !versionNumber.test(value)) throw new Error("Invalid plugin compatible version")
	return value.replace(/^v/, "")
}

export function normalizeCompatibility(entries) {
	if (!Array.isArray(entries)) throw new Error("Invalid plugin compatible list")
	const unique = new Map()
	for (const entry of entries) {
		let rule
		if (typeof entry === "string") {
			rule = normalizeVersion(entry)
		} else {
			if (!entry || typeof entry !== "object" || !Object.keys(entry).length ||
				Object.keys(entry).some(key => key !== "min" && key !== "max")) throw new Error("Invalid plugin compatible range")
			rule = {}
			if (Object.hasOwn(entry, "min")) rule.min = normalizeVersion(entry.min)
			if (Object.hasOwn(entry, "max")) rule.max = normalizeVersion(entry.max)
			if (rule.min && rule.max && compareVersionNumbers(rule.min, rule.max) > 0) throw new Error("Invalid plugin compatible range: min exceeds max")
		}
		unique.set(JSON.stringify(rule), rule)
	}
	return [...unique.values()]
}

export function matchesTutaVersion(rule, version) {
	if (typeof version !== "string" || !versionNumber.test(version)) return false
	const current = version.replace(/^v/, "")
	if (typeof rule === "string") return rule === current
	return (!rule.min || compareVersionNumbers(current, rule.min) >= 0)
		&& (!rule.max || compareVersionNumbers(current, rule.max) <= 0)
}

export function exceededSupportLimit(rules, version) {
	if (typeof version !== "string" || !versionNumber.test(version)) return
	let latest
	for (const rule of rules) {
		const end = typeof rule === "string" ? rule : rule.max
		if (!end) return
		if (!latest || compareVersionNumbers(end, latest) > 0) latest = end
	}
	if (latest && compareVersionNumbers(version.replace(/^v/, ""), latest) > 0) return latest
}
