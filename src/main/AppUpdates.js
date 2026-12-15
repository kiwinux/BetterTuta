import { createHash } from "node:crypto"
import { createReadStream, existsSync } from "node:fs"
import { readFile, unlink } from "node:fs/promises"
import path from "node:path"
import { load, JSON_SCHEMA } from "js-yaml"
import { createMessage, readKey, readSignature, verify } from "openpgp"
import { packageName, packageSuffixes, validateReleaseVersion, windowsPortableName } from "./ReleasePackages.js"
import { installedPackage, UnixAppInstaller } from "./UnixAppInstaller.js"

const releases = "https://github.com/kiwinux/BetterTuta/releases"

async function metadata(name, signal) {
	const response = await fetch(releases + "/latest/download/" + name, { signal })
	if (!response.ok) throw new Error("Could not fetch " + name + ": " + response.status)
	const chunks = []
	let size = 0
	for await (const chunk of response.body) {
		size += chunk.length
		if (size > 65536) throw new Error("Release metadata is too large")
		chunks.push(chunk)
	}
	return Buffer.concat(chunks)
}

function checkedFile(file, version, name) {
	const url = releases + "/download/v" + version + "/" + name
	if (file?.url !== url || typeof file.sha512 !== "string" || Buffer.from(file.sha512, "base64").length !== 64 ||
		Buffer.from(file.sha512, "base64").toString("base64") !== file.sha512 || !Number.isSafeInteger(file.size) || file.size <= 0) {
		throw new Error("Invalid BetterTuta package metadata for " + name)
	}
	return { url, size: file.size, sha512: file.sha512 }
}

export async function readRelease(manifest, signature, publicKey, platform = "win32", arch = "x64") {
	await verify({
		message: await createMessage({ binary: manifest }),
		signature: await readSignature({ armoredSignature: signature.toString("utf8") }),
		verificationKeys: await readKey({ armoredKey: publicKey }),
		expectSigned: true,
		format: "binary",
	})
	const info = load(new TextDecoder("utf-8", { fatal: true }).decode(manifest), { schema: JSON_SCHEMA })
	const version = info?.version
	validateReleaseVersion(version)
	if (!Array.isArray(info.files) || info.files.length !== 1) throw new Error("Expected one Windows installer")
	let file = checkedFile(info.files[0], version, packageName(version, "win32-x64"))
	if (info.portable !== undefined) checkedFile(info.portable, version, windowsPortableName(version))
	if (info.path !== file.url || info.sha512 !== file.sha512) {
		throw new Error("Invalid BetterTuta installer metadata")
	}
	const target = platform === "darwin" && (arch === "x64" || arch === "arm64") ? "darwin-universal" : platform + "-" + arch
	if (!["x64", "arm64"].includes(arch) || !Object.hasOwn(packageSuffixes, target)) throw new Error("Unsupported BetterTuta update target")
	if (info.platforms !== undefined) {
		const targets = Object.keys(packageSuffixes).filter(key => key !== "win32-x64")
		if (!info.platforms || Object.keys(info.platforms).length !== targets.length) throw new Error("Invalid BetterTuta platforms")
		for (const key of targets) {
			const entry = checkedFile(info.platforms[key], version, packageName(version, key))
			if (key === target) file = entry
		}
	} else if (target !== "win32-x64") {
		throw new Error("Release has no package for " + target)
	}
	return { version, files: [file], path: file.url, sha512: file.sha512, releaseDate: info.releaseDate }
}

export class AppUpdates {
	updateInfo = null
	checking = null
	installing = null
	transfer = null

	constructor(engine, notify, beforeInstall, notifyProgress, installer = null) {
		this.engine = engine
		this.notify = notify
		this.beforeInstall = beforeInstall
		this.notifyProgress = notifyProgress
		this.installer = installer
		if (engine && !installer) {
			engine.autoDownload = false
			engine.autoInstallOnAppQuit = false
			engine.disableDifferentialDownload = true
			engine.disableWebInstaller = true
			engine.on("download-progress", ({ transferred }) => {
				if (this.transfer?.phase === "downloading") this.setProgress("downloading", Math.min(transferred, this.transfer.total))
			})
		}
	}

	async manualUpdate() {
		if (!this.engine) return false
		if (this.installing) return this.updateInfo !== null
		return (await this.check())?.isUpdateAvailable === true
	}

	check() {
		this.checking ??= this.refresh().finally(() => { this.checking = null })
		return this.checking
	}

	async refresh() {
		this.checkController = new AbortController()
		try {
			const result = await this.engine.checkForUpdates()
			this.checkController.signal.throwIfAborted()
			const previous = this.updateInfo
			this.updateInfo = result?.isUpdateAvailable ? result.updateInfo : null
			if (this.updateInfo && this.updateInfo.version !== previous?.version) this.notify()
			return result
		} catch (error) {
			if (!this.checkController.signal.aborted) this.updateInfo = null
			throw error
		} finally {
			this.checkController = null
		}
	}

