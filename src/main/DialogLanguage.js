import { BrowserWindow, WebContentsView } from "electron"
import { messagesFor } from "../i18n/index.js"

const appOrigin = "asset://app/"

async function profileLanguage() {
	const view = new WebContentsView({ webPreferences: { sandbox: true, contextIsolation: true } })
	try {
		await view.webContents.loadURL("data:text/html,", { baseURLForDataURL: appOrigin })
		return await view.webContents.executeJavaScript(`(() => {
			try {
				const code = JSON.parse(localStorage.getItem("tutanotaConfig"))?._language
				if (typeof code === "string" && code) return code
			} catch {}
			return navigator.language
		})()`)
	} finally {
		view.webContents.close()
	}
}

export async function dialogMessages(owner = BrowserWindow.getFocusedWindow()?.webContents) {
	const candidates = new Set([owner, ...BrowserWindow.getAllWindows().map(window => window.webContents)])
	for (const contents of candidates) {
		if (!contents || contents.isDestroyed() || contents.isLoadingMainFrame()) continue
		const url = contents.getURL()
		if (!url.startsWith(appOrigin) || url.startsWith(appOrigin + "bettertuta/")) continue
		const code = await contents.executeJavaScript("globalThis.BetterTuta?.languageCode").catch(() => null)
		if (typeof code === "string" && code) return messagesFor(code)
	}
	return messagesFor(await profileLanguage().catch(() => null))
}
