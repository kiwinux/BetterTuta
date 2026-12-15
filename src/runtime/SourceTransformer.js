import { parse } from "acorn"
import * as walk from "acorn-walk"
import MagicString from "magic-string"

export function transformSource(source, rules, index, file) {
	let output = source
	for (const rule of rules) {
		if (!(index[rule.module]?.files ?? [index[rule.module]?.file]).includes(file)) continue
		const ast = parse(output, { ecmaVersion: "latest", sourceType: "module" })
		const edit = new MagicString(output)
		const find = symbol => {
			const matches = []
			walk.fullAncestor(ast, (node, _state, ancestors) => {
				if (node.type !== "CallExpression" || node.arguments[0]?.value !== rule.module + "#" + symbol) return
				if (node.callee.type !== "MemberExpression") return
				const value = node.arguments[1]
				if (node.callee.property.name === "class" && value?.type === "ThisExpression") {
					matches.push(ancestors.findLast(n => n.type === "ClassDeclaration" || n.type === "ClassExpression"))
				} else if (["wrap", "class", "object"].includes(node.callee.property.name) && value?.type !== "Identifier") matches.push(value)
				if (value?.type === "Identifier") {
					const scope = ancestors.findLast(n => n.type === "BlockStatement" || n.type === "Program")
					for (const statement of scope.body) {
						const declaration = statement.declaration ?? statement
						if (declaration.id?.name === value.name) matches.push(declaration)
						if (declaration.type === "VariableDeclaration") {
							for (const item of declaration.declarations) if (item.id.name === value.name) matches.push(item.init)
						}
					}
				}
			})
			if (matches.length !== 1) throw new Error("Expected one symbol: " + rule.module + "#" + symbol + ", found " + matches.length)
			return matches[0]
		}
		try {
			const result = rule.transform({ module: rule.module, source: output, ast, walk, edit, find })
			if (result?.then) throw new Error("Source transformations must be synchronous")
			output = typeof result === "string" ? result : edit.toString()
			parse(output, { ecmaVersion: "latest", sourceType: "module" })
		} catch (error) {
			error.pluginId = rule.owner
			throw error
		}
	}
	return output
}
