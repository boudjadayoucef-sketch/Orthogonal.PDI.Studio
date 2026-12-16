export type UrlValidationReason =
  | "missing"
  | "placeholder"
  | "invalid_format"
  | "insecure_protocol"
  | "embedded_credentials"
  | "forbidden_chars";

export interface ValidatedPublicOrigin {
  readonly isConfigured: boolean;
  readonly isPlaceholder: boolean;
  readonly origin: string | null;
  readonly reason: UrlValidationReason | null;
}

export interface NavigationDestination {
  readonly id: "saas_home" | "saas_signin" | "saas_signup" | "saas_reset_password";
  readonly status: "placeholder_unwired" | "ready";
  readonly href: string | null;
  readonly fallbackTarget: "modal_notice" | "section_pricing";
}

export interface MarketingNavigationContractState {
  readonly integrationPhase: "LP-07_SAAS_HANDOFF";
  readonly liveHandoffEnabled: boolean;
  readonly marketingPublicOrigin: ValidatedPublicOrigin;
  readonly saasAppOrigin: ValidatedPublicOrigin;
  readonly publicApiBaseOrigin: ValidatedPublicOrigin;
  readonly destinations: {
    readonly saasHome: NavigationDestination;
    readonly saasSignIn: NavigationDestination;
    readonly saasSignUp: NavigationDestination;
    readonly saasResetPassword: NavigationDestination;
  };
}

export interface MarketingNavigationEnvInput {
  readonly VITE_MARKETING_PUBLIC_URL?: string;
  readonly VITE_SAAS_APP_URL?: string;
  readonly VITE_PUBLIC_API_BASE_URL?: string;
  readonly VITE_SAAS_HANDOFF_ENABLED?: string;
  readonly MODE?: string;
  readonly NODE_ENV?: string;
}

export const DEFAULT_VERIFIED_SAAS_APP_URL =
  "https://orthogonal-pdi-studio.vercel.app" as const;

export const DEFAULT_SAAS_HANDOFF_ENABLED = "true" as const;

export const PLACEHOLDER_HOST_PATTERNS: readonly RegExp[] = [
  /\.invalid$/i,
  /\.example$/i,
  /\.test$/i,
  /^example\.(com|org|net)$/i,
  /^(www\.)?orthogonalpdi\.com$/i,
  /^app\.orthogonalpdi\.com$/i,
];

