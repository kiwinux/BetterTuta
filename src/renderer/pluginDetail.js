import styles from "./pluginDetail.css" with { type: "text" }
import layout from "./pluginDetail.html" with { type: "text" }
import { format, messagesFor } from "../i18n/index.js"
import { managerIcon, transferLabel, viewTemplate } from "./managerControls.js"
import { permissionCategories } from "./pluginPermissions.js"
import { privacySection } from "./pluginPrivacy.js"
import { localizedText, displayTitle, crashed, canTogglePlugin, element, button, disclosure, section, markdown, externalLink, field, gallery, overview, additionalInfo, sortedCompatibility, compatibilityLabel, compatibilityWarning } from "./pluginDetailContent.js"

export { localizedText }

function permissionList(plugin, locale) {
	const { detail, permissions: labels } = messagesFor(locale)
	const declared = new Set(plugin.permissions)
	const permissions = section(detail.permissions)
	permissions.className = "permission"
	const groups = element("div", "", "permission-groups")
	for (const category of permissionCategories) {
		const list = element("ul")
		for (const item of category.items) {
			const prefix = category.id + "." + item.id + "."
			const actions = item.actions.filter(action => declared.has(prefix + action.id))
			if (!actions.length) continue
			const row = element("li")
			row.append(element(actions.some(action => action.sensitive) ? "strong" : "span", labels.items[item.id]), detail.itemSeparator)
			const reasons = []
			for (const [index, action] of actions.entries()) {
				if (index) row.append(" / ")
				row.append(element(action.sensitive ? "strong" : "span", labels.actions[action.label]))
				const reason = localizedText(plugin.permissionReasons?.[prefix + action.id], locale)
				if (reason) reasons.push(element("p", actions.length > 1 ? labels.actions[action.label] + " — " + reason : reason))
			}
			row.append(...reasons)
			list.append(row)
		}
		if (list.childElementCount) {
			const group = element("section", "", "permission-group")
			const heading = element("h4")
			heading.append(managerIcon(category.icon), labels.groups[category.id])
			group.append(heading, list)
			groups.append(group)
		}
	}
	permissions.append(groups)
	return groups.childElementCount ? permissions : null
}

function noticeType(plugin) {
	const blocked = plugin.blocked ?? (plugin.securityAdvisory ? "security" : plugin.incompatible ? "incompatible" : "")
	if (blocked) return blocked
	if (crashed(plugin)) return "crash"
	if (plugin.deprecated) return "deprecated"
	return ""
}

