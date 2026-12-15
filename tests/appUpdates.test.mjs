import test from "node:test"
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { EventEmitter } from "node:events"
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { load, JSON_SCHEMA } from "js-yaml"
import { createMessage, generateKey, sign } from "openpgp"
import { AppUpdates, readRelease } from "../src/main/AppUpdates.js"
import { installedPackage } from "../src/main/UnixAppInstaller.js"

const bytes = Buffer.from("installer fixture")
const sha512 = createHash("sha512").update(bytes).digest("base64")
const version = "1.0.1"
const url = "https://github.com/kiwinux/BetterTuta/releases/download/v1.0.1/BetterTuta-1.0.1-Windows-x64.exe"
const release = { version, path: url, sha512, files: [{ url, size: bytes.length, sha512 }] }

test("a Linux update targets the launching AppImage only when its executable belongs to the AppDir", () => {
	const directory = path.resolve("mounted-app")
	const executable = path.join(directory, "tutanota-desktop")
	const renamed = path.resolve("custom-name.AppImage")
	assert.equal(installedPackage("linux", executable, renamed, directory), renamed)
	assert.equal(installedPackage("linux", executable, renamed, path.resolve("other-app")), null)
	assert.equal(installedPackage("linux", executable, undefined, directory), null)
	assert.equal(installedPackage("linux", executable, "relative.AppImage", directory), null)
})

test("update metadata requires a trusted detached signature and the matching public installer", async () => {
	const generate = () => generateKey({ type: "ecc", curve: "curve25519Legacy", userIDs: [{ name: "Release test" }], format: "object" })
	const { publicKey, privateKey } = await generate()
	async function signed(info) {
		const data = Buffer.from(JSON.stringify(info))
		const signature = Buffer.from(await sign({ message: await createMessage({ binary: data }), signingKeys: privateKey, detached: true }))
		return [data, signature, publicKey.armor()]
	}
	const [data, signature, key] = await signed(release)
	assert.deepEqual((await readRelease(data, signature, key)).files, release.files)
	await assert.rejects(readRelease(Buffer.concat([data, Buffer.from(" ")]), signature, key))
	await assert.rejects(readRelease(data, signature, (await generate()).publicKey.armor()))
	await assert.rejects(readRelease(data, Buffer.alloc(0), key))
	for (const override of [{ version: "1.0.2" }, { path: "https://example.org/setup.exe" }, { files: [] }, { sha512: "" }]) {
		await assert.rejects(readRelease(...await signed({ ...release, ...override })))
	}
})

