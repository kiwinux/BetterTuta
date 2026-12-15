export class MessagePeer {
	constructor(port, handler) {
		this.port = port
		this.pending = new Map()
		this.next = 0
		this.closed = false
		port.onmessage = async ({ data }) => {
			if (data.reply !== undefined) {
				const pending = this.pending.get(data.reply)
				if (!pending) return
				this.pending.delete(data.reply)
				clearTimeout(pending.timer)
				if (data.error) pending.reject(new Error(data.error))
				else pending.resolve(data.value)
				return
			}
			try {
				const value = await handler(data.method, data.value)
				port.postMessage({ reply: data.id, value })
			} catch (error) {
				port.postMessage({ reply: data.id, error: String(error.message ?? error) })
			}
		}
		port.start?.()
	}

	request(method, value) {
		if (this.closed) return Promise.reject(new Error("Runtime disconnected"))
		const id = this.next++
		return new Promise((resolve, reject) => {
			const timer = setTimeout(() => { this.pending.delete(id); reject(new Error("Runtime request timed out")) }, 15000)
			this.pending.set(id, { resolve, reject, timer })
			try { this.port.postMessage({ id, method, value }) }
			catch (error) { clearTimeout(timer); this.pending.delete(id); reject(error) }
		})
	}

	close() {
		this.closed = true
		for (const item of this.pending.values()) {
			clearTimeout(item.timer)
			item.reject(new Error("Runtime disconnected"))
		}
		this.pending.clear()
		this.port.close()
	}
}
