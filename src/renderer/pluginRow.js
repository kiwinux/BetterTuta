import { assetUrl, bindMenu, managerIcon, transferLabel, viewTemplate } from "./managerControls.js"
import { compatibilityWarning, displayTitle, localizedText, crashed, canTogglePlugin } from "./pluginDetailContent.js"
import rowTemplate from "./pluginRow.html" with { type: "text" }

function versionLabel(version) {
	return version && (version.startsWith("v") ? version : "v" + version)
}

export function createPluginRow(id, tab, { text, locale, command, showDetail, showSettings, tutaVersion, ui }) {
	const { m, lang, PrimaryButton, SecondaryButton, IconButton, Switch } = ui
	const installedTab = tab === "installed"
	const node = viewTemplate(rowTemplate, text)
	node.dataset.id = id
	const find = selector => node.querySelector(selector)
	const metadata = find(".metadata")
	const warning = find(".compatibility-warning")
	const initial = find(".plugin-icon > span")
	const image = find(".plugin-icon img")
	image.onerror = () => { image.hidden = true; initial.hidden = false }
	const title = find(".title-link")
	const nameLabel = title.firstElementChild
	title.onclick = () => showDetail(id)
	const summary = find(".summary")
	const summaryText = find(".summary-text")
	const version = find(".version")
	const badge = find(".deprecated")
	const reason = find(".status-reason")
	const transfer = find(".row-progress")
	const progress = transfer.querySelector("progress")
	const installedLabel = find(".installed-state")
	const installedText = installedLabel.lastElementChild
	const controls = find(".row-controls")
	const options = find(".row-options")
	options.hidden = !installedTab
	let current
	let menuLabel
	const menu = options.querySelector("button")
	if (installedTab) bindMenu(options, text.more, {
		details: { run: () => showDetail(id) },
		reload: { run: () => command("reload", { id }), disabled: () => !!current.blocked },
		remove: { run: () => command("remove", { id }), disabled: () => current.removable === false },
	})
	m.mount(controls, { view() {
		if (!current) return null
		const name = displayTitle(current, locale)
		const installLabel = current.updateAvailable ? "update" : "installCatalog"
		const toggleLabel = text.toggleFor.replace("{name}", name)
		return [
			!current.job && (!current.installed || current.updateAvailable) && m(current.installed ? SecondaryButton : PrimaryButton, {
				label: lang.makeTranslation(installLabel, text[installLabel]), size: "sm", width: "flex",
				disabled: !current.updateAvailable && !!current.blocked, onclick: () => command("catalogInstall", { id }),
			}),
			installedTab && current.configurable && m(IconButton, {
				label: lang.makeTranslation("pluginSettings", text.settingsFor.replace("{name}", name)),
				icon: "GearWheelFilled", click: () => showSettings(id),
			}),
			installedTab && m(Switch, {
				checked: !!current.enabled && canTogglePlugin(current), disabled: !!current.job || !!current.blocked,
				ariaLabel: reason.hidden ? toggleLabel : toggleLabel + " · " + reason.textContent,
				onclick: enabled => command(enabled && current.enabled ? "reload" : "enable", { id, enabled }),
			}),
		]
	} })

	function update(plugin) {
		current = plugin
		const name = displayTitle(plugin, locale)
		nameLabel.textContent = name
		title.title = name
		const src = plugin.embeddedIcon || (plugin.icon && assetUrl(plugin, plugin.icon))
		if (src && image.getAttribute("src") !== src) {
			image.src = src
			image.hidden = false
			initial.hidden = true
		} else if (!src) {
			image.removeAttribute("src")
			image.hidden = true
			initial.hidden = false
		}
		summaryText.textContent = localizedText(plugin.summary, locale)
		const error = crashed(plugin)
		const blocked = plugin.blocked
		const securityBlocked = blocked === "security"
		node.classList.toggle("disabled", !!blocked || error)
		node.classList.toggle("security", securityBlocked)
		badge.hidden = !plugin.deprecated
		const shownVersion = plugin.updateAvailable
			? versionLabel(plugin.installedVersion) + " → " + versionLabel(plugin.availableVersion) : versionLabel(plugin.version)
		const versionInfo = [!installedTab && plugin.author, shownVersion].filter(Boolean).join(" · ")
		version.textContent = versionInfo
		summary.hidden = !summary.textContent
		summary.title = summary.textContent
		const compatibility = compatibilityWarning(plugin, tutaVersion, text)
		warning.textContent = installedTab ? compatibility : compatibility && !blocked ? text.incompatible : ""
		warning.hidden = !warning.textContent
		const incompatibleMessage = !installedTab ? text.incompatible : compatibility ? text.mismatchBlocked : text.incompatibleMessage
		const securityMessage = installedTab ? text.securityMessage : text.installBlockedMessage
		const message = blocked === "invalid" ? text.invalidMessage : securityBlocked ? securityMessage : blocked === "incompatible" ? incompatibleMessage : error ? text.crashMessage : ""
		reason.hidden = !message
		if (reason.textContent !== message) reason.replaceChildren(managerIcon(securityBlocked ? "ShieldOutline" : "StopOutline"), message)
		metadata.title = [versionInfo, !badge.hidden && text.deprecated, message, compatibility].filter(Boolean).join(" · ")
		if (installedTab && menuLabel !== name) {
			menuLabel = name
			menu.ariaLabel = menu.title = text.optionsFor.replace("{name}", name)
		}
		menu.disabled = !!plugin.job
		transfer.hidden = !plugin.job
		if (plugin.job) {
			transfer.dataset.phase = plugin.job.phase
			transfer.firstElementChild.textContent = transferLabel(plugin.job, text)
			progress.ariaLabel = name + " · " + text.progress
			progress.max = plugin.job.total || 1
			progress.value = plugin.job.completed
		}
		installedLabel.hidden = installedTab || !plugin.installed || plugin.updateAvailable || !!plugin.job
		installedText.textContent = plugin.pendingUpdate ? text.updateStaged : text.alreadyInstalled
	}
	return { node, update, dispose: () => m.mount(controls, null) }
}
