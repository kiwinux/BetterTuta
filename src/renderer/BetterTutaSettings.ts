import m from "mithril"
import { SettingsFolder } from "../../common/settings/SettingsFolder.js"
import { Icons } from "../../../ui/base/icons/Icons.js"
import { lang } from "../../../ui/utils/LanguageViewModel.js"

class BetterTutaSettings {
	view() {
		return m(".bt-manager-host", {
			key: lang.code,
			oncreate: ({ dom }) => {
				this.dispose = (globalThis as any).BetterTuta.openManager(dom, lang.code)
			},
			onremove: () => this.dispose?.(),
		})
	}

	private dispose?: () => void
	async onEntityUpdatesReceived() {}
}

export const betterTutaSettings = new SettingsFolder(
	() => lang.makeTranslation("betterTutaSettings", "BetterTuta"),
	() => Icons.LayersFilled,
	"bettertuta",
	() => new BetterTutaSettings(),
	undefined,
)
