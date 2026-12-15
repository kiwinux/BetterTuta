import { isRecord, isText, isLocalizedText } from "./pluginMetadata.js"

const fields = plugin => (plugin.metadata?.settingsSchema ?? []).flatMap(category => category.fields)

function validValue(field, value) {
	switch (field.type) {
		case "boolean": return typeof value === "boolean"
		case "text": return typeof value === "string"
		case "number": return Number.isFinite(value)
		case "select": return field.choices.some(choice => choice.value === value)
		default: return false
	}
}

function validPreview(preview, definitions) {
	if (!isRecord(preview) || !Array.isArray(preview.images) || !preview.images.length) return false
	const field = definitions.find(field => field.key === preview.field)
	if (!field || !preview.images.every(image => isRecord(image) && validValue(field, image.value) && isText(image.src))) return false
	return new Set(preview.images.map(image => image.value)).size === preview.images.length
}

export function resolveSettingsPreviews(schema, images = []) {
	const sources = new Set(images.map(image => image.src))
	return schema.map(category => {
		if (!category.preview) return category
		const references = category.preview.images.map(image => {
			const src = image.src.replace(/^\.\//, "")
			if (!sources.has(src)) throw new Error("Settings preview must use a declared image")
			return { ...image, src }
		})
		return { ...category, preview: { ...category.preview, images: references } }
	})
}

export function isSettingsSchema(schema) {
	if (!Array.isArray(schema) || !schema.length) return false
	const categories = new Set()
	const keys = new Set()
	for (const category of schema) {
		if (!isRecord(category) || !isText(category.id) || categories.has(category.id) || !isLocalizedText(category.label)) return false
		if (!Array.isArray(category.fields) || !category.fields.length) return false
		categories.add(category.id)
		for (const field of category.fields) {
			if (!isRecord(field) || !isText(field.key) || keys.has(field.key) || !isLocalizedText(field.label)) return false
			if (field.apply !== undefined && !["live", "reload", "restart"].includes(field.apply)) return false
			if (field.type === "select") {
				if (!Array.isArray(field.choices) || !field.choices.length) return false
				if (!field.choices.every(choice => isRecord(choice) && isText(choice.value) && isLocalizedText(choice.label))) return false
				if (new Set(field.choices.map(choice => choice.value)).size !== field.choices.length) return false
			}
			if (!validValue(field, field.default)) return false
			keys.add(field.key)
		}
		if (Object.hasOwn(category, "preview") && !validPreview(category.preview, category.fields)) return false
	}
	return true
}

export class PluginSettings {
	constructor(store, plugins) {
		this.store = store
		this.plugins = plugins
		this.deferred = new Map()
	}

	snapshot(plugin, settings = this.store.state.settings) {
		const stored = settings[plugin.id] ?? {}
		const definitions = fields(plugin)
		if (!definitions.length) return { settings: stored, savedSettings: stored }
		const saved = { ...stored, ...Object.fromEntries(definitions.map(field => [
			field.key, Object.hasOwn(stored, field.key) && validValue(field, stored[field.key]) ? stored[field.key] : field.default,
		])) }
		const deferred = this.deferred.get(plugin.id)
		if (!deferred?.size) return { settings: saved, savedSettings: saved }
		const effective = { ...saved }
		let pending
		for (const field of definitions) {
			if (!deferred?.has(field.key) || !["reload", "restart"].includes(field.apply)) continue
			const previous = deferred.get(field.key)
			if (!validValue(field, previous) || previous === saved[field.key]) continue
			effective[field.key] = previous
			if (pending !== "restart") pending = field.apply
		}
		return { settings: effective, savedSettings: saved, settingsPending: pending }
	}

	plugin(id) {
		const plugin = this.plugins.get(id)
		if (!plugin) throw new Error("Plugin not found")
		return plugin
	}

	async save(id, values, revision) {
		const plugin = this.plugin(id)
		if (revision !== plugin.revision) throw new Error("Plugin changed. Reopen its settings.")
		if (!isRecord(values)) throw new Error("Invalid plugin settings")
		const known = new Set(fields(plugin).map(field => field.key))
		if (Object.keys(values).some(key => !known.has(key))) throw new Error("Unknown plugin setting")
		return this.write([[plugin, values]])
	}

	async set(id, key, value) {
		if (typeof key !== "string") throw new Error("Invalid settings target")
		return this.write([[this.plugin(id), { [key]: JSON.parse(JSON.stringify(value)) }]])
	}

	export() {
		const entries = []
		for (const plugin of this.plugins.values()) {
			const { savedSettings } = this.snapshot(plugin)
			if (Object.keys(savedSettings).length) entries.push([plugin.id, savedSettings])
		}
		return { format: "bettertuta-plugin-settings", settings: Object.fromEntries(entries) }
	}

	async import(backup) {
		if (backup?.format !== "bettertuta-plugin-settings" || !isRecord(backup.settings)) throw new Error("Invalid plugin settings backup")
		const changes = []
		for (const [id, values] of Object.entries(backup.settings)) {
			const plugin = this.plugins.get(id)
			if (!plugin) continue
			if (!isRecord(values)) throw new Error("Invalid settings for " + id)
			const defined = fields(plugin)
			const selected = defined.length
				? Object.fromEntries(defined.filter(field => Object.hasOwn(values, field.key)).map(field => [field.key, values[field.key]]))
				: values
			if (Object.keys(selected).length) changes.push([plugin, selected])
		}
		await this.write(changes)
		return { applied: changes.length, skipped: Object.keys(backup.settings).length - changes.length }
	}

	deferValues(deferred, plugin, values, effective) {
		const definitions = fields(plugin)
		const pending = new Map(deferred.get(plugin.id))
		for (const [key, value] of Object.entries(values)) {
			const field = definitions.find(field => field.key === key)
			if (field && !validValue(field, value)) throw new Error("Invalid setting " + plugin.id + "." + key)
			if (field?.apply && field.apply !== "live" && value !== effective[key]) pending.set(key, effective[key])
			else pending.delete(key)
		}
		if (pending.size) deferred.set(plugin.id, pending)
		else deferred.delete(plugin.id)
	}

	reload(previous) {
		for (const plugin of this.plugins.values()) {
			const before = this.snapshot(plugin, previous)
			const { savedSettings } = this.snapshot(plugin)
			const changed = Object.fromEntries(fields(plugin).filter(field => before.savedSettings[field.key] !== savedSettings[field.key])
				.map(field => [field.key, savedSettings[field.key]]))
			this.deferValues(this.deferred, plugin, changed, before.settings)
		}
	}

	async write(changes) {
		if (!changes.length) return
		let deferred
		await this.store.update(state => {
			deferred = new Map(this.deferred)
			for (const [plugin, values] of changes) {
				const current = this.plugin(plugin.id)
				if (current.revision !== plugin.revision) throw new Error("Plugin changed. Reopen its settings.")
				this.deferValues(deferred, current, values, this.snapshot(current).settings)
				state.settings[plugin.id] = { ...state.settings[plugin.id], ...JSON.parse(JSON.stringify(values)) }
			}
		})
		this.deferred = deferred
	}

	applyReload() {
		for (const [id, pending] of this.deferred) {
			const plugin = this.plugins.get(id)
			const restart = new Set(plugin ? fields(plugin).filter(field => field.apply === "restart").map(field => field.key) : [])
			for (const key of pending.keys()) if (!restart.has(key)) pending.delete(key)
			if (!pending.size) this.deferred.delete(id)
		}
	}

	forget(id) {
		this.deferred.delete(id)
	}
}
