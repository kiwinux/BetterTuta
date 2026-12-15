import { format, localizedText } from "../i18n/index.js"
import DOMPurify from "dompurify"
import { compareVersionNumbers, matchesTutaVersion } from "../runtime/VersionCompatibility.js"
import { marked } from "marked"
import { managerIcon } from "./managerControls.js"

export { localizedText }

export function displayTitle(plugin, locale) {
	return localizedText(plugin.displayName, locale) || plugin.name
}

export function crashed(plugin) {
	return !!(plugin.installed && (plugin.error || plugin.contexts?.some(context => context.state === "Error" || context.error)))
}

export function canTogglePlugin(plugin) {
	return !plugin.blocked && (!crashed(plugin) || !!(plugin.safeMode && plugin.enabled))
}

export function element(tag, text = "", className = "") {
	const node = document.createElement(tag)
	node.textContent = text
	node.className = className
	return node
}

export function button(label, click, className = "text-action") {
	const node = element("button", label, className)
	node.type = "button"
	node.onclick = click
	return node
}

export function disclosure(closed, open) {
	const label = element("span", "", "disclosure")
	label.append(element("span", closed, "when-closed"), element("span", open, "when-open"), managerIcon("ChevronDown"))
	return label
}

export function section(heading) {
	const node = element("section")
	node.append(element("h3", heading))
	return node
}

export function markdown(source) {
	const content = element("div", "", "markdown")
	const html = marked.parse(source, { async: false })
	const fragment = DOMPurify.sanitize(html, {
		RETURN_DOM_FRAGMENT: true,
		ALLOWED_TAGS: ["p", "em", "strong", "del", "br", "hr", "h1", "h2", "h3", "h4", "h5", "h6",
			"ul", "ol", "li", "pre", "code", "blockquote", "a", "table", "thead", "tbody", "tr", "td", "th"],
		ALLOWED_ATTR: ["href", "title", "start"],
		ALLOWED_URI_REGEXP: /^https?:\/\//i,
		ALLOW_DATA_ATTR: false,
		ALLOW_ARIA_ATTR: false,
	})
	for (const link of fragment.querySelectorAll("a[href]")) {
		link.target = "_blank"
		link.rel = "noopener noreferrer"
	}
	content.append(fragment)
	return content
}

export function externalLink(url, label) {
	const link = element("a", "", "source")
	link.href = url
	link.target = "_blank"
	link.rel = "noopener noreferrer"
	if (new URL(url).hostname === "github.com") link.append(managerIcon("LogoGithub"))
	link.append(element("span", label), managerIcon("OpenOutline"))
	return link
}

export function field(label, value) {
	const pair = document.createDocumentFragment()
	const data = element("dd")
	data.append(value)
	pair.append(element("dt", label), data)
	return pair
}

export function gallery(plugin, text, locale, assetUrl) {
	const images = plugin.images
	const figure = element("figure", "", "gallery")
	figure.ariaLabel = text.screenshots
	const frame = element("div", "", "slide")
	const preview = element("img")
	const position = element("span", "", "slide-count")
	const strip = element("div", "", "thumbs")
	let selected = 0
	const show = index => {
		selected = index
		const image = images[index]
		const description = localizedText(image.caption, locale)
		preview.src = assetUrl(plugin, image.src)
		preview.alt = description || text.image + " " + (index + 1)
		position.textContent = (index + 1) + " / " + images.length
		for (const [i, thumb] of [...strip.children].entries()) thumb.ariaCurrent = String(i === index)
	}
	frame.append(preview)
	figure.append(frame)
	if (images.length > 1) {
		const previous = button("", () => show((selected + images.length - 1) % images.length), "arrow prev")
		previous.ariaLabel = text.previousImage
		previous.append(managerIcon("ChevronLeft"))
		const next = button("", () => show((selected + 1) % images.length), "arrow next")
		next.ariaLabel = text.nextImage
		next.append(managerIcon("ChevronRight"))
		position.ariaLive = "polite"
		frame.append(previous, position, next)
		for (const [index, image] of images.entries()) {
			const thumb = button("", () => show(index), "thumb")
			const caption = localizedText(image.caption, locale)
			thumb.ariaLabel = format(caption ? text.imageWithCaption : text.imageLabel, { number: index + 1, caption })
			const thumbnail = element("img")
			thumbnail.alt = ""
			thumbnail.loading = "lazy"
			thumbnail.src = assetUrl(plugin, image.src)
			thumb.append(thumbnail)
			strip.append(thumb)
		}
		figure.append(strip)
		figure.onkeydown = event => {
			if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return
			event.preventDefault()
			const step = event.key === "ArrowLeft" ? -1 : 1
			show((selected + step + images.length) % images.length)
			strip.children[selected].focus({ preventScroll: true })
		}
	}
	show(0)
	return figure
}

