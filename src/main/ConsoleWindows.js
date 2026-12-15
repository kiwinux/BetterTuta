import { BrowserWindow, ipcMain } from "electron"
import path from "node:path"
import { randomUUID } from "node:crypto"
import { ConsoleResult } from "./ConsoleResult.js"
import { bindConsole } from "./ConsoleSource.js"
import { messageLimit } from "../runtime/PluginLog.js"
import { messagesFor } from "../i18n/index.js"

const channel = "bettertuta:console-window"
const consoleUrl = "asset://app/bettertuta/ConsoleWindow.html"

export class ConsoleWindows {
	constructor(logs, assets) {
		this.preload = path.join(assets, "bettertuta/ConsolePreload.cjs")
		this.windows = new Map()
		const clearedThrough = new WeakMap()
		logs.onUpdate = () => this.invalidate()
		ipcMain.handle(channel, async (event, method, value) => {
			const session = [...this.windows.values()].find(item => item.window.webContents === event.sender)
			if (!session || event.senderFrame !== event.sender.mainFrame || event.senderFrame.url !== consoleUrl) throw new Error("Invalid console window")
			switch (method) {
				case "read": {
					session.notified = false
					const after = Math.max(value ?? 0, clearedThrough.get(session.owner) ?? 0)
					return { ...logs.read(after), locale: session.locale, palette: session.palette }
				}
				case "clear":
					clearedThrough.set(session.owner, logs.sequence)
					return
				case "store":
					if (typeof value !== "boolean") throw new Error("Expected a storage preference")
					await logs.setDisk(value)
					return
				case "evaluate":
					try { return await this.evaluate(session, value) }
					catch (error) { return { error: true, text: String(error.message).slice(0, messageLimit) } }
				case "inspect": {
					const result = session.results.get(value.group)
					if (!result) return { unavailable: true }
					try { return await result.inspect(value.ref, value.offset) }
					catch { return { unavailable: true } }
				}
				case "release":
					if (session.results.delete(value) && session.attached) {
						await session.owner.debugger.sendCommand("Runtime.releaseObjectGroup", { objectGroup: value })
					}
					return
				default: throw new Error("Unknown console action")
			}
		})
	}

	owns(contents) {
		return [...this.windows.values()].some(item => item.window.webContents === contents)
	}

	invalidate() {
		if (this.timer || !this.windows.size) return
		this.timer = setTimeout(() => {
			this.timer = undefined
			for (const session of this.windows.values()) {
				if (session.notified) continue
				session.notified = true
				session.window.webContents.send(channel)
			}
		}, 50)
	}

	updateTheme(owner, palette) {
		const session = this.windows.get(owner)
		if (session) { session.palette = palette; this.invalidate() }
	}

	async open(owner, locale, palette) {
		const existing = this.windows.get(owner.id)
		if (existing) {
			if (existing.window.isMinimized()) existing.window.restore()
			existing.window.focus()
			return
		}
		const window = new BrowserWindow({
			parent: BrowserWindow.fromWebContents(owner), width: 950, height: 500, minWidth: 360, minHeight: 300,
			show: false, autoHideMenuBar: true, title: messagesFor(locale).console.title,
			webPreferences: { preload: this.preload, sandbox: true, contextIsolation: true, nodeIntegration: false },
		})
		const id = owner.id
		const session = { owner, window, locale, palette, attached: false, results: new Map() }
		this.windows.set(id, session)
		window.removeMenu()
		window.webContents.setWindowOpenHandler(() => ({ action: "deny" }))
		window.webContents.on("will-navigate", event => event.preventDefault())
		window.once("closed", () => {
			session.results.clear()
			if (session.attached && !owner.isDestroyed() && owner.debugger.isAttached()) owner.debugger.detach()
			this.windows.delete(id)
		})
		try {
			await window.loadURL(consoleUrl)
			window.show()
		} catch (error) { if (!window.isDestroyed()) window.destroy(); throw error }
	}

	async evaluate(session, input) {
		const { owner } = session
		if (typeof input !== "string" || input.length > messageLimit * 4 || owner.isDestroyed() || !owner.getURL().startsWith("asset://app/")) {
			throw new Error("Invalid console input or window")
		}
		if (!session.attached) {
			owner.debugger.attach()
			session.attached = true
			owner.debugger.once("detach", () => { session.attached = false; session.results.clear() })
		}
		const expression = bindConsole(input, "(globalThis.BetterTuta.console)", "script", false)
		const group = "bettertuta-console-" + randomUUID()
		try {
			const { result, exceptionDetails } = await owner.debugger.sendCommand("Runtime.evaluate", {
				expression, replMode: true, awaitPromise: true, silent: true, generatePreview: true, objectGroup: group,
			})
			await owner.executeJavaScript("globalThis.BetterTuta.flushConsole()")
			const inspection = new ConsoleResult(owner.debugger, group)
			const remote = exceptionDetails?.exception ?? result
			const value = inspection.value(remote)
			if (exceptionDetails && remote.type === "string" && value.ref === undefined) value.text = remote.value
			if (value.ref !== undefined) {
				session.results.set(group, inspection)
				value.group = group
			}
			return { ...value, error: !!exceptionDetails }
		} finally {
			if (!session.results.has(group) && session.attached && !owner.isDestroyed()) {
				await owner.debugger.sendCommand("Runtime.releaseObjectGroup", { objectGroup: group })
			}
		}
	}

	close(owner) {
		if (owner !== undefined) this.windows.get(owner)?.window.destroy()
		else {
			clearTimeout(this.timer)
			ipcMain.removeHandler(channel)
			for (const session of this.windows.values()) session.window.destroy()
		}
	}
}
