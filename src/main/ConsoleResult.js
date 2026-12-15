const pageSize = 256
const previewWidth = 100

function clip(text, width) {
	return text.length <= width ? text : text.slice(0, width - 1) + "…"
}

function preview(remote, highlights) {
	if (remote.type === "string") return clip(JSON.stringify(remote.value.slice(0, previewWidth + 1)), previewWidth)
	const description = remote.description ?? remote.unserializableValue ?? String(remote.value)
	const title = clip(description.split("\n", 1)[0], previewWidth)
	const properties = remote.preview?.properties
	if (!properties || !remote.objectId || remote.type === "function") return title
	const array = remote.subtype === "array" || remote.subtype === "typedarray"
	if (!properties.length && remote.subtype && !array) return title
	let text = title + (array ? " [" : " {")
	function token(type, content) {
		const start = text.length
		text += content
		const end = Math.min(text.length, previewWidth - 1)
		if (end > start) highlights.push({ type, start, end })
	}
	for (const [index, property] of properties.slice(0, 3).entries()) {
		if (index) text += ", "
		if (!array) {
			token("key", clip(property.name, 24))
			text += ": "
		}
		const value = property.type === "string" ? JSON.stringify(clip(property.value ?? "", 24)) : clip(property.value ?? property.type, 24)
		token(property.subtype ?? property.type, value)
	}
	if (remote.preview.overflow || properties.length > 3) text += properties.length ? ", …" : "…"
	return clip(text + (array ? "]" : "}"), previewWidth)
}

export class ConsoleResult {
	constructor(connection, group) {
		this.connection = connection
		this.group = group
		this.nodes = []
	}

	value(remote, receiver = remote.objectId) {
		const highlights = []
		const text = preview(remote, highlights)
		const value = { type: remote.subtype ?? remote.type, text }
		if (highlights.length) value.highlights = highlights
		if (remote.objectId && (remote.type === "object" || remote.type === "function")) {
			const { objectId, type, subtype, description } = remote
			value.ref = this.nodes.push({ remote: { objectId, type, subtype, description }, receiver }) - 1
		} else if (remote.type === "string") {
			if (remote.value.length >= previewWidth || text.endsWith("…") || remote.value.includes("\n")) {
				value.ref = this.nodes.push({ full: remote.value }) - 1
				value.textBytes = remote.value.length * 2
			}
		} else if (remote.description?.length > previewWidth) {
			value.ref = this.nodes.push({ full: remote.description }) - 1
		}
		return value
	}

	ranges({ remote, receiver }, start, end) {
		let step = pageSize
		while (Math.ceil((end - start) / step) > pageSize) step *= pageSize
		const rows = []
		for (let first = start; first < end; first += step) {
			const last = Math.min(first + step, end)
			const ref = this.nodes.push({ remote, receiver, start: first, end: last }) - 1
			rows.push({ value: { type: "range", text: `[${first} … ${last - 1}]`, ref } })
		}
		return rows
	}

	async properties(objectId, nonIndexedPropertiesOnly = false) {
		const result = await this.connection.sendCommand("Runtime.getProperties", { objectId, ownProperties: true, nonIndexedPropertiesOnly, generatePreview: true })
		if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text)
		return result
	}

	row(property, receiver, internal = false) {
		const row = { name: property.name, internal }
		if (property.value) row.value = this.value(property.value, internal && property.name === "[[Prototype]]" ? receiver : undefined)
		else if (property.get?.objectId) {
			const ref = this.nodes.push({ getter: property.get.objectId, receiver }) - 1
			row.value = { type: "getter", ref }
		} else row.value = { type: "accessor", text: property.set?.objectId ? "set" : "undefined" }
		return row
	}

	async children(node) {
		if (node.getter) {
			const { result, exceptionDetails } = await this.connection.sendCommand("Runtime.callFunctionOn", {
				objectId: node.getter, functionDeclaration: "function(receiver) { return Reflect.apply(this, receiver, []) }",
				arguments: [{ objectId: node.receiver }], objectGroup: this.group, silent: true, generatePreview: true,
			})
			return [{ value: this.value(exceptionDetails?.exception ?? result) }]
		}
		const { remote, receiver, start, end } = node
		if (start !== undefined) {
			if (end - start > pageSize) return this.ranges(node, start, end)
			const { result, exceptionDetails } = await this.connection.sendCommand("Runtime.callFunctionOn", {
				objectId: remote.objectId, arguments: [{ value: start }, { value: end }], objectGroup: this.group,
				functionDeclaration: `function(start, end) {
					const slice = Object.create(null)
					for (let i = start; i < end; i++) {
						const property = Object.getOwnPropertyDescriptor(this, i)
						if (property) Object.defineProperty(slice, i, property)
					}
					return slice
				}`, silent: true,
			})
			if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text)
			try {
				const { result: items } = await this.properties(result.objectId)
				return items.map(item => this.row(item, receiver))
			} finally { await this.connection.sendCommand("Runtime.releaseObject", { objectId: result.objectId }) }
		}
		const array = remote.subtype === "array" || remote.subtype === "typedarray"
		let properties = await this.properties(remote.objectId, array)
		const length = array && (properties.result.find(item => item.name === "length")?.value?.value ??
			Number(/\((\d+)\)$/.exec(remote.description)?.[1]))
		const rows = []
		if (length > pageSize) rows.push(...this.ranges(node, 0, length))
		else if (array) properties = await this.properties(remote.objectId)
		if (["function", "error"].includes(remote.subtype ?? remote.type) && remote.description) {
			rows.push({ name: "[[Description]]", internal: true, value: this.value({ type: "string", value: remote.description }) })
		}
		for (const field of properties.result) rows.push(this.row(field, receiver))
		for (const field of properties.privateProperties ?? []) rows.push(this.row(field, receiver))
		for (const field of properties.internalProperties ?? []) rows.push(this.row(field, receiver, true))
		return rows
	}

	async inspect(ref, offset = 0) {
		const node = Number.isSafeInteger(ref) && this.nodes[ref]
		if (!node || !Number.isSafeInteger(offset) || offset < 0) throw new Error("Invalid inspection reference")
		if (node.full !== undefined) return { full: node.full }
		node.children ??= this.children(node).catch(error => { delete node.children; throw error })
		const rows = await node.children
		return { rows: rows.slice(offset, offset + pageSize), total: rows.length }
	}
}
