import { execFileSync } from "node:child_process"
import { packageName, validateReleaseVersion, windowsPortableName } from "../src/main/ReleasePackages.js"

const repository = "kiwinux/BetterTuta"
const releases = "https://github.com/" + repository + "/releases"

function packages(version) {
	validateReleaseVersion(version)
	const windows = packageName(version, "win32-x64")
	return [
		["Windows", "x64", windows],
		["Windows (portable)", "x64", windowsPortableName(version)],
		["macOS", "Apple silicon and Intel", packageName(version, "darwin-universal")],
		["Linux", "x64", packageName(version, "linux-x64")],
		["Linux", "ARM64", packageName(version, "linux-arm64")],
	]
}

export function downloadInfo(version, published, tutaVersion, revision) {
	if (!/^\d+\.\d+\.\d+$/.test(tutaVersion)) throw new Error("Invalid Tuta Desktop version")
	if (!/^[0-9a-f]{40}$/.test(revision)) throw new Error("Invalid Tuta commit")
	const badge = `<a href="https://github.com/tutao/tutanota/commit/${revision}"><img src="https://img.shields.io/badge/Tuta-${tutaVersion}-850122?style=flat-square&amp;labelColor=343B46&amp;logo=tuta&amp;logoColor=white" height="22" alt="Based on Tuta Desktop ${tutaVersion}"></a>`
	const title = published ? "Latest release" : "BetterTuta"
	const rows = packages(version).map(([platform, arch, name]) => {
		const link = releases + "/download/v" + version + "/" + name
		return "| " + platform + " | " + arch + " | [`" + name + "`](" + link + ") |"
	})
	const table = [
		title + " **v" + version + "** · Based on Tuta Desktop **v" + tutaVersion + "** · [View releases](" + releases + "/latest)",
		"", "| Platform | Architecture | Package |", "| --- | --- | --- |", ...rows,
	].join("\n")
	return { table, badge, published }
}

export function currentDownloads(readme) {
	const match = /^(BetterTuta|Latest release) \*\*v([\d.]+)\*\* · Based on Tuta Desktop \*\*v([\d.]+)\*\*/m.exec(readme)
	if (!match) return null
	const revision = /<a href="https:\/\/github\.com\/tutao\/tutanota\/commit\/([0-9a-f]{40})"><img /.exec(readme)?.[1]
	const info = downloadInfo(match[2], match[1] === "Latest release", match[3], revision)
	if (!readme.startsWith(info.table + "\n\n", match.index)) throw new Error("Unexpected README download table")
	if (!readme.includes(info.badge)) throw new Error("Unexpected README Tuta badge")
	return info
}

export function replaceDownloads(readme, current, next) {
	return readme.replace(current.table, next.table).replace(current.badge, next.badge)
}

function api(repo, resource, data) {
	const input = data && JSON.stringify(data)
	const args = ["api", "repos/" + repo + "/" + resource]
	if (data) args.push("--method", "PUT", "--input", "-")
	return JSON.parse(execFileSync("gh", args, { encoding: "utf8", input }))
}

export function updateDownloads(releaseId, request = api) {
	const release = request(repository, "releases/latest")
	if (release.draft || release.prerelease || String(release.id) !== releaseId) return
	const tag = release.tag_name
	if (!tag.startsWith("v")) throw new Error("Expected a BetterTuta version tag")
	const version = tag.slice(1)
	const names = packages(version).map(([, , name]) => name)
	for (const name of [...names, "latest.yml", "latest.yml.asc"]) {
		const asset = release.assets.find(entry => entry.name === name)
		if (asset?.state !== "uploaded" || !(asset.size > 0) || asset.browser_download_url !== releases + "/download/" + tag + "/" + name) {
			throw new Error("Missing or invalid release asset: " + name)
		}
	}
	const file = request(repository, "contents/README.md")
	const readme = Buffer.from(file.content, "base64").toString("utf8")
	const current = currentDownloads(readme)
	if (!current) throw new Error("Missing README download table")
	const lock = request(repository, "contents/upstream.lock.json?ref=" + tag)
	const { revision } = JSON.parse(Buffer.from(lock.content, "base64"))
	if (!/^[0-9a-f]{40}$/.test(revision)) throw new Error("Invalid Tuta commit")
	const upstream = request("tutao/tutanota", "contents/package.json?ref=" + revision)
	const { version: tutaVersion } = JSON.parse(Buffer.from(upstream.content, "base64"))
	const next = replaceDownloads(readme, current, downloadInfo(version, true, tutaVersion, revision))
	if (readme === next) return
	request(repository, "contents/README.md", {
		message: "Update README downloads for " + tag,
		sha: file.sha,
		content: Buffer.from(next).toString("base64"),
	})
}

if (import.meta.main) {
	if (process.env.GITHUB_REPOSITORY !== repository || !process.env.PUBLISHED_RELEASE_ID) throw new Error("Expected a public BetterTuta release")
	updateDownloads(process.env.PUBLISHED_RELEASE_ID)
}
