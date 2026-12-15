const { contextBridge, ipcRenderer } = require("electron")

contextBridge.exposeInMainWorld("betterTutaHost", {
	request: async (method, data) => {
		const result = await ipcRenderer.invoke("bettertuta:request", method, data)
		if ("error" in result) throw new Error(result.error)
		return result.value
	},
	onUpdate: callback => {
		const handler = (_event, value) => callback(value)
		ipcRenderer.on("bettertuta:update", handler)
		return () => ipcRenderer.removeListener("bettertuta:update", handler)
	},
	onCall: callback => {
		const handler = (_event, value) => callback(value)
		ipcRenderer.on("bettertuta:call", handler)
		return () => ipcRenderer.removeListener("bettertuta:call", handler)
	},
})
