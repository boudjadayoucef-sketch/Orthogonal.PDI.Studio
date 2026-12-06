/**
 * ============================================================================
 * ORTHOGONAL PD&I STUDIO — SA-04 LOT 02 (WORKFLOW 4.3)
 * Contrats partagés, whitelist de clés et validation stricte pour :
 * - Settings Management (`public.app_settings`)
 * - Country Restrictions (`key = 'country_restrictions'`)
 *
 * Module 100 % portable (zéro import serveur, zéro Vercel SDK, zéro `process.env`,
 * zéro secret) utilisable à la fois côté serveur Node.js et côté UI navigateur.
 * ============================================================================
 */

import {
  PDI_DEFAULT_COUNTRIES,
  type PdiCountryConfig,
} from "../data/pdiGeoData.js";

export type Sa04CountryConfig = PdiCountryConfig;

export const SA04_ALLOWED_SETTINGS_KEYS = ["country_restrictions"] as const;
export type Sa04AllowedSettingKey = (typeof SA04_ALLOWED_SETTINGS_KEYS)[number];

export type Sa04SettingsConfigSourceStatus =
  | "database"
  | "default_fallback"
  | "invalid_config"
  | "source_unavailable";

export interface Sa04SettingDescriptor {
  readonly key: Sa04AllowedSettingKey;
  readonly titleEn: string;
  readonly titleFr: string;
  readonly descriptionEn: string;
  readonly descriptionFr: string;
  readonly isPublicRequired: boolean;
  readonly schemaVersion: 1;
}

export const SA04_SETTINGS_DESCRIPTORS: Readonly<
  Record<Sa04AllowedSettingKey, Sa04SettingDescriptor>
> = {
  country_restrictions: {
    key: "country_restrictions",
    titleEn: "Country Restrictions & Payment Gateways",
    titleFr: "Restrictions géographiques & passerelles de paiement",
    descriptionEn:
      "Authoritative whitelist of countries allowed for registration and payment order creation, including regional currency and gateway routing (Slick-Pay / Paddle).",
    descriptionFr:
      "Liste blanche autoritative des pays autorisés à l'inscription et à la création de commandes, incluant devise et routage passerelle (Slick-Pay / Paddle).",
    isPublicRequired: true,
    schemaVersion: 1,
  },
};

export interface Sa04CountryRestrictionsValue {
  readonly version: 1;
  readonly countries: readonly Sa04CountryConfig[];
}

export interface Sa04SettingSummary {
  readonly key: Sa04AllowedSettingKey;
  readonly value: Sa04CountryRestrictionsValue;
  readonly isPublic: boolean;
  readonly updatedBy: string | null;
  readonly updatedByEmail: string | null;
  readonly createdAt: string | null;
  readonly updatedAt: string | null;
  readonly versionToken?: string;
  readonly sourceStatus: Sa04SettingsConfigSourceStatus;
  readonly schemaVersion: 1;
}

export interface Sa04ValidationSuccess<T> {
  readonly ok: true;
  readonly data: T;
}

export interface Sa04ValidationFailure {
  readonly ok: false;
  readonly code: string;
  readonly error: string;
}

export type Sa04ValidationResult<T> =
  | Sa04ValidationSuccess<T>
  | Sa04ValidationFailure;

export function isSa04ValidationFailure<T>(
  result: Sa04ValidationResult<T>
): result is Sa04ValidationFailure {
  return result.ok === false;
}

const ALLOWED_CURRENCIES = new Set<PdiCountryConfig["currency"]>(["DZD", "EUR", "USD"]);
const CURRENCY_TO_SYMBOL: Readonly<Record<PdiCountryConfig["currency"], string>> = {
  DZD: "DZD",
  EUR: "€",
  USD: "$",
};
const ALLOWED_GATEWAYS = new Set<PdiCountryConfig["paymentGateway"]>([
  "slickpay_baridimob",
  "paddle",
]);

const COUNTRY_CODE_REGEX = /^[A-Za-z]{2}$/;
const PHONE_CODE_REGEX = /^\+[0-9]{1,6}$/;

const ALLOWED_VALUE_OBJECT_KEYS = new Set(["version", "countries"]);
const ALLOWED_COUNTRY_KEYS = new Set([
  "code",
  "name",
  "flag",
  "phoneCode",
  "currency",
  "currencySymbol",
  "paymentGateway",
  "allowed",
  "defaultCities",
]);

export const SA04_FORBIDDEN_ACTOR_OVERRIDE_FIELDS = [
  "actorUserId",
  "actor_user_id",
  "actorEmail",
  "actor_email",
  "actorId",
  "actor_id",
] as const;

