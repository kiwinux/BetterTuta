import { ModuleRegistry } from "../runtime/ModuleRegistry.js"
import { PluginRuntime, pluginUrl } from "../runtime/PluginRuntime.js"
import { MessagePeer } from "../runtime/MessagePeer.js"
import { installWebLogging } from "../runtime/PluginLog.js"

globalThis.__betterTutaRegistry = new ModuleRegistry()
const connection = new Promise(resolve => {
	const listener = event => {
		if (!event.data?.__betterTutaConnect) return
		event.stopImmediatePropagation()
		self.removeEventListener("message", listener)
		resolve({ port: event.ports[0], context: event.data.context })
	}
	self.addEventListener("message", listener)
})
const { port, context } = await connection
let runtime, snapshot
const peer = new MessagePeer(port, (method, value) => {
	if (method === "sync") { snapshot = value; return runtime?.sync(value) }
	if (method === "quiesce") return runtime.quiesce(value)
	if (method === "call") return runtime.call(value.id, value.method, value.value)
	throw new Error("Unknown worker request")
})
const connected = await peer.request("connect")
snapshot ??= connected
runtime = new PluginRuntime({
	area: "worker", context, modules: globalThis.__betterTutaRegistry,
	request: (method, data) => peer.request(method, data),
	load: (plugin, file) => import(pluginUrl(plugin, file)),
	report: (id, state, error, revision) => peer.request("report", { id, state, error, revision, epoch: snapshot.logEpoch, time: Date.now() }),
})
installWebLogging(runtime, () => snapshot)
globalThis.BetterTuta = { modules: globalThis.__betterTutaRegistry, runtime }
void runtime.sync(snapshot)
const entry = new URL(self.location.href)
entry.searchParams.delete("bt-worker")
await import(entry.href)
self.postMessage({ __betterTutaReady: true })
