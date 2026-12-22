import React, { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Database,
  Eye,
  FileText,
  HardDrive,
  HelpCircle,
  Loader2,
  Lock,
  RefreshCw,
  Search,
  ShieldCheck,
  XCircle,
} from "lucide-react";
import { PdiSupabaseAuthError } from "../../lib/supabaseAuth";
import {
  fetchSa04StorageOverview,
  type Sa04ClientStorageQueryParams,
} from "../../lib/supabaseSuperAdminSa04Api";
import {
  SA04_STORAGE_ALLOWED_SORT_BY,
  SA04_STORAGE_DELETION_STATES,
  SA04_STORAGE_FILE_KINDS,
  type Sa04StorageDeletionState,
  type Sa04StorageDiagnosticVerdict,
  type Sa04StorageFileKind,
  type Sa04StorageReadOnlyPayload,
  type Sa04StorageSortBy,
  type Sa04StorageSortDir,
} from "./sa04StorageFoundation";
import {
  DEFAULT_SUPER_ADMIN_LOCALE,
  formatAdminDate,
  tAdmin,
  type SuperAdminLocale,
} from "./i18n";

export interface Sa04StorageSectionProps {
  readonly locale?: SuperAdminLocale;
  readonly canReadStorage?: boolean;
  readonly loadStorageOverview?: (
    params?: Sa04ClientStorageQueryParams
  ) => Promise<Sa04StorageReadOnlyPayload>;
  readonly initialData?: Sa04StorageReadOnlyPayload | null;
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
    message: "Unexpected Storage read-only inspection error.",
    isForbidden: false,
  };
}

function formatBytesLabel(bytes: number | null): string {
  if (bytes === null || !Number.isFinite(bytes) || bytes < 0) {
    return "—";
  }
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  }
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function formatShortChecksum(checksum: string | null): string {
  if (!checksum) return "—";
  if (checksum.length <= 16) return checksum;
  return `${checksum.slice(0, 12)}…${checksum.slice(-4)}`;
}

function renderVerdictBadge(verdict: Sa04StorageDiagnosticVerdict) {
  if (verdict === "PASS") {
    return (
      <span
        data-verdict="PASS"
        className="inline-flex items-center gap-1 rounded border border-emerald-500/40 bg-emerald-500/15 px-2 py-0.5 text-[11px] font-bold text-emerald-300"
      >
        <CheckCircle2 className="h-3 w-3" />
        PASS
      </span>
    );
  }
  if (verdict === "FAIL") {
    return (
      <span
        data-verdict="FAIL"
        className="inline-flex items-center gap-1 rounded border border-rose-500/40 bg-rose-500/15 px-2 py-0.5 text-[11px] font-bold text-rose-300"
      >
        <XCircle className="h-3 w-3" />
        FAIL
      </span>
    );
  }
  return (
    <span
      data-verdict="NOT_VERIFIABLE"
      className="inline-flex items-center gap-1 rounded border border-amber-500/40 bg-amber-500/15 px-2 py-0.5 text-[11px] font-bold text-amber-200"
    >
      <HelpCircle className="h-3 w-3" />
      NOT_VERIFIABLE
    </span>
  );
}

function renderDeletionStateBadge(state: string) {
  if (state === "active") {
    return (
      <span className="inline-flex rounded border border-emerald-500/35 bg-emerald-500/10 px-2 py-0.5 text-[11px] font-bold text-emerald-300">
        active
      </span>
    );
  }
  if (state === "deletion_pending") {
    return (
      <span className="inline-flex rounded border border-amber-500/40 bg-amber-500/15 px-2 py-0.5 text-[11px] font-bold text-amber-200">
        deletion_pending
      </span>
    );
  }
  return (
    <span className="inline-flex rounded border border-slate-600 bg-slate-800 px-2 py-0.5 text-[11px] font-bold text-slate-300">
      {state}
    </span>
  );
}

