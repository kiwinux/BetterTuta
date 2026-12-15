import { managerIcon } from "./managerIcons.js"
export { managerIcon } from "./managerIcons.js"

export function getTutaControls(modules) {
	const { m } = modules.get("libs/mithril.js")
	const { lang } = modules.get("src/ui/utils/LanguageViewModel.ts")
	const { PrimaryButton, SecondaryButton } = modules.get("src/ui/base/buttons/VariantButtons.ts")
	const { Switch } = modules.get("src/ui/base/Switch.ts")
	const { IconButton } = modules.get("src/ui/base/IconButton.ts")
	const { BaseSearchBar } = modules.get("src/ui/base/BaseSearchBar.ts")
	const { FilterChip } = modules.get("src/ui/base/FilterChip.ts")
	const { createDropdown } = modules.get("src/ui/base/Dropdown.ts")
	return { m, lang, PrimaryButton, SecondaryButton, Switch, IconButton, BaseSearchBar, FilterChip, createDropdown }
}

export function element(tag, className, text) {
	const node = document.createElement(tag)
	if (className) node.className = className
	if (text) node.textContent = text
	return node
}

export function viewTemplate(source, text) {
	const template = document.createElement("template")
	template.innerHTML = source
	const root = template.content.firstElementChild
	for (const node of root.querySelectorAll("[data-i18n]")) node.textContent = text[node.dataset.i18n]
	for (const node of root.querySelectorAll("[data-icon]")) node.append(managerIcon(node.dataset.icon))
	return root
}

export function bindMenu(group, label, actions) {
	const trigger = group.querySelector("button")
	const popup = group.querySelector("[popover]")
	trigger.ariaLabel = trigger.title = popup.ariaLabel = label
	const anchor = "--bt-menu-" + crypto.randomUUID()
	trigger.style.anchorName = popup.style.positionAnchor = anchor
	trigger.popoverTargetElement = popup
	popup.id = anchor.slice(2)
	trigger.setAttribute("aria-controls", popup.id)
	const items = [...popup.querySelectorAll("[data-command]")]
	const sync = () => {
		for (const item of items) {
			const action = actions[item.dataset.command]
			if (action.checked) item.setAttribute("aria-checked", String(action.checked()))
			if (action.disabled) item.disabled = action.disabled()
		}
	}
	for (const item of items) {
		item.onclick = () => { popup.hidePopover(); actions[item.dataset.command].run() }
	}
	popup.onbeforetoggle = sync
	popup.ontoggle = () => {
		const opened = popup.matches(":popover-open")
		trigger.setAttribute("aria-expanded", String(opened))
		if (opened) items.find(item => !item.disabled)?.focus({ preventScroll: true })
	}
	trigger.onkeydown = event => {
		if (event.key !== "ArrowDown") return
		event.preventDefault()
		popup.showPopover()
	}
	popup.onkeydown = event => {
		const available = items.filter(item => !item.disabled)
		const index = available.indexOf(document.activeElement)
		const target = { ArrowDown: index + 1, ArrowUp: index - 1, Tab: index + (event.shiftKey ? -1 : 1), Home: 0, End: available.length - 1 }[event.key]
		if (target === undefined) return
		event.preventDefault()
		event.stopPropagation()
		available[(target + available.length) % available.length].focus()
	}
	return sync
}

export function transferLabel(job, text) {
	if (job.phase === "queued") return job.kind === "update" ? text.updateQueued : text.installQueued
	if (job.phase === "done") return job.deferred ? text.updateStaged : job.kind === "update" ? text.updateDone : text.installDone
	return job.kind === "update" ? text.updating : text.installing
}

export function assetUrl(plugin, relativePath) {
	const segments = relativePath.split("/").map(encodeURIComponent)
	return ["", "__bettertuta", "media", plugin.dataSource, encodeURIComponent(plugin.id), encodeURIComponent(plugin.revision), ...segments].join("/")
}
