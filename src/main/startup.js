import { app, dialog, protocol } from "electron"
import { dialogMessages } from "./DialogLanguage.js"
import { dialogNeedsReady } from "./StateConflictDialog.js"

const launchArgs = process.argv.slice(1)
protocol.registerSchemesAsPrivileged([{ scheme: "asset", privileges: { standard: true, supportFetchAPI: true, secure: true } }])

async function showStartupError(error) {
	await app.whenReady()
	const text = (await dialogMessages()).startup
	const { response } = await dialog.showMessageBox({
		type: "warning", title: text.title, message: text.message, detail: String(error.message ?? error),
		buttons: [text.safe, text.retry, text.quit], defaultId: 1, cancelId: 2,
	})
	if (response === 0 || response === 1) {
		const args = [...launchArgs]
		if (response === 0 && !args.includes("--bettertuta-safe-mode")) args.push("--bettertuta-safe-mode")
		app.relaunch({ args })
	}
	app.exit(0)
}

const mailHandlerTask = launchArgs.includes("-r") || launchArgs.includes("-u")
if (!mailHandlerTask && !app.requestSingleInstanceLock()) {
	app.exit(0)
} else {
	if (process.env.BETTERTUTA_UPDATE_FAILED === "1") {
		delete process.env.BETTERTUTA_UPDATE_FAILED
		void app.whenReady().then(async () => dialog.showMessageBox({
			type: "warning", message: (await dialogMessages()).appUpdate.restored,
		})).catch(console.warn)
	}
	const startup = import("./bootstrap.js").catch(error => {
		if (mailHandlerTask) { console.error(error); app.exit(1) }
		else void showStartupError(error).catch(reason => { console.error(reason); app.exit(1) })
	})
	await Promise.race([startup, dialogNeedsReady.promise])
}