export const SA04_FORBIDDEN_SERVER_MANAGED_FIELDS = [
  "updatedBy",
  "updated_by",
  "createdAt",
  "created_at",
  "updatedAt",
  "updated_at",
] as const;

const SUPABASE_SECRET_KEY_PREFIX = ["sb", "_secret"].join("");

const SENSITIVE_SETTING_KEY_REGEX = new RegExp(
  `(?:^|[_.-])(password|passwd|pwd|secret|token|jwt|api[_-]?key|private[_-]?key|client[_-]?secret|authorization|cookie|session[_-]?key|refresh[_-]?token|access[_-]?token|service[_-]?role|${SUPABASE_SECRET_KEY_PREFIX}|sbp_|credential)(?:$|[_.-])`,
  "i"
);

const SENSITIVE_SETTING_VALUE_PATTERNS: readonly RegExp[] = [
  new RegExp(`\\b${SUPABASE_SECRET_KEY_PREFIX}_[A-Za-z0-9._-]+\\b`, "i"),
  /\bsbp_[A-Za-z0-9._-]{8,}\b/i,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}\b/,
  /\bBearer\s+[A-Za-z0-9._~+/-]{10,}=*/i,
  /\bsk_(?:live|test)_[0-9a-zA-Z]{8,}\b/,
  /\bpdl_ntfset_[0-9a-zA-Z_]{6,}\b/i,
  /-----BEGIN\s+[A-Z0-9\s]*PRIVATE KEY-----/i,
];

export function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return (
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.getPrototypeOf(value) === Object.prototype
  );
}

export function isAllowedSa04SettingKey(key: unknown): key is Sa04AllowedSettingKey {
  return (
    typeof key === "string" &&
    (SA04_ALLOWED_SETTINGS_KEYS as readonly string[]).includes(key)
  );
}

/**
 * Détecte récursivement toute tentative d'injection de secret, jeton, clé privée
 * ou mot de passe dans les clés ou valeurs JSON d'un paramètre applicatif.
 */
export function findSensitiveSettingViolation(
  input: unknown,
  pathPrefix = "value",
  depth = 0
): string | null {
  if (depth > 8) {
    return `${pathPrefix}: excessive nesting depth`;
  }

  if (typeof input === "string") {
    for (const pattern of SENSITIVE_SETTING_VALUE_PATTERNS) {
      if (pattern.test(input)) {
        return `${pathPrefix}: sensitive secret pattern is strictly forbidden in app_settings`;
      }
    }
    return null;
  }

  if (Array.isArray(input)) {
    for (let i = 0; i < input.length; i += 1) {
      const violation = findSensitiveSettingViolation(
        input[i],
        `${pathPrefix}[${i}]`,
        depth + 1
      );
      if (violation) return violation;
    }
    return null;
  }

  if (input !== null && typeof input === "object") {
    for (const [key, val] of Object.entries(input as Record<string, unknown>)) {
      if (SENSITIVE_SETTING_KEY_REGEX.test(key.trim())) {
        return `${pathPrefix}.${key}: sensitive key name is strictly forbidden in app_settings`;
      }
      const violation = findSensitiveSettingViolation(
        val,
        `${pathPrefix}.${key}`,
        depth + 1
      );
      if (violation) return violation;
    }
  }

  return null;
}