test("a single signed manifest selects complete release packages and preserves Windows metadata", async t => {
	const directory = await mkdtemp(path.join(tmpdir(), "bettertuta-manifest-"))
	t.after(() => rm(directory, { recursive: true, force: true }))
	const commit = "1".repeat(40)
	const env = { ...process.env, GITHUB_SHA: commit, GITHUB_SERVER_URL: "https://github.com", GITHUB_REPOSITORY: "kiwinux/BetterTuta" }
	const script = fileURLToPath(new URL("../scripts/prepare-update-manifest.mjs", import.meta.url))
	const generate = (...flags) => execFileSync(process.execPath, [script, version, directory, ...flags], { env, stdio: "pipe" })
	const manifestPath = path.join(directory, "latest.yml")
	const { publicKey, privateKey } = await generateKey({ type: "ecc", curve: "curve25519Legacy", userIDs: [{ name: "Manifest test" }], format: "object" })
	const signBytes = async data => Buffer.from(await sign({ message: await createMessage({ binary: data }), signingKeys: privateKey, detached: true }))
	const read = (data, signature, platform, arch) => readRelease(data, signature, publicKey.armor(), platform, arch)

	await writeFile(path.join(directory, path.basename(url)), bytes)
	assert.throws(() => generate("--windows-only"), /Windows-x64\.zip/)
	const zip = Buffer.from("portable Windows archive")
	const portable = { url: url.replace(/\.exe$/, ".zip"), sha512: createHash("sha512").update(zip).digest("base64"), size: zip.length }
	const zipPath = path.join(directory, path.basename(portable.url))
	await writeFile(zipPath, zip)
	generate("--windows-only")
	const windows = await readFile(manifestPath)
	const windowsSignature = await signBytes(windows)
	assert.deepEqual(load(windows.toString(), { schema: JSON_SCHEMA }).portable, portable)
	assert.deepEqual((await read(windows, windowsSignature, "win32", "x64")).files, release.files)
	await assert.rejects(read(windows, windowsSignature, "darwin", "arm64"))
	assert.throws(() => generate())
	assert.deepEqual(await readFile(manifestPath), windows)

	const packages = [
		["darwin-universal", "macOS-universal.dmg", Buffer.from("Universal DMG")],
		["linux-x64", "Linux-x86_64.AppImage", Buffer.from("Linux x86_64 AppImage")],
		["linux-arm64", "Linux-arm64.AppImage", Buffer.from("Linux aarch64 AppImage")],
	]
	for (const [, suffix, contents] of packages) await writeFile(path.join(directory, "BetterTuta-" + version + "-" + suffix), contents)
	generate()
	const data = await readFile(manifestPath)
	const signature = await signBytes(data)
	const info = load(data.toString("utf8"), { schema: JSON_SCHEMA })
	assert.equal(info.sourceCommit, commit)
	assert.equal(info.version, version)
	assert.equal(info.path, url)
	assert.equal(info.sha512, sha512)
	assert.deepEqual(info.files, release.files)
	assert.deepEqual(info.portable, portable)
	assert.deepEqual((await read(data, signature, "win32", "x64")).files, release.files)
	const altered = Buffer.from(data.toString().replace(portable.sha512, sha512))
	await assert.rejects(read(altered, signature, "win32", "x64"))
	for (const change of [{ url }, { sha512: "invalid" }, { size: 0 }]) {
		const invalid = Buffer.from(JSON.stringify({ ...info, portable: { ...portable, ...change } }))
		await assert.rejects(read(invalid, await signBytes(invalid), "win32", "x64"), /Invalid BetterTuta package metadata/)
	}
	await writeFile(zipPath, "")
	assert.throws(() => generate(), /Invalid release package: .*Windows-x64\.zip/)
	assert.deepEqual(await readFile(manifestPath), data)
	await writeFile(zipPath, zip)
	for (const [target, suffix, contents] of packages) {
		const expected = { url: url.replace("Windows-x64.exe", suffix), sha512: createHash("sha512").update(contents).digest("base64"), size: contents.length }
		assert.deepEqual(info.platforms[target], expected)
		const [platform, arch] = target.split("-")
		for (const cpu of arch === "universal" ? ["x64", "arm64"] : [arch]) {
			const result = await read(data, signature, platform, cpu)
			assert.deepEqual(result.files, [expected])
			assert.equal(result.path, expected.url)
			assert.equal(result.sha512, expected.sha512)
		}
	}
	for (const [platform, arch] of [["win32", "arm64"], ["linux", "arm"], ["darwin", "ia32"], ["freebsd", "x64"]]) {
		await assert.rejects(read(data, signature, platform, arch))
	}
	const arm = info.platforms["linux-arm64"]
	for (const change of [{ url: info.platforms["linux-x64"].url }, { url: arm.url.replace("kiwinux", "other") },
		{ url: arm.url.replace("/v" + version + "/", "/latest/") }, { sha512: "invalid" }, { size: 0 }, { size: 2.5 }]) {
		const invalid = Buffer.from(JSON.stringify({ ...info, platforms: { ...info.platforms, "linux-arm64": { ...arm, ...change } } }))
		await assert.rejects(read(invalid, await signBytes(invalid), "linux", "arm64"))
	}
	const changed = Buffer.from(data.toString().replace(arm.sha512, sha512))
	await assert.rejects(read(changed, signature, "linux", "arm64"))
	delete info.platforms["linux-arm64"]
	const partial = Buffer.from(JSON.stringify(info))
	await assert.rejects(read(partial, await signBytes(partial), "linux", "arm64"))
	await writeFile(path.join(directory, "BetterTuta-" + version + "-Linux-arm64.AppImage"), "")
	assert.throws(() => generate())
	assert.deepEqual(await readFile(manifestPath), data)
})

async function scenario(t) {
	const root = await mkdtemp(path.join(tmpdir(), "bettertuta-updates-"))
	t.after(() => rm(root, { recursive: true, force: true }))
	const installer = path.join(root, "installer.exe")
	const events = []
	const progress = []
	const engine = Object.assign(new EventEmitter(), {
		result: { isUpdateAvailable: true, updateInfo: release, cancellationToken: { cancel() {} } },
		checkForUpdates() { events.push("metadata"); return this.result },
		async downloadUpdate() { events.push("download"); return [installer] },
		quitAndInstall(silent, restart) { assert.equal(silent, false); assert.equal(restart, true); events.push("install") },
	})
	const updates = new AppUpdates(engine, () => events.push("available"), () => events.push("quit"),
		(...entry) => progress.push(entry))
	await writeFile(installer, bytes)
	return { updates, events, engine, installer, progress }
}

