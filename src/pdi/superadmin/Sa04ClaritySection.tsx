import React, { useCallback, useEffect, useState } from "react";
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Loader2,
  Lock,
  RefreshCw,
  ShieldCheck,
  ShieldAlert,
} from "lucide-react";
import { PdiSupabaseAuthError } from "../../lib/supabaseAuth";
import {
  fetchSa04ClarityStatus,
  syncSa04ClarityInsights,
  verifySa04ClarityConfig,
  type Sa04ClaritySyncPayload,
  type Sa04ClientClarityMutationResponse,
} from "../../lib/supabaseSuperAdminClarityApi";
import {
  CLARITY_DATA_EXPORT_ALLOWED_DAYS,
  CLARITY_DATA_EXPORT_ALLOWED_DIMENSIONS,
  type ClarityExportDimension,
  type ClarityExportNumOfDays,
  type Sa04ClarityStatusResponse,
} from "./sa04ClarityFoundation";
import {
  DEFAULT_SUPER_ADMIN_LOCALE,
  formatAdminDate,
  tAdmin,
  type SuperAdminLocale,
} from "./i18n";

export interface Sa04ClaritySectionProps {
  readonly locale?: SuperAdminLocale;
  readonly canManageContent?: boolean;
  readonly loadClarityStatus?: () => Promise<Sa04ClarityStatusResponse>;
  readonly verifyClarityConfig?: (payload: {
    readonly reason?: string;
  }) => Promise<Sa04ClientClarityMutationResponse>;
  readonly syncClarityInsights?: (
    payload: Sa04ClaritySyncPayload
  ) => Promise<Sa04ClientClarityMutationResponse>;
  readonly onClarityActionAudited?: () => void;
  readonly initialData?: Sa04ClarityStatusResponse | null;
  readonly initialError?: string | null;
  readonly initialLoading?: boolean;
  readonly initialForbidden?: boolean;
}

function extractErrorDetails(err: unknown): {
  message: string;
  isForbidden: boolean;
} {
  if (err instanceof PdiSupabaseAuthError) {
    return {
      message: `${err.message} (${err.code})`,
      isForbidden: err.status === 403,
    };
  }
  if (err instanceof Error && err.message.trim().length > 0) {
    return {
      message: err.message,
      isForbidden: false,
    };
  }
  return {
    message: "Unexpected Clarity administration error.",
    isForbidden: false,
  };
}

function formatMetricValue(val: number | string): string {
  if (typeof val === "number") {
    return Number.isInteger(val)
      ? val.toLocaleString("en-US")
      : val.toLocaleString("en-US", { maximumFractionDigits: 2 });
  }
  return val;
}

