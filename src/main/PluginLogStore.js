import fs from "node:fs/promises"
import path from "node:path"
import { logLevels, messageLimit } from "../runtime/PluginLog.js"
import { atomicJson } from "./PluginStore.js"

const byteLimit = 1024 * 1024
const pad = value => String(value).padStart(2, "0")
const localDate = (date, separator) => [date.getFullYear(), pad(date.getMonth() + 1), pad(date.getDate())].join(separator)

export class PluginLogStore {
	constructor(profile, started = new Date()) {
		this.filename = "BetterTuta_" + localDate(started, "-") + ".log"
		this.directory = path.join(profile, "logs")
		this.preferenceFile = path.join(profile, "log-settings.json")
		this.saveLogsToDisk = false
		this.entries = []
		this.bytes = this.sequence = this.omitted = this.fileOmitted = this.generation = 0
		this.epoch = 0
		this.settings = Promise.resolve()
		this.error = ""
	}

	async init() {
		try {
			const preference = JSON.parse(await fs.readFile(this.preferenceFile, "utf8"))
			if (typeof preference?.saveLogsToDisk !== "boolean") throw new Error("Invalid plugin log storage preference")
			this.saveLogsToDisk = preference.saveLogsToDisk
		} catch (error) {
			if (error.code !== "ENOENT") this.error = error.message
			return
		}
		await this.setDisk(this.saveLogsToDisk, false).catch(() => {})
	}

	append(id, area, level, message, time = Date.now(), epoch = this.epoch, unknownInitiator = false) {
		if (!logLevels.includes(level) || typeof message !== "string") return
		const date = new Date(time)
		if (!Number.isFinite(date.getTime())) return
		const clock = [date.getHours(), date.getMinutes(), date.getSeconds()].map(pad).join(":")
		const body = message.slice(0, messageLimit).replace(/\r\n?|\n/g, "\n  ")
		const line = `[${localDate(date, ":")} ${clock}] [${level.toUpperCase()}] [${id}/${area}] - ${body}`
		const bytes = Buffer.byteLength(line) + 128
		this.entries.push({ seq: ++this.sequence, id, area, level, line, bytes, unknownInitiator })
		this.bytes += bytes
		while (this.bytes > byteLimit) {
			this.bytes -= this.entries.shift().bytes
			this.omitted++
		}
		if (this.epoch && this.epoch === epoch) {
			const file = this.file
			file.queue.push({ line, bytes })
			file.bytes += bytes
			while (file.bytes > byteLimit) {
				file.bytes -= file.queue.shift().bytes
				this.fileOmitted++
			}
			this.flush(file)
		}
		this.onUpdate?.()
	}

	flush(file) {
		if (!file.pending) {
			file.pending = Promise.resolve().then(async () => {
				while (file.queue.length) {
					const batch = file.queue.splice(0)
					file.bytes = 0
					try { await file.handle.appendFile(batch.map(entry => entry.line).join("\n") + "\n", "utf8") }
					catch (error) { this.fileOmitted += batch.length; throw error }
				}
			}).catch(async error => {
				this.error = error.message
				this.fileOmitted += file.queue.length
				file.queue.length = 0
				if (this.file === file) { this.file = undefined; this.epoch = 0; this.onChange?.() }
				this.onUpdate?.()
				await file.handle.close().catch(error => { this.error = error.message })
			}).finally(() => {
				file.pending = undefined
				if (file.queue.length) this.flush(file)
			})
		}
		return file.pending
	}

	setDisk(enabled, remember = true) {
		const change = async () => {
			if (remember && enabled !== this.saveLogsToDisk) {
				await atomicJson(this.preferenceFile, { saveLogsToDisk: enabled })
				this.saveLogsToDisk = enabled
			}
			if (enabled === !!this.epoch) { this.onUpdate?.(); return }
			if (enabled) {
				await fs.mkdir(this.directory, { recursive: true, mode: 0o700 })
				const handle = await fs.open(path.join(this.directory, this.filename), "a", 0o600)
				this.file = { handle, queue: [], bytes: 0 }
				this.error = ""
				this.epoch = ++this.generation
			} else {
				const file = this.file
				this.file = undefined
				this.epoch = 0
				this.onChange?.()
				this.onUpdate?.()
				while (file.pending) await file.pending
				await file.handle.close()
				return
			}
			this.onChange?.()
			this.onUpdate?.()
		}
		const changed = this.settings.then(change)
		this.settings = changed.catch(error => { this.error = error.message; this.onUpdate?.() })
		return changed
	}

	read(after = 0) {
		return { entries: after >= this.sequence ? [] : this.entries.filter(entry => entry.seq > after), latest: this.sequence,
			omitted: this.omitted, fileOmitted: this.fileOmitted, enabled: !!this.epoch, saveLogsToDisk: this.saveLogsToDisk, filename: this.filename, error: this.error }
	}

	close() {
		return this.setDisk(false, false)
	}
}
