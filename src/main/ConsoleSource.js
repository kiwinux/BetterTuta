import { parse } from "acorn"
import { ancestor } from "acorn-walk"
import { analyze } from "eslint-scope"
import MagicString from "magic-string"

export function bindConsole(source, expression, sourceType = "module", capture = true) {
	const names = capture ? ["console", "setTimeout", "setInterval"] : ["console"]
	if (!names.some(name => source.includes(name)) && !source.includes("\\u")) return source
	const ast = parse(source, { ecmaVersion: "latest", sourceType, ranges: true, allowAwaitOutsideFunction: true, allowReturnOutsideFunction: sourceType === "script" })
	const scope = analyze(ast, { ecmaVersion: 2024, sourceType, optimistic: true, fallback: "iteration" })
	const free = new Set(scope.globalScope.through.filter(ref => ref.isReadOnly()).map(ref => ref.identifier))
	const edit = new MagicString(source)
	let name = "__betterTutaConsoleBinding"
	while (scope.scopes.some(item => item.set.has(name)) || source.includes(name)) name += "_"
	const replacement = key => capture ? `(${name}().${key})` : expression
	ancestor(ast, {
		Identifier(node, parents) {
			if (!names.includes(node.name) || !free.has(node)) return
			const parent = parents.at(-2)
			const prefix = parent.type === "Property" && parent.shorthand ? node.name + ": " : ""
			edit.overwrite(node.start, node.end, prefix + replacement(node.name))
		},
		MemberExpression(node, parents) {
			if (!free.has(node.object) || !["globalThis", "window", "self", "global"].includes(node.object.name)) return
			const key = node.computed ? node.property.value : node.property.name
			if (!names.includes(key)) return
			if (parents.at(-2)?.left === node) return
			edit.overwrite(node.start, node.end, replacement(key))
		},
	})
	if (capture && edit.hasChanged()) {
		const start = ast.body.find(node => !node.directive)?.start ?? source.length
		edit.appendLeft(start, `;function ${name}(){return ${name}.value??=(${expression})}${name}();`)
	}
	return edit.toString()
}
