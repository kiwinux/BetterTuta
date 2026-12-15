const { contextBridge, ipcRenderer } = require("electron")
const channel = "bettertuta:settings-window"

if (location.href === "asset://app/bettertuta/SettingsWindow.html") contextBridge.exposeInMainWorld("pluginSettings", {
	read: () => ipcRenderer.invoke(channel, "read"),
	save: values => ipcRenderer.invoke(channel, "save", values),
	onUpdate: callback => { ipcRenderer.on(channel, (_event, model) => callback(model)) },
})
