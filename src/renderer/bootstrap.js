import { ModuleRegistry } from "../runtime/ModuleRegistry.js"
import { PluginRuntime, pluginUrl } from "../runtime/PluginRuntime.js"
import { MessagePeer } from "../runtime/MessagePeer.js"
import { installWebLogging } from "../runtime/PluginLog.js"
import { openManager } from "./manager.js"
import { openCustomSettingsPanel } from "./CustomSettingsPanel.js"
import { applyPluginPalette, pluginPalette } from "./pluginTheme.js"
import { messagesFor, format, versionLabels, languageTag } from "../i18n/index.js"

const host = globalThis.betterTutaHost
if (host) {
	const modules = globalThis.__betterTutaRegistry = new ModuleRegistry()
	let snapshot = await host.request("connect", { context: "renderer", entry: "app.js" })
	const version = snapshot.transformVersion
	let palette
	const request = (method, data) => host.request(method, { ...data, ...(["openSettings", "openConsole"].includes(method) ? { palette } : {}), context: "renderer" })
	void modules.wait("src/applications/mail-app/mailLocator.ts").then(async ({ mailLocator }) => {
		await mailLocator.initialized
		const controller = mailLocator.themeController
		await controller.initialized
		const { isLightTheme } = modules.get("src/ui/theme.ts")
		controller.observableThemeId.map(() => {
			palette = pluginPalette(controller.getCurrentTheme(), isLightTheme())
			applyPluginPalette(palette)
			void request("settingsTheme", { palette }).catch(console.error)
		})
	}).catch(console.error)
	const runtime = new PluginRuntime({
		area: "renderer", modules, context: "renderer", request,
		load: (plugin, file) => import(pluginUrl(plugin, file)),
		report: (id, state, error, revision) => request("report", { id, state, error, revision, epoch: snapshot.logEpoch, time: Date.now() }),
	})
	const flushConsole = installWebLogging(runtime, () => snapshot)
	const workers = new Map()
	const originalWorker = window.Worker
	window.Worker = new Proxy(originalWorker, {
		construct(Target, args, newTarget) {
			const url = new URL(args[0], location.href)
			if (args[1]?.type !== "module" || url.origin !== location.origin) return Reflect.construct(Target, args, newTarget)
			url.searchParams.set("btv", version)
			const bootstrap = new URL(url)
			bootstrap.searchParams.set("bt-worker", "1")
			const worker = Reflect.construct(Target, [bootstrap.href, args[1]], newTarget)
			const context = "worker:" + crypto.randomUUID()
			const channel = new MessageChannel()
			const peer = new MessagePeer(channel.port1, async (method, value) => {
				if (method === "connect") return host.request("connect", { context, version, entry: url.pathname })
				return host.request(method, { ...value, context })
			})
			workers.set(context, peer)
			const send = worker.postMessage.bind(worker)
			const queued = []
			worker.postMessage = (...message) => queued.push(message)
			worker.addEventListener("message", event => {
				if (!event.data?.__betterTutaReady) return
				event.stopImmediatePropagation()
				worker.postMessage = send
				for (const message of queued) send(...message)
			})
			const terminate = worker.terminate.bind(worker)
			worker.terminate = () => {
				peer.close()
				workers.delete(context)
				void host.request("disconnect", { context })
				terminate()
			}
			send({ __betterTutaConnect: true, context }, [channel.port2])
			return worker
		},
	})
	const listeners = new Set()
	host.onUpdate(value => {
		snapshot = value
		void runtime.sync(value)
		for (const peer of workers.values()) void peer.request("sync", value).catch(console.error)
		for (const listener of listeners) listener(value)
	})
	host.onCall(async message => {
		try {
			let value
			if (message.operation === "openSettingsPanel") {
				await openCustomSettingsPanel(runtime, request, message.value)
			} else if (message.operation === "openConsole") {
				await request("openConsole", { locale: languageTag(globalThis.BetterTuta.languageCode) })
			} else if (message.context?.startsWith("worker:")) {
				const peer = workers.get(message.context)
				if (!peer) throw new Error("Worker disconnected")
				value = message.operation === "quiesce" ? await peer.request("quiesce", message.value) : await peer.request("call", message)
			} else if (message.operation === "quiesce") await runtime.quiesce(message.value)
			else value = await runtime.call(message.id, message.method, message.value)
			await host.request("reply", { token: message.token, value })
		} catch (error) {
			await host.request("reply", { token: message.token, error: String(error.message) })
		}
	})
	globalThis.BetterTuta = {
		modules, runtime, request, flushConsole, console: runtime.logger("console", null),
		get languageCode() { return modules.modules.get("src/ui/utils/LanguageViewModel.ts")?.lang.code },
		loadApplication: () => import("/app.js?btv=" + encodeURIComponent(version)),
		getSnapshot: () => snapshot,
		getVersionLabels: locale => versionLabels(locale, snapshot),
		version,
		subscribe: listener => { listeners.add(listener); return () => listeners.delete(listener) },
		openManager: (parent, language) => openManager(parent, globalThis.BetterTuta, language),
		reload: async () => {
			await runtime.close()
			const { WindowFacadeSingleton } = await modules.wait("src/applications/common/misc/WindowFacade.ts")
			await WindowFacadeSingleton.windowFacade.reload({ noAutoLogin: false })
		},
	}
	for (const key of Object.keys(localStorage)) if (key.startsWith("bettertuta.plugin.")) localStorage.removeItem(key)
	void runtime.sync(snapshot)
} else {
	globalThis.__betterTutaRegistry = new ModuleRegistry()
	globalThis.BetterTuta = { loadApplication: () => import(new URL("../app.js", import.meta.url).href) }
}
globalThis.BetterTuta.appUpdateText = (locale, key, values) => format(messagesFor(globalThis.BetterTuta.languageCode ?? locale).appUpdate[key], values)
