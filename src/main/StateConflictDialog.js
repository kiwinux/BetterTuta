import { app, BrowserWindow, dialog } from "electron"
import { dialogMessages } from "./DialogLanguage.js"

export const dialogNeedsReady = Promise.withResolvers()

export async function chooseStateChange() {
	if (!app.isReady()) {
		dialogNeedsReady.resolve()
		await app.whenReady()
	}
	const parent = BrowserWindow.getFocusedWindow()
	const text = (await dialogMessages(parent?.webContents)).stateConflict
	const { response } = await dialog.showMessageBox(...(parent && !parent.isDestroyed() ? [parent] : []), {
		type: "warning", title: text.title, message: text.message,
		buttons: [text.reload, text.apply], defaultId: 0, cancelId: 0,
	})
	return response === 1 ? "apply" : "reload"
}
