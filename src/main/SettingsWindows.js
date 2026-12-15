import { BrowserWindow, dialog, ipcMain, webContents } from "electron"
import { randomUUID } from "node:crypto"
import fs from "node:fs/promises"
import path from "node:path"
import { atomicJson, StateReloaded } from "./PluginStore.js"
import { dialogMessages } from "./DialogLanguage.js"

const channel = "bettertuta:settings-window"
const settingsUrl = "asset://app/bettertuta/SettingsWindow.html"
const panelUrl = "asset://app/bettertuta/PluginPanel.html"
const jsonFilter = [{ name: "JSON", extensions: ["json"] }]

function mediaUrl(plugin, src) {
	return "asset://app/__bettertuta/media/installed/" + [plugin.id, plugin.revision, ...src.split("/")].map(encodeURIComponent).join("/")
}

export class SettingsWindows {
	constructor(manager, assets) {
		this.manager = manager
		this.preload = path.join(assets, "bettertuta", "SettingsPreload.cjs")
		this.editors = new Map()
		manager.withRemovalConfirmation = (id, remove) => this.confirmRemoval(id, remove)
		ipcMain.handle(channel, async (event, action, values) => {
			const editor = this.editorFor(event.sender)
			if (!editor || editor.panel || event.senderFrame !== event.sender.mainFrame || event.senderFrame.url !== settingsUrl) throw new Error("Unknown settings window")
			if (action === "read") return this.model(editor)
			if (action === "save") {
				try { await manager.command("saveSettings", { id: editor.id, revision: editor.revision, values }) }
				catch (error) {
					if (!(error instanceof StateReloaded)) throw error
					if (!editor.window.isDestroyed()) return { reloaded: this.model(editor) }
				}
				return
			}
			throw new Error("Invalid settings action")
		})
		this.onSnapshot = snapshot => {
			for (const editor of this.editors.values()) {
				const plugin = snapshot.plugins.find(plugin => plugin.id === editor.id)
				if (plugin?.revision !== editor.revision || (editor.panel && !this.manager.executionEnabled(editor.id))) this.destroy(editor)
				else if (!editor.panel && !editor.window.webContents.isLoadingMainFrame()) {
					const signature = JSON.stringify([plugin.savedSettings, plugin.settings])
					if (signature !== editor.signature) {
						editor.signature = signature
						editor.window.webContents.send(channel, this.model(editor, plugin))
					}
				}
			}
		}
		manager.listeners.add(this.onSnapshot)
	}

	editorFor(contents) {
		return [...this.editors.values()].find(editor => editor.window?.webContents === contents)
	}

	owns(contents) {
		return !!this.editorFor(contents)
	}

	model(editor, plugin = this.manager.snapshot().plugins.find(plugin => plugin.id === editor.id)) {
		return {
			palette: editor.palette,
			name: plugin.displayName ?? plugin.name, version: plugin.version, locale: editor.locale, schema: plugin.settingsSchema,
			icon: plugin.icon && mediaUrl(plugin, plugin.icon),
			images: Object.fromEntries((plugin.images ?? []).map(image => [image.src, { url: mediaUrl(plugin, image.src), caption: image.caption }])),
			saved: plugin.savedSettings, applied: plugin.settings,
		}
	}

	updateTheme(owner, palette) {
		for (const editor of this.editors.values()) {
			if (editor.panel || editor.owner !== owner) continue
			editor.palette = palette
			if (!editor.window.webContents.isLoadingMainFrame()) editor.window.webContents.send(channel, this.model(editor))
		}
	}

	options() {
		return {
			width: 840, height: 570, minWidth: 360, minHeight: 330, show: false, autoHideMenuBar: true,
			webPreferences: { preload: this.preload, sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true },
		}
	}

	release(editor) {
		if (this.editors.get(editor.id) !== editor) return
		this.editors.delete(editor.id)
		this.manager.settingsEditors.delete(editor.id)
		if (!this.closing) void this.manager.updateEligible(editor.id).catch(error => { this.manager.updateError = error.message; this.manager.notify() })
	}

	destroy(editor) {
		if (editor.window && !editor.window.isDestroyed()) editor.window.destroy()
		else this.release(editor)
	}

	attach(editor, window) {
		editor.window = window
		window.removeMenu()
		window.webContents.setWindowOpenHandler(() => ({ action: "deny" }))
		window.webContents.on("will-navigate", event => {
			if (!editor.panel || event.url !== panelUrl || window.webContents.getURL() === panelUrl) event.preventDefault()
		})
		window.once("closed", () => this.release(editor))
		return window
	}

