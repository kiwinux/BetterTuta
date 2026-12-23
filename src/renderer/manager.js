import { assetUrl, bindMenu, element, getTutaControls, managerIcon, transferLabel, viewTemplate } from "./managerControls.js"
import paneTemplate from "./managerPane.html" with { type: "text" }
import { format, languageTag, messagesFor } from "../i18n/index.js"
import { createPluginDetail } from "./pluginDetail.js"
import { localizedText, displayTitle, crashed } from "./pluginDetailContent.js"
import { createPluginRow } from "./pluginRow.js"
import styles from "./manager.css" with { type: "text" }

function installedGroup(plugin) {
	if (plugin.blocked || crashed(plugin)) return "unavailable"
	return plugin.enabled ? "enabled" : "disabled"
}

function matchesStatus(plugin, status, group) {
	switch (status) {
		case "enabled": return group === "enabled"
		case "off": return group === "disabled"
		case "unavailable": return group === "unavailable"
		case "installed": return plugin.installed
		case "notInstalled": return !plugin.installed
		case "updates": return plugin.updateAvailable
		case "deprecated": return plugin.deprecated
		case "disabled": return plugin.blocked === "incompatible" || plugin.blocked === "invalid" || crashed(plugin)
		case "security": return plugin.blocked === "security"
		default: return true
	}
}

function pendingMode(plugin) {
	const modes = [plugin.lifecyclePending, plugin.settingsPending]
	return modes.includes("restart") ? "restart" : modes.includes("reload") ? "reload" : null
}

function listRecords(state, tab, jobs) {
	const installed = new Map(state.plugins.map(plugin => [plugin.id, plugin]))
	const catalog = new Map(state.catalog.map(plugin => [plugin.id, plugin]))
	return [...(tab === "catalog" ? catalog : installed).values()].map(entry => {
		const local = installed.get(entry.id)
		const release = catalog.get(entry.id)
		return {
			...entry, dataSource: tab, installed: !!local, enabled: !!local?.enabled,
			installedVersion: local?.version, availableVersion: release?.version, catalogRevision: release?.revision,
			deprecated: !!(entry.deprecated || release?.deprecated), updateAvailable: !!local?.updateAvailable,
			job: jobs.get(entry.id), pendingUpdate: local?.pendingUpdate, pendingMode: local && pendingMode(local), safeMode: state.safeMode,
		}
	})
}