test("checking and postponing download nothing, concurrent approvals install once", async t => {
	const { updates, events, engine } = await scenario(t)
	assert.equal(engine.autoDownload, false)
	assert.equal(engine.autoInstallOnAppQuit, false)
	assert.equal(engine.disableDifferentialDownload, true)
	await assert.rejects(updates.installUpdate(version))
	await Promise.all([updates.manualUpdate(), updates.manualUpdate()])
	await updates.manualUpdate()
	assert.deepEqual(events, ["metadata", "available", "metadata"])
	await assert.rejects(updates.installUpdate("2.0.0"))
	await Promise.all([updates.installUpdate(version), updates.installUpdate(version)])
	assert.deepEqual(events.slice(3), ["metadata", "download", "quit", "install"])
})

test("withdrawn, changed and unverifiable releases cannot start an installer", async t => {
	const { updates, engine, events } = await scenario(t)
	for (const result of [{ isUpdateAvailable: false }, { isUpdateAvailable: true, updateInfo: { ...release, sha512: "changed" } }]) {
		engine.result = { isUpdateAvailable: true, updateInfo: release }
		await updates.manualUpdate()
		engine.result = result
		await assert.rejects(updates.installUpdate(version))
	}
	engine.checkForUpdates = async () => { throw new Error("Invalid signature") }
	await assert.rejects(updates.manualUpdate())
	assert.equal(updates.updateInfo, null)
	await assert.rejects(updates.installUpdate(version))
	assert.ok(!events.includes("download") && !events.includes("install"))
})

test("wrong installer size or SHA-512 blocks installation and permits a clean retry", async t => {
	const { updates, events, installer } = await scenario(t)
	await updates.manualUpdate()
	for (const altered of [Buffer.alloc(1), Buffer.alloc(bytes.length)]) {
		await writeFile(installer, altered)
		await assert.rejects(updates.installUpdate(version), /integrity/)
		assert.ok(!events.includes("quit") && !events.includes("install"))
	}
	await writeFile(installer, bytes)
	await updates.installUpdate(version)
	assert.deepEqual(events.slice(-3), ["download", "quit", "install"])
})

test("download reports transferred bytes against signed size and shares cancellation across windows", async t => {
	const { updates, engine, installer, events, progress } = await scenario(t)
	const started = Promise.withResolvers()
	const interrupted = Promise.withResolvers()
	await updates.manualUpdate()
	engine.downloadUpdate = token => {
		assert.equal(token, engine.result.cancellationToken)
		token.cancel = () => interrupted.reject(new Error("cancelled"))
		engine.emit("download-progress", { transferred: 5, total: 9999 })
		started.resolve()
		return interrupted.promise
	}
	const first = updates.installUpdate(version)
	await started.promise
	const second = updates.installUpdate(version)
	assert.deepEqual(progress.at(-1), [version, "downloading", 5, bytes.length])
	updates.cancelUpdate("2.0.0")
	assert.equal(progress.at(-1)[1], "downloading")
	updates.cancelUpdate(version)
	await Promise.all([first, second])
	assert.deepEqual(progress.at(-1), [version, "cancelling", 5, bytes.length])
	assert.ok(!events.includes("quit") && !events.includes("install"))
	engine.downloadUpdate = async () => [installer]
	await updates.installUpdate(version)
	assert.deepEqual(progress.slice(-2), [
		[version, "verifying", bytes.length, bytes.length], [version, "installing", bytes.length, bytes.length],
	])
	assert.deepEqual(events.slice(-2), ["quit", "install"])
})

test("cancelling during the release check or file verification keeps the app running", async t => {
	const { updates, engine, events } = await scenario(t)
	await updates.manualUpdate()
	const pending = Promise.withResolvers()
	engine.checkForUpdates = () => pending.promise
	const first = updates.installUpdate(version)
	updates.cancelUpdate(version)
	pending.resolve(engine.result)
	await first
	assert.ok(!events.includes("download"))
	assert.equal(updates.updateInfo.version, version)
	updates.notifyProgress = (_, phase) => {
		if (phase === "verifying") updates.cancelUpdate(version)
	}
	await updates.installUpdate(version)
	assert.ok(events.includes("download"))
	assert.ok(!events.includes("quit") && !events.includes("install"))
})

test("Unix staging errors and cancellation clean up without handing off the installed app", async t => {
	const { installer: download, engine } = await scenario(t)
	const events = []
	const stage = { download, discard: async () => events.push("discard") }
	const installer = {
		download: async () => stage,
		prepare: async () => { throw new Error("Invalid bundle") },
		handoff: async () => { assert.fail("Unexpected handoff") },
	}
	const updates = new AppUpdates(engine, () => {}, () => assert.fail("Unexpected quit"), () => {}, installer)
	await updates.manualUpdate()
	await assert.rejects(updates.installUpdate(version), /Invalid bundle/)
	installer.prepare = async () => updates.cancelUpdate(version)
	await updates.installUpdate(version)
	assert.deepEqual(events, ["discard", "discard"])
})
