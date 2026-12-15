import { execFileSync, spawnSync } from "node:child_process"
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { basename, join, resolve, sep } from "node:path"

const root = resolve(import.meta.dirname, "..")
const upstream = join(root, "upstream", "tuta")
const build = join(root, "build", "tuta")

function git(cwd, ...args) {
	const result = spawnSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] })
	if (result.error) throw result.error
	if (result.status !== 0) throw new Error(`git ${args.join(" ")} failed`)
	return result.stdout.trim()
}

const lockFile = join(root, "upstream.lock.json")
const lock = existsSync(lockFile) ? JSON.parse(readFileSync(lockFile, "utf8")) : null
if (lock && (!/^https:\/\//.test(lock.url) || !/^[0-9a-f]{40}$/.test(lock.revision))) throw new Error("Invalid upstream.lock.json")
const revision = lock ? lock.revision : git(root, "rev-parse", ":upstream/tuta")
const phase = process.argv[2]
if (phase === "--apply-only") {
	if (git(build, "rev-parse", "HEAD") !== revision) throw new Error("The prepared Tuta checkout does not match the pinned revision.")
} else {
	if (phase !== undefined && phase !== "--checkout-only") throw new Error("Expected --checkout-only or --apply-only")
	const source = lock?.url ?? (existsSync(join(upstream, ".git")) ? upstream : git(root, "config", "--blob", ":.gitmodules", "--get", "submodule.upstream/tuta.url"))
	if (!existsSync(join(build, ".git"))) {
		mkdirSync(join(root, "build"), { recursive: true })
		git(root, "init", build)
		git(build, "config", "core.autocrlf", "false")
		git(build, "config", "core.longpaths", "true")
		git(build, "remote", "add", "origin", source)
	}
	if (spawnSync("git", ["cat-file", "-e", revision + "^{commit}"], { cwd: build, stdio: "ignore" }).status !== 0) {
		git(build, "fetch", "--depth", "1", source, revision)
	}
	git(build, "checkout", "--detach", revision)
	git(build, "submodule", "update", "--init", "--recursive", "--depth", "1")
	if (phase === "--checkout-only") process.exit(0)
}

const { build: bundle, transform } = await import("esbuild")
const { blockReason, loadCatalog } = await import("../src/main/PluginCatalog.js")
const { unpackPlugins } = await import("../src/main/PluginArchive.js")
const { parseBlockRules, parseCatalogIndex, checkRelease } = await import("../src/main/RepositoryCatalog.js")
const patches = ["bettertuta.patch", "plugin-manager-layout.patch", "plugin-update-startup.patch", "plugin-settings-window.patch", "plugin-console-errors.patch", "windows-packaging.patch", "windows-notifications.patch", "app-updates.patch", "desktop-versions.patch", "macos-linux-packaging.patch", "macos-update-notice.patch"].map(name => join(root, "patches", name))
patches.unshift(join(build, "libs/botd.patch"))
const indexDirectory = mkdtempSync(join(build, ".git", "bettertuta-index-"))
try {
	const options = { cwd: build, env: { ...process.env, GIT_INDEX_FILE: join(indexDirectory, "index") }, encoding: "utf8" }
	execFileSync("git", ["read-tree", revision], options)
	const paths = git(build, "apply", "--numstat", ...patches).split("\n").map(line => line.split("\t")[2])
	execFileSync("git", ["add", "--", ...new Set(paths)], options)
	const missing = []
	for (const patch of patches.toReversed()) {
		const result = spawnSync("git", ["apply", "--cached", "--reverse", patch], options)
		if (result.error) throw result.error
		if (result.status !== 0) missing.unshift(patch)
	}
	for (const patch of missing) git(build, "apply", patch)
} finally {
	rmSync(indexDirectory, { recursive: true, force: true })
}
copyFileSync(join(root, "scripts/windows-notifications.gypi"), join(build, "buildSrc/windows-notifications.gypi"))
copyFileSync(join(root, "src/renderer/BetterTutaSettings.ts"), join(build, "src/applications/mail-app/settings/BetterTutaSettings.ts"))
const assets = join(build, "resources/bettertuta")
mkdirSync(assets, { recursive: true })
if (process.platform === "darwin" || process.platform === "linux") {
	const helper = join(assets, "update-helper")
	const arch = process.platform === "darwin" ? ["-arch", "arm64", "-arch", "x86_64"] : []
	execFileSync("cc", [...arch, "-std=c11", "-O2", "-Wall", "-Wextra", "-Werror", join(root, "src/main/update-helper.c"), "-o", helper])
	if (process.platform === "darwin") execFileSync("/usr/bin/codesign", ["--force", "--sign", "-", helper])
}
copyFileSync(join(root, "src/main/release-public-key.asc"), join(assets, "release-public-key.asc"))
cpSync(join(root, "src/i18n"), join(assets, "i18n"), { recursive: true })
rmSync(join(assets, "settingsText.js"), { force: true })
copyFileSync(join(root, "src/renderer/preload.cjs"), join(assets, "preload.cjs"))
const icons = await transform(readFileSync(join(build, "src/ui/base/icons/Icons.ts"), "utf8"), { loader: "ts", format: "esm" })
const { IconsSvg } = await import("data:text/javascript;base64," + Buffer.from(icons.code).toString("base64"))
writeFileSync(join(assets, "plugin.svg"), IconsSvg.LayersOutline)
for (const filename of ["SettingsWindow.html", "SettingsWindow.css", "SettingsPreload.cjs", "PluginPanel.html", "ConsoleWindow.html", "ConsoleWindow.css", "ConsolePreload.cjs"]) {
	copyFileSync(join(root, "src/renderer", filename), join(assets, filename))
}
const catalog = join(assets, "catalog")
const catalogSource = process.env.BETTERTUTA_CATALOG_DIR && resolve(root, process.env.BETTERTUTA_CATALOG_DIR)
if (catalogSource && (catalogSource === catalog || catalogSource.startsWith(catalog + sep))) throw new Error("Choose the source catalog outside the build output")
const descriptor = catalogSource && join(catalogSource, "catalog.json")
const repository = descriptor && existsSync(descriptor) ? JSON.parse(readFileSync(descriptor, "utf8")).repository : undefined
if (repository !== undefined && !/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/?$/.test(repository)) throw new Error("Invalid catalog repository URL")
const packages = catalogSource ? readdirSync(catalogSource, { withFileTypes: true }).filter(entry =>
	entry.isDirectory() && existsSync(join(catalogSource, entry.name, "plugin.json")),
) : []
rmSync(catalog, { recursive: true, force: true })
mkdirSync(catalog)
writeFileSync(join(catalog, "catalog.json"), JSON.stringify({ repository }))
for (const entry of packages) {
	cpSync(join(catalogSource, entry.name), join(catalog, entry.name), { recursive: true, filter: file => basename(file) !== ".git" })
}
for (const entry of (await loadCatalog(catalog)).values()) {
	if (entry.error) throw new Error(entry.manifest.id + ": " + entry.error)
}
copyFileSync(join(root, "LICENSE"), join(assets, "LICENSE.txt"))
const tutaVersion = JSON.parse(readFileSync(join(build, "package.json"), "utf8")).version
const defaults = JSON.parse(readFileSync(join(root, "default-plugins.json"), "utf8"))
const ids = defaults.plugins.map(plugin => plugin.id)
if (defaults.repository !== "kiwinux/BetterTuta-Plugins" || !/^[0-9a-f]{40}$/.test(defaults.revision) ||
	!ids.length || new Set(ids).size !== ids.length ||
	defaults.plugins.some(({ id, enabled }) => !/^[a-z][a-z0-9-]{0,63}$/.test(id) || typeof enabled !== "boolean")) {
	throw new Error("Invalid default plugin selection")
}
const localPlugins = resolve(root, "../BetterTuta-plugins")
const pluginRepo = join(root, "build", "plugins.git")
if (!existsSync(pluginRepo)) git(root, "init", "--bare", pluginRepo)
if (spawnSync("git", ["cat-file", "-e", defaults.revision + "^{commit}"], { cwd: pluginRepo }).status !== 0) {
	const source = existsSync(join(localPlugins, ".git")) ? localPlugins : "https://github.com/" + defaults.repository + ".git"
	git(pluginRepo, "fetch", "--no-tags", "--depth=1", source, defaults.revision)
}
const listed = parseCatalogIndex(Buffer.from(git(pluginRepo, "show", defaults.revision + ":catalog.json")))
const rules = parseBlockRules(JSON.parse(git(pluginRepo, "show", defaults.revision + ":blacklist.json")))
const archive = execFileSync("git", ["-c", "core.autocrlf=false", "archive", "--format=zip", defaults.revision + ":plugins", "--", ...ids],
	{ cwd: pluginRepo, maxBuffer: 128 * 1024 * 1024 })
const selected = unpackPlugins(archive)
if (selected.length !== ids.length) throw new Error("Incomplete default plugin archive")
for (const { manifest } of selected) {
	const entry = listed.get(manifest.id)
	if (!ids.includes(manifest.id) || !entry || entry.error || entry.securityBlocked ||
		rules.some(rule => rule.id === manifest.id && (!rule.versions || rule.versions.includes(manifest.version))) ||
		blockReason(manifest, entry.manifest, tutaVersion, "strict")) {
		throw new Error("Unavailable or incompatible default plugin: " + manifest.id)
	}
	checkRelease(entry, manifest)
}
writeFileSync(join(assets, "default-plugins.zip"), archive)
writeFileSync(join(assets, "revision.json"), JSON.stringify({ revision, tutaVersion, catalogRepository: repository, bundledCatalog: !!catalogSource, defaults }))
const licenses = ["acorn", "acorn-walk", "magic-string", "@jridgewell/sourcemap-codec", "dompurify", "fflate", "marked", "openpgp", "js-yaml"].map(name =>
	name + "\n\n" + readFileSync(join(root, "node_modules", name, "LICENSE"), "utf8"),
)
licenses.push(readFileSync(join(root, "node_modules/dompurify/LICENSE-MPL"), "utf8"))
for (const [name, file] of [["eslint-scope", "LICENSE"], ["estraverse", "LICENSE.BSD"], ["esrecurse", "esrecurse.js"]]) {
	const contents = readFileSync(join(root, "node_modules", name, file), "utf8")
	licenses.push(name + "\n\n" + (name === "esrecurse" ? contents.slice(0, contents.indexOf("*/") + 2) : contents))
}
writeFileSync(join(assets, "THIRD-PARTY-LICENSES.txt"), licenses.join("\n\n"))
for (const [entry, output, platform, external] of [
	["scripts/instrument.mjs", "instrument.mjs", "node", []],
	["src/runtime/registry.js", "registry.mjs", "browser", []],
	["src/main/startup.js", "main.js", "node", ["electron", "../desktop/DesktopBootstrap.js"]],
	["src/main/AppUpdates.js", "app-updates.js", "node", []],
	["src/renderer/bootstrap.js", "renderer.js", "browser", []],
	["src/renderer/SettingsWindow.js", "SettingsWindow.js", "browser", []],
	["src/renderer/ConsoleWindow.js", "ConsoleWindow.js", "browser", []],
	["src/worker/bootstrap.js", "worker.js", "browser", []],
]) {
	await bundle({
		entryPoints: [join(root, entry)], outfile: join(assets, output),
		bundle: true, platform, external, format: "esm", target: "es2022", sourcemap: true,
		conditions: output === "app-updates.js" ? ["browser"] : undefined,
		plugins: [{ name: "packaged-locales", setup(build) {
			build.onResolve({ filter: /^\.\.\/i18n\/index\.js$/ }, () => ({ path: "./i18n/index.js", external: true }))
		} }],
	})
}
console.log(`Prepared Tuta ${revision} in ${build}`)
