import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { createRequire } from "node:module"
import { pathToFileURL } from "node:url"
import { rollup } from "rollup"
import { betterTutaModules } from "../scripts/instrument.mjs"
import { transformSource } from "../src/runtime/SourceTransformer.js"
import { ModuleRegistry } from "../src/runtime/ModuleRegistry.js"
import en from "../src/i18n/en.json" with { type: "json" }
import { languageTag, localizedText, messagesFor } from "../src/i18n/index.js"

test("locale files cover the same keys and named placeholders", async () => {
	function signature(value) {
		if (typeof value === "string") return (value.match(/\{\w+\}/g) ?? []).sort()
		return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, signature(entry)]))
	}
	const directory = new URL("../src/i18n/", import.meta.url)
	const viewModel = await fs.readFile("build/tuta/src/ui/utils/LanguageViewModel.ts", "utf8")
	const codes = [...viewModel.matchAll(/^\s+(\w+): "language\w+_label",/gm)].map(match => match[1])
	const files = (await fs.readdir(directory)).filter(name => name.endsWith(".json"))
	assert.deepEqual(files.sort(), codes.map(code => code + ".json").sort())
	for (const file of files) {
		const locale = JSON.parse(await fs.readFile(new URL(file, directory), "utf8"))
		assert.deepEqual(signature(locale), signature(en), file)
		const code = file.slice(0, -5)
		assert.deepEqual(messagesFor(code), locale, code)
		assert.deepEqual(messagesFor(languageTag(code)), locale, code)
		assert.doesNotThrow(() => new Intl.NumberFormat(languageTag(code)))
	}
})

test("display language and plugin metadata preserve Tuta variants and fall back to English", () => {
	for (const [tag, code] of [["zh-TW", "zh_hant"], ["zh-Hant-HK", "zh_hant"], ["zh-CN", "zh"], ["fa", "fa_ir"], ["nb-NO", "no"],
		["pt", "pt_br"], ["pt-PT", "pt_pt"], ["sr", "sr_cyrl"], ["de-x-sie", "de_sie"], ["de-DE", "de"], ["en-GB", "en_gb"]]) {
		assert.equal(messagesFor(tag), messagesFor(code), tag)
		assert.equal(localizedText({ en: "fallback", [languageTag(code)]: "selected" }, tag), "selected")
	}
	assert.equal(localizedText({ en: "default", "zh-TW": "exact", "zh-Hant": "variant" }, "zh-TW"), "exact")
	assert.equal(localizedText({ en: "default", de: "shared" }, "de_sie"), "shared")
	assert.equal(localizedText({ en: "default" }, "unknown"), "default")
	assert.equal(messagesFor("unknown"), en)
	assert.equal(messagesFor(), en)
})

test("minified Rollup output retains patch targets and transforms inside their lexical scope", async t => {
	const root = await fs.mkdtemp(path.join(os.tmpdir(), "bt-bundle-"))
	t.after(() => fs.rm(root, { recursive: true, force: true }))
	await fs.mkdir(path.join(root, "src"), { recursive: true })
	await fs.mkdir(path.join(root, "resources/bettertuta"), { recursive: true })
	await fs.writeFile(path.join(root, "src/probe.js"), 'const captured=13; export function operation(n){const step=2;return captured+n+step}; export const saved=operation;')
	await fs.writeFile(path.join(root, "resources/bettertuta/registry.mjs"), "export const registry=globalThis.__betterTutaRegistry")
	const require = createRequire(path.resolve("build/tuta/package.json"))
	const { default: terser } = await import(pathToFileURL(require.resolve("@rollup/plugin-terser")))
	const bundle = await rollup({
		input: path.join(root, "src/probe.js"),
		plugins: [betterTutaModules({ root, name: "test" }), terser()],
	})
	t.after(() => bundle.close())
	const { output } = await bundle.generate({ format: "esm", entryFileNames: "probe.js" })
	const chunk = output.find(item => item.type === "chunk")
	const index = JSON.parse(output.find(item => item.fileName === "module-index-test.json").source)
	globalThis.__betterTutaRegistry = new ModuleRegistry()
	const edited = transformSource(chunk.code, [{
		module: "src/probe.js",
		transform({find,edit}) {
			const fn = find("operation")
			edit.appendLeft(fn.body.start+1, "if(arguments[0]===4)return 99;")
		},
	}], index, "probe.js")
	const module = await import("data:text/javascript;base64," + Buffer.from(edited).toString("base64"))
	assert.equal(module.saved(4), 99)
	assert.equal(module.saved(1), 16)
	const unpatch = globalThis.__betterTutaRegistry.patcher.add("probe", "after", "src/probe.js#operation", (_self,_args,value)=>value+1)
	assert.equal(module.saved(1), 17)
	unpatch()
	assert.equal(module.saved(1), 16)
	delete globalThis.__betterTutaRegistry
})
