import { managerIcon } from "./managerIcons.js"
import { button, displayTitle, element, localizedText } from "./pluginDetailContent.js"

function emblem(icon) {
	const mark = element("span", "", "privacy-emblem")
	mark.append(managerIcon(icon))
	return mark
}

export function privacySection(plugin, locale, text) {
	const section = element("section", "", "privacy")
	const dialog = element("dialog", "", "privacy-dialog elevated-bg")
	dialog.setAttribute("closedby", "any")
	dialog.ariaLabel = text.privacyDetails
	const header = element("div", "", "privacy-heading")
	const open = button(text.privacyView, () => dialog.showModal(), "text-action privacy-open")
	open.setAttribute("aria-haspopup", "dialog")
	open.append(managerIcon("ChevronRight"))
	header.append(element("h3", text.privacy), open)
	const cards = element("div", "", "privacy-cards")
	section.append(header, element("p", text.privacySource, "privacy-source"), cards, dialog)
	if (plugin.privacy === "none") {
		const card = element("article", "", "privacy-card privacy-no-data")
		card.append(emblem("Checkmark"), element("h4", text.privacyNone), element("p", text.privacyNoneCaption))
		cards.append(card)
		dialog.classList.add("privacy-none")
		dialog.append(emblem("Checkmark"), element("h2", text.privacyNone), element("p", text.privacyNoneDetail))
		return section
	}

	const heading = element("div", "", "privacy-heading")
	const close = button("", () => dialog.close(), "icon-button state-bg")
	close.ariaLabel = text.close
	close.append(managerIcon("X"))
	heading.append(element("h2", text.privacyDetails), close)
	dialog.append(element("p", displayTitle(plugin, locale), "privacy-context"), heading, element("p", text.privacySource, "privacy-source"))
	const { IconsSvg } = globalThis.BetterTuta.modules.get("src/ui/base/icons/Icons.ts")
	for (const [key, title, caption, icon] of [
		["linked", text.privacyLinked, text.privacyLinkedCaption, "PersonOutline"],
		["unlinked", text.privacyUnlinked, text.privacyUnlinkedCaption, "ShieldOutline"],
	]) {
		const purposes = plugin.privacy[key]
		if (!purposes) continue
		const card = element("article", "", "privacy-card")
		const items = element("ul", "", "privacy-items")
		card.append(emblem(icon), element("h4", title), element("p", caption), items)
		cards.append(card)
		const group = element("section", "", "privacy-group")
		const groupTitle = element("h3")
		groupTitle.append(managerIcon(icon), title)
		group.append(groupTitle)
		dialog.append(group)
		const displayed = new Set()
		for (const purpose of purposes) {
			group.append(element("h4", localizedText(purpose.purpose, locale)))
			for (const item of purpose.items) {
				const name = localizedText(item.name, locale)
				const itemIcon = Object.hasOwn(IconsSvg, item.icon) ? item.icon : "LayersOutline"
				if (!displayed.has(name)) {
					const label = element("li")
					label.append(managerIcon(itemIcon), name)
					items.append(label)
					displayed.add(name)
				}
				const row = element("div", "", "privacy-item")
				const copy = element("div")
				copy.append(element("strong", name), element("p", localizedText(item.description, locale)))
				row.append(managerIcon(itemIcon), copy)
				group.append(row)
			}
		}
	}
	return section
}