function descriptionSection(plugin, summary, description, text, locale) {
	const about = section(text.description)
	if (summary) about.append(element("p", summary))
	if (plugin.features?.length) {
		const list = element("ul", "", "notes")
		for (const feature of plugin.features) list.append(element("li", localizedText(feature, locale)))
		about.append(list)
	}
	if (description) {
		const content = markdown(description)
		content.hidden = true
		const toggle = button("", () => {
			content.hidden = !content.hidden
			toggle.ariaExpanded = String(!content.hidden)
		})
		toggle.append(disclosure(text.more, text.collapse))
		toggle.ariaControlsElements = [content]
		toggle.ariaExpanded = "false"
		about.append(content, toggle)
	}
	return about
}

function versionTag(value) {
	return /^\d/.test(value) ? "v" + value : value
}

export function compatibilityWarning(plugin, tutaVersion, text) {
	if (plugin.latestSupported && tutaVersion) return format(text.versionWarning, { latest: versionTag(plugin.latestSupported), current: versionTag(tutaVersion) })
	return plugin.versionMismatch ? text.mismatchWarning : ""
}

function dated(value) {
	const node = element("time", value.replaceAll("-", "."))
	node.dateTime = value
	return node
}

function releaseHistory(releases, text, locale) {
	const history = section(text.releases)
	const entries = element("div")
	const more = button(text.earlierReleases, () => show(entries.childElementCount + 3))
	const toggle = button("", () => show(entries.childElementCount > 1 ? 1 : 3))
	toggle.append(disclosure(text.earlierReleases, text.collapse))
	toggle.ariaControlsElements = [entries]
	const controls = element("div", "", "history-actions")
	controls.append(more, toggle)
	function show(limit) {
		const count = Math.min(limit, releases.length)
		while (entries.childElementCount > count) entries.lastElementChild.remove()
		for (const release of releases.slice(entries.childElementCount, count)) {
			const entry = element("section", "", "release")
			const content = markdown(localizedText(release.notes, locale))
			const paragraphs = Array.from(content.children)
			if (paragraphs.length && paragraphs.every(node => node.tagName === "P")) {
				const changes = element("ul")
				for (const paragraph of paragraphs) {
					const change = element("li")
					change.append(...paragraph.childNodes)
					changes.append(change)
				}
				content.replaceChildren(changes)
			}
			const notes = content.childElementCount === 1 && content.firstElementChild.matches("ul, ol") ? content.firstElementChild : content
			if (notes !== content) notes.classList.add("notes")
			entry.append(element("h4", versionTag(release.version)), dated(release.date), notes)
			entries.append(entry)
		}
		const reachedEnd = count === releases.length
		const moveFocus = document.activeElement === more && reachedEnd
		more.hidden = count === 1 || reachedEnd
		if (!more.hidden) more.textContent = format(text.loadReleases, { count: Math.min(3, releases.length - count) })
		toggle.hidden = releases.length < 2
		toggle.ariaExpanded = String(count > 1)
		if (moveFocus) toggle.focus({ preventScroll: true })
	}
	history.append(entries, controls)
	show(3)
	return history
}

