import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Globe,
  Loader2,
  Lock,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  Search,
  Settings,
} from "lucide-react";
import {
  fetchSa04Settings,
  updateSa04Setting,
  type Sa04ClientSettingItem,
  type Sa04ClientSettingsListResponse,
  type Sa04ClientUpdateSettingPayload,
  type Sa04ClientUpdateSettingResponse,
} from "../../lib/supabaseSuperAdminSa04Api";
import { PdiSupabaseAuthError } from "../../lib/supabaseAuth";
import {
  cloneDefaultCountryRestrictionsValue,
  isSa04ValidationFailure,
  validateCountryRestrictionsValue,
  type Sa04AllowedSettingKey,
  type Sa04CountryConfig,
} from "./sa04SettingsFoundation";
import {
  DEFAULT_SUPER_ADMIN_LOCALE,
  formatAdminDate,
  tAdmin,
  type SuperAdminLocale,
} from "./i18n";

export interface Sa04SettingsAndCountriesSectionProps {
  readonly mode: "country_restrictions" | "settings";
  readonly locale?: SuperAdminLocale;
  readonly canManageSettings?: boolean;
  readonly loadSettings?: () => Promise<Sa04ClientSettingsListResponse>;
  readonly saveSetting?: (
    key: Sa04AllowedSettingKey,
    payload: Sa04ClientUpdateSettingPayload
  ) => Promise<Sa04ClientUpdateSettingResponse>;
  readonly onSettingsSaved?: () => void;
  readonly onOpenCountryRestrictions?: () => void;
  readonly initialData?: Sa04ClientSettingsListResponse | null;
  readonly initialError?: string | null;
  readonly initialLoading?: boolean;
  readonly initialForbidden?: boolean;
}

const CURRENCY_SYMBOL_BY_CODE: Readonly<
  Record<Sa04CountryConfig["currency"], string>
> = {
  DZD: "DZD",
  EUR: "€",
  USD: "$",
};

function extractErrorDetails(err: unknown): {
  message: string;
  isForbidden: boolean;
  isValidation: boolean;
} {
  if (err instanceof PdiSupabaseAuthError) {
    return {
      message: `${err.message} (${err.code})`,
      isForbidden: err.status === 403,
      isValidation: err.status === 400 || err.status === 422,
    };
  }
  if (err instanceof Error && err.message.trim().length > 0) {
    return {
      message: err.message,
      isForbidden: false,
      isValidation: false,
    };
  }
  return {
    message: "Unexpected error",
    isForbidden: false,
    isValidation: false,
  };
}

export const Sa04SettingsAndCountriesSection: React.FC<
  Sa04SettingsAndCountriesSectionProps
