import { parse, tokenizer } from "acorn"
import { fullAncestor } from "acorn-walk"
import MagicString from "magic-string"
import path from "node:path"

const bindingNames = pattern => {
	if (!pattern) return []
	if (pattern.type === "Identifier") return [pattern.name]
	if (pattern.type === "RestElement") return bindingNames(pattern.argument)
	if (pattern.type === "AssignmentPattern") return bindingNames(pattern.left)
	if (pattern.type === "ArrayPattern") return pattern.elements.flatMap(bindingNames)
	if (pattern.type === "ObjectPattern") return pattern.properties.flatMap(p => bindingNames(p.value ?? p.argument))
	return []
}

export function instrument(source, moduleId) {
	const ast = parse(source, { ecmaVersion: "latest", sourceType: "module" })
	const edit = new MagicString(source)
	const prefix = "__bt_" + Math.abs([...moduleId].reduce((n, c) => ((n * 31) ^ c.charCodeAt(0)) | 0, 0)).toString(36)
	const symbols = []
	const bindings = new Map()
	const exported = new Map()
	const topFunctions = []
	const defaultNames = new Map()
	const nameOf = (node, ancestors) => {
		const parent = ancestors.at(-2)
		if (parent?.type === "ExportDefaultDeclaration") return node.id?.name ?? "default"
		if (node.id?.name) return node.id.name
		if (parent?.type === "VariableDeclarator") return parent.id.name ?? "binding"
		if (parent?.type === "PropertyDefinition" || parent?.type === "MethodDefinition") return parent.key.name ?? String(parent.key.value)
		return "anonymous@" + node.start
	}
	for (const statement of ast.body) {
		const declaration = statement.declaration ?? statement
		if (statement.type === "ExportDefaultDeclaration" && !declaration.id &&
			["FunctionDeclaration", "ClassDeclaration"].includes(declaration.type)) {
			const local = prefix + "_default"
			defaultNames.set(declaration, local)
			if (declaration.type === "ClassDeclaration") edit.appendLeft(declaration.start + 5, " " + local)
			else {
				const tokens = tokenizer(source.slice(declaration.start, declaration.body.start), { ecmaVersion: "latest" })
				let token = tokens.getToken()
				while (token.type.label !== "(") token = tokens.getToken()
				edit.appendLeft(declaration.start + token.start, " " + local)
			}
			exported.set("default", local)
		}
		if (declaration.type === "VariableDeclaration") {
			for (const item of declaration.declarations) {
				for (const name of bindingNames(item.id)) bindings.set(name, declaration.kind !== "const")
			}
		} else if (declaration.id?.name) {
			bindings.set(declaration.id.name, declaration.type === "FunctionDeclaration")
		}
		if (statement.type === "ExportNamedDeclaration") {
			for (const specifier of statement.specifiers) {
				if (!statement.source) exported.set(specifier.exported.name ?? specifier.exported.value, specifier.local.name)
			}
		}
		if (statement.type === "ExportDefaultDeclaration") {
			if (declaration.id?.name) exported.set("default", declaration.id.name)
			else if (declaration.type === "Identifier") exported.set("default", declaration.name)
		}
		if (declaration.type === "FunctionDeclaration" && (declaration.id || defaultNames.has(declaration))) topFunctions.push(declaration)
	}
	fullAncestor(ast, (node, ancestors) => {
		const parent = ancestors.at(-2)
		const scopes = ancestors.slice(0, -1).flatMap((p, index) => {
			if (p.type === "ClassDeclaration" || p.type === "ClassExpression" || p.type === "FunctionDeclaration") {
				const name = p.id?.name ?? (defaultNames.has(p) ? "default" : undefined)
				return name ? [name] : []
			}
			if (p.type === "MethodDefinition") return [(p.static ? "" : "prototype.") + (p.key.name ?? p.key.value)]
			if (p.type === "ArrowFunctionExpression" || (p.type === "FunctionExpression" && ancestors[index - 1]?.type !== "MethodDefinition")) {
				return [nameOf(p, ancestors.slice(0, index + 1))]
			}
			return []
		})
		const name = [...scopes, nameOf(node, ancestors)].join(".")
		const id = moduleId + "#" + name
		if ((node.type === "FunctionExpression" || node.type === "ArrowFunctionExpression") &&
			!(parent?.type === "MethodDefinition" || (parent?.type === "Property" && (parent.method || parent.kind !== "init")))) {
			edit.prependLeft(node.start, prefix + ".wrap(" + JSON.stringify(id) + ",")
			edit.appendRight(node.end, ")")
			symbols.push(id)
		}
		if (node.type === "FunctionDeclaration" && (node.id || defaultNames.has(node))) {
			const local = node.id?.name ?? defaultNames.get(node)
			const owner = ancestors.slice(0, -1).findLast(n => n.type === "Program" || n.type === "BlockStatement")
			const insertion = owner.type === "Program" ? null : owner.body.find(s => !s.directive)?.start ?? owner.end - 1
			const code = local + "=" + prefix + ".wrap(" + JSON.stringify(id) + "," + local + ");"
			if (insertion !== null) edit.appendLeft(insertion, code)
			symbols.push(id)
		}
		if (node.type === "ClassDeclaration" && (node.id || defaultNames.has(node))) {
			const rename = defaultNames.has(node) ? 'Object.defineProperty(this,"name",{value:"default",configurable:true});' : ""
			edit.appendLeft(node.body.start + 1, "static{" + rename + prefix + ".class(" + JSON.stringify(id) + ",this);}")
			for (const member of node.body.body) {
				if (member.type !== "MethodDefinition" || member.kind !== "method" || member.key.type === "PrivateIdentifier" || member.computed) continue
				symbols.push(id + (member.static ? "." : ".prototype.") + (member.key.name ?? member.key.value))
			}
		}
		if (node.type === "ClassExpression") {
			edit.appendLeft(node.body.start + 1, "static{" + prefix + ".class(" + JSON.stringify(id) + ",this);}")
			symbols.push(id)
		}
		if (node.type === "ObjectExpression" && node.properties.some(p => p.method || p.kind === "get" || p.kind === "set")) {
			edit.prependLeft(node.start, prefix + ".object(" + JSON.stringify(id) + ",")
			edit.appendRight(node.end, ")")
		}
	})
	const header = "import { registry as " + prefix + " } from '__bettertuta_registry';\n" +
		topFunctions.map(fn => {
			const local = fn.id?.name ?? defaultNames.get(fn)
			const name = fn.id?.name ?? "default"
			const rename = fn.id ? "" : "Object.defineProperty(" + local + ',"name",{value:"default",configurable:true});'
			return rename + local + "=" + prefix + ".wrap(" + JSON.stringify(moduleId + "#" + name) + "," + local + ");"
		}).join("\n") + "\n"
	const first = ast.body.find(n => !n.directive)?.start ?? 0
	edit.prependLeft(first, header)
	const getters = [...bindings].map(([name, writable]) => JSON.stringify(name) + ":[()=>" + name + (writable ? ",v=>" + name + "=v" : "") + "]")
	for (const [name, local] of exported) if (!bindings.has(name)) getters.push(JSON.stringify(name) + ":[()=>" + local + "]")
	edit.append("\n" + prefix + ".register(" + JSON.stringify(moduleId) + ",{" + getters.join(",") + "});\n")
	return { code: edit.toString(), map: edit.generateMap({ hires: true }), symbols }
}

export function betterTutaModules({ root, name }) {
	const modules = new Map()
	return {
		name: "bettertuta-modules",
		resolveId(id) {
			if (id === "__bettertuta_registry") return path.join(root, "resources/bettertuta/registry.mjs")
		},
		transform(source, filename) {
			if (filename.startsWith("\0")) return null
			const id = path.relative(root, filename).split(path.sep).join("/")
			if (!(id.startsWith("src/") || id.startsWith("build/") || id === "libs/mithril.js")) return null
			if (id.includes("bettertuta/") || id.endsWith(".json") || !/\.[cm]?[jt]s$/.test(id)) return null
			const result = instrument(source, id)
			modules.set(filename, { id, symbols: result.symbols })
			return result
		},
		generateBundle(_options, bundle) {
			const index = {}
			for (const chunk of Object.values(bundle)) {
				if (chunk.type !== "chunk") continue
				for (const filename of Object.keys(chunk.modules)) {
					const info = modules.get(filename)
					if (info) index[info.id] = { file: chunk.fileName, symbols: info.symbols }
				}
			}
			this.emitFile({ type: "asset", fileName: "module-index-" + name + ".json", source: JSON.stringify(index, null, 2) })
		},
	}
}
