import { execFile, spawn } from "node:child_process"
import { once } from "node:events"
import { createWriteStream, existsSync } from "node:fs"
import { chmod, lstat, mkdtemp, open, readFile, readdir, realpath, rm, rmdir, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { Transform } from "node:stream"
import { pipeline } from "node:stream/promises"
import { promisify } from "node:util"

const run = promisify(execFile)
const prefix = ".bettertuta-update-"

export function installedPackage(platform, executable, image, appDirectory) {
	if (platform === "linux") {
		return image && path.isAbsolute(image) && appDirectory && path.isAbsolute(appDirectory) &&
			path.dirname(executable) === path.resolve(appDirectory) ? image : null
	}
	if (platform !== "darwin") return null
	const bundle = path.resolve(path.dirname(executable), "../../")
	return bundle.endsWith(".app") && path.dirname(executable) === path.join(bundle, "Contents/MacOS") ? bundle : null
}

async function verifyAppImage(file, arch) {
	const header = Buffer.alloc(20)
	const input = await open(file, "r")
	try {
		const { bytesRead } = await input.read(header, 0, header.length, 0)
		if (bytesRead !== header.length || header.readUInt32BE(0) !== 0x7f454c46 || header[4] !== 2 || header[5] !== 1 ||
			header.readUInt16BE(8) !== 0x4149 || header[10] !== 2 || header.readUInt16LE(18) !== ({ x64: 62, arm64: 183 })[arch]) {
			throw new Error("Invalid AppImage for this CPU")
		}
	} finally { await input.close() }
}

async function plist(bundle, key) {
	return (await run("/usr/libexec/PlistBuddy", ["-c", "Print :" + key, path.join(bundle, "Contents/Info.plist")])).stdout.trim()
}

async function stageMacBundle(image, candidate, current, version, signal) {
	const mount = await mkdtemp(path.join(tmpdir(), "bettertuta-dmg-"))
	try {
		await run("/usr/bin/hdiutil", ["attach", "-readonly", "-nobrowse", "-noautoopen", "-mountpoint", mount, image])
		try {
			signal.throwIfAborted()
			const apps = (await readdir(mount, { withFileTypes: true })).filter(entry => entry.isDirectory() && entry.name.endsWith(".app"))
			if (apps.length !== 1) throw new Error("Expected one application bundle in the disk image")
			await run("/usr/bin/ditto", [path.join(mount, apps[0].name), candidate], { signal })
		} finally { await run("/usr/bin/hdiutil", ["detach", mount]) }
	} finally { await rmdir(mount) }
	const name = await plist(candidate, "CFBundleExecutable")
	const identifier = await plist(current, "CFBundleIdentifier")
	if (identifier !== "de.tutao.tutanota" || await plist(candidate, "CFBundleIdentifier") !== identifier ||
		await plist(candidate, "CFBundleShortVersionString") !== version || name !== path.basename(process.execPath)) {
		throw new Error("Unexpected macOS update bundle")
	}
	await run("/usr/bin/lipo", [path.join(candidate, "Contents/MacOS", name), "-verify_arch", "x86_64", "arm64"], { signal })
	await run("/usr/bin/codesign", ["--verify", "--deep", "--strict", "--all-architectures", candidate], { signal })
}

export class UnixAppInstaller {
	constructor(app, target) {
		this.app = app
		this.target = target
	}

	async acknowledgeLaunch() {
		const stage = process.env.BETTERTUTA_UPDATE_STAGE
		delete process.env.BETTERTUTA_UPDATE_STAGE
		if (!stage || !/^\.bettertuta-update-[a-zA-Z0-9]{6}$/.test(stage)) return
		const directory = path.join(path.dirname(await realpath(this.target)), stage)
		const stat = await lstat(directory)
		if (stat.isDirectory() && stat.uid === process.getuid() && (stat.mode & 0o077) === 0) {
			await writeFile(path.join(directory, "ready"), this.app.getVersion(), { flag: "wx", mode: 0o600 })
		}
	}

	async download(file, signal, progress) {
		const target = await realpath(this.target)
		const current = await lstat(target, { bigint: true })
		if (process.platform === "linux") {
			if (!current.isFile()) throw new Error("Expected an installed AppImage")
			await verifyAppImage(target, process.arch)
		} else if (!current.isDirectory()) throw new Error("Expected an installed application bundle")
		const directory = await mkdtemp(path.join(path.dirname(target), prefix))
		const payload = path.join(directory, "payload")
		const download = process.platform === "darwin" ? path.join(directory, "release.dmg") : payload
		const discard = () => rm(directory, { recursive: true, force: true })
		let progressTimer
		try {
			const response = await fetch(file.url, { signal })
			if (!response.ok || !response.body) throw new Error("Could not download update: " + response.status)
			let received = 0
			const counter = new Transform({ transform(chunk, encoding, callback) {
				received += chunk.length
				if (received > file.size) return callback(new Error("Download exceeds the signed package size"))
				if (!progressTimer) progressTimer = setTimeout(() => {
					progressTimer = null
					progress(received)
				}, 100)
				callback(null, chunk)
			} })
			await pipeline(response.body, counter, createWriteStream(download, { flags: "wx", mode: 0o600 }), { signal })
			progress(received)
			return { download, directory, payload, target, current, discard }
		} catch (error) { await discard(); throw error }
		finally { clearTimeout(progressTimer) }
	}

	async prepare(stage, version, signal) {
		if (process.platform === "darwin") {
			await stageMacBundle(stage.download, stage.payload, stage.target, version, signal)
			await rm(stage.download)
		} else {
			await verifyAppImage(stage.payload, process.arch)
			await chmod(stage.payload, Number(stage.current.mode & 0o777n))
		}
		const helper = path.join(stage.directory, "installer")
		await writeFile(helper, await readFile(new URL("./update-helper", import.meta.url)), { flag: "wx", mode: 0o700 })
		signal.throwIfAborted()
	}

	async handoff(stage, version, beforeInstall) {
		const env = { ...process.env }
		const appDir = env.APPDIR
		if (process.platform === "linux" && appDir) {
			for (const key of ["PATH", "LD_LIBRARY_PATH", "XDG_DATA_DIRS", "GSETTINGS_SCHEMA_DIR"]) {
				if (env[key]) env[key] = env[key].split(":").filter(dir => dir !== appDir && !dir.startsWith(appDir + "/")).join(":")
			}
			delete env.APPDIR
			delete env.APPIMAGE
		}
		const executable = process.platform === "darwin" ? path.join(stage.target, "Contents/MacOS", path.basename(process.execPath)) : stage.target
		const child = spawn(path.join(stage.directory, "installer"), [
			String(process.pid), stage.directory, stage.target, String(stage.current.dev), String(stage.current.ino), version, executable, ...process.argv.slice(1),
		], { detached: true, stdio: "ignore", env, cwd: env.OWD && existsSync(env.OWD) ? env.OWD : path.dirname(stage.target) })
		await once(child, "spawn")
		child.unref()
		beforeInstall()
		this.app.quit()
	}
}