export function openManager(parent, runtime, language) {
	const locale = languageTag(language)
	const text = messagesFor(locale).manager
	const initial = runtime.getSnapshot()
	if (initial.stateUnavailable) {
		const pane = element("section", "bt-manager")
		pane.append(element("style", "", styles), element("h1", "", text.title), element("p", "", text.stateUnavailable), element("p", "", initial.error))
		parent.replaceChildren(pane)
		return () => pane.remove()
	}
	const ui = getTutaControls(runtime.modules)
	const { m, lang } = ui
	const root = viewTemplate(paneTemplate, text)
	const find = selector => root.querySelector(selector)
	root.prepend(element("style", "", styles))
	parent.replaceChildren(root)
	root.addEventListener("keydown", event => {
		const field = event.composedPath().find(node => node instanceof HTMLElement &&
			(node.matches("input, textarea, select") || node.isContentEditable))
		if (field) event.stopPropagation()
	})
	const install = find(".local-install")
	m.mount(install, { view: () => m(ui.PrimaryButton, {
		label: lang.makeTranslation("installLocalPlugin", text.install), icon: "Plus", width: "flex",
		onclick: () => command("pick"),
		oncreate: ({ dom }) => { dom.title = text.trust; dom.setAttribute("aria-description", text.trust) },
	}) })
	const pendingOperations = new Set()
	const updateAll = find(".update-all")
	m.mount(updateAll, { view() {
		const state = runtime.getSnapshot()
		return m(ui.SecondaryButton, {
			label: lang.makeTranslation("updateAllPlugins", text.updateAll), width: "flex",
			disabled: state.safeMode || !state.plugins.length || state.updatingAll || !!state.jobs.length || !!pendingOperations.size,
			onclick: () => command("catalogUpdateAll"),
		})
	} })
	let completedMessage = ""
	let toastTimer
	const menuActions = { restart: { run: () => command("restart") } }
	const operations = {
		catalogRefresh: [text.refreshingList, text.refreshedList],
		exportPlugins: [text.exportingZip, text.exportedZip], importPlugins: [text.importingZip, text.importedZip],
		exportSettings: [text.exportingSettings, text.exportedSettings], importSettings: [text.importingSettings, text.importedSettings],
	}
	for (const [method, [pending, completed]] of Object.entries(operations)) {
		menuActions[method] = { run: () => run(() => requestWithFeedback(method, undefined, pending, completed)), disabled: () => pendingOperations.size > 0 }
	}
	menuActions.autoUpdate = {
		checked: () => runtime.getSnapshot().autoUpdate,
		run: () => command("autoUpdate", { enabled: !runtime.getSnapshot().autoUpdate }),
	}
	menuActions.reloadWindow = { run: () => run(() => runtime.reload()) }
	menuActions.openConsole = { run: () => command("openConsole", { locale }) }
	const syncMenu = bindMenu(find(".menu-anchor"), text.menu, menuActions)
	let tab = "installed"
	const memory = { installed: { query: "", category: "", status: "" }, catalog: { query: "", category: "", status: "" } }
	const tabs = find(".tabs")
	tabs.ariaLabel = text.tabs
	const count = find(".count")
	const installedCounts = find(".installed-counts")
	const panel = find(".bt-tab-panel")
	panel.id = "bt-panel-" + crypto.randomUUID()
	const tabButtons = Object.fromEntries([...tabs.children].map(node => [node.dataset.tab, node]))
	for (const [id, node] of Object.entries(tabButtons)) {
		node.id = panel.id + "-" + id
		node.setAttribute("aria-controls", panel.id)
		node.onclick = () => changeTab(id)
		node.onkeydown = event => {
			if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return
			event.preventDefault()
			const next = event.key === "Home" ? "installed" : event.key === "End" ? "catalog" : id === "installed" ? "catalog" : "installed"
			changeTab(next)
			tabButtons[next].focus()
		}
	}
	find(".list-filters").ariaLabel = text.filtersLabel
	const searchHost = find(".search")
	const searchLabelId = panel.id + "-search"
	let search
	const filterChoices = { category: [], status: [] }
	m.mount(searchHost, { view() {
		const label = tab === "installed" ? text.searchInstalled : text.searchCatalog
		return [m("span", { id: searchLabelId, hidden: true }, label), m(ui.BaseSearchBar, {
			placeholder: label, text: memory[tab].query, busy: false,
			onInput: value => { memory[tab].query = value; render() },
			onClear: () => { memory[tab].query = ""; search.focus(); render() },
			onInputCreated: input => {
				search = input
				input.setAttribute("role", "searchbox")
				input.removeAttribute("aria-autocomplete")
				input.setAttribute("aria-labelledby", searchLabelId)
			},
		})]
	} })
	const filters = [...root.querySelectorAll("[data-filter]")]
	for (const host of filters) {
		const key = host.dataset.filter
		m.mount(host, { view() {
			const choices = filterChoices[key]
			if (!choices.length) return null
			const value = memory[tab][key]
			const label = choices.find(([id]) => id === value)[1]
			return m(ui.FilterChip, {
				label: lang.makeTranslation(key, label), selected: !!value, chevron: true,
				onClick: ui.createDropdown({ lazyButtons: () => choices.map(([id, name]) => ({
					label: lang.makeTranslation(key + "-" + id, name), selected: id === value,
					click: () => { memory[tab][key] = id; render() },
				})) }),
			})
		} })
	}
	const clear = find(".clear-filters")
	clear.onclick = () => {
		memory[tab].category = memory[tab].status = ""
		search.focus()
		render()
	}
	const source = find(".repo")
	const { catalogRepository: repository, localCatalog } = runtime.getSnapshot()
	if (repository) {
		const link = element("a", "", new URL(repository).pathname.slice(1))
		link.href = repository
		link.target = "_blank"
		link.rel = "noopener noreferrer"
		source.append(managerIcon("LogoGithub"), link)
	} else source.textContent = localCatalog ? text.localCatalog : text.catalog
	const notices = find(".bt-notices")
	const message = find(".bt-error")
	const pending = find(".bt-pending")
	const pendingNames = pending.querySelector("strong")
	const pendingMessage = pending.querySelector("span")
	const apply = pending.querySelector("button")
	apply.onclick = () => apply.dataset.mode === "restart" ? command("restart") : run(() => runtime.reload())
	const list = find(".bt-list")
	list.ariaLabel = text.listLabel
	const empty = element("li", "empty")
	const collapsed = new Set(["disabled", "unavailable"])
	const filteredCollapsed = new Set()
	let groupFilter = ""
	const groups = new Map(["enabled", "disabled", "unavailable"].map(key => {
		const section = element("li", "status-group")
		section.dataset.group = key
		const heading = element("h2")
		const button = element("button", "group-heading state-bg")
		button.type = "button"
		button.id = panel.id + "-heading-" + key
		const counter = element("span", "group-count")
		const chevron = managerIcon("ChevronDown")
		chevron.classList.add("group-chevron")
		button.append(chevron, element("span", "", text[key]), counter)
		const items = element("ul")
		items.id = panel.id + "-rows-" + key
		items.setAttribute("aria-labelledby", button.id)
		button.setAttribute("aria-controls", items.id)
		button.onclick = () => {
			const choices = groupFilter ? filteredCollapsed : collapsed
			if (items.hidden) choices.delete(key)
			else choices.add(key)
			items.hidden = choices.has(key)
			button.setAttribute("aria-expanded", String(!items.hidden))
		}
		heading.append(button)
		section.append(heading, items)
		return [key, { section, button, items, counter, position: 0, matches: 0 }]
	}))
	function mountList() {
		list.replaceChildren(...(tab === "installed" ? Array.from(groups.values(), group => group.section) : []), empty)
	}
	mountList()
	const versions = runtime.getVersionLabels(locale)
	find(".bettertuta-version").textContent = versions.betterTuta
	find(".tuta-version").textContent = versions.tuta
	const toast = find(".bt-job-toast")
	toast.onanimationend = event => {
		if (event.target === toast && toast.classList.contains("leaving") && event.animationName === "bt-toast-leave") toast.hidePopover()
	}
	const toastLabel = find(".toast-message")
	const toastCount = find(".toast-count")
	const progress = toast.querySelector("progress")
	progress.ariaLabel = text.progress

	let detailId
	let records = new Map()
	let mounted = true
	const rows = new Map()
	const detail = createPluginDetail(root, {
		locale, assetUrl, tutaVersion: runtime.getSnapshot().tutaVersion,
		onClose: () => { detailId = undefined },
		command, showSettings,
		onCompatibilityMode: (id, mode, source) => runtime.request("setCompatibilityMode", { id, mode, source }),
	})
	const rowActions = { text, locale, command, showDetail, showSettings, ui, tutaVersion: runtime.getSnapshot().tutaVersion }

	async function run(operation) {
		try { await operation(); message.textContent = ""; detail.setError("") }
		catch (error) {
			if (detailId) detail.setError(error.message)
			else message.textContent = error.message
		}
		if (mounted) render()
	}

	function command(method, data) {
		return run(async () => {
			const plugin = records.get(data?.id)
			if (method === "reload") {
				const prefix = displayTitle(plugin, locale) + " · "
				return requestWithFeedback(method, data, prefix + text.reloadingPlugin, prefix + text.reloadedPlugin)
			}
			let result
			try { result = await runtime.request(method, data) }
			catch (error) {
				if (method === "remove" && mounted) showCompletion(format(text.removeFailed, { name: plugin ? displayTitle(plugin, locale) : data.id }))
				throw error
			}
			if (!mounted || !result) return
			if (result.stateReloaded) { showCompletion(text.stateReloaded); return }
			let action
			if (method === "restart" && result.closeSettingsFirst) action = text.closeSettingsFirst
			if (method === "enable") action = data.enabled ? text.enabled : text.off
			if (method === "remove") action = text.removed
			if (method === "pick") action = text.installDone
			if (method === "catalogInstall") {
				const pending = result.plugins.find(item => item.id === data.id)?.pendingUpdate
				action = pending ? text.updateStaged : plugin?.installed ? text.updateDone : text.installDone
			}
			if (method === "catalogUpdateAll") {
				const summary = []
				if (result.updated) summary.push(text.updateDone + " (" + result.updated + ")")
				if (result.staged) summary.push(text.updateStaged + " (" + result.staged + ")")
				if (result.skipped) summary.push(text.updateSettingsOpen)
				action = summary.join(" · ") || text.noUpdates
			}
			if (action) showCompletion(plugin ? displayTitle(plugin, locale) + " · " + action : action)
		})
	}

	function beginFeedback() {
		clearTimeout(toastTimer)
		if (completedMessage) {
			const entrance = toast.getAnimations().find(animation => animation.animationName === "bt-toast-enter")
			if (entrance) {
				entrance.currentTime = 0
				entrance.play()
			}
		}
		completedMessage = ""
	}

	function showCompletion(label) {
		beginFeedback()
		completedMessage = label
		toastTimer = setTimeout(() => { completedMessage = ""; render() }, 3000)
	}

	async function requestWithFeedback(method, data, pending, completed) {
		beginFeedback()
		const operation = { pending }
		pendingOperations.add(operation)
		render()
		let result
		try {
			result = await runtime.request(method, data)
		} finally {
			pendingOperations.delete(operation)
		}
		if (result && mounted) {
			const label = result.stateReloaded ? text.stateReloaded : method === "importSettings" ? format(result.applied ? text.importedSettings : text.noSettingsApplied, result) : completed
			showCompletion(label)
		}
	}

	function changeTab(next) {
		if (tab === next) return
		tab = next
		for (const row of rows.values()) {
			row.dispose()
			row.node.remove()
		}
		rows.clear()
		mountList()
		list.scrollTop = 0
		render(m.redraw.sync)
		panel.dataset.tab = next
		if (next === "catalog" && runtime.getSnapshot().remoteCatalog) void run(() => runtime.request("catalogBrowse"))
	}

	function showDetail(id) {
		const plugin = records.get(id)
		if (!plugin) return
		detailId = id
		detail.show(plugin)
		if (tab === "catalog" && plugin.detailLoaded === false) void run(() => runtime.request("catalogDetail", { id }))
	}

	async function showSettings(id) {
		const plugin = records.get(id)
		try { await runtime.request("openSettings", { id, locale }) }
		catch (error) {
			runtime.runtime.logger(id, plugin.revision).error(error)
			if (!mounted) return
			showCompletion(text.settingsOpenFailed.replace("{name}", () => displayTitle(plugin, locale)))
			render()
		}
	}

	function render(redrawControls = m.redraw) {
		const state = runtime.getSnapshot()
		const installed = tab === "installed"
		count.textContent = String(state.plugins.length)
		installedCounts.hidden = !installed
		syncMenu()
		for (const [id, node] of Object.entries(tabButtons)) {
			node.setAttribute("aria-selected", String(tab === id))
			node.tabIndex = tab === id ? 0 : -1
		}
		panel.setAttribute("aria-labelledby", tabButtons[tab].id)
		source.hidden = installed
		const active = state.jobs.find(job => !job.total || job.completed < job.total)
		const jobs = new Map(state.jobs.map(job => [job.id, {
			...job, phase: job.total && job.completed >= job.total ? "done" : job.id === active?.id ? "active" : "queued",
		}]))
		const plugins = listRecords(state, tab, jobs)
		records = new Map(plugins.map(plugin => [plugin.id, plugin]))
		const selected = memory[tab]
		const categories = new Map(plugins.filter(plugin => plugin.category).map(plugin => [plugin.category, localizedText(plugin.categoryLabel, locale) || plugin.category]))
		filterChoices.category = [["", text.categories], ...[...categories].sort((a, b) => a[1].localeCompare(b[1], locale))]
		if (!categories.has(selected.category)) selected.category = ""
		const uniqueFilters = installed ? [["enabled", text.enabled], ["off", text.disabled]] : [["installed", text.alreadyInstalled], ["notInstalled", text.notInstalled]]
		const sharedFilters = ["updates", "deprecated", installed ? "unavailable" : "disabled", "security"].map(key => [key, text[key]])
		filterChoices.status = [["", text.statuses], ...uniqueFilters, ...sharedFilters]
		clear.hidden = !selected.category && !selected.status
		const query = selected.query.trim().toLocaleLowerCase(locale)
		if (installed) {
			const nextFilter = query || selected.category || selected.status ? JSON.stringify([query, selected.category, selected.status]) : ""
			if (nextFilter !== groupFilter) filteredCollapsed.clear()
			groupFilter = nextFilter
			for (const group of groups.values()) {
				group.position = 0
				group.matches = 0
			}
		}
		const focus = list.contains(document.activeElement) ? document.activeElement : null
		for (const [id, row] of rows) {
			if (records.has(id)) continue
			row.dispose()
			row.node.remove()
			rows.delete(id)
		}
		let matches = 0
		for (const [index, plugin] of plugins.entries()) {
			let row = rows.get(plugin.id)
			if (!row) { row = createPluginRow(plugin.id, tab, rowActions); rows.set(plugin.id, row) }
			const key = installed ? installedGroup(plugin) : null
			const group = groups.get(key)
			const container = group?.items ?? list
			const position = group ? group.position++ : index
			const next = container.children[position] ?? null
			if (next !== row.node) {
				if (row.node.isConnected) container.moveBefore(row.node, next)
				else container.insertBefore(row.node, next)
			}
			const instance = runtime.runtime.instances.get(plugin.id)?.instance
			plugin.configurable = !!(plugin.settingsSchema?.length || (plugin.enabled && typeof instance?.getSettingsPanel === "function"))
			row.update(plugin)
			const values = [displayTitle(plugin, locale), plugin.name, plugin.id, plugin.author, localizedText(plugin.summary, locale)]
			row.node.hidden = !!((query && !values.some(value => value?.toLocaleLowerCase(locale).includes(query))) ||
				(selected.category && selected.category !== plugin.category) || !matchesStatus(plugin, selected.status, key))
			if (!row.node.hidden) {
				matches++
				if (group) group.matches++
			}
		}
		if (installed) {
			installedCounts.textContent = format(text.installedCounts, { installed: plugins.length, enabled: groups.get("enabled").position })
			for (const [key, group] of groups) {
				group.counter.textContent = String(group.matches)
				group.section.hidden = group.matches === 0
				group.items.hidden = (groupFilter ? filteredCollapsed : collapsed).has(key)
				group.button.setAttribute("aria-expanded", String(!group.items.hidden))
			}
		}
		empty.hidden = matches > 0
		empty.textContent = plugins.length ? text.noMatches : installed ? text.empty : text.catalogEmpty
		if (focus && (!focus.isConnected || focus.closest("[hidden]"))) {
			const header = focus.closest(".status-group:not([hidden])")?.querySelector(".group-heading")
			const target = header ?? search
			target.focus({ preventScroll: true })
		}
		notices.replaceChildren()
		for (const notice of [state.error, state.catalogError && (state.remoteCatalog ? text.remoteCatalogUnavailable : text.catalogUnavailable) + " " + state.catalogError,
			state.blockListError && text.blockListUnavailable + " " + state.blockListError, state.safeMode && text.safeMode, state.transformVersion !== runtime.version && text.pending]) {
			if (notice) notices.append(element("p", "bt-notice nav-bg", notice))
		}
		const changed = state.plugins.filter(p => pendingMode(p))
		const security = state.securityRestartRequired || state.securityReloadVersions?.includes(runtime.version)
		pending.hidden = !changed.length && !security
		if (!pending.hidden) {
			const restart = state.securityRestartRequired || changed.some(p => pendingMode(p) === "restart")
			pendingNames.textContent = changed.map(p => {
				const name = displayTitle(p, locale)
				return p.pendingUpdate?.version ? name + " → v" + p.pendingUpdate.version.replace(/^v/i, "") : name
			}).join(", ")
			pendingMessage.textContent = security ? (restart ? text.securityRestart : text.securityReload) : (restart ? text.pendingRestart : text.pendingReload)
			apply.dataset.mode = restart ? "restart" : "reload"
			apply.textContent = restart ? text.restartAction : text.reloadAction
		}
		const job = jobs.get((active ?? state.jobs.at(-1))?.id)
		const pendingLabel = state.updatingAll && !job ? text.refreshingList : [...pendingOperations].at(-1)?.pending
		const label = pendingLabel || (!job && completedMessage)
		if (label) {
			progress.hidden = !pendingLabel
			toastLabel.textContent = label
			toastCount.textContent = ""
			progress.ariaLabel = label
			progress.removeAttribute("value")
		} else if (job) {
			progress.hidden = false
			toastLabel.textContent = (records.has(job.id) ? displayTitle(records.get(job.id), locale) : job.name) + " · " + transferLabel(job, text)
			toastCount.textContent = "(" + job.position + "/" + job.count + ")"
			if (job.total) {
				progress.max = job.total
				progress.value = job.completed
			} else progress.removeAttribute("value")
			progress.ariaLabel = text.progress
		}
		if (label || job) {
			toast.classList.remove("leaving")
			if (root.isConnected && !toast.matches(":popover-open")) toast.showPopover()
		} else if (toast.matches(":popover-open")) toast.classList.add("leaving")
		if (detailId) {
			const plugin = records.get(detailId)
			if (plugin) detail.update(plugin)
			else { detail.close(); search.focus() }
		}
		redrawControls()
	}

	const unsubscribe = runtime.subscribe(() => render())
	render()
	return () => {
		mounted = false
		clearTimeout(toastTimer)
		unsubscribe()
		for (const row of rows.values()) row.dispose()
		for (const host of [install, updateAll, searchHost, ...filters]) m.mount(host, null)
		detail.dispose()
		root.remove()
	}
}