	openPanelWindow(sender, details) {
		if (details.url !== panelUrl) return
		const editor = [...this.editors.values()].find(item => item.panel && item.owner === sender.id && item.token === details.frameName && !item.window)
		if (!editor || !this.manager.executionEnabled(editor.id)) return { action: "deny" }
		return {
			action: "allow", overrideBrowserWindowOptions: this.options(),
			createWindow: options => {
				const window = this.attach(editor, new BrowserWindow(options))
				editor.loaded = new Promise((resolve, reject) => {
					window.webContents.once("did-finish-load", resolve)
					window.webContents.once("did-fail-load", (_event, _code, message) => reject(new Error(message)))
					window.once("closed", () => reject(new Error("The settings window closed")))
				})
				editor.loaded.catch(() => {})
				return window.webContents
			},
		}
	}

	async panelDocument(owner, token) {
		const editor = [...this.editors.values()].find(item => item.panel && item.owner === owner && item.token === token)
		if (!editor?.loaded) throw new Error("Unknown plugin panel")
		await editor.loaded
		if (editor.window.isDestroyed() || editor.window.webContents.getURL() !== panelUrl) throw new Error("Invalid plugin panel")
	}

	closeOwnedPanels(owner) {
		for (const editor of this.editors.values()) if (editor.panel && editor.owner === owner) this.destroy(editor)
	}

	async open(id, locale, owner, palette, launchPanel) {
		const language = typeof locale === "string" && locale ? locale : "en"
		const existing = this.editors.get(id)
		if (existing) {
			await existing.ready
			if (!existing.panel) {
				Object.assign(existing, { locale: language, owner, palette })
				if (!existing.window.webContents.isLoadingMainFrame()) existing.window.webContents.send(channel, this.model(existing))
			}
			if (existing.window.isMinimized()) existing.window.restore()
			existing.window.show()
			existing.window.focus()
			return
		}
		const plugin = this.manager.plugins.get(id)
		const panel = !plugin?.metadata?.settingsSchema?.length
		if (!plugin || (panel && (!launchPanel || !plugin.entries.renderer || !this.manager.executionEnabled(id)))) throw new Error("No configurable settings")
		const editor = { id, revision: plugin.revision, locale: language, owner, palette, panel }
		this.editors.set(id, editor)
		this.manager.settingsEditors.add(id)
		try {
			if (panel) {
				editor.token = randomUUID()
				editor.ready = launchPanel({ id, revision: editor.revision, token: editor.token, url: panelUrl, locale: language,
					name: plugin.name, displayName: plugin.metadata.displayName })
			} else {
				const window = this.attach(editor, new BrowserWindow(this.options()))
				editor.ready = window.loadURL(settingsUrl).then(async () => {
					if (await window.webContents.executeJavaScript("window.betterTutaSettingsReady") !== true) throw new Error("Plugin settings could not be initialized")
				})
			}
			await editor.ready
			editor.window.show()
		} catch (error) {
			this.destroy(editor)
			throw error
		}
	}

	async exportFile(parent) {
		this.manager.store.assertLoaded()
		const result = await dialog.showSaveDialog(...(parent ? [parent] : []), {
			defaultPath: "bettertuta-plugin-settings.json", filters: jsonFilter,
		})
		if (result.canceled) return false
		await atomicJson(result.filePath, this.manager.pluginSettings.export())
		return true
	}

	async confirmRemoval(id, remove) {
		const editor = this.editors.get(id)
		if (!editor || editor.panel) return remove()
		await editor.ready
		const { window } = editor
		const dirty = await window.webContents.executeJavaScript(`(() => {
			const form = document.getElementById("settings-form")
			form.inert = true
			return form.dataset.dirty === "true"
		})()`)
		try {
			if (dirty) {
				const text = (await dialogMessages(webContents.fromId(editor.owner))).settings
				const { response } = await dialog.showMessageBox(window, {
					type: "warning", message: text.discardOnRemove, buttons: [text.cancel, text.deletePlugin], defaultId: 0, cancelId: 0,
				})
				if (response !== 1) return null
			}
			return await remove()
		} finally {
			if (!window.isDestroyed()) await window.webContents.executeJavaScript('document.getElementById("settings-form").inert = false')
		}
	}

	async importFile(parent) {
		const result = await dialog.showOpenDialog(...(parent ? [parent] : []), { properties: ["openFile"], filters: jsonFilter })
		if (result.canceled) return false
		const { applied, skipped } = await this.manager.command("importSettingsData", JSON.parse(await fs.readFile(result.filePaths[0], "utf8")))
		return { applied, skipped }
	}

	close() {
		this.closing = true
		this.manager.listeners.delete(this.onSnapshot)
		ipcMain.removeHandler(channel)
		for (const editor of this.editors.values()) this.destroy(editor)
	}
}
