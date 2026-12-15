import { localizedText, messagesFor } from "../i18n/index.js"
import { applyPluginPalette } from "./pluginTheme.js"

const form = document.getElementById("settings-form")
const nav = form.querySelector("nav")
const main = form.querySelector("main")
const save = document.getElementById("save-settings")
const cancel = document.getElementById("cancel-settings")
const status = document.getElementById("setting-impact")
const error = document.querySelector("[role=alert]")
const controls = new Map()
const drafts = new Map()
const previews = []
let model
let language

function localized(value) {
	return localizedText(value, model.locale)
}

function notice() {
	form.dataset.dirty = String(drafts.size > 0)
	let valid = true
	const modes = new Set()
	for (const [key, { field, input, impact }] of controls) {
		input.setAttribute("aria-invalid", String(!input.validity.valid))
		if (!drafts.has(key)) {
			impact.textContent = ""
			continue
		}
		valid &&= input.validity.valid
		const mode = drafts.get(key) === model.applied[key] ? "live" : field.apply ?? "live"
		modes.add(mode)
		impact.textContent = language[mode]
	}
	const strongest = ["restart", "reload"].find(mode => modes.has(mode))
	status.textContent = strongest ? language[strongest] : ""
	form.classList.toggle("mixed-impact", modes.size > 1)
	save.disabled = !drafts.size || !valid
	for (const { spec, heading, figure, image, caption } of previews) {
		const value = drafts.has(spec.field) ? drafts.get(spec.field) : model.saved[spec.field]
		const selected = spec.images.find(entry => entry.value === value)
		const media = selected && model.images[selected.src]
		heading.hidden = figure.hidden = !media
		if (media && image.getAttribute("src") !== media.url) {
			image.src = media.url
			caption.textContent = media.caption ? localized(media.caption) : ""
			image.alt = caption.textContent ? "" : language.preview
		}
	}
}

function renderField(field) {
	const row = document.createElement("label")
	row.className = "setting-row"
	const name = localized(field.label)
	const caption = document.createElement("span")
	const label = document.createElement("span")
	label.className = "field-label"
	label.textContent = name
	const impact = document.createElement("small")
	caption.append(label, impact)
	const input = document.createElement(field.type === "select" ? "select" : "input")
	input.ariaLabel = name
	if (field.type === "select") {
		for (const choice of field.choices) input.add(new Option(localized(choice.label), choice.value))
	} else {
		input.type = field.type === "boolean" ? "checkbox" : field.type
		if (field.type === "boolean") {
			input.setAttribute("role", "switch")
			input.onkeydown = event => {
				if (event.key === "Enter") {
					event.preventDefault()
					input.click()
				}
			}
		}
		if (field.type === "number") {
			input.required = true
			input.step = "any"
		}
	}
	input.name = field.key
	input.oninput = () => {
		const value = field.type === "boolean" ? input.checked : field.type === "number" ? input.valueAsNumber : input.value
		if (value === model.saved[field.key]) drafts.delete(field.key)
		else drafts.set(field.key, value)
		error.hidden = true
		notice()
	}
	controls.set(field.key, { field, input, impact })
	row.append(caption, input)
	return row
}

function buildWindow() {
	language = messagesFor(model.locale).settings
	document.documentElement.lang = model.locale
	const name = localized(model.name)
	const title = name + " " + language.title
	document.title = title + " — Tuta Desktop"
	document.getElementById("settings-title").textContent = title
	form.querySelector(".settings-version").textContent = model.version ? model.version.replace(/^v?/i, "v") : ""
	const icon = form.querySelector(".plugin-icon")
	icon.replaceChildren()
	if (model.icon) {
		const image = new Image()
		image.alt = ""
		image.onload = () => icon.replaceChildren(image)
		image.src = model.icon
	}
	cancel.textContent = language.cancel
	save.textContent = language.save
	nav.ariaLabel = language.categories
	for (const category of model.schema) {
		const title = localized(category.label)
		const button = document.createElement("button")
		button.type = "button"
		button.dataset.category = category.id
		button.textContent = title
		const section = document.createElement("section")
		section.dataset.category = category.id
		const heading = document.createElement("h2")
		heading.textContent = title
		section.append(heading, ...category.fields.map(renderField))
		if (category.preview) {
			const figure = document.createElement("figure")
			figure.className = "settings-preview"
			const heading = document.createElement("h3")
			heading.className = "preview-heading"
			heading.textContent = language.preview
			const image = document.createElement("img")
			const caption = document.createElement("figcaption")
			figure.append(image, caption)
			previews.push({ spec: category.preview, heading, figure, image, caption })
			section.append(heading, figure)
		}
		button.onclick = () => {
			for (const child of nav.children) child.setAttribute("aria-current", String(child === button))
			for (const child of main.children) child.hidden = child !== section
		}
		nav.append(button)
		main.append(section)
	}
	nav.firstElementChild.click()
}

function refresh(next) {
	applyPluginPalette(next.palette)
	const rebuild = !model || model.locale !== next.locale
	model = next
	if (rebuild) {
		const selected = [...nav.children].findIndex(button => button.getAttribute("aria-current") === "true")
		nav.replaceChildren()
		main.replaceChildren()
		controls.clear()
		previews.length = 0
		buildWindow()
		if (selected > 0) nav.children[selected]?.click()
	}
	for (const [key, { input, field }] of controls) {
		if (drafts.get(key) === model.saved[key]) drafts.delete(key)
		if (!rebuild && drafts.has(key)) continue
		const value = drafts.has(key) ? drafts.get(key) : model.saved[key]
		if (field.type === "boolean") input.checked = value
		else input.value = value
	}
	notice()
}

function showError(reason) {
	error.textContent = reason.message
	error.hidden = false
}

cancel.onclick = () => window.close()
form.onsubmit = async event => {
	event.preventDefault()
	if (save.disabled || form.inert) return
	form.inert = true
	try {
		const result = await window.pluginSettings.save(Object.fromEntries(drafts))
		if (result?.reloaded) {
			drafts.clear()
			refresh(result.reloaded)
			form.inert = false
			return
		}
		window.close()
	} catch (reason) {
		showError(reason)
		form.inert = false
	}
}

window.pluginSettings.onUpdate(refresh)
window.betterTutaSettingsReady = window.pluginSettings.read().then(next => {
	refresh(next)
	return true
}).catch(error => { console.error(error); return false })