function validateSingleCountryEntry(
  rawEntry: unknown,
  index: number
): Sa04ValidationResult<Sa04CountryConfig> {
  if (!isPlainRecord(rawEntry)) {
    return {
      ok: false,
      code: "settings/invalid-country-entry",
      error: `Country entry at index ${index} must be a plain JSON object.`,
    };
  }

  const keys = Object.keys(rawEntry);
  for (const key of keys) {
    if (!ALLOWED_COUNTRY_KEYS.has(key)) {
      return {
        ok: false,
        code: "settings/unknown-country-property",
        error: `Unknown property '${key}' in country entry at index ${index}.`,
      };
    }
  }

  const rawCode = rawEntry.code;
  if (typeof rawCode !== "string" || !COUNTRY_CODE_REGEX.test(rawCode.trim())) {
    return {
      ok: false,
      code: "settings/invalid-country-code",
      error: `Invalid ISO alpha-2 country code at index ${index}.`,
    };
  }
  const code = rawCode.trim().toUpperCase();

  const rawName = rawEntry.name;
  if (typeof rawName !== "string") {
    return {
      ok: false,
      code: "settings/invalid-country-name",
      error: `Country '${code}' requires a string 'name'.`,
    };
  }
  const name = rawName.trim();
  if (name.length < 1 || name.length > 80) {
    return {
      ok: false,
      code: "settings/invalid-country-name",
      error: `Country '${code}' name must be between 1 and 80 characters.`,
    };
  }

  const rawFlag = rawEntry.flag;
  if (typeof rawFlag !== "string") {
    return {
      ok: false,
      code: "settings/invalid-country-flag",
      error: `Country '${code}' requires a string 'flag'.`,
    };
  }
  const flag = rawFlag.trim();
  if (flag.length > 16) {
    return {
      ok: false,
      code: "settings/invalid-country-flag",
      error: `Country '${code}' flag must not exceed 16 characters.`,
    };
  }

  const rawPhoneCode = rawEntry.phoneCode;
  if (
    typeof rawPhoneCode !== "string" ||
    !PHONE_CODE_REGEX.test(rawPhoneCode.trim())
  ) {
    return {
      ok: false,
      code: "settings/invalid-phone-code",
      error: `Country '${code}' phoneCode must match '+<digits>' (1..6 digits).`,
    };
  }
  const phoneCode = rawPhoneCode.trim();

  const rawCurrency = rawEntry.currency;
  if (
    typeof rawCurrency !== "string" ||
    !ALLOWED_CURRENCIES.has(rawCurrency as PdiCountryConfig["currency"])
  ) {
    return {
      ok: false,
      code: "settings/invalid-currency",
      error: `Country '${code}' currency must strictly be one of DZD, EUR, or USD.`,
    };
  }
  const currency = rawCurrency as PdiCountryConfig["currency"];

  const rawCurrencySymbol = rawEntry.currencySymbol;
  const expectedSymbol = CURRENCY_TO_SYMBOL[currency];
  if (
    typeof rawCurrencySymbol !== "string" ||
    rawCurrencySymbol.trim() !== expectedSymbol
  ) {
    return {
      ok: false,
      code: "settings/invalid-currency-symbol",
      error: `Country '${code}' currencySymbol must strictly match '${expectedSymbol}' for currency '${currency}'.`,
    };
  }

  const rawGateway = rawEntry.paymentGateway;
  if (
    typeof rawGateway !== "string" ||
    !ALLOWED_GATEWAYS.has(rawGateway as PdiCountryConfig["paymentGateway"])
  ) {
    return {
      ok: false,
      code: "settings/invalid-payment-gateway",
      error: `Country '${code}' paymentGateway must strictly be 'slickpay_baridimob' or 'paddle'.`,
    };
  }
  const paymentGateway = rawGateway as PdiCountryConfig["paymentGateway"];

  if (paymentGateway === "slickpay_baridimob" && currency !== "DZD") {
    return {
      ok: false,
      code: "settings/inconsistent-gateway-currency",
      error: `Country '${code}' uses slickpay_baridimob and must therefore use currency 'DZD'.`,
    };
  }
  if (paymentGateway === "paddle" && currency === "DZD") {
    return {
      ok: false,
      code: "settings/inconsistent-gateway-currency",
      error: `Country '${code}' uses paddle and cannot use currency 'DZD'.`,
    };
  }

  // Aucune coercition silencieuse sur `allowed` (boolean strict obligatoire)
  if (typeof rawEntry.allowed !== "boolean") {
    return {
      ok: false,
      code: "settings/invalid-allowed-flag",
      error: `Country '${code}' requires a strict boolean 'allowed' field.`,
    };
  }

  const rawCities = rawEntry.defaultCities;
  if (!Array.isArray(rawCities) || rawCities.length > 150) {
    return {
      ok: false,
      code: "settings/invalid-default-cities",
      error: `Country '${code}' defaultCities must be an array of at most 150 strings.`,
    };
  }

  const normalizedCities: string[] = [];
  const seenCities = new Set<string>();
  for (let cityIdx = 0; cityIdx < rawCities.length; cityIdx += 1) {
    const cityItem = rawCities[cityIdx];
    if (typeof cityItem !== "string") {
      return {
        ok: false,
        code: "settings/invalid-default-cities",
        error: `Country '${code}' defaultCities[${cityIdx}] must be a string.`,
      };
    }
    const cleanCity = cityItem.trim();
    if (cleanCity.length < 1 || cleanCity.length > 100) {
      return {
        ok: false,
        code: "settings/invalid-default-cities",
        error: `Country '${code}' defaultCities[${cityIdx}] must be between 1 and 100 characters.`,
      };
    }
    const dedupKey = cleanCity.toLowerCase();
    if (!seenCities.has(dedupKey)) {
      seenCities.add(dedupKey);
      normalizedCities.push(cleanCity);
    }
  }

  return {
    ok: true,
    data: {
      code,
      name,
      flag,
      phoneCode,
      currency,
      currencySymbol: expectedSymbol,
      paymentGateway,
      allowed: rawEntry.allowed,
      defaultCities: normalizedCities,
    },
  };
}