export const Sa04ClaritySection: React.FC<Sa04ClaritySectionProps> = ({
  locale = DEFAULT_SUPER_ADMIN_LOCALE,
  canManageContent = true,
  loadClarityStatus = fetchSa04ClarityStatus,
  verifyClarityConfig = verifySa04ClarityConfig,
  syncClarityInsights = syncSa04ClarityInsights,
  onClarityActionAudited,
  initialData = null,
  initialError = null,
  initialLoading,
  initialForbidden = false,
}) => {
  const [statusData, setStatusData] =
    useState<Sa04ClarityStatusResponse | null>(initialData);
  const [loading, setLoading] = useState<boolean>(
    initialLoading !== undefined
      ? initialLoading
      : initialData === null && initialError === null && !initialForbidden
  );
  const [error, setError] = useState<string | null>(initialError);
  const [forbidden, setForbidden] = useState<boolean>(initialForbidden);
  const [actionNotice, setActionNotice] = useState<string | null>(null);
  const [verifying, setVerifying] = useState<boolean>(false);
  const [syncing, setSyncing] = useState<boolean>(false);

  const [numOfDays, setNumOfDays] = useState<ClarityExportNumOfDays>(1);
  const [dimension1, setDimension1] = useState<ClarityExportDimension | "">("");
  const [auditReason, setAuditReason] = useState<string>("");

  const refreshStatus = useCallback(async () => {
    setLoading(true);
    setError(null);
    setForbidden(false);
    try {
      const next = await loadClarityStatus();
      setStatusData(next);
    } catch (err) {
      const parsed = extractErrorDetails(err);
      if (parsed.isForbidden) {
        setForbidden(true);
      }
      setError(parsed.message);
    } finally {
      setLoading(false);
    }
  }, [loadClarityStatus]);

  useEffect(() => {
    if (
      initialData === null &&
      initialError === null &&
      !initialForbidden &&
      initialLoading === undefined
    ) {
      void refreshStatus();
    }
  }, [initialData, initialError, initialForbidden, initialLoading, refreshStatus]);

  const handleVerifyConfig = async () => {
    if (!canManageContent || verifying || syncing) return;
    setVerifying(true);
    setError(null);
    setActionNotice(null);
    try {
      const trimmedReason = auditReason.trim();
      const res = await verifyClarityConfig(
        trimmedReason ? { reason: trimmedReason } : {}
      );
      setStatusData(res.status);
      setActionNotice(tAdmin(locale, "clarity.verifySuccess"));
      onClarityActionAudited?.();
    } catch (err) {
      const parsed = extractErrorDetails(err);
      if (parsed.isForbidden) {
        setForbidden(true);
      }
      setError(parsed.message);
    } finally {
      setVerifying(false);
    }
  };

  const handleSyncInsights = async () => {
    if (!canManageContent || verifying || syncing) return;
    setSyncing(true);
    setError(null);
    setActionNotice(null);
    try {
      const trimmedReason = auditReason.trim();
      const res = await syncClarityInsights({
        numOfDays,
        dimension1: dimension1 ? dimension1 : null,
        ...(trimmedReason ? { reason: trimmedReason } : {}),
      });
      setStatusData(res.status);
      setActionNotice(tAdmin(locale, "clarity.syncSuccess"));
      onClarityActionAudited?.();
    } catch (err) {
      const parsed = extractErrorDetails(err);
      if (parsed.isForbidden) {
        setForbidden(true);
      }
      setError(parsed.message);
      // Reload safe status snapshot so the persisted failure reason stays visible
      try {
        const refreshed = await loadClarityStatus();
        setStatusData(refreshed);
      } catch {
        // Keep existing snapshot if refresh also fails
      }
    } finally {
      setSyncing(false);
    }
  };

  if (loading && !statusData) {
    return (
      <section
        data-testid="sa04-clarity-loading"
        className="rounded-xl border border-slate-800 bg-slate-900/90 p-8 text-center"
      >
        <div className="inline-flex items-center gap-2.5 text-sm font-semibold text-sky-300">
          <Loader2 className="h-4 w-4 animate-spin" />
          <span>{tAdmin(locale, "clarity.loading")}</span>
        </div>
      </section>
    );
  }

  if (forbidden && !statusData) {
    return (
      <section
        data-testid="sa04-clarity-forbidden"
        role="alert"
        className="rounded-xl border border-rose-500/40 bg-rose-950/30 p-6 text-rose-100"
      >
        <div className="flex items-start gap-3">
          <Lock className="mt-0.5 h-5 w-5 shrink-0 text-rose-300" />
          <div>
            <h2 className="text-sm font-bold text-rose-100">
              {tAdmin(locale, "clarity.forbiddenTitle")}
            </h2>
            <p className="mt-1 text-xs leading-relaxed text-rose-200/90">
              {error || tAdmin(locale, "clarity.forbiddenNotice")}
            </p>
          </div>
        </div>
      </section>
    );
  }

  if (error && !statusData) {
    return (
      <section
        data-testid="sa04-clarity-error"
        role="alert"
        className="rounded-xl border border-rose-500/40 bg-rose-950/30 p-6 text-rose-100"
      >
        <div className="flex items-start justify-between gap-4">
          <div className="flex items-start gap-3">
            <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-rose-300" />
            <div>
              <h2 className="text-sm font-bold text-rose-100">
                {tAdmin(locale, "clarity.errorTitle")}
              </h2>
              <p className="mt-1 text-xs text-rose-200/90">{error}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => void refreshStatus()}
            className="rounded-lg border border-rose-400/40 bg-rose-900/40 px-3 py-1.5 text-xs font-semibold text-rose-100 hover:bg-rose-900/60"
          >
            {tAdmin(locale, "common.refresh")}
          </button>
        </div>
      </section>
    );
  }

  if (!statusData) {
    return null;
  }

  const { config, analyticsSource, insights } = statusData;
  const configBadgeLabel = !config.projectConfigured
    ? tAdmin(locale, "clarity.unconfigured")
    : !config.projectIdValid
      ? tAdmin(locale, "clarity.invalidConfig")
      : config.apiTokenConfigured
        ? tAdmin(locale, "clarity.configured")
        : tAdmin(locale, "clarity.unconfigured");

  const configComplete =
    config.projectConfigured && config.projectIdValid && config.apiTokenConfigured;

  const canSyncUpstream =
    canManageContent &&
    !verifying &&
    !syncing &&
    config.apiTokenConfigured &&
    !config.sandboxActive;

  return (
    <section
      data-testid="sa04-clarity-section"
      className="space-y-4 rounded-xl border border-slate-800 bg-slate-900/95 p-5 text-slate-100"
    >
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-800 pb-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <Activity className="h-4 w-4 text-sky-400" />
            <h2 className="text-base font-bold tracking-tight text-slate-50">
              {tAdmin(locale, "clarity.title")}
            </h2>
          </div>
          <p className="max-w-3xl text-xs leading-relaxed text-slate-400">
            {tAdmin(locale, "clarity.subtitle")}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            data-testid="sa04-clarity-refresh"
            onClick={() => void refreshStatus()}
            disabled={loading || verifying || syncing}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-950/70 px-3 py-1.5 text-xs font-semibold text-slate-200 hover:border-slate-600 disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
            <span>{tAdmin(locale, "common.refresh")}</span>
          </button>

          <button
            type="button"
            data-testid="sa04-clarity-verify-btn"
            onClick={() => void handleVerifyConfig()}
            disabled={!canManageContent || verifying || syncing}
            className="inline-flex items-center gap-1.5 rounded-lg border border-sky-500/40 bg-sky-500/15 px-3 py-1.5 text-xs font-semibold text-sky-200 hover:bg-sky-500/25 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {verifying ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <ShieldCheck className="h-3.5 w-3.5" />
            )}
            <span>
              {verifying
                ? tAdmin(locale, "clarity.verifyingButton")
                : tAdmin(locale, "clarity.verifyButton")}
            </span>
          </button>
        </div>
      </div>

      {/* Permission / Error / Success Banners */}
      {!canManageContent ? (
        <div
          data-testid="sa04-clarity-readonly-notice"
          className="flex items-start gap-2.5 rounded-lg border border-amber-500/35 bg-amber-950/30 px-3.5 py-2.5 text-xs text-amber-200"
        >
          <Lock className="mt-0.5 h-4 w-4 shrink-0 text-amber-300" />
          <span>{tAdmin(locale, "clarity.forbiddenNotice")}</span>
        </div>
      ) : null}

      {error ? (
        <div
          data-testid="sa04-clarity-error"
          role="alert"
          className="flex items-start gap-2.5 rounded-lg border border-rose-500/40 bg-rose-950/35 px-3.5 py-2.5 text-xs text-rose-200"
        >
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-rose-300" />
          <span>{error}</span>
        </div>
      ) : null}

      {actionNotice ? (
        <div
          data-testid="sa04-clarity-action-notice"
          role="status"
          className="flex items-start gap-2.5 rounded-lg border border-emerald-500/40 bg-emerald-950/35 px-3.5 py-2.5 text-xs text-emerald-200"
        >
          <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-300" />
          <span>{actionNotice}</span>
        </div>
      ) : null}

      {/* Core Status Grid (4 columns on desktop, zero card-in-card clutter) */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <div
          data-testid="sa04-clarity-config-state"
          className="rounded-lg border border-slate-800 bg-slate-950/70 p-3.5"
        >
          <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
            {tAdmin(locale, "clarity.statusConfig")}
          </div>
          <div
            className={`mt-1.5 text-sm font-bold ${
              configComplete ? "text-emerald-300" : "text-amber-300"
            }`}
          >
            {configBadgeLabel}
          </div>
          <div className="mt-1 text-[11px] text-slate-400">
            Project ID:{" "}
            <span className="font-semibold text-slate-200">
              {config.projectConfigured
                ? config.projectIdValid
                  ? "OK"
                  : "INVALID"
                : "MISSING"}
            </span>{" "}
            · API Token:{" "}
            <span className="font-semibold text-slate-200">
              {config.apiTokenConfigured ? "SERVER_ONLY" : "MISSING"}
            </span>
          </div>
        </div>

        <div
          data-testid="sa04-clarity-activation-state"
          className="rounded-lg border border-slate-800 bg-slate-950/70 p-3.5"
        >
          <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
            {tAdmin(locale, "clarity.statusActivation")}
          </div>
          <div
            className={`mt-1.5 text-sm font-bold ${
              config.integrationActive ? "text-emerald-300" : "text-slate-200"
            }`}
          >
            {config.integrationActive
              ? tAdmin(locale, "clarity.active")
              : tAdmin(locale, "clarity.inactive")}
          </div>
          <div className="mt-1 text-[11px] leading-snug text-slate-400">
            {config.activationSummary}
          </div>
        </div>

        <div
          data-testid="sa04-clarity-source-state"
          className="rounded-lg border border-slate-800 bg-slate-950/70 p-3.5"
        >
          <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
            {tAdmin(locale, "clarity.statusSource")}
          </div>
          <div
            className={`mt-1.5 text-sm font-bold ${
              analyticsSource.available ? "text-emerald-300" : "text-amber-300"
            }`}
          >
            {analyticsSource.available
              ? tAdmin(locale, "clarity.sourceAvailable")
              : tAdmin(locale, "clarity.sourceUnavailable")}
          </div>
          <div className="mt-1 font-mono text-[11px] text-slate-400">
            {analyticsSource.reasonCode ?? "data_export_api_v1"}
          </div>
        </div>

        <div
          data-testid="sa04-clarity-masked-project-id"
          className="rounded-lg border border-slate-800 bg-slate-950/70 p-3.5"
        >
          <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
            {tAdmin(locale, "clarity.statusProjectId")}
          </div>
          <div className="mt-1.5 font-mono text-sm font-bold text-slate-100 tabular-nums">
            {config.maskedProjectId ?? tAdmin(locale, "clarity.notConfiguredValue")}
          </div>
          <div className="mt-1 text-[11px] text-slate-400">
            {config.sandboxActive ? "Sandbox guard: ON" : "Sandbox guard: OFF"}
          </div>
        </div>
      </div>

      {/* Timestamps & Privacy / CSP Contract */}
      <div className="grid grid-cols-1 gap-3 border-t border-slate-800 pt-4 lg:grid-cols-2">
        <div
          data-testid="sa04-clarity-consent-state"
          className="rounded-lg border border-slate-800 bg-slate-950/50 p-3.5 text-xs"
        >
          <div className="flex items-center gap-2 font-semibold text-slate-200">
            <ShieldCheck className="h-4 w-4 text-emerald-400" />
            <span>{tAdmin(locale, "clarity.privacyTitle")}</span>
          </div>
          <dl className="mt-2.5 grid grid-cols-1 gap-1.5 text-[11.5px] sm:grid-cols-2">
            <div>
              <dt className="text-slate-400">
                {tAdmin(locale, "clarity.statusConsent")}
              </dt>
              <dd className="font-mono text-slate-200">
                v{config.consentMechanism.policyVersion} /{" "}
                {config.consentMechanism.mechanismVersion}
              </dd>
            </div>
            <div>
              <dt className="text-slate-400">{tAdmin(locale, "clarity.cspLabel")}</dt>
              <dd
                data-testid="sa04-clarity-csp-state"
                className={
                  config.cspScriptSrcReady
                    ? "font-semibold text-emerald-300"
                    : "font-semibold text-amber-300"
                }
              >
                {config.cspScriptSrcReady
                  ? tAdmin(locale, "clarity.cspReady")
                  : tAdmin(locale, "clarity.cspBlocked")}
              </dd>
            </div>
          </dl>
          <p className="mt-2 text-[11px] leading-relaxed text-slate-400">
            Opt-in explicit required · Default OFF · Revocable · Public landing only ·
            Authenticated &amp; Super Admin routes excluded. {config.cspSummary}
          </p>
        </div>

        <div className="rounded-lg border border-slate-800 bg-slate-950/50 p-3.5 text-xs">
          <dl className="space-y-2 text-[11.5px]">
            <div className="flex items-center justify-between gap-3 border-b border-slate-800/80 pb-1.5">
              <dt className="text-slate-400">
                {tAdmin(locale, "clarity.statusLastVerified")}
              </dt>
              <dd
                data-testid="sa04-clarity-last-verified"
                className="font-mono text-slate-200 tabular-nums"
              >
                {statusData.lastVerifiedAt
                  ? formatAdminDate(statusData.lastVerifiedAt, locale)
                  : tAdmin(locale, "clarity.neverVerified")}
              </dd>
            </div>
            <div className="flex items-center justify-between gap-3 border-b border-slate-800/80 pb-1.5">
              <dt className="text-slate-400">
                {tAdmin(locale, "clarity.statusLastSync")}
              </dt>
              <dd
                data-testid="sa04-clarity-last-sync"
                className="font-mono text-slate-200 tabular-nums"
              >
                {statusData.lastSyncAt
                  ? formatAdminDate(statusData.lastSyncAt, locale)
                  : tAdmin(locale, "clarity.neverSynced")}
              </dd>
            </div>
            <div className="flex items-center justify-between gap-3">
              <dt className="text-slate-400">
                {tAdmin(locale, "clarity.statusCheckedAt")}
              </dt>
              <dd
                data-testid="sa04-clarity-checked-at"
                className="font-mono text-slate-300 tabular-nums"
              >
                {formatAdminDate(statusData.checkedAt, locale)}
              </dd>
            </div>
          </dl>
        </div>
      </div>

      {/* Manual Sync Controls */}
      <div className="rounded-lg border border-slate-800 bg-slate-950/60 p-4">
        <div className="grid grid-cols-1 gap-3 md:grid-cols-4">
          <label className="block text-xs">
            <span className="mb-1 block font-semibold text-slate-300">
              {tAdmin(locale, "clarity.periodLabel")}
            </span>
            <select
              data-testid="sa04-clarity-days-select"
              value={numOfDays}
              onChange={(e) =>
                setNumOfDays(Number(e.target.value) as ClarityExportNumOfDays)
              }
              disabled={!canManageContent || syncing}
              className="w-full rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-100"
            >
              {CLARITY_DATA_EXPORT_ALLOWED_DAYS.map((day) => (
                <option key={day} value={day}>
                  {day * 24}h (numOfDays={day})
                </option>
              ))}
            </select>
          </label>

          <label className="block text-xs">
            <span className="mb-1 block font-semibold text-slate-300">
              {tAdmin(locale, "clarity.dimensionLabel")}
            </span>
            <select
              data-testid="sa04-clarity-dimension-select"
              value={dimension1}
              onChange={(e) =>
                setDimension1(e.target.value as ClarityExportDimension | "")
              }
              disabled={!canManageContent || syncing}
              className="w-full rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-100"
            >
              <option value="">{tAdmin(locale, "clarity.dimensionNone")}</option>
              {CLARITY_DATA_EXPORT_ALLOWED_DIMENSIONS.map((dim) => (
                <option key={dim} value={dim}>
                  {dim}
                </option>
              ))}
            </select>
          </label>

          <label className="block text-xs md:col-span-2">
            <span className="mb-1 block font-semibold text-slate-300">
              {tAdmin(locale, "clarity.reasonLabel")}
            </span>
            <div className="flex flex-wrap items-center gap-2 sm:flex-nowrap">
              <input
                type="text"
                data-testid="sa04-clarity-reason-input"
                value={auditReason}
                maxLength={280}
                onChange={(e) => setAuditReason(e.target.value)}
                placeholder={tAdmin(locale, "clarity.reasonPlaceholder")}
                disabled={!canManageContent || verifying || syncing}
                className="w-full rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-100 placeholder:text-slate-500"
              />
              <button
                type="button"
                data-testid="sa04-clarity-sync-btn"
                onClick={() => void handleSyncInsights()}
                disabled={!canSyncUpstream}
                className="inline-flex shrink-0 items-center gap-1.5 rounded-md border border-emerald-500/45 bg-emerald-500/15 px-3 py-1.5 text-xs font-semibold text-emerald-200 hover:bg-emerald-500/25 disabled:cursor-not-allowed disabled:opacity-45"
              >
                {syncing ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Activity className="h-3.5 w-3.5" />
                )}
                <span>
                  {syncing
                    ? tAdmin(locale, "clarity.syncingButton")
                    : tAdmin(locale, "clarity.syncButton")}
                </span>
              </button>
            </div>
          </label>
        </div>

        <p className="mt-2.5 text-[11px] text-slate-400">
          {tAdmin(locale, "clarity.quotaNotice")}
        </p>
      </div>

      {/* Explicit Unavailable State (Zero Fake Metrics) OR Verified Real Metrics Table */}
      {!analyticsSource.available || !insights ? (
        <div
          data-testid="sa04-clarity-unavailable"
          className="rounded-lg border border-amber-500/35 bg-amber-950/20 p-4"
        >
          <div className="flex items-start gap-3">
            <ShieldAlert className="mt-0.5 h-5 w-5 shrink-0 text-amber-300" />
            <div className="space-y-1.5 text-xs">
              <h3 className="font-bold text-amber-200">
                {tAdmin(locale, "clarity.unavailableTitle")}
              </h3>
              <p className="leading-relaxed text-amber-100/90">
                {analyticsSource.message}
              </p>
              <div className="flex flex-wrap gap-x-4 gap-y-1 font-mono text-[11px] text-slate-400">
                <span>Endpoint: {analyticsSource.officialEndpoint}</span>
                <span>
                  Quota: {analyticsSource.dailyQuotaLimit}/day · Max{" "}
                  {analyticsSource.maxWindowDays}d
                </span>
              </div>
            </div>
          </div>
        </div>
      ) : (
        <div
          data-testid="sa04-clarity-insights"
          className="space-y-3 rounded-lg border border-slate-800 bg-slate-950/60 p-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 pb-2.5">
            <h3 className="text-xs font-bold uppercase tracking-wider text-slate-200">
              {tAdmin(locale, "clarity.insightsTitle")}
            </h3>
            <div className="flex flex-wrap gap-3 font-mono text-[11px] text-slate-400 tabular-nums">
              <span>
                {tAdmin(locale, "clarity.insightsPeriod")}: {insights.periodLabel}
              </span>
              {insights.dimension1 ? (
                <span>Dimension: {insights.dimension1}</span>
              ) : null}
              <span>
                {tAdmin(locale, "clarity.insightsCollectedAt")}:{" "}
                {formatAdminDate(insights.collectedAt, locale)}
              </span>
            </div>
          </div>

          {insights.metrics.length === 0 ? (
            <p
              data-testid="sa04-clarity-insights-empty"
              className="py-3 text-xs text-slate-400"
            >
              {tAdmin(locale, "clarity.insightsEmpty")}
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table
                data-testid="sa04-clarity-metrics-table"
                className="w-full border-collapse text-left text-xs"
              >
                <thead>
                  <tr className="border-b border-slate-800 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                    <th className="px-2.5 py-2">
                      {tAdmin(locale, "clarity.colMetric")}
                    </th>
                    <th className="px-2.5 py-2">
                      {tAdmin(locale, "clarity.colDimension")}
                    </th>
                    <th className="px-2.5 py-2">
                      {tAdmin(locale, "clarity.colValues")}
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70">
                  {insights.metrics.flatMap((group) =>
                    group.rows.length > 0
                      ? group.rows.map((row, rowIndex) => (
                          <tr key={`${group.metricName}-${rowIndex}`}>
                            <td className="px-2.5 py-2 font-semibold text-slate-100">
                              {group.metricName}
                            </td>
                            <td className="px-2.5 py-2 font-mono text-slate-300">
                              {row.dimensionValue ?? "—"}
                            </td>
                            <td className="px-2.5 py-2 font-mono text-[11.5px] text-sky-200 tabular-nums">
                              {Object.entries(row.values)
                                .map(([k, v]) => `${k}: ${formatMetricValue(v)}`)
                                .join(" · ")}
                            </td>
                          </tr>
                        ))
                      : [
                          <tr key={`${group.metricName}-empty`}>
                            <td className="px-2.5 py-2 font-semibold text-slate-100">
                              {group.metricName}
                            </td>
                            <td className="px-2.5 py-2 font-mono text-slate-400">
                              —
                            </td>
                            <td className="px-2.5 py-2 text-slate-400">0 rows</td>
                          </tr>,
                        ]
                  )}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </section>
  );
};
