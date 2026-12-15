export function managerIcon(name) {
	const { IconsSvg } = globalThis.BetterTuta.modules.get("src/ui/base/icons/Icons.ts")
	const template = document.createElement("template")
	template.innerHTML = IconsSvg[name]
	const svg = template.content.firstElementChild
	svg.setAttribute("class", "glyph bt-glyph")
	svg.setAttribute("aria-hidden", "true")
	svg.setAttribute("fill", "currentColor")
	return svg
}