export function createPluginDetail(parent, { language, locale = language, onClose, command, showSettings, onCompatibilityMode, assetUrl, tutaVersion }) {
	const messages = messagesFor(locale)
	const text = { ...messages.manager, ...messages.detail }
	const style = element("style", styles)
	const dialog = viewTemplate(layout, text)
	const title = dialog.querySelector("h2")
	title.id = "bt-detail-title-" + crypto.randomUUID()
	dialog.setAttribute("aria-labelledby", title.id)
	const author = dialog.querySelector(".author")
	const dismiss = dialog.querySelector(".close-detail")
	dismiss.setAttribute("aria-label", text.dismiss)
	dismiss.onclick = () => dialog.close()
	const body = dialog.querySelector(".detail-scroll")
	const metadata = element("div")
	const warning = element("p", "", "compatibility-warning")
	const policy = element("section", "", "compatibility-policy")
	const modeLabel = element("label", text.versionMismatchSetting)
	const modeInput = element("select")
	const ignoreOption = new Option(text.ignoreMismatch, "warn")
	const blockOption = new Option(text.blockMismatch, "strict")
	modeInput.add(ignoreOption)
	modeInput.add(blockOption)
	modeInput.disabled = !onCompatibilityMode
	modeLabel.append(modeInput)
	const failure = element("p")
	failure.setAttribute("role", "alert")
	policy.append(modeLabel, failure)
	const notice = element("aside")
	const noticeBody = element("div", "", "notice-body")
	const noticeTitle = element("strong")
	const noticeMessage = element("span")
	const more = element("details", "", "notice-more")
	const moreSummary = element("summary")
	moreSummary.append(disclosure(text.more, text.collapse))
	const noticeContent = element("div", "", "notice-content markdown")
	more.append(moreSummary, noticeContent)
	const retry = button(text.retry, () => command(selected.enabled ? "reload" : "enable", { id: selected.id, enabled: true }))
	noticeBody.append(noticeTitle, " ", noticeMessage, more, retry)
	const contexts = element("details", "", "runtime-details")
	const runtimeTitle = element("summary", text.contexts)
	const state = element("span")
	const identifier = element("code")
	const reports = element("dl")
	contexts.append(runtimeTitle, reports)
	body.append(notice, warning, metadata, policy, contexts)
	const footer = dialog.querySelector(".detail-footer")
	const actions = Object.fromEntries([...footer.querySelectorAll("[data-action]")].map(node => [node.dataset.action, node]))
	const actionError = footer.querySelector(".action-error")
	actions.close.onclick = () => dialog.close()
	actions.folder.onclick = () => command("openPluginFolder", { id: selected.id })
	actions.settings.onclick = () => showSettings(selected.id)
	actions.toggle.onclick = () => changeInstallation("enable", { enabled: !selected.enabled })
	actions.remove.onclick = () => changeInstallation("remove")
	actions.install.onclick = () => command("catalogInstall", { id: selected.id })
	dialog.onclose = () => {
		if (dialog.open) return
		dialog.querySelector(".privacy-dialog[open]")?.close()
		onClose()
	}
	parent.append(style, dialog)

	let selected
	let changingId
	let contentKey
	let noticeKey
	async function changeInstallation(method, data) {
		const id = selected.id
		changingId = id
		updateActions(selected)
		try { await command(method, { id, ...data }) }
		finally {
			if (changingId === id) changingId = undefined
			updateActions(selected)
		}
	}
	const syncPolicy = plugin => {
		const strictDefault = plugin.defaultStrictCompatibility === true
		ignoreOption.text = text.ignoreMismatch + (strictDefault ? "" : text.defaultSuffix)
		blockOption.text = text.blockMismatch + (strictDefault ? text.defaultSuffix : "")
		modeInput.value = (plugin.effectiveStrictCompatibility ?? strictDefault) ? "strict" : "warn"
	}
	modeInput.onchange = async () => {
		const id = selected.id
		failure.textContent = ""
		try { await onCompatibilityMode(id, modeInput.value, selected.dataSource) }
		catch (error) {
			if (selected.id === id) {
				syncPolicy(selected)
				failure.textContent = error.message
			}
		}
	}

	const updateNotice = (plugin, kind, errors) => {
		notice.hidden = !kind
		if (!kind) return
		const severity = ["incompatible", "crash", "invalid"].includes(kind) ? "disabled" : kind
		notice.className = "detail-notice " + (kind === "incompatible" ? kind : severity)
		retry.hidden = kind !== "crash" || !plugin.installed
		retry.disabled = !!plugin.job
		const key = JSON.stringify([contentKey, kind, errors, plugin.securityAdvisory, plugin.compatible, plugin.versionMismatch, plugin.latestSupported])
		if (noticeKey === key) return
		noticeKey = key
		notice.replaceChildren(managerIcon(severity === "security" ? "ShieldOutline" : severity === "deprecated" ? "ClockOutlines" : "StopOutline"), noticeBody)
		noticeTitle.textContent = text[severity]
		let message = text[kind + "Message"]
		if (kind === "incompatible" && !warning.hidden) message = text.mismatchBlocked
		if (kind === "security" && plugin.dataSource === "catalog") message = text.installBlockedMessage
		noticeMessage.textContent = message
		more.open = false
		noticeContent.replaceChildren()
		if (kind === "security") {
			noticeContent.append(markdown(localizedText(plugin.securityAdvisory?.reason, locale) || text.securityDefault))
			if (plugin.securityAdvisory?.url) noticeContent.append(externalLink(plugin.securityAdvisory.url, text.advisory))
		} else if (kind === "incompatible") {
			if (tutaVersion) {
				const current = element("p")
				current.append(element("strong", text.currentVersion + ":"), " v" + tutaVersion.replace(/^v/, ""))
				noticeContent.append(current)
			}
			if (plugin.compatible) {
				const versions = element("ul", "", "notes")
				for (const rule of sortedCompatibility(plugin.compatible)) versions.append(element("li", compatibilityLabel(rule, text)))
				if (!versions.childElementCount) versions.append(element("li", text.noVersions))
				noticeContent.append(element("strong", plugin.version ? format(text.supported, { version: "v" + plugin.version.replace(/^v/, "") }) : text.compatible), versions)
			}
		} else if (kind === "crash" || kind === "invalid") {
			const log = element("pre")
			log.append(element("code", errors.join("\n\n") || text.noLog))
			noticeContent.append(log)
		}
		more.hidden = !noticeContent.childElementCount
	}

	const update = plugin => {
		if (!plugin) {
			if (dialog.open) dialog.close()
			return
		}
		if (selected?.id !== plugin.id) failure.textContent = ""
		selected = plugin
		syncPolicy(plugin)
		warning.textContent = compatibilityWarning(plugin, tutaVersion, text)
		warning.hidden = !warning.textContent
		const key = JSON.stringify([plugin.id, plugin.dataSource, plugin.revision, plugin.catalogRevision, plugin.version, plugin.compatible,
			plugin.installed, plugin.installedVersion, plugin.updateAvailable, plugin.availableVersion, plugin.detailLoaded])
		if (contentKey !== key) {
			contentKey = key
			title.textContent = displayTitle(plugin, locale)
			author.replaceChildren()
			if (plugin.author && plugin.profile) {
				const link = externalLink(plugin.profile, plugin.author)
				link.className = "author-link"
				link.ariaLabel = format(text.profile, { name: plugin.author })
				author.append(link)
			} else if (plugin.author) author.append(plugin.author)
			author.hidden = !plugin.author
			metadata.replaceChildren()
			const summary = localizedText(plugin.summary, locale)
			const hasGallery = plugin.images?.length && assetUrl
			if (hasGallery) {
				if (summary) metadata.append(element("p", summary, "intro"))
				metadata.append(gallery(plugin, text, locale, assetUrl))
			}
			const about = overview(plugin, text, locale, summary)
			if (about) metadata.append(about)
			if (plugin.privacy) metadata.append(privacySection(plugin, locale, text))
			const permissions = permissionList(plugin, locale)
			if (permissions) metadata.append(permissions)
			const info = additionalInfo(plugin, text, locale, tutaVersion)
			if (info) metadata.append(info)
			identifier.textContent = plugin.id
			contexts.open = false
			contexts.hidden = plugin.dataSource !== "installed"
		}
		state.textContent = plugin.enabled ? text.enabled : text.off
		const message = plugin.packageError || plugin.error
		const errors = message ? [message] : []
		const rows = []
		for (const context of plugin.contexts ?? []) {
			if (!context.state && !context.error) continue
			const area = text[context.area] ?? context.area
			const status = text.runtimeStates?.[context.state] ?? context.state
			const row = field(area, status)
			if (context.id !== context.area) row.lastElementChild.append(element("small", context.id))
			rows.push(row)
			if (context.error) errors.push(context.id + "\n" + context.error)
		}
		reports.replaceChildren(field(text.id, identifier), field(text.status, state), ...rows)
		const kind = noticeType(plugin)
		updateNotice(plugin, kind, errors)
		updateActions(plugin)
	}

	function updateActions(plugin) {
		const installedView = plugin.dataSource === "installed" && plugin.installed
		const busy = !!plugin.job || changingId === plugin.id
		actions.folder.hidden = actions.toggle.hidden = actions.remove.hidden = !installedView
		actions.settings.hidden = !installedView || !plugin.configurable
		actions.settings.disabled = busy
		actions.remove.disabled = busy || plugin.removable === false
		actions.toggle.disabled = busy || !canTogglePlugin(plugin)
		actions.toggle.textContent = plugin.enabled ? text.disable : text.enable
		actions.install.hidden = installedView
		actions.install.textContent = plugin.job ? transferLabel(plugin.job, text)
			: plugin.installed ? (plugin.updateAvailable ? text.update : plugin.pendingUpdate ? text.updateStaged : text.alreadyInstalled) : text.installCatalog
		const blocked = plugin.blocked ?? (plugin.securityAdvisory || plugin.incompatible)
		actions.install.disabled = !!plugin.job || !!blocked || (plugin.installed && !plugin.updateAvailable)
	}
	return {
		show(plugin) {
			contentKey = undefined
			noticeKey = undefined
			failure.textContent = ""
			actionError.textContent = ""
			update(plugin)
			if (!dialog.open) dialog.showModal()
			body.scrollTop = 0
			dismiss.focus({ preventScroll: true })
		},
		update,
		setError(message) { actionError.textContent = message },
		close: () => dialog.close(),
		dispose() {
			dialog.onclose = null
			dialog.close()
			dialog.remove()
			style.remove()
		},
	}
}
