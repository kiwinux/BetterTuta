import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { createReadStream } from "node:fs"
import { appendFile, lstat, readFile } from "node:fs/promises"
import { packageName, validateReleaseVersion, windowsPortableName } from "../../../src/main/ReleasePackages.js"

const { BETTERTUTA_VERSION: version, GITHUB_REPOSITORY: repo, GITHUB_SHA: commit, GITHUB_RUN_ID: runId, GITHUB_SERVER_URL: server, GH_TOKEN: token } = process.env
validateReleaseVersion(version)
if (!/^[\w.-]+\/[\w.-]+$/.test(repo) || server !== "https://github.com" || !/^[0-9a-f]{40}$/.test(commit) || !/^\d+$/.test(runId) || !token) {
	throw new Error("Expected a GitHub repository, source commit, workflow run and GitHub token")
}
const tag = "v" + version
const windowsOnly = process.env.WINDOWS_ONLY === "true"
const attest = process.env.BETTERTUTA_ATTEST === "true"
const windows = packageName(version, "win32-x64")
const portable = windowsPortableName(version)
const subjects = [
	[windows, "Windows x64 EXE", process.env.WINDOWS_PROVENANCE],
	[packageName(version, "darwin-universal"), "macOS Universal DMG", process.env.MACOS_PROVENANCE],
	[packageName(version, "linux-x64"), "Linux x64 AppImage", process.env.LINUX_X64_PROVENANCE],
	[packageName(version, "linux-arm64"), "Linux ARM64 AppImage", process.env.LINUX_ARM64_PROVENANCE],
	[portable, "Windows x64 portable ZIP", process.env.WINDOWS_PORTABLE_PROVENANCE],
]
const names = windowsOnly ? [windows, portable] : subjects.map(([name]) => name)
names.push("latest.yml")
const api = "repos/" + repo
const runUrl = server + "/" + repo + "/actions/runs/" + runId
const { tutaVersion, revision } = JSON.parse(await readFile("revision.json", "utf8"))
if (!/^\d+\.\d+\.\d+$/.test(tutaVersion) || !/^[0-9a-f]{40}$/.test(revision)) throw new Error("Invalid Tuta build metadata")
const upstream = "Based on [Tuta Desktop v" + tutaVersion + "](https://github.com/tutao/tutanota/commit/" + revision + ")."
const notes = "Built from [" + commit + "](" + server + "/" + repo + "/commit/" + commit + ") in [GitHub Actions](" + runUrl + ")."
const attestationPrefix = server + "/" + repo + "/attestations/"
const links = []
if (attest) {
	if (repo !== "kiwinux/BetterTuta" || windowsOnly) throw new Error("Unexpected provenance target")
	for (const [, label, url] of subjects) {
		if (!url?.startsWith(attestationPrefix) || !/^\d+$/.test(url.slice(attestationPrefix.length))) {
			throw new Error("Invalid build provenance for " + label)
		}
		links.push("- [Verify " + label + " build provenance](" + url + ")")
	}
}

function withBuildInfo(body) {
	const lines = body.split(/\r?\n/).filter(line => line !== upstream && !subjects.some(([, label]) => {
		const prefix = "- [Verify " + label + " build provenance](" + attestationPrefix
		return line.startsWith(prefix) && /^\d+\)$/.test(line.slice(prefix.length))
	}))
	return [lines.join("\n").trimEnd(), upstream, links.join("\n")].filter(Boolean).join("\n\n")
}

function checkBuildDraft(release) {
	if (!release.draft || release.target_commitish !== commit || !release.body?.includes("(" + runUrl + ")")) {
		throw new Error("A different release already uses " + tag)
	}
}

function gh(...args) {
	return execFileSync("gh", args, { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] }).trim()
}

const packages = []
for (const name of names) {
	const file = await lstat(name)
	if (!file.isFile() || file.size === 0) throw new Error("Missing release file: " + name)
	packages.push({ name, size: file.size })
}

const [owner, name] = repo.split("/")
const query = "query($owner:String!,$name:String!,$tag:String!,$ref:String!){repository(owner:$owner,name:$name){ref(qualifiedName:$ref){name} release(tagName:$tag){databaseId isDraft}}}"
const existing = JSON.parse(gh("api", "graphql", "-f", "query=" + query, "-f", "owner=" + owner, "-f", "name=" + name, "-f", "tag=" + tag, "-f", "ref=refs/tags/" + tag)).data.repository
if (existing.ref && gh("api", api + "/commits/" + encodeURIComponent("refs/tags/" + tag), "--jq", ".sha") !== commit) throw new Error(tag + " points to a different source commit")
if (existing.release && !existing.release.isDraft) throw new Error(tag + " is already published")

const release = existing.release
	? JSON.parse(gh("api", api + "/releases/" + existing.release.databaseId))
	: JSON.parse(gh("api", "-X", "POST", api + "/releases", "-f", "tag_name=" + tag, "-f", "target_commitish=" + commit,
		"-f", "name=BetterTuta " + version, "-f", "body=" + withBuildInfo(notes), "-F", "draft=true"))
checkBuildDraft(release)

const pending = []
for (const file of packages) {
	const asset = release.assets.find(asset => asset.name === file.name)
	if (!asset || asset.state === "starter") {
		pending.push({ ...file, incompleteId: asset?.id })
		continue
	}
	const hash = createHash("sha256")
	for await (const chunk of createReadStream(file.name)) hash.update(chunk)
	if (asset.state !== "uploaded" || asset.size !== file.size || asset.digest !== "sha256:" + hash.digest("hex")) {
		throw new Error("Existing draft asset differs from this build: " + file.name)
	}
}
for (const file of pending) {
	if (file.incompleteId) gh("api", "-X", "DELETE", api + "/releases/assets/" + file.incompleteId)
	const url = new URL(release.upload_url.split("{")[0])
	url.searchParams.set("name", file.name)
	const response = await fetch(url, {
		method: "POST", headers: { Authorization: "Bearer " + token, "Content-Type": "application/octet-stream", "Content-Length": String(file.size) },
		body: createReadStream(file.name), duplex: "half", redirect: "error",
	})
	if (!response.ok) throw new Error("Uploading " + file.name + " failed: HTTP " + response.status)
	const asset = await response.json()
	if (asset.state !== "uploaded" || asset.size !== file.size) throw new Error("Incomplete release asset: " + file.name)
}
if (existing.release) {
	const releasePath = api + "/releases/" + release.id
	const current = JSON.parse(gh("api", releasePath))
	checkBuildDraft(current)
	const body = withBuildInfo(current.body)
	if (body !== current.body) gh("api", "-X", "PATCH", releasePath, "-f", "body=" + body)
}
console.log("Release draft: " + release.html_url)
await appendFile(process.env.GITHUB_STEP_SUMMARY, "[BetterTuta " + version + " release draft](" + release.html_url + ")\n")