/**
 * Validation stricte de la valeur `country_restrictions` lors d'une écriture admin
 * ou d'une lecture autoritative depuis PostgreSQL.
 */
export function validateCountryRestrictionsValue(
  rawValue: unknown,
  options: { allowLegacyArray?: boolean } = {}
): Sa04ValidationResult<Sa04CountryRestrictionsValue> {
  const secretViolation = findSensitiveSettingViolation(rawValue, "value");
  if (secretViolation) {
    return {
      ok: false,
      code: "settings/forbidden-sensitive-content",
      error: secretViolation,
    };
  }

  let rawCountries: unknown;
  if (Array.isArray(rawValue)) {
    if (!options.allowLegacyArray) {
      return {
        ok: false,
        code: "settings/invalid-country-restrictions-schema",
        error:
          "country_restrictions value must be an object with { version: 1, countries: [...] }.",
      };
    }
    rawCountries = rawValue;
  } else if (isPlainRecord(rawValue)) {
    for (const key of Object.keys(rawValue)) {
      if (!ALLOWED_VALUE_OBJECT_KEYS.has(key)) {
        return {
          ok: false,
          code: "settings/unknown-setting-property",
          error: `Unknown property '${key}' in country_restrictions value.`,
        };
      }
    }
    if (rawValue.version !== undefined && rawValue.version !== 1) {
      return {
        ok: false,
        code: "settings/invalid-schema-version",
        error: "country_restrictions.version must strictly equal 1 when provided.",
      };
    }
    rawCountries = rawValue.countries;
  } else {
    return {
      ok: false,
      code: "settings/invalid-country-restrictions-schema",
      error: "country_restrictions value must be a JSON object.",
    };
  }

  if (!Array.isArray(rawCountries) || rawCountries.length === 0) {
    return {
      ok: false,
      code: "settings/empty-countries-list",
      error: "country_restrictions.countries must be a non-empty array.",
    };
  }
  if (rawCountries.length > 250) {
    return {
      ok: false,
      code: "settings/too-many-countries",
      error: "country_restrictions.countries cannot exceed 250 entries.",
    };
  }

  const seenCodes = new Set<string>();
  const normalizedCountries: Sa04CountryConfig[] = [];

  for (let i = 0; i < rawCountries.length; i += 1) {
    const entryValidation = validateSingleCountryEntry(rawCountries[i], i);
    if (isSa04ValidationFailure(entryValidation)) {
      return entryValidation;
    }
    const normalized = entryValidation.data;
    if (seenCodes.has(normalized.code)) {
      return {
        ok: false,
        code: "settings/duplicate-country-code",
        error: `Duplicate ISO country code '${normalized.code}' is not allowed.`,
      };
    }
    seenCodes.add(normalized.code);
    normalizedCountries.push(normalized);
  }

  return {
    ok: true,
    data: {
      version: 1,
      countries: normalizedCountries,
    },
  };
}

export function cloneDefaultCountryRestrictionsValue(): Sa04CountryRestrictionsValue {
  const validated = validateCountryRestrictionsValue({
    version: 1,
    countries: PDI_DEFAULT_COUNTRIES.map((country) => ({
      ...country,
      defaultCities: [...country.defaultCities],
    })),
  });
  if (isSa04ValidationFailure(validated)) {
    throw new Error(`Invalid built-in PDI_DEFAULT_COUNTRIES: ${validated.error}`);
  }
  return validated.data;
}

export interface Sa04GatewayCurrencyResolution {
  readonly provider: PdiCountryConfig["paymentGateway"];
  readonly orderCurrency: "DZD" | "EUR";
  readonly profileCurrency: PdiCountryConfig["currency"];
  readonly catalogMismatchNote: string | null;
}

/**
 * Résout de manière cohérente la passerelle et la devise serveur à partir d'une entrée
 * pays validée :
 * - `slickpay_baridimob` => `DZD` (PDI_PRICING_DZD)
 * - `paddle` => catalogue `PDI_PRICING_INTERNATIONAL` (uniquement en `EUR` dans le code actuel)
 */
export function resolveSa04GatewayAndCurrency(
  country: Sa04CountryConfig
): Sa04GatewayCurrencyResolution {
  if (country.paymentGateway === "slickpay_baridimob") {
    return {
      provider: "slickpay_baridimob",
      orderCurrency: "DZD",
      profileCurrency: "DZD",
      catalogMismatchNote: null,
    };
  }

  return {
    provider: "paddle",
    orderCurrency: "EUR",
    profileCurrency: country.currency,
    catalogMismatchNote:
      country.currency === "USD"
        ? "PDI_PRICING_INTERNATIONAL currently defines EUR amounts only; Paddle checkout bills in EUR until a dedicated USD catalog is configured."
        : null,
  };
}

