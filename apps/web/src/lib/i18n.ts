import i18n from "i18next";
import { initReactI18next } from "react-i18next";
type Entries = Record<string, Record<string, string>>;
/** Check ids contain dots ("decode.heic"); flatten them so they don't read as nested i18next keys. */
export const checkKey = (id: string) => id.replace(/\./g, "_");
function flat(e: Entries): Entries {
  return Object.fromEntries(Object.entries(e).map(([k, v]) => [checkKey(k), v]));
}
/** Single-user wording (08 §8.3) layered over the catalog; the team wording returns with the control plane. */
function withSolo(base: Entries, solo: Entries): Entries {
  const out: Entries = { ...base };
  for (const [k, v] of Object.entries(solo)) out[k] = { ...base[k], ...v };
  return out;
}

/** Pseudo-locale (I18N-004): accented and 40 % longer, placeholders untouched — catches truncation early. */
const ACC: Record<string, string> = { a: "à", e: "é", i: "ï", o: "ö", u: "ü", c: "ç", n: "ñ", A: "Å", E: "É", O: "Ö", U: "Ü" };
function pseudo(v: unknown): unknown {
  if (typeof v === "string") {
    const body = v.replace(/(\{[^}]+\})|([aeioucnAEOU])/g, (m, ph) => (ph ? ph : (ACC[m] ?? m)));
    return `［${body}${"~".repeat(Math.ceil(v.length * 0.4))}］`;
  }
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, pseudo(x)]));
  return v;
}

export function initialLanguage(search: string, system: string): string {
  const forced = new URLSearchParams(search).get("lang");
  if (forced === "pseudo") return forced;
  let stored = null;
  try { stored = localStorage.getItem("opa.language"); } catch { /* session only */ }
  const preferred = stored === "zh-TW" || stored === "en" ? stored : system;
  return (forced ?? preferred).toLowerCase().startsWith("zh") ? "zh-TW" : "en";
}
const lng = initialLanguage(globalThis.location?.search ?? "", navigator.language ?? "");
i18n.on("languageChanged", (language) => {
  document.documentElement.lang = language === "pseudo" ? "en" : language;
});
void i18n.use(initReactI18next).init({
  resources: {},
  partialBundledLanguages: true,
  lng,
  fallbackLng: false,
  // one placeholder syntax everywhere: `{name}`, as in the generated error catalog (06 §4.7)
  interpolation: { escapeValue: false, prefix: "{", suffix: "}" },
});

async function catalog(language: "zh-TW" | "en"): Promise<Record<string, unknown>> {
  if (language === "zh-TW") {
    const [base, errors, solo, checks] = await Promise.all([
      import("@opa/i18n/locales/zh-TW.json?opa-features"),
      import("@opa/i18n/errors.zh-TW.json"),
      import("@opa/i18n/errors.solo.zh-TW.json"),
      import("@opa/i18n/checks.zh-TW.json"),
    ]);
    return { ...base.default, errors: withSolo(errors.default as Entries, solo.default as Entries), checks: flat(checks.default as Entries) };
  }
  const [base, errors, solo, checks] = await Promise.all([
    import("@opa/i18n/locales/en.json?opa-features"),
    import("@opa/i18n/errors.en.json"),
    import("@opa/i18n/errors.solo.en.json"),
    import("@opa/i18n/checks.en.json"),
  ]);
  return { ...base.default, errors: withSolo(errors.default as Entries, solo.default as Entries), checks: flat(checks.default as Entries) };
}

/** A partial i18next resource bundle must never mask a missing screen. Retry failed requests. */
export function loadOnce<T>(fetcher: (language: string) => Promise<T>) {
  const pending = new Map<string, Promise<T>>();
  return (language: string): Promise<T> => {
    const cached = pending.get(language);
    if (cached) return cached;
    const request = fetcher(language).catch((error) => {
      pending.delete(language);
      throw error;
    });
    pending.set(language, request);
    return request;
  };
}

function register(language: string, strings: object) {
  i18n.addResourceBundle(language, "translation", language === "pseudo" ? pseudo(strings) : strings, true, true);
}

const loadLibrary = loadOnce(async (language) => {
  const base = language === "zh-TW"
    ? await import("@opa/i18n/locales/zh-TW.json?opa-library")
    : await import("@opa/i18n/locales/en.json?opa-library");
  register(language, base.default);
});

export const loadLanguage = loadOnce(async (language) => {
  const [, extra] = await Promise.all([loadLibrary(language), catalog(language === "zh-TW" ? "zh-TW" : "en")]);
  register(language, extra);
});

/** Code and translations start together, and React reveals the screen only when both are ready. */
export async function withLanguage<T>(page: Promise<T>): Promise<T> {
  return (await Promise.all([page, loadLanguage(i18n.language)]))[0];
}

let selection = 0;
export async function switchLanguage(language: string): Promise<void> {
  const request = ++selection;
  await loadLanguage(language);
  if (request !== selection) return;
  await i18n.changeLanguage(language);
  if (language === "en" || language === "zh-TW") {
    try { localStorage.setItem("opa.language", language); } catch { /* session only */ }
  }
}

export const i18nReady = globalThis.location?.pathname === "/" ? loadLibrary(lng) : loadLanguage(lng);
export default i18n;
