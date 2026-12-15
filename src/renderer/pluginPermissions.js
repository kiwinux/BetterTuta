function action(id, type, label, sensitive = false) {
	return { id, type, label, sensitive }
}

const read = action("read", "read", "read")
const edit = action("modify", "modify", "edit")
const remove = action("delete", "delete", "delete")
const add = action("write", "write", "add")
const sensitiveRead = { ...read, sensitive: true }
const sensitiveEdit = { ...edit, sensitive: true }
const sensitiveDelete = { ...remove, sensitive: true }

function item(id, ...actions) {
	return { id, actions }
}

export const permissionCategories = [
	{
		id: "mail", icon: "MailOutline",
		items: [
			item("subject", sensitiveRead),
			item("body", sensitiveRead),
			item("attachmentName", sensitiveRead),
			item("attachment", sensitiveRead),
			item("externalImage", sensitiveRead),
			item("draft", action("write", "write", "compose"), sensitiveEdit, sensitiveDelete),
			item("message", action("send", "execute", "send", true), action("scheduleSend", "execute", "schedule_send", true), sensitiveDelete),
			item("folder", sensitiveRead),
			item("label", sensitiveRead),
		],
	},
	{
		id: "contacts", icon: "PeopleOutline",
		items: [item("contact", sensitiveRead, add, sensitiveEdit, sensitiveDelete)],
	},
	{
		id: "calendar", icon: "CalendarOutline",
		items: [item("event", sensitiveRead, add, sensitiveEdit, sensitiveDelete)],
	},
	{
		id: "appInterface", icon: "DesktopOutline",
		items: [
			item("mailList", edit),
			item("mailView", edit),
			item("keyboard", sensitiveRead),
			item("notification", sensitiveRead, action("show", "execute", "show")),
		],
	},
	{
		id: "pluginSettings", icon: "GearWheelOutline",
		items: [item("preference", read, add, edit, remove)],
	},
	{
		id: "system", icon: "Code",
		items: [
			item("file", sensitiveRead, action("write", "write", "create", true), sensitiveEdit, sensitiveDelete),
			item("program", action("launch", "execute", "run", true)),
		],
	},
]
