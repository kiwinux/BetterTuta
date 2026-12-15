import { parse } from "acorn"
import { simple } from "acorn-walk"
import MagicString from "magic-string"

export function moduleLinks(source, version) {
	const ast = parse(source, { ecmaVersion: "latest", sourceType: "module" })
	const edit = new MagicString(source)
	let helper = "__betterTutaImport"
	while (source.includes(helper)) helper += "_"
	let dynamic = false
	const rewrite = node => {
		if (!node || typeof node.value !== "string" || !/^\.{1,2}\//.test(node.value) || !/\.[cm]?js(?:\?|$)/.test(node.value)) return
		const separator = node.value.includes("?") ? "&" : "?"
		edit.overwrite(node.start, node.end, JSON.stringify(node.value + separator + "btv=" + encodeURIComponent(version)))
	}
	simple(ast, {
		ImportDeclaration: node => rewrite(node.source),
		ExportNamedDeclaration: node => rewrite(node.source),
		ExportAllDeclaration: node => rewrite(node.source),
		ImportExpression: node => {
			if (node.source.type === "Literal") rewrite(node.source)
			else {
				dynamic = true
				edit.prependLeft(node.source.start, helper + "(")
				edit.appendRight(node.source.end, ")")
			}
		},
	})
	if (dynamic) edit.prepend(`function ${helper}(specifier) {
if(typeof specifier!=="string" || !/^(\\.{1,2}\\/|\\/|asset:)/.test(specifier)) return specifier;
const target=new URL(specifier,import.meta.url);
if(target.origin===new URL(import.meta.url).origin && /\\.[cm]?js$/.test(target.pathname)) target.searchParams.set("btv",${JSON.stringify(version)});
return target.href;
}\n`)
	return edit.toString()
}
