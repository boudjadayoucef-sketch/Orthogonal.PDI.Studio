import { SUPER_ADMIN_TRANSLATIONS_EN } from "./en";
import { SUPER_ADMIN_TRANSLATIONS_FR } from "./fr";
import type {
  SuperAdminLocale,
  SuperAdminTranslationDictionary,
  SuperAdminTranslationKey,
} from "./types";

export type {
  SuperAdminLocale,
  SuperAdminTranslationDictionary,
  SuperAdminTranslationKey,
} from "./types";
export { SUPER_ADMIN_TRANSLATIONS_EN } from "./en";
export { SUPER_ADMIN_TRANSLATIONS_FR } from "./fr";

export const DEFAULT_SUPER_ADMIN_LOCALE: SuperAdminLocale = "en";

export const SUPER_ADMIN_TRANSLATIONS: Readonly<
  Record<SuperAdminLocale, Partial<SuperAdminTranslationDictionary>>
> = {
  en: SUPER_ADMIN_TRANSLATIONS_EN,
  fr: SUPER_ADMIN_TRANSLATIONS_FR,
};

export function resolveSuperAdminLocale(input?: string | null): SuperAdminLocale {
  if (typeof input !== "string") {
    return DEFAULT_SUPER_ADMIN_LOCALE;
  }
  const normalized = input.trim().toLowerCase();
  if (normalized === "fr" || normalized.startsWith("fr-")) {
    return "fr";
  }
  return DEFAULT_SUPER_ADMIN_LOCALE;
}

export function tAdmin(
  locale: SuperAdminLocale | string | null | undefined,
  key: SuperAdminTranslationKey,
  vars?: Record<string, string | number>,
  dictionaries: Readonly<
    Record<SuperAdminLocale, Partial<SuperAdminTranslationDictionary>>
  > = SUPER_ADMIN_TRANSLATIONS
): string {
  const resolved = resolveSuperAdminLocale(locale);
  const localizedDict = dictionaries[resolved] ?? {};
  const englishDict = dictionaries.en ?? SUPER_ADMIN_TRANSLATIONS_EN;
  const fallbackTemplate = englishDict[key] ?? SUPER_ADMIN_TRANSLATIONS_EN[key] ?? key;
  const candidate = localizedDict[key];
  const template =
    typeof candidate === "string" && candidate.trim().length > 0 ? candidate : fallbackTemplate;

  if (!vars) {
    return template;
  }

  return template.replace(/\{([a-zA-Z0-9_]+)\}/g, (_match, varName: string) => {
    const val = vars[varName];
    return val !== undefined && val !== null ? String(val) : `{${varName}}`;
  });
}

export function formatAdminDate(
  value: string | null | undefined,
  locale: SuperAdminLocale | string | null | undefined
): string {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  const resolved = resolveSuperAdminLocale(locale);
  return date.toLocaleString(resolved === "fr" ? "fr-FR" : "en-GB", {
    year: "numeric",
    month: "short",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}