> = ({
  mode,
  locale = DEFAULT_SUPER_ADMIN_LOCALE,
  canManageSettings = true,
  loadSettings = fetchSa04Settings,
  saveSetting = updateSa04Setting,
  onSettingsSaved,
  onOpenCountryRestrictions,
  initialData = null,
  initialError = null,
  initialLoading,
  initialForbidden = false,
}) => {
  const [data, setData] = useState<Sa04ClientSettingsListResponse | null>(
    initialData
  );
  const [draftCountries, setDraftCountries] = useState<Sa04CountryConfig[]>(() =>
    initialData?.items?.[0]?.value?.countries
      ? initialData.items[0].value.countries.map((c) => ({
          ...c,
          defaultCities: [...c.defaultCities],
        }))
      : []
  );
  const [loading, setLoading] = useState<boolean>(
    initialLoading !== undefined
      ? initialLoading
      : initialData === null && initialError === null && !initialForbidden
  );
  const [serverError, setServerError] = useState<string | null>(initialError);
  const [validationError, setValidationError] = useState<string | null>(null);
  const [forbiddenError, setForbiddenError] = useState<string | null>(
    initialForbidden
      ? tAdmin(locale, "settings.forbiddenNotice")
      : !canManageSettings
        ? tAdmin(locale, "settings.forbiddenNotice")
        : null
  );
  const [saving, setSaving] = useState(false);
  const [saveSuccessMsg, setSaveSuccessMsg] = useState<string | null>(null);

  const [searchQuery, setSearchQuery] = useState("");
  const [eligibilityFilter, setEligibilityFilter] = useState<
    "all" | "allowed" | "blocked"
  >("all");
  const [auditReason, setAuditReason] = useState("");

  // Form state to add a new country entry
  const [newCode, setNewCode] = useState("");
  const [newName, setNewName] = useState("");
  const [newFlag, setNewFlag] = useState("🌐");
  const [newPhoneCode, setNewPhoneCode] = useState("+");
  const [newGateway, setNewGateway] =
    useState<Sa04CountryConfig["paymentGateway"]>("paddle");
  const [newCurrency, setNewCurrency] =
    useState<Sa04CountryConfig["currency"]>("EUR");
  const [newCitiesText, setNewCitiesText] = useState("");
  const [newAllowed, setNewAllowed] = useState(true);

  const primarySetting: Sa04ClientSettingItem | null =
    data?.items.find((item) => item.key === "country_restrictions") ??
    data?.items[0] ??
    null;

  const syncFromResponse = useCallback((res: Sa04ClientSettingsListResponse) => {
    setData(res);
    const target =
      res.items.find((item) => item.key === "country_restrictions") ??
      res.items[0] ??
      null;
    if (target?.value?.countries) {
      setDraftCountries(
        target.value.countries.map((c) => ({
          ...c,
          defaultCities: [...c.defaultCities],
        }))
      );
    } else {
      setDraftCountries([]);
    }
  }, []);

  const fetchLatest = useCallback(async () => {
    setLoading(true);
    setServerError(null);
    setValidationError(null);
    try {
      const res = await loadSettings();
      syncFromResponse(res);
      if (!canManageSettings) {
        setForbiddenError(tAdmin(locale, "settings.forbiddenNotice"));
      } else {
        setForbiddenError(null);
      }
    } catch (err) {
      const details = extractErrorDetails(err);
      if (details.isForbidden) {
        setForbiddenError(details.message);
      } else {
        setServerError(details.message);
      }
      setData(null);
    } finally {
      setLoading(false);
    }
  }, [canManageSettings, loadSettings, locale, syncFromResponse]);

  useEffect(() => {
    if (
      initialData === null &&
      initialError === null &&
      initialLoading !== false &&
      !initialForbidden
    ) {
      void fetchLatest();
    }
  }, [fetchLatest, initialData, initialError, initialForbidden, initialLoading]);

  const counts = useMemo(() => {
    const total = draftCountries.length;
    const allowed = draftCountries.filter((c) => c.allowed).length;
    const blocked = total - allowed;
    const hasUsdPaddle = draftCountries.some(
      (c) => c.paymentGateway === "paddle" && c.currency === "USD"
    );
    return { total, allowed, blocked, hasUsdPaddle };
  }, [draftCountries]);

  const filteredCountries = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return draftCountries.filter((c) => {
      if (eligibilityFilter === "allowed" && !c.allowed) return false;
      if (eligibilityFilter === "blocked" && c.allowed) return false;
      if (q.length > 0) {
        return (
          c.code.toLowerCase().includes(q) ||
          c.name.toLowerCase().includes(q) ||
          c.paymentGateway.toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [draftCountries, eligibilityFilter, searchQuery]);

  const handleToggleAllowed = (code: string) => {
    setValidationError(null);
    setSaveSuccessMsg(null);
    setDraftCountries((prev) =>
      prev.map((c) => (c.code === code ? { ...c, allowed: !c.allowed } : c))
    );
  };

  const handleChangeGateway = (
    code: string,
    nextGateway: Sa04CountryConfig["paymentGateway"]
  ) => {
    setValidationError(null);
    setSaveSuccessMsg(null);
    setDraftCountries((prev) =>
      prev.map((c) => {
        if (c.code !== code) return c;
        const nextCurrency: Sa04CountryConfig["currency"] =
          nextGateway === "slickpay_baridimob"
            ? "DZD"
            : c.currency === "DZD"
              ? "EUR"
              : c.currency;
        return {
          ...c,
          paymentGateway: nextGateway,
          currency: nextCurrency,
          currencySymbol: CURRENCY_SYMBOL_BY_CODE[nextCurrency],
        };
      })
    );
  };

  const handleChangeCurrency = (
    code: string,
    nextCurrency: Sa04CountryConfig["currency"]
  ) => {
    setValidationError(null);
    setSaveSuccessMsg(null);
    setDraftCountries((prev) =>
      prev.map((c) => {
        if (c.code !== code) return c;
        const nextGateway: Sa04CountryConfig["paymentGateway"] =
          nextCurrency === "DZD" ? "slickpay_baridimob" : "paddle";
        return {
          ...c,
          currency: nextCurrency,
          currencySymbol: CURRENCY_SYMBOL_BY_CODE[nextCurrency],
          paymentGateway: nextGateway,
        };
      })
    );
  };

  const handleRemoveCountry = (code: string) => {
    setValidationError(null);
    setSaveSuccessMsg(null);
    setDraftCountries((prev) => prev.filter((c) => c.code !== code));
  };

  const handleLoadDefaultTemplate = () => {
    setValidationError(null);
    setSaveSuccessMsg(null);
    const defaults = cloneDefaultCountryRestrictionsValue();
    setDraftCountries(
      defaults.countries.map((c) => ({
        ...c,
        defaultCities: [...c.defaultCities],
      }))
    );
  };

  const handleAddCountry = (e: React.FormEvent) => {
    e.preventDefault();
    setValidationError(null);
    setSaveSuccessMsg(null);

    const normalizedCode = newCode.trim().toUpperCase();
    const cities = newCitiesText
      .split(",")
      .map((item) => item.trim())
      .filter((item) => item.length > 0);

    const candidate: Sa04CountryConfig = {
      code: normalizedCode,
      name: newName.trim(),
      flag: newFlag.trim(),
      phoneCode: newPhoneCode.trim(),
      currency: newCurrency,
      currencySymbol: CURRENCY_SYMBOL_BY_CODE[newCurrency],
      paymentGateway: newGateway,
      allowed: newAllowed,
      defaultCities: cities,
    };

    const nextList = [...draftCountries, candidate];
    const check = validateCountryRestrictionsValue({
      version: 1,
      countries: nextList,
    });
    if (isSa04ValidationFailure(check)) {
      setValidationError(check.error);
      return;
    }

    setDraftCountries(
      check.data.countries.map((c) => ({
        ...c,
        defaultCities: [...c.defaultCities],
      }))
    );
    setNewCode("");
    setNewName("");
    setNewFlag("🌐");
    setNewPhoneCode("+");
    setNewCitiesText("");
  };

  const handleSave = async () => {
    setValidationError(null);
    setServerError(null);
    setSaveSuccessMsg(null);

    if (!canManageSettings) {
      setForbiddenError(tAdmin(locale, "settings.forbiddenNotice"));
      return;
    }

    const validation = validateCountryRestrictionsValue({
      version: 1,
      countries: draftCountries,
    });
    if (isSa04ValidationFailure(validation)) {
      setValidationError(`${validation.error} (${validation.code})`);
      return;
    }

    setSaving(true);
    try {
      const response = await saveSetting("country_restrictions", {
        value: validation.data,
        isPublic: true,
        ...(auditReason.trim() ? { reason: auditReason.trim() } : {}),
      });

      if (!response.auditRecorded) {
        setServerError("Server did not confirm audit logging for settings update.");
        return;
      }

      setData((prev) => ({
        ok: true,
        allowedKeys: prev?.allowedKeys ?? ["country_restrictions"],
        items: [response.setting],
        hasInvalidConfig: false,
      }));
      if (response.setting.value?.countries) {
        setDraftCountries(
          response.setting.value.countries.map((c) => ({
            ...c,
            defaultCities: [...c.defaultCities],
          }))
        );
      }
      setAuditReason("");
      setSaveSuccessMsg(
        `${tAdmin(locale, "settings.saveSuccess")}${
          response.auditEventId ? ` (#${response.auditEventId.slice(0, 8)})` : ""
        }`
      );
      onSettingsSaved?.();
    } catch (err) {
      const details = extractErrorDetails(err);
      if (details.isForbidden) {
        setForbiddenError(details.message);
      } else if (details.isValidation) {
        setValidationError(details.message);
      } else {
        setServerError(details.message);
      }
    } finally {
      setSaving(false);
    }
  };

  const sourceBadgeLabel =
    primarySetting?.sourceStatus === "database"
      ? tAdmin(locale, "settings.sourceDatabaseBadge")
      : primarySetting?.sourceStatus === "invalid_config"
        ? tAdmin(locale, "settings.sourceInvalidBadge")
        : tAdmin(locale, "settings.sourceFallbackBadge");

  const headerTitle =
    mode === "settings"
      ? tAdmin(locale, "settings.title")
      : tAdmin(locale, "settings.countriesTitle");
  const headerSubtitle =
    mode === "settings"
      ? tAdmin(locale, "settings.subtitle")
      : tAdmin(locale, "settings.countriesSubtitle");

  return (
    <section
      data-testid={`sa04-section-${mode}`}
      style={{
        padding: "18px 20px",
        borderRadius: 14,
        background: "rgba(15, 23, 42, 0.92)",
        border: "1px solid rgba(56, 189, 248, 0.25)",
        display: "flex",
        flexDirection: "column",
        gap: 16,
      }}
    >
      {/* Header */}
      <div
        style={{
          display: "flex",
          flexWrap: "wrap",
          alignItems: "flex-start",
          justifyContent: "space-between",
          gap: 12,
        }}
      >
        <div>
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            {mode === "settings" ? (
              <Settings size={18} color="#38BDF8" />
            ) : (
              <Globe size={18} color="#34D399" />
            )}
            <h2
              style={{
                margin: 0,
                fontSize: 16,
                fontWeight: 900,
                color: "#F8FAFC",
              }}
            >
              {headerTitle}
            </h2>
          </div>
          <p
            style={{
              margin: "5px 0 0",
              fontSize: 12.5,
              color: "#94A3B8",
              lineHeight: 1.5,
            }}
          >
            {headerSubtitle}
          </p>
        </div>

        <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
          <button
            type="button"
            data-testid="sa04-settings-refresh"
            disabled={loading || saving}
            onClick={() => void fetchLatest()}
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 6,
              padding: "7px 12px",
              borderRadius: 8,
              border: "1px solid rgba(148, 163, 184, 0.3)",
              background: "rgba(2, 6, 23, 0.65)",
              color: "#E2E8F0",
              fontSize: 12,
              fontWeight: 700,
              cursor: loading || saving ? "not-allowed" : "pointer",
            }}
          >
            <RefreshCw size={13} />
            {loading
              ? tAdmin(locale, "common.refreshing")
              : tAdmin(locale, "common.refresh")}
          </button>

          {mode === "settings" && onOpenCountryRestrictions ? (
            <button
              type="button"
              data-testid="sa04-open-countries-btn"
              onClick={onOpenCountryRestrictions}
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 6,
                padding: "7px 12px",
                borderRadius: 8,
                border: "1px solid rgba(52, 211, 153, 0.4)",
                background: "rgba(16, 185, 129, 0.16)",
                color: "#6EE7B7",
                fontSize: 12,
                fontWeight: 800,
                cursor: "pointer",
              }}
            >
              <Globe size={13} />
              {tAdmin(locale, "settings.openCountriesEditor")}
            </button>
          ) : null}
        </div>
      </div>

      {/* Forbidden Notice */}
      {forbiddenError ? (
        <div
          data-testid="sa04-settings-forbidden"
          role="alert"
          style={{
            padding: "12px 14px",
            borderRadius: 10,
            background: "rgba(245, 158, 11, 0.12)",
            border: "1px solid rgba(245, 158, 11, 0.4)",
            color: "#FDE68A",
            display: "flex",
            alignItems: "flex-start",
            gap: 10,
            fontSize: 12.5,
          }}
        >
          <Lock size={16} style={{ flexShrink: 0, marginTop: 2 }} />
          <div>
            <div style={{ fontWeight: 900 }}>
              {tAdmin(locale, "settings.forbiddenTitle")}
            </div>
            <div style={{ marginTop: 3 }}>{forbiddenError}</div>
          </div>
        </div>
      ) : null}

      {/* Loading State */}
      {loading ? (
        <div
          data-testid="sa04-settings-loading"
          style={{
            padding: "26px 16px",
            borderRadius: 10,
            background: "rgba(2, 6, 23, 0.55)",
            border: "1px solid rgba(148, 163, 184, 0.18)",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            gap: 10,
            color: "#CBD5E1",
            fontSize: 13,
          }}
        >
          <Loader2 size={16} className="animate-spin" />
          <span>{tAdmin(locale, "settings.loading")}</span>
        </div>
      ) : null}

      {/* Server Error State */}
      {!loading && serverError ? (
        <div
          data-testid="sa04-settings-server-error"
          role="alert"
          style={{
            padding: "14px 16px",
            borderRadius: 10,
            background: "rgba(239, 68, 68, 0.12)",
            border: "1px solid rgba(248, 113, 113, 0.45)",
            color: "#FECACA",
            fontSize: 12.5,
            display: "flex",
            flexDirection: "column",
            gap: 8,
          }}
        >
          <div style={{ fontWeight: 900 }}>
            {tAdmin(locale, "settings.errorTitle")}
          </div>
          <div>{serverError}</div>
          <div>
            <button
              type="button"
              onClick={() => void fetchLatest()}
              style={{
                padding: "5px 10px",
                borderRadius: 6,
                border: "1px solid rgba(248, 113, 113, 0.5)",
                background: "rgba(127, 29, 29, 0.35)",
                color: "#FEE2E2",
                fontSize: 11.5,
                fontWeight: 700,
                cursor: "pointer",
              }}
            >
              {tAdmin(locale, "common.retry")}
            </button>
          </div>
        </div>
      ) : null}

      {/* Validation Error Banner */}
      {validationError ? (
        <div
          data-testid="sa04-settings-validation-error"
          role="alert"
          style={{
            padding: "11px 14px",
            borderRadius: 10,
            background: "rgba(239, 68, 68, 0.14)",
            border: "1px solid rgba(248, 113, 113, 0.45)",
            color: "#FECACA",
            fontSize: 12.5,
          }}
        >
          {validationError}
        </div>
      ) : null}

      {/* Save Success Banner (confirmed server-side only) */}
      {saveSuccessMsg ? (
        <div
          data-testid="sa04-settings-save-success"
          role="status"
          style={{
            padding: "11px 14px",
            borderRadius: 10,
            background: "rgba(16, 185, 129, 0.14)",
            border: "1px solid rgba(52, 211, 153, 0.45)",
            color: "#A7F3D0",
            fontSize: 12.5,
            display: "flex",
            alignItems: "center",
            gap: 8,
            fontWeight: 700,
          }}
        >
          <CheckCircle2 size={16} color="#34D399" />
          <span>{saveSuccessMsg}</span>
        </div>
      ) : null}

      {/* Loaded State */}
      {!loading && !serverError && data ? (
        <div
          data-testid="sa04-settings-loaded"
          style={{ display: "flex", flexDirection: "column", gap: 14 }}
        >
          {/* Absent / Empty DB Row Banner */}
          {primarySetting?.sourceStatus === "default_fallback" ? (
            <div
              data-testid="sa04-settings-empty"
              style={{
                padding: "11px 14px",
                borderRadius: 10,
                background: "rgba(56, 189, 248, 0.1)",
                border: "1px solid rgba(56, 189, 248, 0.35)",
                color: "#BAE6FD",
                fontSize: 12,
                lineHeight: 1.5,
              }}
            >
              {tAdmin(locale, "settings.emptyNotice")}
            </div>
          ) : null}

          {/* Invalid Stored DB Config Banner */}
          {primarySetting?.sourceStatus === "invalid_config" ? (
            <div
              data-testid="sa04-settings-invalid-config"
              role="alert"
              style={{
                padding: "12px 14px",
                borderRadius: 10,
                background: "rgba(239, 68, 68, 0.14)",
                border: "1px solid rgba(248, 113, 113, 0.5)",
                color: "#FECACA",
                fontSize: 12.5,
                lineHeight: 1.5,
              }}
            >
              <div style={{ fontWeight: 900, display: "flex", alignItems: "center", gap: 6 }}>
                <AlertTriangle size={15} />
                <span>{tAdmin(locale, "settings.invalidConfigTitle")}</span>
              </div>
              <div style={{ marginTop: 4 }}>
                {tAdmin(locale, "settings.invalidConfigNotice")}
              </div>
              {primarySetting.validationError ? (
                <code style={{ display: "block", marginTop: 6, fontSize: 11, color: "#FCA5A5" }}>
                  {primarySetting.validationError}
                </code>
              ) : null}
            </div>
          ) : null}

          {/* Metadata & KPI Summary */}
          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fit, minmax(190px, 1fr))",
              gap: 10,
            }}
          >
            <div
              style={{
                padding: "12px 14px",
                borderRadius: 10,
                background: "rgba(2, 6, 23, 0.6)",
                border: "1px solid rgba(148, 163, 184, 0.18)",
              }}
            >
              <div style={{ fontSize: 11, color: "#94A3B8", fontWeight: 700 }}>
                {tAdmin(locale, "settings.allowedKeysLabel")}
              </div>
              <div style={{ marginTop: 4, fontSize: 12.5, fontWeight: 800, color: "#E2E8F0" }}>
                <code>{data.allowedKeys.join(", ")}</code>
              </div>
              <div
                data-testid="sa04-source-status-badge"
                style={{
                  marginTop: 6,
                  display: "inline-block",
                  padding: "2px 8px",
                  borderRadius: 6,
                  fontSize: 10.5,
                  fontWeight: 800,
                  background:
                    primarySetting?.sourceStatus === "database"
                      ? "rgba(16, 185, 129, 0.18)"
                      : primarySetting?.sourceStatus === "invalid_config"
                        ? "rgba(239, 68, 68, 0.2)"
                        : "rgba(56, 189, 248, 0.18)",
                  color:
                    primarySetting?.sourceStatus === "database"
                      ? "#34D399"
                      : primarySetting?.sourceStatus === "invalid_config"
                        ? "#FCA5A5"
                        : "#7DD3FC",
                }}
              >
                {sourceBadgeLabel}
              </div>
            </div>

            <div
              style={{
                padding: "12px 14px",
                borderRadius: 10,
                background: "rgba(2, 6, 23, 0.6)",
                border: "1px solid rgba(148, 163, 184, 0.18)",
              }}
            >
              <div style={{ fontSize: 11, color: "#94A3B8", fontWeight: 700 }}>
                {tAdmin(locale, "settings.kpiTotalCountries")}
              </div>
              <div style={{ marginTop: 4, fontSize: 22, fontWeight: 900, color: "#F8FAFC" }}>
                {counts.total}
              </div>
              <div style={{ fontSize: 11, color: "#64748B", marginTop: 2 }}>
                {tAdmin(locale, "settings.isPublicLabel")}:{" "}
                <strong style={{ color: "#34D399" }}>
                  {primarySetting?.isPublic ? "true" : "false"}
                </strong>
              </div>
            </div>

            <div
              style={{
                padding: "12px 14px",
                borderRadius: 10,
                background: "rgba(2, 6, 23, 0.6)",
                border: "1px solid rgba(148, 163, 184, 0.18)",
              }}
            >
              <div style={{ fontSize: 11, color: "#94A3B8", fontWeight: 700 }}>
                {tAdmin(locale, "settings.kpiAllowedCountries")} /{" "}
                {tAdmin(locale, "settings.kpiBlockedCountries")}
              </div>
              <div style={{ marginTop: 4, fontSize: 22, fontWeight: 900, color: "#34D399" }}>
                {counts.allowed}{" "}
                <span style={{ color: "#64748B", fontSize: 15 }}>/</span>{" "}
                <span style={{ color: "#F87171" }}>{counts.blocked}</span>
              </div>
              <div style={{ fontSize: 11, color: "#94A3B8", marginTop: 2 }}>
                {tAdmin(locale, "settings.lastUpdatedLabel")}:{" "}
                {formatAdminDate(locale, primarySetting?.updatedAt ?? null)}
              </div>
            </div>

            <div
              style={{
                padding: "12px 14px",
                borderRadius: 10,
                background: "rgba(2, 6, 23, 0.6)",
                border: "1px solid rgba(148, 163, 184, 0.18)",
              }}
            >
              <div style={{ fontSize: 11, color: "#94A3B8", fontWeight: 700 }}>
                {tAdmin(locale, "settings.updatedByLabel")}
              </div>
              <div
                style={{
                  marginTop: 4,
                  fontSize: 12.5,
                  fontWeight: 700,
                  color: "#E2E8F0",
                  wordBreak: "break-all",
                }}
              >
                {primarySetting?.updatedByEmail ??
                  primarySetting?.updatedBy ??
                  tAdmin(locale, "common.none")}
              </div>
              <div style={{ fontSize: 11, color: "#64748B", marginTop: 4 }}>
                schemaVersion: v{primarySetting?.schemaVersion ?? 1}
              </div>
            </div>
          </div>

          {/* USD Catalog Honesty Note */}
          {counts.hasUsdPaddle ? (
            <div
              data-testid="sa04-usd-catalog-notice"
              style={{
                padding: "9px 12px",
                borderRadius: 8,
                background: "rgba(14, 165, 233, 0.08)",
                border: "1px solid rgba(56, 189, 248, 0.25)",
                color: "#7DD3FC",
                fontSize: 11.5,
                lineHeight: 1.45,
              }}
            >
              {tAdmin(locale, "settings.usdCatalogNotice")}
            </div>
          ) : null}

          {/* Settings Whitelist Summary Cards (in Settings mode) */}
          {mode === "settings" ? (
            <div
              data-testid="sa04-settings-whitelist-table"
              style={{
                padding: "14px",
                borderRadius: 10,
                background: "rgba(2, 6, 23, 0.65)",
                border: "1px solid rgba(148, 163, 184, 0.2)",
              }}
            >
              {data.items.map((item) => (
                <div
                  key={item.key}
                  style={{
                    display: "flex",
                    flexWrap: "wrap",
                    justifyContent: "space-between",
                    alignItems: "center",
                    gap: 10,
                  }}
                >
                  <div style={{ maxWidth: 680 }}>
                    <div style={{ fontSize: 13.5, fontWeight: 900, color: "#F8FAFC" }}>
                      <code>{item.key}</code> —{" "}
                      {locale === "fr" ? item.titleFr : item.titleEn}
                    </div>
                    <div style={{ fontSize: 12, color: "#94A3B8", marginTop: 4 }}>
                      {locale === "fr" ? item.descriptionFr : item.descriptionEn}
                    </div>
                  </div>
                  <div style={{ fontSize: 12, color: "#CBD5E1" }}>
                    {counts.allowed}/{counts.total}{" "}
                    {tAdmin(locale, "settings.statusAllowed").toLowerCase()}
                  </div>
                </div>
              ))}
            </div>
          ) : null}

          {/* Filter Bar */}
          <div
            style={{
              display: "flex",
              flexWrap: "wrap",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 10,
            }}
          >
            <div
              style={{
                display: "flex",
                flexWrap: "wrap",
                alignItems: "center",
                gap: 8,
                flex: 1,
                minWidth: 240,
              }}
            >
              <div style={{ position: "relative", flex: 1, minWidth: 200 }}>
                <Search
                  size={14}
                  color="#64748B"
                  style={{ position: "absolute", left: 10, top: 9 }}
                />
                <input
                  type="text"
                  data-testid="sa04-country-search-input"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder={tAdmin(locale, "settings.searchCountriesPlaceholder")}
                  style={{
                    width: "100%",
                    padding: "7px 10px 7px 30px",
                    borderRadius: 8,
                    border: "1px solid rgba(148, 163, 184, 0.28)",
                    background: "rgba(2, 6, 23, 0.75)",
                    color: "#F8FAFC",
                    fontSize: 12,
                  }}
                />
              </div>

              <select
                data-testid="sa04-country-filter-select"
                value={eligibilityFilter}
                onChange={(e) =>
                  setEligibilityFilter(
                    e.target.value as "all" | "allowed" | "blocked"
                  )
                }
                style={{
                  padding: "7px 10px",
                  borderRadius: 8,
                  border: "1px solid rgba(148, 163, 184, 0.28)",
                  background: "rgba(2, 6, 23, 0.75)",
                  color: "#F8FAFC",
                  fontSize: 12,
                }}
              >
                <option value="all">{tAdmin(locale, "settings.filterAll")}</option>
                <option value="allowed">
                  {tAdmin(locale, "settings.filterAllowed")}
                </option>
                <option value="blocked">
                  {tAdmin(locale, "settings.filterBlocked")}
                </option>
              </select>
            </div>

            <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
              <button
                type="button"
                data-testid="sa04-reset-defaults-btn"
                disabled={saving || !canManageSettings}
                onClick={handleLoadDefaultTemplate}
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 6,
                  padding: "7px 11px",
                  borderRadius: 8,
                  border: "1px solid rgba(148, 163, 184, 0.3)",
                  background: "rgba(2, 6, 23, 0.65)",
                  color: "#CBD5E1",
                  fontSize: 12,
                  fontWeight: 700,
                  cursor: saving || !canManageSettings ? "not-allowed" : "pointer",
                }}
              >
                <RotateCcw size={13} />
                {tAdmin(locale, "settings.resetDefaultsButton")}
              </button>
            </div>
          </div>

          {/* Country Restrictions Table */}
          <div
            style={{
              overflowX: "auto",
              borderRadius: 10,
              border: "1px solid rgba(148, 163, 184, 0.2)",
              background: "rgba(2, 6, 23, 0.6)",
            }}
          >
            <table
              data-testid="sa04-countries-table"
              style={{
                width: "100%",
                borderCollapse: "collapse",
                fontSize: 12,
                color: "#E2E8F0",
              }}
            >
              <thead>
                <tr
                  style={{
                    background: "rgba(15, 23, 42, 0.9)",
                    textAlign: "left",
                    color: "#94A3B8",
                    fontSize: 11,
                  }}
                >
                  <th style={{ padding: "9px 10px" }}>
                    {tAdmin(locale, "settings.colCountry")}
                  </th>
                  <th style={{ padding: "9px 10px" }}>
                    {tAdmin(locale, "settings.colPhoneCode")}
                  </th>
                  <th style={{ padding: "9px 10px" }}>
                    {tAdmin(locale, "settings.colGateway")}
                  </th>
                  <th style={{ padding: "9px 10px" }}>
                    {tAdmin(locale, "settings.colCurrency")}
                  </th>
                  <th style={{ padding: "9px 10px" }}>
                    {tAdmin(locale, "settings.colCities")}
                  </th>
                  <th style={{ padding: "9px 10px" }}>
                    {tAdmin(locale, "settings.colAllowed")}
                  </th>
                  <th style={{ padding: "9px 10px" }}>
                    {tAdmin(locale, "settings.colActions")}
                  </th>
                </tr>
              </thead>
              <tbody>
                {filteredCountries.map((country) => (
                  <tr
                    key={country.code}
                    data-testid={`sa04-country-row-${country.code}`}
                    style={{
                      borderTop: "1px solid rgba(148, 163, 184, 0.12)",
                    }}
                  >
                    <td style={{ padding: "8px 10px", fontWeight: 700 }}>
                      <span>{country.flag} </span>
                      <span>{country.name}</span>{" "}
                      <code style={{ color: "#7DD3FC", fontSize: 11 }}>
                        ({country.code})
                      </code>
                    </td>
                    <td style={{ padding: "8px 10px", color: "#94A3B8" }}>
                      {country.phoneCode}
                    </td>
                    <td style={{ padding: "8px 10px" }}>
                      <select
                        aria-label={`Gateway for ${country.code}`}
                        disabled={!canManageSettings || saving}
                        value={country.paymentGateway}
                        onChange={(e) =>
                          handleChangeGateway(
                            country.code,
                            e.target.value as Sa04CountryConfig["paymentGateway"]
                          )
                        }
                        style={{
                          padding: "4px 6px",
                          borderRadius: 6,
                          border: "1px solid rgba(148, 163, 184, 0.25)",
                          background: "#0F172A",
                          color: "#E2E8F0",
                          fontSize: 11.5,
                        }}
                      >
                        <option value="paddle">paddle</option>
                        <option value="slickpay_baridimob">
                          slickpay_baridimob
                        </option>
                      </select>
                    </td>
                    <td style={{ padding: "8px 10px" }}>
                      <select
                        aria-label={`Currency for ${country.code}`}
                        disabled={!canManageSettings || saving}
                        value={country.currency}
                        onChange={(e) =>
                          handleChangeCurrency(
                            country.code,
                            e.target.value as Sa04CountryConfig["currency"]
                          )
                        }
                        style={{
                          padding: "4px 6px",
                          borderRadius: 6,
                          border: "1px solid rgba(148, 163, 184, 0.25)",
                          background: "#0F172A",
                          color: "#E2E8F0",
                          fontSize: 11.5,
                        }}
                      >
                        <option value="DZD">DZD</option>
                        <option value="EUR">EUR (€)</option>
                        <option value="USD">USD ($)</option>
                      </select>
                    </td>
                    <td style={{ padding: "8px 10px", color: "#94A3B8" }}>
                      {country.defaultCities.length}
                    </td>
                    <td style={{ padding: "8px 10px" }}>
                      <span
                        data-testid={`sa04-country-status-${country.code}`}
                        style={{
                          padding: "2px 7px",
                          borderRadius: 5,
                          fontSize: 10.5,
                          fontWeight: 800,
                          background: country.allowed
                            ? "rgba(16, 185, 129, 0.16)"
                            : "rgba(239, 68, 68, 0.16)",
                          color: country.allowed ? "#34D399" : "#FCA5A5",
                        }}
                      >
                        {country.allowed
                          ? tAdmin(locale, "settings.statusAllowed")
                          : tAdmin(locale, "settings.statusBlocked")}
                      </span>
                    </td>
                    <td style={{ padding: "8px 10px" }}>
                      <div style={{ display: "flex", gap: 6 }}>
                        <button
                          type="button"
                          data-testid={`sa04-toggle-country-${country.code}`}
                          disabled={!canManageSettings || saving}
                          onClick={() => handleToggleAllowed(country.code)}
                          style={{
                            padding: "4px 8px",
                            borderRadius: 6,
                            border: country.allowed
                              ? "1px solid rgba(248, 113, 113, 0.4)"
                              : "1px solid rgba(52, 211, 153, 0.4)",
                            background: country.allowed
                              ? "rgba(239, 68, 68, 0.12)"
                              : "rgba(16, 185, 129, 0.12)",
                            color: country.allowed ? "#FCA5A5" : "#6EE7B7",
                            fontSize: 11,
                            fontWeight: 800,
                            cursor:
                              !canManageSettings || saving
                                ? "not-allowed"
                                : "pointer",
                          }}
                        >
                          {country.allowed
                            ? tAdmin(locale, "settings.disableAction")
                            : tAdmin(locale, "settings.enableAction")}
                        </button>
                        <button
                          type="button"
                          data-testid={`sa04-remove-country-${country.code}`}
                          disabled={!canManageSettings || saving}
                          onClick={() => handleRemoveCountry(country.code)}
                          style={{
                            padding: "4px 8px",
                            borderRadius: 6,
                            border: "1px solid rgba(148, 163, 184, 0.25)",
                            background: "transparent",
                            color: "#94A3B8",
                            fontSize: 11,
                            cursor:
                              !canManageSettings || saving
                                ? "not-allowed"
                                : "pointer",
                          }}
                        >
                          {tAdmin(locale, "settings.removeAction")}
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* Add Country Form */}
          {canManageSettings ? (
            <form
              data-testid="sa04-add-country-form"
              onSubmit={handleAddCountry}
              style={{
                padding: "12px 14px",
                borderRadius: 10,
                background: "rgba(2, 6, 23, 0.55)",
                border: "1px solid rgba(148, 163, 184, 0.18)",
                display: "flex",
                flexDirection: "column",
                gap: 10,
              }}
            >
              <div style={{ fontSize: 12, fontWeight: 800, color: "#E2E8F0" }}>
                {tAdmin(locale, "settings.addCountryTitle")}
              </div>
              <div
                style={{
                  display: "grid",
                  gridTemplateColumns: "repeat(auto-fit, minmax(120px, 1fr))",
                  gap: 8,
                }}
              >
                <input
                  type="text"
                  maxLength={2}
                  placeholder="ISO (eg: NL)"
                  value={newCode}
                  onChange={(e) => setNewCode(e.target.value)}
                  style={{
                    padding: "6px 8px",
                    borderRadius: 6,
                    border: "1px solid rgba(148, 163, 184, 0.25)",
                    background: "#0F172A",
                    color: "#F8FAFC",
                    fontSize: 12,
                  }}
                />
                <input
                  type="text"
                  placeholder="Name (eg: Pays-Bas)"
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  style={{
                    padding: "6px 8px",
                    borderRadius: 6,
                    border: "1px solid rgba(148, 163, 184, 0.25)",
                    background: "#0F172A",
                    color: "#F8FAFC",
                    fontSize: 12,
                  }}
                />
                <input
                  type="text"
                  placeholder="Flag (🇳🇱)"
                  value={newFlag}
                  onChange={(e) => setNewFlag(e.target.value)}
                  style={{
                    padding: "6px 8px",
                    borderRadius: 6,
                    border: "1px solid rgba(148, 163, 184, 0.25)",
                    background: "#0F172A",
                    color: "#F8FAFC",
                    fontSize: 12,
                  }}
                />
                <input
                  type="text"
                  placeholder="+31"
                  value={newPhoneCode}
                  onChange={(e) => setNewPhoneCode(e.target.value)}
                  style={{
                    padding: "6px 8px",
                    borderRadius: 6,
                    border: "1px solid rgba(148, 163, 184, 0.25)",
                    background: "#0F172A",
                    color: "#F8FAFC",
                    fontSize: 12,
                  }}
                />
                <select
                  value={newGateway}
                  onChange={(e) => {
                    const g = e.target.value as Sa04CountryConfig["paymentGateway"];
                    setNewGateway(g);
                    if (g === "slickpay_baridimob") {
                      setNewCurrency("DZD");
                    } else if (newCurrency === "DZD") {
                      setNewCurrency("EUR");
                    }
                  }}
                  style={{
                    padding: "6px 8px",
                    borderRadius: 6,
                    border: "1px solid rgba(148, 163, 184, 0.25)",
                    background: "#0F172A",
                    color: "#F8FAFC",
                    fontSize: 12,
                  }}
                >
                  <option value="paddle">paddle</option>
                  <option value="slickpay_baridimob">slickpay_baridimob</option>
                </select>
                <select
                  value={newCurrency}
                  onChange={(e) => {
                    const cur = e.target.value as Sa04CountryConfig["currency"];
                    setNewCurrency(cur);
                    setNewGateway(cur === "DZD" ? "slickpay_baridimob" : "paddle");
                  }}
                  style={{
                    padding: "6px 8px",
                    borderRadius: 6,
                    border: "1px solid rgba(148, 163, 184, 0.25)",
                    background: "#0F172A",
                    color: "#F8FAFC",
                    fontSize: 12,
                  }}
                >
                  <option value="EUR">EUR</option>
                  <option value="USD">USD</option>
                  <option value="DZD">DZD</option>
                </select>
                <input
                  type="text"
                  placeholder="Cities (comma-separated)"
                  value={newCitiesText}
                  onChange={(e) => setNewCitiesText(e.target.value)}
                  style={{
                    padding: "6px 8px",
                    borderRadius: 6,
                    border: "1px solid rgba(148, 163, 184, 0.25)",
                    background: "#0F172A",
                    color: "#F8FAFC",
                    fontSize: 12,
                  }}
                />
                <label
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 6,
                    fontSize: 12,
                    color: "#CBD5E1",
                  }}
                >
                  <input
                    type="checkbox"
                    checked={newAllowed}
                    onChange={(e) => setNewAllowed(e.target.checked)}
                  />
                  {tAdmin(locale, "settings.statusAllowed")}
                </label>
              </div>
              <div>
                <button
                  type="submit"
                  data-testid="sa04-add-country-submit"
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 6,
                    padding: "6px 12px",
                    borderRadius: 7,
                    border: "1px solid rgba(56, 189, 248, 0.45)",
                    background: "rgba(2, 132, 199, 0.2)",
                    color: "#E0F2FE",
                    fontSize: 12,
                    fontWeight: 800,
                    cursor: "pointer",
                  }}
                >
                  <Plus size={13} />
                  {tAdmin(locale, "settings.addCountryButton")}
                </button>
              </div>
            </form>
          ) : null}

          {/* Audit Reason & Server Save Action */}
          <div
            style={{
              display: "flex",
              flexWrap: "wrap",
              alignItems: "flex-end",
              gap: 10,
              paddingTop: 6,
              borderTop: "1px solid rgba(148, 163, 184, 0.16)",
            }}
          >
            <div style={{ flex: 1, minWidth: 240 }}>
              <label
                style={{
                  display: "block",
                  fontSize: 11,
                  fontWeight: 700,
                  color: "#94A3B8",
                  marginBottom: 4,
                }}
              >
                {tAdmin(locale, "settings.reasonLabel")}
              </label>
              <input
                type="text"
                data-testid="sa04-audit-reason-input"
                maxLength={300}
                disabled={!canManageSettings || saving}
                value={auditReason}
                onChange={(e) => setAuditReason(e.target.value)}
                placeholder={tAdmin(locale, "settings.reasonPlaceholder")}
                style={{
                  width: "100%",
                  padding: "7px 10px",
                  borderRadius: 8,
                  border: "1px solid rgba(148, 163, 184, 0.28)",
                  background: "rgba(2, 6, 23, 0.75)",
                  color: "#F8FAFC",
                  fontSize: 12,
                }}
              />
            </div>

            <button
              type="button"
              data-testid="sa04-settings-save-btn"
              disabled={!canManageSettings || saving}
              onClick={() => void handleSave()}
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 7,
                padding: "9px 16px",
                borderRadius: 8,
                border: "1px solid rgba(52, 211, 153, 0.55)",
                background:
                  !canManageSettings || saving
                    ? "rgba(51, 65, 85, 0.5)"
                    : "rgba(5, 150, 105, 0.85)",
                color: "#F8FAFC",
                fontSize: 12.5,
                fontWeight: 900,
                cursor: !canManageSettings || saving ? "not-allowed" : "pointer",
              }}
            >
              {saving ? <Loader2 size={14} className="animate-spin" /> : <Save size={14} />}
              {saving
                ? tAdmin(locale, "settings.savingButton")
                : tAdmin(locale, "settings.saveButton")}
            </button>
          </div>
        </div>
      ) : null}
    </section>
  );
};
