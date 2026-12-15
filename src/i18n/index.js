import ar from "./ar.json" with { type: "json" }
import be from "./be.json" with { type: "json" }
import bg from "./bg.json" with { type: "json" }
import ca from "./ca.json" with { type: "json" }
import cs from "./cs.json" with { type: "json" }
import da from "./da.json" with { type: "json" }
import de from "./de.json" with { type: "json" }
import de_sie from "./de_sie.json" with { type: "json" }
import el from "./el.json" with { type: "json" }
import en from "./en.json" with { type: "json" }
import en_gb from "./en_gb.json" with { type: "json" }
import es from "./es.json" with { type: "json" }
import et from "./et.json" with { type: "json" }
import fa_ir from "./fa_ir.json" with { type: "json" }
import fi from "./fi.json" with { type: "json" }
import fr from "./fr.json" with { type: "json" }
import gl from "./gl.json" with { type: "json" }
import he from "./he.json" with { type: "json" }
import hi from "./hi.json" with { type: "json" }
import hr from "./hr.json" with { type: "json" }
import hu from "./hu.json" with { type: "json" }
import id from "./id.json" with { type: "json" }
import it from "./it.json" with { type: "json" }
import ja from "./ja.json" with { type: "json" }
import ko from "./ko.json" with { type: "json" }
import lt from "./lt.json" with { type: "json" }
import lv from "./lv.json" with { type: "json" }
import nl from "./nl.json" with { type: "json" }
import no from "./no.json" with { type: "json" }
import pl from "./pl.json" with { type: "json" }
import pt_br from "./pt_br.json" with { type: "json" }
import pt_pt from "./pt_pt.json" with { type: "json" }
import ro from "./ro.json" with { type: "json" }
import ru from "./ru.json" with { type: "json" }
import si from "./si.json" with { type: "json" }
import sk from "./sk.json" with { type: "json" }
import sl from "./sl.json" with { type: "json" }
import sr_cyrl from "./sr_cyrl.json" with { type: "json" }
import sv from "./sv.json" with { type: "json" }
import tr from "./tr.json" with { type: "json" }
import uk from "./uk.json" with { type: "json" }
import vi from "./vi.json" with { type: "json" }
import zh from "./zh.json" with { type: "json" }
import zh_hant from "./zh_hant.json" with { type: "json" }

const translations = {
	ar, be, bg, ca, cs, da, de, de_sie, el, en, en_gb,
	es, et, fa_ir, fi, fr, gl, he, hi, hr, hu, id,
	it, ja, ko, lt, lv, nl, no, pl, pt_br, pt_pt, ro,
	ru, si, sk, sl, sr_cyrl, sv, tr, uk, vi, zh, zh_hant,
}
const variants = { fa: "fa_ir", nb: "no", nn: "no", pt: "pt_br", sr: "sr_cyrl", de_x_sie: "de_sie", zh_hk: "zh_hant", zh_tw: "zh_hant", zh_mo: "zh_hant" }

function* localeKeys(locale) {
	let code = locale?.toLowerCase().replaceAll("-", "_")
	while (code) {
		yield code
		if (Object.hasOwn(variants, code)) yield variants[code]
		const end = code.lastIndexOf("_")
		if (end < 0) break
		code = code.slice(0, end)
	}
}

export function messagesFor(locale) {
	for (const key of localeKeys(locale)) {
		if (Object.hasOwn(translations, key)) return translations[key]
	}
	return en
}

export function languageTag(locale) {
	const tag = locale?.replaceAll("_", "-") || "en"
	return tag.toLowerCase() === "de-sie" ? "de-x-sie" : tag
}

export function localizedText(value, locale) {
	if (!value || typeof value === "string") return value ?? ""
	const keys = Object.keys(value)
	for (const key of localeKeys(languageTag(locale))) {
		const tag = key.replaceAll("_", "-")
		if (Object.hasOwn(value, tag)) return value[tag]
		const match = keys.find(k => k.toLowerCase().replaceAll("-", "_") === key)
		if (match) return value[match]
	}
	return value.en
}

export function format(template, values) {
	return template.replace(/\{(\w+)\}/g, (_, key) => values[key])
}

export function versionLabels(locale, { betterTutaVersion, tutaVersion }) {
	const text = messagesFor(locale).manager
	return {
		betterTuta: format(text.betterTutaVersion, { version: betterTutaVersion }),
		tuta: tutaVersion ? format(text.currentTuta, { version: tutaVersion.replace(/^v/, "") }) : "",
	}
}