export const Sa04StorageSection: React.FC<Sa04StorageSectionProps> = ({
  locale = DEFAULT_SUPER_ADMIN_LOCALE,
  canReadStorage = true,
  loadStorageOverview = fetchSa04StorageOverview,
  initialData = null,
  initialError = null,
  initialLoading,
  initialForbidden = false,
}) => {
  const [data, setData] = useState<Sa04StorageReadOnlyPayload | null>(
    initialData
  );
  const [loading, setLoading] = useState<boolean>(
    initialLoading !== undefined
      ? initialLoading
      : canReadStorage &&
          initialData === null &&
          initialError === null &&
          !initialForbidden
  );
  const [error, setError] = useState<string | null>(initialError);
  const [forbidden, setForbidden] = useState<boolean>(
    initialForbidden || !canReadStorage
  );

  const [page, setPage] = useState<number>(initialData?.pagination.page ?? 1);
  const [pageSize] = useState<number>(initialData?.pagination.pageSize ?? 20);
  const [searchInput, setSearchInput] = useState<string>(
    initialData?.appliedFilters.search ?? ""
  );
  const [appliedSearch, setAppliedSearch] = useState<string>(
    initialData?.appliedFilters.search ?? ""
  );
  const [deletionState, setDeletionState] = useState<
    Sa04StorageDeletionState | ""
  >(initialData?.appliedFilters.deletionState ?? "");
  const [fileKind, setFileKind] = useState<Sa04StorageFileKind | "">(
    initialData?.appliedFilters.fileKind ?? ""
  );
  const [hasErrorFilter, setHasErrorFilter] = useState<"" | "true" | "false">(
    initialData?.appliedFilters.hasError === true
      ? "true"
      : initialData?.appliedFilters.hasError === false
        ? "false"
        : ""
  );
  const [sortBy, setSortBy] = useState<Sa04StorageSortBy>(
    initialData?.appliedFilters.sortBy ?? "updated_at"
  );
  const [sortDir, setSortDir] = useState<Sa04StorageSortDir>(
    initialData?.appliedFilters.sortDir ?? "desc"
  );

  const fetchCurrentView = useCallback(
    async (overridePage?: number, overrideSearch?: string) => {
      if (!canReadStorage) {
        setForbidden(true);
        setLoading(false);
        return;
      }
      setLoading(true);
      setError(null);
      setForbidden(false);
      try {
        const nextPage = overridePage ?? page;
        const nextSearch =
          overrideSearch !== undefined ? overrideSearch : appliedSearch;
        const payload = await loadStorageOverview({
          page: nextPage,
          pageSize,
          search: nextSearch || undefined,
          deletionState: deletionState || undefined,
          fileKind: fileKind || undefined,
          hasError:
            hasErrorFilter === "true"
              ? true
              : hasErrorFilter === "false"
                ? false
                : null,
          sortBy,
          sortDir,
        });
        setData(payload);
      } catch (err) {
        const parsed = extractErrorDetails(err);
        if (parsed.isForbidden) {
          setForbidden(true);
        }
        setError(parsed.message);
      } finally {
        setLoading(false);
      }
    },
    [
      canReadStorage,
      page,
      pageSize,
      appliedSearch,
      deletionState,
      fileKind,
      hasErrorFilter,
      sortBy,
      sortDir,
      loadStorageOverview,
    ]
  );

  useEffect(() => {
    if (
      canReadStorage &&
      initialData === null &&
      initialError === null &&
      !initialForbidden &&
      initialLoading === undefined
    ) {
      void fetchCurrentView();
    }
  }, [
    canReadStorage,
    initialData,
    initialError,
    initialForbidden,
    initialLoading,
    fetchCurrentView,
  ]);

  const handleApplyFilters = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = searchInput.trim();
    setPage(1);
    setAppliedSearch(trimmed);
    void fetchCurrentView(1, trimmed);
  };

  if (loading && !data) {
    return (
      <section
        data-testid="sa04-storage-loading"
        className="rounded-xl border border-slate-800 bg-slate-900/90 p-8 text-center"
      >
        <div className="inline-flex items-center gap-2.5 text-sm font-semibold text-sky-300">
          <Loader2 className="h-4 w-4 animate-spin" />
          <span>{tAdmin(locale, "storage.loading")}</span>
        </div>
      </section>
    );
  }

  if (forbidden && !data) {
    return (
      <section
        data-testid="sa04-storage-forbidden"
        role="alert"
        className="rounded-xl border border-rose-500/40 bg-rose-950/30 p-6 text-rose-100"
      >
        <div className="flex items-start gap-3">
          <Lock className="mt-0.5 h-5 w-5 shrink-0 text-rose-300" />
          <div>
            <h2 className="text-sm font-bold text-rose-100">
              {tAdmin(locale, "storage.forbiddenTitle")}
            </h2>
            <p className="mt-1 text-xs leading-relaxed text-rose-200/90">
              {error || tAdmin(locale, "storage.forbiddenNotice")}
            </p>
          </div>
        </div>
      </section>
    );
  }

  if (error && !data) {
    return (
      <section
        data-testid="sa04-storage-error"
        role="alert"
        className="rounded-xl border border-rose-500/40 bg-rose-950/30 p-6 text-rose-100"
      >
        <div className="flex items-start justify-between gap-4">
          <div className="flex items-start gap-3">
            <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-rose-300" />
            <div>
              <h2 className="text-sm font-bold text-rose-100">
                {tAdmin(locale, "storage.errorTitle")}
              </h2>
              <p className="mt-1 text-xs text-rose-200/90">{error}</p>
            </div>
          </div>
          <button
            type="button"
            data-testid="sa04-storage-retry"
            onClick={() => void fetchCurrentView()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-rose-400/50 bg-rose-900/40 px-3 py-1.5 text-xs font-bold text-rose-100 hover:bg-rose-900/60"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            {tAdmin(locale, "common.retry")}
          </button>
        </div>
      </section>
    );
  }

  return (
    <div data-testid="sa04-storage-section" className="space-y-4">
      {/* En-tête + badge READ-ONLY strict */}
      <section className="rounded-xl border border-slate-800 bg-slate-900/90 p-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex items-start gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-sky-500/35 bg-sky-500/15 text-sky-300">
              <HardDrive className="h-5 w-5" />
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-base font-extrabold text-slate-50">
                  {tAdmin(locale, "storage.title")}
                </h2>
                <span
                  data-testid="sa04-storage-readonly-badge"
                  className="inline-flex items-center gap-1 rounded border border-sky-400/40 bg-sky-500/15 px-2 py-0.5 text-[10px] font-black tracking-wider text-sky-200"
                >
                  <Eye className="h-3 w-3" />
                  {tAdmin(locale, "storage.readOnlyBadge")}
                </span>
              </div>
              <p className="mt-1 text-xs leading-relaxed text-slate-400">
                {tAdmin(locale, "storage.subtitle")}
              </p>
            </div>
          </div>

          <button
            type="button"
            data-testid="sa04-storage-refresh"
            onClick={() => void fetchCurrentView()}
            disabled={loading}
            className="inline-flex items-center gap-1.5 rounded-lg border border-sky-500/40 bg-sky-500/15 px-3 py-1.5 text-xs font-bold text-sky-200 hover:bg-sky-500/25 disabled:opacity-60"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
            {loading
              ? tAdmin(locale, "common.refreshing")
              : tAdmin(locale, "common.refresh")}
          </button>
        </div>

        <div
          data-testid="sa04-storage-readonly-banner"
          className="mt-4 flex items-center gap-2 rounded-lg border border-sky-500/30 bg-sky-950/35 px-3.5 py-2.5 text-xs text-sky-100"
        >
          <ShieldCheck className="h-4 w-4 shrink-0 text-sky-300" />
          <span>{tAdmin(locale, "storage.readOnlyNotice")}</span>
        </div>

        {error ? (
          <div
            data-testid="sa04-storage-inline-error"
            role="alert"
            className="mt-3 rounded-lg border border-rose-500/40 bg-rose-950/40 px-3.5 py-2.5 text-xs text-rose-200"
          >
            {error}
          </div>
        ) : null}
      </section>

      {data ? (
        <>
          {/* KPIs synthétiques (distinction explicite DB vs bucket physique NOT_VERIFIABLE) */}
          <section
            data-testid="sa04-storage-summary"
            className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3"
          >
            <div className="rounded-xl border border-slate-800 bg-slate-900/90 p-4">
              <div className="text-[11px] font-bold uppercase tracking-wide text-slate-400">
                {tAdmin(locale, "storage.kpiTotalRecords")}
              </div>
              <div className="mt-1.5 text-2xl font-black text-slate-50">
                {data.summary.totalMetadataRecords}
              </div>
              <div className="mt-1 text-[11px] text-slate-400">
                {tAdmin(locale, "storage.kpiActivePendingDeleted")}:{" "}
                <span className="font-semibold text-emerald-300">
                  {data.summary.activeFilesCount}
                </span>{" "}
                /{" "}
                <span className="font-semibold text-amber-200">
                  {data.summary.deletionPendingCount}
                </span>{" "}
                /{" "}
                <span className="font-semibold text-slate-300">
                  {data.summary.deletedFilesCount}
                </span>
              </div>
            </div>

            <div className="rounded-xl border border-slate-800 bg-slate-900/90 p-4">
              <div className="text-[11px] font-bold uppercase tracking-wide text-slate-400">
                {tAdmin(locale, "storage.kpiRecordedActiveBytes")}
              </div>
              <div className="mt-1.5 text-2xl font-black text-slate-50">
                {formatBytesLabel(data.summary.recordedActiveBytes)}
              </div>
              <div className="mt-1 text-[11px] text-slate-400">
                Pending:{" "}
                <span className="font-semibold text-amber-200">
                  {formatBytesLabel(data.summary.recordedPendingBytes)}
                </span>{" "}
                · Source: <code>{data.dataSources.metadataTable}</code>
              </div>
            </div>

            <div className="rounded-xl border border-slate-800 bg-slate-900/90 p-4">
              <div className="text-[11px] font-bold uppercase tracking-wide text-slate-400">
                {tAdmin(locale, "storage.kpiProfilesReportedKb")}
              </div>
              <div className="mt-1.5 text-2xl font-black text-slate-50">
                {data.summary.profilesReportedStorageUsedKb !== null
                  ? `${data.summary.profilesReportedStorageUsedKb.toLocaleString("en-US")} KB`
                  : tAdmin(locale, "storage.unavailableValue")}
              </div>
              <div className="mt-1 text-[11px] text-slate-400">
                Source: <code>{data.dataSources.profilesTable}.storage_used_kb</code>
              </div>
            </div>

            <div
              data-testid="sa04-storage-physical-bucket-card"
              className="rounded-xl border border-amber-500/35 bg-amber-950/20 p-4"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-bold uppercase tracking-wide text-amber-200">
                  {tAdmin(locale, "storage.kpiPhysicalBucket")}
                </span>
                {renderVerdictBadge(
                  data.summary.physicalBucketVerificationStatus
                )}
              </div>
              <div className="mt-1.5 text-lg font-black text-amber-100">
                {tAdmin(locale, "storage.notVerifiable")}
              </div>
              <div className="mt-1 text-[11px] text-amber-200/80">
                Bucket <code>{data.runtime.bucketName}</code> ·{" "}
                <code>storage.objects</code> not scanned
              </div>
            </div>

            <div className="rounded-xl border border-slate-800 bg-slate-900/90 p-4">
              <div className="text-[11px] font-bold uppercase tracking-wide text-slate-400">
                {tAdmin(locale, "storage.kpiDeletionHealth")}
              </div>
              <div className="mt-1.5 text-2xl font-black text-slate-50">
                {data.summary.recordsWithDeletionErrorsCount}
              </div>
              <div className="mt-1 text-[11px] text-slate-400">
                Active leases:{" "}
                <span className="font-semibold text-sky-300">
                  {data.summary.activeLeaseCount}
                </span>{" "}
                · Expired:{" "}
                <span
                  className={`font-semibold ${
                    data.summary.expiredLeaseCount > 0
                      ? "text-rose-300"
                      : "text-slate-300"
                  }`}
                >
                  {data.summary.expiredLeaseCount}
                </span>
              </div>
            </div>

            <div className="rounded-xl border border-slate-800 bg-slate-900/90 p-4">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-bold uppercase tracking-wide text-slate-400">
                  {tAdmin(locale, "storage.runtimeTitle")}
                </span>
                {renderVerdictBadge(data.runtime.runtimeConfigStatus)}
              </div>
              <div className="mt-2 space-y-1 text-[11px] text-slate-300">
                <div>
                  {tAdmin(locale, "storage.runtimeBucket")}:{" "}
                  <code className="text-sky-300">{data.runtime.bucketName}</code>
                </div>
                <div>
                  {tAdmin(locale, "storage.runtimeTarget")}:{" "}
                  <strong>{data.runtime.deploymentTarget ?? "—"}</strong> ·{" "}
                  {tAdmin(locale, "storage.runtimeMaxUpload")}:{" "}
                  <strong>{data.runtime.maxUploadLabel ?? "—"}</strong>
                </div>
                <div>
                  {tAdmin(locale, "storage.runtimeAllowlist")}:{" "}
                  <strong>{data.runtime.allowedMimeTypesCount}</strong> MIME /{" "}
                  <strong>{data.runtime.allowedExtensionsCount}</strong> ext.
                </div>
              </div>
            </div>
          </section>

          {/* Diagnostics explicites PASS / FAIL / NOT_VERIFIABLE */}
          <section
            data-testid="sa04-storage-diagnostics"
            className="rounded-xl border border-slate-800 bg-slate-900/90 p-5"
          >
            <div className="mb-3 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Database className="h-4 w-4 text-sky-300" />
                <h3 className="text-sm font-bold text-slate-100">
                  {tAdmin(locale, "storage.diagnosticsTitle")}
                </h3>
              </div>
              <span className="text-[11px] text-slate-400">
                {formatAdminDate(locale, data.generatedAt)}
              </span>
            </div>
            <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
              {data.diagnostics.map((check) => (
                <div
                  key={check.id}
                  data-testid={`sa04-storage-diagnostic-${check.id}`}
                  data-diagnostic-verdict={check.verdict}
                  className="rounded-lg border border-slate-800 bg-slate-950/60 p-3"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="text-xs font-bold text-slate-100">
                      {locale === "fr" ? check.labelFr : check.labelEn}
                    </div>
                    {renderVerdictBadge(check.verdict)}
                  </div>
                  <p className="mt-1.5 text-[11px] leading-relaxed text-slate-300">
                    {check.detail}
                  </p>
                  <div className="mt-1 text-[10px] text-slate-500">
                    Source: <code>{check.source}</code>
                  </div>
                </div>
              ))}
            </div>
          </section>

          {/* Filtres serveur & inventaire paginé (strictement GET) */}
          <section className="rounded-xl border border-slate-800 bg-slate-900/90 p-5">
            <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <FileText className="h-4 w-4 text-sky-300" />
                <h3 className="text-sm font-bold text-slate-100">
                  {tAdmin(locale, "storage.inventoryTitle")}
                </h3>
              </div>
              <span className="rounded border border-slate-700 bg-slate-950/60 px-2.5 py-1 text-[11px] font-semibold text-slate-300">
                {tAdmin(locale, "common.totalResults", {
                  total: data.pagination.total,
                })}
              </span>
            </div>

            <form
              onSubmit={handleApplyFilters}
              className="mb-4 grid grid-cols-1 gap-2.5 md:grid-cols-6"
            >
              <div className="relative md:col-span-2">
                <Search className="pointer-events-none absolute left-2.5 top-2.5 h-3.5 w-3.5 text-slate-400" />
                <input
                  type="text"
                  value={searchInput}
                  maxLength={120}
                  onChange={(e) => setSearchInput(e.target.value)}
                  placeholder={tAdmin(locale, "storage.searchPlaceholder")}
                  className="w-full rounded-lg border border-slate-700 bg-slate-950/80 py-1.5 pl-8 pr-3 text-xs text-slate-100 placeholder:text-slate-500 focus:border-sky-500 focus:outline-none"
                />
              </div>

              <select
                aria-label={tAdmin(locale, "storage.filterDeletionState")}
                value={deletionState}
                onChange={(e) => {
                  setDeletionState(e.target.value as Sa04StorageDeletionState | "");
                  setPage(1);
                }}
                className="rounded-lg border border-slate-700 bg-slate-950/80 px-2.5 py-1.5 text-xs text-slate-100"
              >
                <option value="">
                  {tAdmin(locale, "storage.filterDeletionState")}:{" "}
                  {tAdmin(locale, "common.all")}
                </option>
                {SA04_STORAGE_DELETION_STATES.map((st) => (
                  <option key={st} value={st}>
                    {st}
                  </option>
                ))}
              </select>

              <select
                aria-label={tAdmin(locale, "storage.filterFileKind")}
                value={fileKind}
                onChange={(e) => {
                  setFileKind(e.target.value as Sa04StorageFileKind | "");
                  setPage(1);
                }}
                className="rounded-lg border border-slate-700 bg-slate-950/80 px-2.5 py-1.5 text-xs text-slate-100"
              >
                <option value="">
                  {tAdmin(locale, "storage.filterFileKind")}:{" "}
                  {tAdmin(locale, "common.all")}
                </option>
                {SA04_STORAGE_FILE_KINDS.map((kind) => (
                  <option key={kind} value={kind}>
                    {kind}
                  </option>
                ))}
              </select>

              <select
                aria-label={tAdmin(locale, "storage.filterError")}
                value={hasErrorFilter}
                onChange={(e) => {
                  setHasErrorFilter(e.target.value as "" | "true" | "false");
                  setPage(1);
                }}
                className="rounded-lg border border-slate-700 bg-slate-950/80 px-2.5 py-1.5 text-xs text-slate-100"
              >
                <option value="">
                  {tAdmin(locale, "storage.filterError")}:{" "}
                  {tAdmin(locale, "common.all")}
                </option>
                <option value="true">
                  {tAdmin(locale, "storage.filterErrorOnly")}
                </option>
                <option value="false">
                  {tAdmin(locale, "storage.filterErrorNone")}
                </option>
              </select>

              <div className="flex items-center gap-1.5">
                <select
                  aria-label={tAdmin(locale, "storage.sortBy")}
                  value={sortBy}
                  onChange={(e) => {
                    setSortBy(e.target.value as Sa04StorageSortBy);
                    setPage(1);
                  }}
                  className="min-w-0 flex-1 rounded-lg border border-slate-700 bg-slate-950/80 px-2 py-1.5 text-xs text-slate-100"
                >
                  {SA04_STORAGE_ALLOWED_SORT_BY.map((col) => (
                    <option key={col} value={col}>
                      {col === "updated_at"
                        ? tAdmin(locale, "storage.sortUpdatedAt")
                        : col === "created_at"
                          ? tAdmin(locale, "storage.sortCreatedAt")
                          : col === "size_bytes"
                            ? tAdmin(locale, "storage.sortSizeBytes")
                            : col === "name"
                              ? tAdmin(locale, "storage.sortName")
                              : col === "deletion_state"
                                ? tAdmin(locale, "storage.sortDeletionState")
                                : tAdmin(locale, "storage.sortDeletionAttempts")}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  onClick={() => {
                    setSortDir((prev) => (prev === "desc" ? "asc" : "desc"));
                    setPage(1);
                  }}
                  title={
                    sortDir === "desc"
                      ? tAdmin(locale, "storage.sortDirDesc")
                      : tAdmin(locale, "storage.sortDirAsc")
                  }
                  className="rounded-lg border border-slate-700 bg-slate-950/80 px-2 py-1.5 text-[11px] font-bold text-slate-200 hover:border-sky-500/50"
                >
                  {sortDir.toUpperCase()}
                </button>
                <button
                  type="submit"
                  className="rounded-lg border border-sky-500/40 bg-sky-500/20 px-2.5 py-1.5 text-xs font-bold text-sky-100 hover:bg-sky-500/30"
                >
                  {tAdmin(locale, "storage.applyFilters")}
                </button>
              </div>
            </form>

            {data.items.length === 0 ? (
              <div
                data-testid="sa04-storage-empty"
                className="rounded-lg border border-slate-800 bg-slate-950/50 p-6 text-center text-xs text-slate-400"
              >
                {tAdmin(locale, "storage.empty")}
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table
                  data-testid="sa04-storage-table"
                  className="w-full border-collapse text-left text-xs"
                >
                  <thead>
                    <tr className="border-b border-slate-800 text-[11px] font-bold uppercase text-slate-400">
                      <th className="px-3 py-2.5">{tAdmin(locale, "storage.colFile")}</th>
                      <th className="px-3 py-2.5">{tAdmin(locale, "storage.colOwnerProject")}</th>
                      <th className="px-3 py-2.5">{tAdmin(locale, "storage.colSizeMime")}</th>
                      <th className="px-3 py-2.5">{tAdmin(locale, "storage.colChecksum")}</th>
                      <th className="px-3 py-2.5">{tAdmin(locale, "storage.colDeletion")}</th>
                      <th className="px-3 py-2.5">{tAdmin(locale, "storage.colUpdatedAt")}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/70">
                    {data.items.map((item) => (
                      <tr
                        key={item.id}
                        data-testid={`sa04-storage-row-${item.id}`}
                        className="hover:bg-slate-800/30"
                      >
                        <td className="px-3 py-2.5 align-top">
                          <div className="font-bold text-slate-100">{item.name}</div>
                          <div className="mt-0.5 text-[11px] text-sky-300">
                            {item.fileKind}
                            {item.storageBucket ? ` · ${item.storageBucket}` : ""}
                          </div>
                          {item.storagePath ? (
                            <div className="mt-0.5 max-w-xs truncate font-mono text-[10px] text-slate-400">
                              {item.storagePath}
                            </div>
                          ) : null}
                        </td>
                        <td className="px-3 py-2.5 align-top">
                          <div className="font-semibold text-slate-200">
                            {item.ownerEmail || item.ownerId || "—"}
                          </div>
                          <div className="mt-0.5 text-[11px] text-slate-400">
                            {item.projectName || item.projectId || "—"}
                          </div>
                        </td>
                        <td className="px-3 py-2.5 align-top">
                          <div className="font-semibold text-slate-100">
                            {formatBytesLabel(item.sizeBytes)}
                          </div>
                          <div className="mt-0.5 font-mono text-[10px] text-slate-400">
                            {item.mimeType}
                          </div>
                        </td>
                        <td className="px-3 py-2.5 align-top font-mono text-[11px] text-slate-300">
                          {formatShortChecksum(item.checksumSha256)}
                        </td>
                        <td className="px-3 py-2.5 align-top">
                          <div className="flex flex-wrap items-center gap-1.5">
                            {renderDeletionStateBadge(item.deletionState)}
                            {item.deletionAttempts > 0 ? (
                              <span className="text-[10px] text-slate-400">
                                ({item.deletionAttempts} try)
                              </span>
                            ) : null}
                          </div>
                          <div className="mt-1 text-[10px] text-slate-400">
                            {item.hasActiveLease
                              ? tAdmin(locale, "storage.leaseActive")
                              : tAdmin(locale, "storage.leaseNone")}
                          </div>
                          {item.deletionLastError ? (
                            <div className="mt-1 max-w-xs break-words rounded border border-rose-500/35 bg-rose-950/40 px-1.5 py-0.5 text-[10px] text-rose-200">
                              {item.deletionLastError}
                            </div>
                          ) : null}
                        </td>
                        <td className="px-3 py-2.5 align-top text-[11px] text-slate-400">
                          {formatAdminDate(locale, item.updatedAt)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {/* Pagination serveur */}
            <div
              data-testid="sa04-storage-pagination"
              className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-slate-800 pt-3 text-xs text-slate-400"
            >
              <div>
                {tAdmin(locale, "common.pageOf", {
                  page: data.pagination.page,
                  totalPages: Math.max(1, data.pagination.totalPages),
                })}
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  data-testid="sa04-storage-prev-page"
                  disabled={!data.pagination.hasPrevPage || loading}
                  onClick={() => {
                    const prev = Math.max(1, page - 1);
                    setPage(prev);
                    void fetchCurrentView(prev);
                  }}
                  className="rounded-lg border border-slate-700 bg-slate-950/70 px-3 py-1 text-xs font-semibold text-slate-200 disabled:opacity-40"
                >
                  {tAdmin(locale, "common.previous")}
                </button>
                <button
                  type="button"
                  data-testid="sa04-storage-next-page"
                  disabled={!data.pagination.hasNextPage || loading}
                  onClick={() => {
                    const next = page + 1;
                    setPage(next);
                    void fetchCurrentView(next);
                  }}
                  className="rounded-lg border border-slate-700 bg-slate-950/70 px-3 py-1 text-xs font-semibold text-slate-200 disabled:opacity-40"
                >
                  {tAdmin(locale, "common.next")}
                </button>
              </div>
            </div>
          </section>
        </>
      ) : null}
    </div>
  );
};
