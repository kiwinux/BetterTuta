const { contextBridge, ipcRenderer } = require("electron")
const channel = "bettertuta:console-window"
if (location.href === "asset://app/bettertuta/ConsoleWindow.html") contextBridge.exposeInMainWorld("pluginConsoleWindow", {
	read: after => ipcRenderer.invoke(channel, "read", after),
	clear: () => ipcRenderer.invoke(channel, "clear"),
	store: enabled => ipcRenderer.invoke(channel, "store", enabled),
	evaluate: input => ipcRenderer.invoke(channel, "evaluate", input),
	inspect: (group, ref, offset) => ipcRenderer.invoke(channel, "inspect", { group, ref, offset }),
	release: group => ipcRenderer.invoke(channel, "release", group),
	onUpdate: callback => { ipcRenderer.on(channel, () => callback()) },
})