export function overview(plugin, text, locale, summary) {
	const overview = element("div", "", "detail-overview")
	const description = localizedText(plugin.description, locale)
	if (summary || description || plugin.features?.length) overview.append(descriptionSection(plugin, summary, description, text, locale))
	if (plugin.releases?.length) overview.append(releaseHistory(plugin.releases, text, locale))
	return overview.childElementCount ? overview : null
}

export function sortedCompatibility(versions) {
	return [...versions].sort((a, b) => {
		const upperA = typeof a === "string" ? a : a.max
		const upperB = typeof b === "string" ? b : b.max
		if (!upperA && upperB) return -1
		if (upperA && !upperB) return 1
		const byUpper = upperA && upperB ? compareVersionNumbers(upperB, upperA) : 0
		return byUpper || compareVersionNumbers(typeof b === "string" ? b : b.min ?? "0", typeof a === "string" ? a : a.min ?? "0")
	})
}

export function compatibilityLabel(rule, text) {
	if (typeof rule === "string") return versionTag(rule)
	if (!rule.max) return format(text.atLeast, { version: versionTag(rule.min) })
	if (!rule.min) return format(text.atMost, { version: versionTag(rule.max) })
	return versionTag(rule.min) + " – " + versionTag(rule.max)
}

function compatibleVersions(versions, current, text) {
	if (!versions.length) return text.noVersions
	const sorted = sortedCompatibility(versions)
	const running = sorted.find(rule => matchesTutaVersion(rule, current))
	const line = version => {
		const entry = element("span", "", "tuta-version")
		if (version === running) {
			const check = element("span", "", "current-check")
			check.setAttribute("role", "img")
			check.ariaLabel = text.running
			check.title = text.running + " · " + versionTag(current)
			check.append(managerIcon("Checkmark"))
			entry.append(check)
		}
		entry.append(element("span", compatibilityLabel(version, text), "version-number"))
		return entry
	}
	if (sorted.length === 1) return line(sorted[0])
	const more = element("details", "", "compat")
	const latest = element("summary")
	latest.append(line(sorted[0]), disclosure(text.expand, text.collapse))
	const older = element("ul")
	older.ariaLabel = text.earlierVersions
	for (const version of sorted.slice(1)) {
		const entry = element("li")
		entry.append(line(version))
		older.append(entry)
	}
	more.append(latest, older)
	return more
}

function fileSize(bytes, locale) {
	const units = ["B", "KB", "MB", "GB"]
	let unit = 0
	while (bytes >= 1000 && unit < units.length - 1) {
		bytes /= 1000
		unit++
	}
	return new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(bytes) + " " + units[unit]
}

export function additionalInfo(plugin, text, locale, tutaVersion) {
	const info = section(text.information)
	info.className = "additional"
	const columns = element("div", "", "details-data")
	const source = element("dl")
	const current = plugin.installedVersion ?? plugin.version
	const version = plugin.updateAvailable && current && plugin.availableVersion
		? versionTag(current) + " → " + versionTag(plugin.availableVersion)
		: versionTag(plugin.version)
	if (version) source.append(field(text.version, version))
	if (Number.isFinite(plugin.fileSize)) source.append(field(text.size, fileSize(plugin.fileSize, locale)))
	if (plugin.source) {
		const label = new URL(plugin.source).hostname === "github.com" ? text.viewGithub : text.viewSource
		source.append(field(text.source, externalLink(plugin.source, label)))
	}
	const dates = element("dl")
	if (plugin.created) dates.append(field(text.created, dated(plugin.created)))
	const updated = plugin.updated ?? plugin.releases?.[0]?.date
	if (updated) dates.append(field(text.updated, dated(updated)))
	const details = element("dl")
	if (plugin.compatible) details.append(field(text.compatible, compatibleVersions(plugin.compatible, tutaVersion, text)))
	if (plugin.category) details.append(field(text.category, localizedText(plugin.categoryLabel, locale) || plugin.category))
	for (const [index, column] of [source, dates, details].entries()) {
		if (!column.childElementCount) continue
		column.style.setProperty("--bt-info-column", index + 1)
		columns.append(column)
	}
	info.append(columns)
	return columns.childElementCount ? info : null
}
