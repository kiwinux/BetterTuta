export const packageSuffixes = Object.freeze({
	"win32-x64": "Windows-x64.exe",
	"darwin-universal": "macOS-universal.dmg",
	"linux-x64": "Linux-x86_64.AppImage",
	"linux-arm64": "Linux-arm64.AppImage",
})

export function validateReleaseVersion(version) {
	if (typeof version !== "string" || !/^(0|[1-9]\d*)(\.(0|[1-9]\d*)){2}$/.test(version) || version.split(".").some(n => Number(n) > 65535)) {
		throw new Error("Invalid BetterTuta release version")
	}
}

export function packageName(version, target) {
	if (!Object.hasOwn(packageSuffixes, target)) throw new Error("Unsupported BetterTuta update target")
	return "BetterTuta-" + version + "-" + packageSuffixes[target]
}

export function windowsPortableName(version) {
	return packageName(version, "win32-x64").replace(/\.exe$/, ".zip")
}