export type CanonicalCountryCodeNormalizationResult =
  | {
      readonly ok: true;
      readonly code: string;
    }
  | {
      readonly ok: false;
      readonly code: "country/invalid-code";
      readonly error: string;
    };

/**
 * Normalisation et validation déterministe d'un code pays ISO alpha-2 :
 * - Chaîne obligatoire non vide (aucune déduction IP/locale ni valeur par défaut silencieuse)
 * - Suppression des espaces périphériques et mise en majuscules
 * - Validation stricte ISO alpha-2 (`^[A-Z]{2}$`, rejet des chaînes vides, ambiguës ou noms complets)
 */
export function normalizeCanonicalCountryCode(
  rawCountryCode: unknown
): CanonicalCountryCodeNormalizationResult {
  if (typeof rawCountryCode !== "string") {
    return {
      ok: false,
      code: "country/invalid-code",
      error: "Invalid or missing countryCode parameter (2-letter ISO alpha-2 code required).",
    };
  }

  const trimmed = rawCountryCode.trim();
  if (!COUNTRY_CODE_REGEX.test(trimmed)) {
    return {
      ok: false,
      code: "country/invalid-code",
      error: "Invalid countryCode parameter (2-letter ISO alpha-2 code required).",
    };
  }

  return {
    ok: true,
    code: trimmed.toUpperCase(),
  };
}

/**
 * Vérifie que le nom de pays éventuellement envoyé par le client ne contredit pas
 * le nom canonique dérivé du code ISO côté serveur.
 */
export function doesClientCountryNameMatch(
  rawClientCountryName: unknown,
  canonicalCountryName: string
): boolean {
  if (rawClientCountryName === undefined || rawClientCountryName === null) {
    return true;
  }
  if (typeof rawClientCountryName !== "string") {
    return false;
  }
  const trimmed = rawClientCountryName.trim();
  if (trimmed.length === 0) {
    return true;
  }
  return (
    trimmed.toLocaleLowerCase("fr") ===
    canonicalCountryName.trim().toLocaleLowerCase("fr")
  );
}

export type CanonicalCountryCatalogResolutionResult =
  | {
      readonly ok: true;
      readonly country: Sa04CountryConfig;
      readonly countryCode: string;
      readonly countryName: string;
      readonly routing: Sa04GatewayCurrencyResolution;
    }
  | {
      readonly ok: false;
      readonly statusCode: 400 | 403;
      readonly code:
        | "country/invalid-code"
        | "country/name-mismatch"
        | "country/not-allowed";
      readonly error: string;
      readonly country: Sa04CountryConfig | null;
    };

/**
 * Résolveur métier canonique unique pays -> éligibilité, nom canonique, passerelle et devise.
 * Utilisé à l'identique par /api/public/countries, l'inscription, les commandes et la config paiement.
 */
export function resolveSa04CountryFromCatalog(
  countries: readonly Sa04CountryConfig[],
  rawCountryCode: unknown,
  options: { clientCountryName?: unknown } = {}
): CanonicalCountryCatalogResolutionResult {
  const normalized = normalizeCanonicalCountryCode(rawCountryCode);
  if (!normalized.ok) {
    return {
      ok: false,
      statusCode: 400,
      code: "country/invalid-code",
      error: (normalized as { error: string }).error,
      country: null,
    };
  }

  const matchedCountry =
    countries.find((item) => item.code.toUpperCase() === normalized.code) ?? null;

  if (!matchedCountry || matchedCountry.allowed !== true) {
    return {
      ok: false,
      statusCode: 403,
      code: "country/not-allowed",
      error: `Service registration and orders are currently unavailable for country '${normalized.code}'.`,
      country: matchedCountry,
    };
  }

  if (
    !doesClientCountryNameMatch(options.clientCountryName, matchedCountry.name)
  ) {
    return {
      ok: false,
      statusCode: 400,
      code: "country/name-mismatch",
      error: `Client-supplied country '${String(options.clientCountryName)}' does not match canonical country '${matchedCountry.name}' for code '${matchedCountry.code}'.`,
      country: matchedCountry,
    };
  }

  return {
    ok: true,
    country: matchedCountry,
    countryCode: matchedCountry.code,
    countryName: matchedCountry.name,
    routing: resolveSa04GatewayAndCurrency(matchedCountry),
  };
}