	async installUpdate(version) {
		if (this.transfer && this.transfer.version === version) {
			this.setProgress(this.transfer.phase)
			return this.installing
		}
		const approved = this.updateInfo
		if (this.transfer || !approved || approved.version !== version) throw new Error("This update is no longer available")
		const controller = new AbortController()
		this.transfer = { version, total: approved.files[0].size, received: 0, phase: "checking", controller, token: null }
		this.installing = this.downloadAndInstall(approved, controller.signal).catch(error => {
			if (!controller.signal.aborted) throw error
		}).finally(() => {
			this.transfer = null
			this.installing = null
		})
		return this.installing
	}

	setProgress(phase, received = this.transfer.received) {
		const transfer = this.transfer
		transfer.phase = phase
		transfer.received = received
		this.notifyProgress(transfer.version, phase, received, transfer.total)
	}

	cancelUpdate(version) {
		const transfer = this.transfer
		if (!transfer || transfer.version !== version || transfer.phase === "installing" || transfer.controller.signal.aborted) return
		transfer.controller.abort()
		this.checkController?.abort()
		transfer.token?.cancel()
		this.setProgress("cancelling")
	}

	async downloadAndInstall(approved, signal) {
		this.setProgress("checking")
		const result = await this.check()
		signal.throwIfAborted()
		if (this.updateInfo?.version !== approved.version || this.updateInfo.sha512 !== approved.sha512 ||
			this.updateInfo.files[0].size !== approved.files[0].size) throw new Error("The release has changed")
		this.transfer.token = result.cancellationToken
		this.setProgress("downloading")
		let stage
		try {
			if (this.installer) stage = await this.installer.download(approved.files[0], signal, n => {
				if (!signal.aborted) this.setProgress("downloading", n)
			})
			const file = stage ? stage.download : (await this.engine.downloadUpdate(result.cancellationToken))[0]
			signal.throwIfAborted()
			this.setProgress("verifying", approved.files[0].size)
			const hash = createHash("sha512")
			let size = 0
			for await (const chunk of createReadStream(file, { signal })) {
				size += chunk.length
				hash.update(chunk)
			}
			if (size !== approved.files[0].size || hash.digest("base64") !== approved.sha512) {
				if (!stage) await unlink(file)
				throw new Error("Installer integrity verification failed")
			}
			signal.throwIfAborted()
			if (stage) await this.installer.prepare(stage, approved.version, signal)
			signal.throwIfAborted()
			this.setProgress("installing")
			if (stage) {
				await this.installer.handoff(stage, approved.version, this.beforeInstall)
				stage = null
			} else {
				this.beforeInstall()
				this.engine.quitAndInstall(false, true)
			}
		} finally { if (stage) await stage.discard() }
	}
}

export function createAppUpdates({ NsisUpdater, Provider }, app, conf, windows) {
	async function latest() {
		const signal = AbortSignal.any([updates.checkController.signal, AbortSignal.timeout(30000)])
		const [manifest, signature, key] = await Promise.all([
			metadata("latest.yml", signal), metadata("latest.yml.asc", signal), readFile(new URL("./release-public-key.asc", import.meta.url), "utf8"),
		])
		return readRelease(manifest, signature, key, process.platform, process.arch)
	}
	class ReleaseProvider extends Provider {
		constructor(_options, _updater, runtimeOptions) { super(runtimeOptions) }
		getLatestVersion() { return latest() }
		resolveFiles(info) {
			return info.files.map(file => ({ url: new URL(file.url), info: file }))
		}
	}
	const windowsInstalled = process.platform === "win32" && process.arch === "x64" && app.isPackaged &&
		existsSync(path.join(process.resourcesPath, "app-update.yml"))
	const target = app.isPackaged && ["x64", "arm64"].includes(process.arch) &&
		installedPackage(process.platform, process.execPath, process.env.APPIMAGE, process.env.APPDIR)
	const installer = target ? new UnixAppInstaller(app, target) : null
	let engine = null
	if (windowsInstalled) engine = new NsisUpdater({ provider: "custom", updateProvider: ReleaseProvider })
	if (installer) engine = { async checkForUpdates() {
		const updateInfo = await latest()
		const current = app.getVersion()
		validateReleaseVersion(current)
		const parts = current.split(".").map(Number)
		const differences = updateInfo.version.split(".").map((n, i) => Number(n) - parts[i])
		return { updateInfo, isUpdateAvailable: (differences.find(n => n !== 0) ?? 0) > 0 }
	} }
	const updates = new AppUpdates(engine, () => {
		for (const window of windows.getAll()) void window.desktopFacade.appUpdateDownloaded().catch(console.warn)
	}, () => app.emit("enable-force-quit"), (version, phase, received, total) => {
		for (const window of windows.getAll()) void window.desktopFacade.appUpdateProgress(version, phase, received, total).catch(console.warn)
	}, installer)
	let timer
	const poll = () => { void updates.manualUpdate().catch(error => console.warn("[BetterTuta updates]", error.message)) }
	updates.start = async () => {
		await installer?.acknowledgeLaunch().catch(error => console.warn("[BetterTuta updates]", error.message))
		await conf.setVar("showAutoUpdateOption", Boolean(engine))
		if (!engine) return
		const interval = await conf.getConst("pollingInterval")
		const configure = active => {
			clearInterval(timer)
			if (active) {
				timer = setInterval(poll, interval)
				poll()
			}
		}
		conf.on("enableAutoUpdate", configure)
		configure(await conf.getVar("enableAutoUpdate"))
	}
	return updates
}