const CONTROL_OR_FORBIDDEN_URL_CHARS = /[\x00-\x1f\x7f\s'"\\<>*;]/;

export function readMarketingNavigationEnv(
  customEnv?: MarketingNavigationEnvInput
): MarketingNavigationEnvInput {
  if (customEnv) {
    return customEnv;
  }
  const metaEnv: Record<string, string | undefined> =
    typeof import.meta !== "undefined" &&
    (import.meta as { env?: Record<string, string | undefined> }).env
      ? (import.meta as { env: Record<string, string | undefined> }).env
      : {};

  return {
    VITE_MARKETING_PUBLIC_URL: metaEnv.VITE_MARKETING_PUBLIC_URL,
    VITE_SAAS_APP_URL: metaEnv.VITE_SAAS_APP_URL ?? DEFAULT_VERIFIED_SAAS_APP_URL,
    VITE_PUBLIC_API_BASE_URL: metaEnv.VITE_PUBLIC_API_BASE_URL,
    VITE_SAAS_HANDOFF_ENABLED:
      metaEnv.VITE_SAAS_HANDOFF_ENABLED ?? DEFAULT_SAAS_HANDOFF_ENABLED,
    MODE: metaEnv.MODE,
  };
}

export function isPlaceholderHostname(hostname: string): boolean {
  const normalized = hostname.trim().toLowerCase();
  return PLACEHOLDER_HOST_PATTERNS.some((pattern) => pattern.test(normalized));
}

export function validatePublicOriginUrl(
  rawUrl: unknown,
  options: { allowLocalhostHttp?: boolean } = {}
): ValidatedPublicOrigin {
  if (typeof rawUrl !== "string" || rawUrl.trim() === "") {
    return {
      isConfigured: false,
      isPlaceholder: false,
      origin: null,
      reason: "missing",
    };
  }

  const trimmed = rawUrl.trim();
  if (CONTROL_OR_FORBIDDEN_URL_CHARS.test(trimmed)) {
    return {
      isConfigured: false,
      isPlaceholder: false,
      origin: null,
      reason: "forbidden_chars",
    };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return {
      isConfigured: false,
      isPlaceholder: false,
      origin: null,
      reason: "invalid_format",
    };
  }

  if (parsed.username || parsed.password) {
    return {
      isConfigured: false,
      isPlaceholder: false,
      origin: null,
      reason: "embedded_credentials",
    };
  }

  const hostname = parsed.hostname.toLowerCase();
  const isLocalhost = hostname === "localhost" || hostname === "127.0.0.1";

  if (parsed.protocol !== "https:") {
    const allowedLocal =
      options.allowLocalhostHttp === true &&
      isLocalhost &&
      parsed.protocol === "http:";
    if (!allowedLocal) {
      return {
        isConfigured: false,
        isPlaceholder: false,
        origin: null,
        reason: "insecure_protocol",
      };
    }
  }

  if (isPlaceholderHostname(hostname)) {
    return {
      isConfigured: false,
      isPlaceholder: true,
      origin: null,
      reason: "placeholder",
    };
  }

  return {
    isConfigured: true,
    isPlaceholder: false,
    origin: parsed.origin.toLowerCase(),
    reason: null,
  };
}

/**
 * Builds clean SaaS entry URLs without unsupported query params (no returnTo, no plan param).
 * Verified SaaS auth stage entry uses `/#auth`.
 */
export function buildSaasDestinationUrl(
  saasOrigin: string,
  routeType: "landing" | "auth" | "reset-password"
): string {
  const base = saasOrigin.replace(/\/+$/, "");

  switch (routeType) {
    case "landing":
      return `${base}/#landing`;
    case "auth":
      return `${base}/#auth`;
    case "reset-password":
      return `${base}/auth/reset-password`;
  }
}

export function resolveMarketingNavigationContract(
  customEnv?: MarketingNavigationEnvInput,
  options: { allowLocalhostHttp?: boolean } = {}
): MarketingNavigationContractState {
  const env = readMarketingNavigationEnv(customEnv);
  const mode = (env.MODE ?? env.NODE_ENV ?? "production").toLowerCase();
  const allowLocal = options.allowLocalhostHttp === true && mode !== "production";

  const marketingPublicOrigin = validatePublicOriginUrl(
    env.VITE_MARKETING_PUBLIC_URL,
    { allowLocalhostHttp: allowLocal }
  );
  const saasAppOrigin = validatePublicOriginUrl(env.VITE_SAAS_APP_URL, {
    allowLocalhostHttp: allowLocal,
  });
  const publicApiBaseOrigin = validatePublicOriginUrl(
    env.VITE_PUBLIC_API_BASE_URL,
    { allowLocalhostHttp: allowLocal }
  );

  // Handoff stays strictly disabled unless explicitly enabled AND URL is valid & non-placeholder
  const handoffFlagEnabled =
    String(env.VITE_SAAS_HANDOFF_ENABLED ?? "false")
      .trim()
      .toLowerCase() === "true";
  const canWireExternalSaas =
    handoffFlagEnabled &&
    saasAppOrigin.isConfigured &&
    saasAppOrigin.origin !== null;

  const makeDestination = (
    id: NavigationDestination["id"],
    routeType: "landing" | "auth" | "reset-password"
  ): NavigationDestination => {
    if (!canWireExternalSaas || !saasAppOrigin.origin) {
      return {
        id,
        status: "placeholder_unwired",
        href: null,
        fallbackTarget: "modal_notice",
      };
    }
    return {
      id,
      status: "ready",
      href: buildSaasDestinationUrl(saasAppOrigin.origin, routeType),
      fallbackTarget: "modal_notice",
    };
  };

  return {
    integrationPhase: "LP-07_SAAS_HANDOFF",
    liveHandoffEnabled: canWireExternalSaas,
    marketingPublicOrigin,
    saasAppOrigin,
    publicApiBaseOrigin,
    destinations: {
      saasHome: makeDestination("saas_home", "landing"),
      saasSignIn: makeDestination("saas_signin", "auth"),
      saasSignUp: makeDestination("saas_signup", "auth"),
      saasResetPassword: makeDestination("saas_reset_password", "reset-password"),
    },
  };
}

export function isAllowedPostAuthReturnUrl(
  candidateUrl: unknown,
  allowedOrigins: readonly string[]
): boolean {
  const checked = validatePublicOriginUrl(candidateUrl, { allowLocalhostHttp: false });
  if (!checked.isConfigured || !checked.origin) {
    return false;
  }
  const normalizedAllowed = new Set(
    allowedOrigins.map((origin) => origin.trim().toLowerCase())
  );
  return normalizedAllowed.has(checked.origin);
}
