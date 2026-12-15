const tokens = [
	"primary", "secondary", "tertiary", "on_primary", "primary_container", "on_primary_container", "surface", "surface_container",
	"surface_container_high", "surface_container_highest", "on_surface", "on_surface_variant", "outline",
	"outline_variant", "state_bg_hover", "state_bg_focus", "state_bg_active", "error", "on_error", "error_container", "on_error_container",
	"warning", "warning_container", "on_warning_container", "success", "scrim",
]

export function pluginPalette(theme, light) {
	return { colors: Object.fromEntries(tokens.map(token => [token, theme[token]])), scheme: light ? "light" : "dark" }
}

export function applyPluginPalette(palette) {
	if (!palette) return
	const style = document.documentElement.style
	for (const token of tokens) {
		const color = palette.colors?.[token]
		if (CSS.supports("color", color)) style.setProperty("--bt-" + token.replaceAll("_", "-"), color)
	}
	style.setProperty("--bt-scheme", palette.scheme === "dark" ? "dark" : "light")
}
