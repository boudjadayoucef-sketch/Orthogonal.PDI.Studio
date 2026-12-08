import React, { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Eye,
  Loader2,
  Lock,
  MessageSquare,
  RefreshCw,
  Save,
  Search,
  Star,
} from "lucide-react";
import {
  fetchSa04FeedbackDetail,
  fetchSa04FeedbackList,
  updateSa04Feedback,
  type Sa04ClientFeedbackDetailResponse,
  type Sa04ClientFeedbackItem,
  type Sa04ClientFeedbackListResponse,
  type Sa04ClientFeedbackUpdatePayload,
  type Sa04ClientFeedbackUpdateResponse,
  type Sa04FeedbackListParams,
} from "../../lib/supabaseSuperAdminFeedbackApi";
import { PdiSupabaseAuthError } from "../../lib/supabaseAuth";
import {
  SA04_FEEDBACK_CATEGORIES,
  SA04_FEEDBACK_MAX_ADMIN_NOTES_LENGTH,
  SA04_FEEDBACK_STATUSES,
  type Sa04FeedbackStatus,
} from "./sa04FeedbackFoundation";
import {
  DEFAULT_SUPER_ADMIN_LOCALE,
  formatAdminDate,
  tAdmin,
  type SuperAdminLocale,
} from "./i18n";

export interface Sa04FeedbackSectionProps {
  readonly locale?: SuperAdminLocale;
  readonly canManageContent?: boolean;
  readonly listFeedback?: (
    params: Sa04FeedbackListParams
  ) => Promise<Sa04ClientFeedbackListResponse>;
  readonly getFeedbackDetail?: (
    feedbackId: string
  ) => Promise<Sa04ClientFeedbackDetailResponse>;
  readonly saveFeedbackUpdate?: (
    feedbackId: string,
    payload: Sa04ClientFeedbackUpdatePayload
  ) => Promise<Sa04ClientFeedbackUpdateResponse>;
  readonly onFeedbackUpdated?: () => void;
  readonly initialData?: Sa04ClientFeedbackListResponse | null;
  readonly initialDetail?: Sa04ClientFeedbackDetailResponse | null;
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
    message: "Unexpected error",
    isForbidden: false,
  };
}

function getStatusClasses(status: string): string {
  switch (status) {
    case "new":
      return "bg-sky-500/15 text-sky-300 border border-sky-500/35";
    case "reviewed":
      return "bg-indigo-500/15 text-indigo-300 border border-indigo-500/35";
    case "in_progress":
      return "bg-amber-500/15 text-amber-300 border border-amber-500/35";
    case "resolved":
      return "bg-emerald-500/15 text-emerald-300 border border-emerald-500/35";
    default:
      return "bg-slate-700/40 text-slate-300 border border-slate-600/40";
  }
}

function translateStatus(locale: SuperAdminLocale, status: string): string {
  switch (status) {
    case "new":
      return tAdmin(locale, "feedback.statusNew");
    case "reviewed":
      return tAdmin(locale, "feedback.statusReviewed");
    case "in_progress":
      return tAdmin(locale, "feedback.statusInProgress");
    case "resolved":
      return tAdmin(locale, "feedback.statusResolved");
    default:
      return status;
  }
}

function translateCategory(locale: SuperAdminLocale, category: string): string {
  switch (category) {
    case "feature_request":
      return tAdmin(locale, "feedback.catFeatureRequest");
    case "bug_report":
      return tAdmin(locale, "feedback.catBugReport");
    case "general_feedback":
      return tAdmin(locale, "feedback.catGeneralFeedback");
    case "satisfaction":
      return tAdmin(locale, "feedback.catSatisfaction");
    default:
      return category;
  }
}

export const Sa04FeedbackSection: React.FC<Sa04FeedbackSectionProps> = ({
  locale = DEFAULT_SUPER_ADMIN_LOCALE,
  canManageContent = true,
  listFeedback = fetchSa04FeedbackList,
  getFeedbackDetail = fetchSa04FeedbackDetail,
  saveFeedbackUpdate = updateSa04Feedback,
  onFeedbackUpdated,
  initialData = null,
  initialDetail = null,
  initialError = null,
  initialLoading,
  initialForbidden = false,
}) => {
  const [search, setSearch] = useState("");
  const [categoryFilter, setCategoryFilter] = useState("all");
  const [statusFilter, setStatusFilter] = useState("all");
  const [ratingFilter, setRatingFilter] = useState("all");
  const [sortDir, setSortDir] = useState<"asc" | "desc">("desc");
  const [page, setPage] = useState(1);

  const [data, setData] = useState<Sa04ClientFeedbackListResponse | null>(
    initialData
  );
  const [loading, setLoading] = useState<boolean>(
    initialLoading !== undefined
      ? initialLoading
      : initialData === null && initialError === null && !initialForbidden
  );
  const [error, setError] = useState<string | null>(initialError);
  const [forbiddenError, setForbiddenError] = useState<string | null>(
    initialForbidden
      ? tAdmin(locale, "feedback.forbiddenNotice")
      : !canManageContent
        ? tAdmin(locale, "feedback.forbiddenNotice")
        : null
  );

  const [detail, setDetail] = useState<Sa04ClientFeedbackDetailResponse | null>(
    initialDetail
  );
  const [detailLoading, setDetailLoading] = useState(false);

  const [draftStatus, setDraftStatus] = useState<Sa04FeedbackStatus>(
    (initialDetail?.feedback.status as Sa04FeedbackStatus) ?? "new"
  );
  const [draftNotes, setDraftNotes] = useState<string>(
    initialDetail?.feedback.adminNotes ?? ""
  );
  const [draftReason, setDraftReason] = useState<string>("");
  const [saving, setSaving] = useState(false);
  const [saveSuccess, setSaveSuccess] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);

  const loadList = useCallback(
    async (targetPage = page) => {
      setLoading(true);
      setError(null);
      try {
        const res = await listFeedback({
          search: search.trim() || undefined,
          category: categoryFilter !== "all" ? categoryFilter : undefined,
          status: statusFilter !== "all" ? statusFilter : undefined,
          rating: ratingFilter !== "all" ? ratingFilter : undefined,
          sortDir,
          page: targetPage,
          pageSize: 20,
        });
        setData(res);
        setForbiddenError(
          !canManageContent ? tAdmin(locale, "feedback.forbiddenNotice") : null
        );
      } catch (err) {
        const details = extractErrorDetails(err);
        if (details.isForbidden) {
          setForbiddenError(details.message);
        } else {
          setError(details.message);
        }
        setData(null);
      } finally {
        setLoading(false);
      }
    },
    [
      canManageContent,
      categoryFilter,
      listFeedback,
      locale,
      page,
      ratingFilter,
      search,
      sortDir,
      statusFilter,
    ]
  );

  useEffect(() => {
    if (
      initialData !== null ||
      initialError !== null ||
      initialLoading !== undefined ||
      initialForbidden
    ) {
      return;
    }
    void loadList(page);
  }, [
    initialData,
    initialError,
    initialForbidden,
    initialLoading,
    loadList,
    page,
  ]);

  const handleInspect = async (item: Sa04ClientFeedbackItem) => {
    setDetailLoading(true);
    setSaveError(null);
    setSaveSuccess(null);
    try {
      const res = await getFeedbackDetail(item.id);
      setDetail(res);
      setDraftStatus(res.feedback.status as Sa04FeedbackStatus);
      setDraftNotes(res.feedback.adminNotes ?? "");
      setDraftReason("");
    } catch (err) {
      const details = extractErrorDetails(err);
      if (details.isForbidden) {
        setForbiddenError(details.message);
      } else {
        setSaveError(details.message);
      }
    } finally {
      setDetailLoading(false);
    }
  };

  const handleSaveTriage = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!detail || !canManageContent) return;

    setSaveError(null);
    setSaveSuccess(null);

    if (draftNotes.length > SA04_FEEDBACK_MAX_ADMIN_NOTES_LENGTH) {
      setSaveError(tAdmin(locale, "feedback.notesLimitError"));
      return;
    }

    const current = detail.feedback;
    const statusChanged = draftStatus !== current.status;
    const normalizedDraftNotes = draftNotes.trim();
    const currentNotes = current.adminNotes ?? "";
    const notesChanged = normalizedDraftNotes !== currentNotes;

    if (!statusChanged && !notesChanged) {
      return;
    }

    const payload: Sa04ClientFeedbackUpdatePayload = {
      ...(statusChanged ? { status: draftStatus } : {}),
      ...(notesChanged
        ? { adminNotes: normalizedDraftNotes.length > 0 ? normalizedDraftNotes : null }
        : {}),
      ...(current.updatedAt ? { expectedUpdatedAt: current.updatedAt } : {}),
      ...(draftReason.trim().length > 0 ? { reason: draftReason.trim() } : {}),
    };

    setSaving(true);
    try {
      const res = await saveFeedbackUpdate(current.id, payload);
      setDetail((prev) =>
        prev
          ? {
              ...prev,
              feedback: res.feedback,
            }
          : prev
      );
      setDraftStatus(res.feedback.status as Sa04FeedbackStatus);
      setDraftNotes(res.feedback.adminNotes ?? "");
      setDraftReason("");
      setSaveSuccess(tAdmin(locale, "feedback.saveSuccess"));
      await loadList(page);
      onFeedbackUpdated?.();
    } catch (err) {
      const details = extractErrorDetails(err);
      if (details.isForbidden) {
        setForbiddenError(details.message);
      } else {
        setSaveError(details.message);
      }
    } finally {
      setSaving(false);
    }
  };

  const items = data?.items ?? [];
  const hasRealData = Boolean(data && data.hasData && items.length > 0);
  const aggs = data?.aggregations ?? null;

  return (
    <section
      data-testid="supabase-admin-section-feedback"
      className="rounded-2xl border border-slate-700/60 bg-slate-900/95 p-5 text-slate-100"
    >
      {/* Header */}
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <MessageSquare size={18} className="text-sky-400" />
            <h2 className="m-0 text-base font-extrabold text-slate-50">
              {tAdmin(locale, "feedback.title")}
            </h2>
          </div>
          <p className="mt-1 mb-0 text-xs text-slate-400">
            {tAdmin(locale, "feedback.subtitle")}
          </p>
        </div>

        <button
          type="button"
          data-testid="sa04-feedback-refresh"
          onClick={() => void loadList(page)}
          disabled={loading}
          className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-sky-400/45 bg-sky-600/20 px-3 py-1.5 text-xs font-bold text-sky-300 disabled:cursor-wait disabled:opacity-60"
        >
          <RefreshCw size={13} />
          {loading
            ? tAdmin(locale, "common.refreshing")
            : tAdmin(locale, "common.refresh")}
        </button>
      </div>

      {/* Forbidden notice */}
      {forbiddenError ? (
        <div
          data-testid="sa04-feedback-forbidden"
          role="alert"
          className="mb-4 flex items-start gap-2.5 rounded-xl border border-rose-500/45 bg-rose-950/40 p-3.5 text-xs text-rose-200"
        >
          <Lock size={16} className="mt-0.5 shrink-0 text-rose-400" />
          <div>
            <div className="font-bold text-rose-100">
              {tAdmin(locale, "feedback.forbiddenTitle")}
            </div>
            <div className="mt-0.5 text-rose-200/90">{forbiddenError}</div>
          </div>
        </div>
      ) : null}

      {/* Error banner */}
      {error ? (
        <div
          data-testid="sa04-feedback-error"
          role="alert"
          className="mb-4 flex items-start justify-between gap-3 rounded-xl border border-rose-500/45 bg-rose-950/40 p-3.5 text-xs text-rose-200"
        >
          <div className="flex items-start gap-2.5">
            <AlertTriangle size={16} className="mt-0.5 shrink-0 text-rose-400" />
            <div>
              <div className="font-bold text-rose-100">
                {tAdmin(locale, "feedback.errorTitle")}
              </div>
              <div className="mt-0.5">{error}</div>
            </div>
          </div>
          <button
            type="button"
            onClick={() => void loadList(page)}
            className="shrink-0 cursor-pointer rounded-md border border-rose-400/50 bg-rose-900/40 px-2.5 py-1 text-xs font-bold text-rose-100"
          >
            {tAdmin(locale, "common.retry")}
          </button>
        </div>
      ) : null}

      {/* Filters */}
      <div className="mb-4 grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-5">
        <div className="relative lg:col-span-2">
          <Search
            size={14}
            className="pointer-events-none absolute top-2.5 left-3 text-slate-400"
          />
          <input
            type="text"
            data-testid="sa04-feedback-search"
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setPage(1);
            }}
            placeholder={tAdmin(locale, "feedback.searchPlaceholder")}
            className="w-full rounded-lg border border-slate-700 bg-slate-950/80 py-2 pr-3 pl-8 text-xs text-slate-100 placeholder-slate-500 focus:border-sky-500 focus:outline-none"
          />
        </div>

        <select
          data-testid="sa04-feedback-filter-category"
          aria-label={tAdmin(locale, "feedback.filterCategory")}
          value={categoryFilter}
          onChange={(e) => {
            setCategoryFilter(e.target.value);
            setPage(1);
          }}
          className="rounded-lg border border-slate-700 bg-slate-950/80 px-2.5 py-2 text-xs text-slate-100 focus:border-sky-500 focus:outline-none"
        >
          <option value="all">
            {tAdmin(locale, "feedback.filterCategory")}: {tAdmin(locale, "common.all")}
          </option>
          {SA04_FEEDBACK_CATEGORIES.map((cat) => (
            <option key={cat} value={cat}>
              {translateCategory(locale, cat)}
            </option>
          ))}
        </select>

        <select
          data-testid="sa04-feedback-filter-status"
          aria-label={tAdmin(locale, "feedback.filterStatus")}
          value={statusFilter}
          onChange={(e) => {
            setStatusFilter(e.target.value);
            setPage(1);
          }}
          className="rounded-lg border border-slate-700 bg-slate-950/80 px-2.5 py-2 text-xs text-slate-100 focus:border-sky-500 focus:outline-none"
        >
          <option value="all">
            {tAdmin(locale, "feedback.filterStatus")}: {tAdmin(locale, "common.all")}
          </option>
          {SA04_FEEDBACK_STATUSES.map((st) => (
            <option key={st} value={st}>
              {translateStatus(locale, st)}
            </option>
          ))}
        </select>

        <div className="flex gap-2">
          <select
            data-testid="sa04-feedback-filter-rating"
            aria-label={tAdmin(locale, "feedback.filterRating")}
            value={ratingFilter}
            onChange={(e) => {
              setRatingFilter(e.target.value);
              setPage(1);
            }}
            className="w-1/2 rounded-lg border border-slate-700 bg-slate-950/80 px-2 py-2 text-xs text-slate-100 focus:border-sky-500 focus:outline-none"
          >
            <option value="all">{tAdmin(locale, "feedback.filterRating")}</option>
            {[5, 4, 3, 2, 1].map((r) => (
              <option key={r} value={String(r)}>
                {r} ★
              </option>
            ))}
          </select>
          <select
            data-testid="sa04-feedback-sort-dir"
            value={sortDir}
            onChange={(e) => {
              setSortDir(e.target.value === "asc" ? "asc" : "desc");
              setPage(1);
            }}
            className="w-1/2 rounded-lg border border-slate-700 bg-slate-950/80 px-2 py-2 text-xs text-slate-100 focus:border-sky-500 focus:outline-none"
          >
            <option value="desc">{tAdmin(locale, "feedback.sortDesc")}</option>
            <option value="asc">{tAdmin(locale, "feedback.sortAsc")}</option>
          </select>
        </div>
      </div>

      {/* KPI Strip (real aggregations only) */}
      {aggs ? (
        <div
          data-testid="sa04-feedback-kpis"
          className="mb-4 grid grid-cols-2 gap-3 sm:grid-cols-5"
        >
          <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-3">
            <div className="text-[11px] font-bold uppercase text-slate-400">
              {tAdmin(locale, "feedback.kpiTotal")}
            </div>
            <div className="mt-1 text-xl font-extrabold tabular-nums text-slate-50">
              {aggs.totalFeedback}
            </div>
          </div>
          <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-3">
            <div className="text-[11px] font-bold uppercase text-slate-400">
              {tAdmin(locale, "feedback.kpiNew")}
            </div>
            <div className="mt-1 text-xl font-extrabold tabular-nums text-sky-300">
              {aggs.byStatus.new}
            </div>
          </div>
          <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-3">
            <div className="text-[11px] font-bold uppercase text-slate-400">
              {tAdmin(locale, "feedback.kpiInProgress")}
            </div>
            <div className="mt-1 text-xl font-extrabold tabular-nums text-amber-300">
              {aggs.byStatus.reviewed + aggs.byStatus.in_progress}
            </div>
          </div>
          <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-3">
            <div className="text-[11px] font-bold uppercase text-slate-400">
              {tAdmin(locale, "feedback.kpiResolved")}
            </div>
            <div className="mt-1 text-xl font-extrabold tabular-nums text-emerald-300">
              {aggs.byStatus.resolved}
            </div>
          </div>
          <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-3">
            <div className="text-[11px] font-bold uppercase text-slate-400">
              {tAdmin(locale, "feedback.kpiAvgRating")}
            </div>
            <div className="mt-1 flex items-center gap-1 text-xl font-extrabold tabular-nums text-amber-300">
              <Star size={15} className="fill-amber-400 text-amber-400" />
              {aggs.averageRating !== null ? aggs.averageRating.toFixed(2) : "—"}
            </div>
          </div>
        </div>
      ) : null}

      {/* Loading */}
      {loading ? (
        <div
          data-testid="sa04-feedback-loading"
          role="status"
          className="flex items-center justify-center gap-2 rounded-xl border border-slate-800 bg-slate-950/60 py-10 text-xs text-slate-300"
        >
          <Loader2 size={16} className="animate-spin text-sky-400" />
          <span>{tAdmin(locale, "feedback.loading")}</span>
        </div>
      ) : null}

      {/* Empty state */}
      {!loading && !error && data && !hasRealData ? (
        <div
          data-testid="sa04-feedback-empty"
          className="rounded-xl border border-slate-800 bg-slate-950/60 p-8 text-center text-xs text-slate-400"
        >
          {tAdmin(locale, "feedback.empty")}
        </div>
      ) : null}

      {/* Loaded table */}
      {!loading && hasRealData && data ? (
        <div data-testid="sa04-feedback-loaded" className="space-y-4">
          <div className="overflow-x-auto rounded-xl border border-slate-800 bg-slate-950/60">
            <table className="w-full border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-slate-800 text-[11px] font-bold uppercase text-slate-400">
                  <th className="px-3 py-2.5">{tAdmin(locale, "feedback.colAuthor")}</th>
                  <th className="px-3 py-2.5">{tAdmin(locale, "feedback.colCategory")}</th>
                  <th className="px-3 py-2.5">{tAdmin(locale, "feedback.colRating")}</th>
                  <th className="px-3 py-2.5">{tAdmin(locale, "feedback.colSubject")}</th>
                  <th className="px-3 py-2.5">{tAdmin(locale, "feedback.colStatus")}</th>
                  <th className="px-3 py-2.5">{tAdmin(locale, "feedback.colCreatedAt")}</th>
                  <th className="px-3 py-2.5 text-right">
                    {tAdmin(locale, "feedback.colActions")}
                  </th>
                </tr>
              </thead>
              <tbody>
                {items.map((item) => (
                  <tr
                    key={item.id}
                    data-testid={`sa04-feedback-row-${item.id}`}
                    className="border-b border-slate-800/70 hover:bg-slate-900/60"
                  >
                    <td className="px-3 py-2.5">
                      <div className="font-bold text-slate-100">
                        {item.userEmail}
                      </div>
                      <div className="text-[11px] text-slate-400">
                        {item.userName || tAdmin(locale, "common.none")}
                      </div>
                    </td>
                    <td className="px-3 py-2.5 text-slate-300">
                      {translateCategory(locale, item.category)}
                    </td>
                    <td className="px-3 py-2.5 font-bold tabular-nums text-amber-300">
                      {item.rating} / 5 ★
                    </td>
                    <td className="max-w-xs px-3 py-2.5">
                      <div className="truncate font-semibold text-slate-100">
                        {item.title}
                      </div>
                      <div className="truncate text-[11px] text-slate-400">
                        {item.message}
                      </div>
                    </td>
                    <td className="px-3 py-2.5">
                      <span
                        className={`inline-block rounded-md px-2 py-0.5 text-[11px] font-bold ${getStatusClasses(item.status)}`}
                      >
                        {translateStatus(locale, item.status)}
                      </span>
                    </td>
                    <td className="px-3 py-2.5 tabular-nums text-slate-400">
                      {formatAdminDate(item.createdAt, locale)}
                    </td>
                    <td className="px-3 py-2.5 text-right">
                      <button
                        type="button"
                        data-testid={`sa04-feedback-inspect-${item.id}`}
                        onClick={() => void handleInspect(item)}
                        disabled={detailLoading}
                        className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-sky-500/40 bg-sky-500/15 px-2.5 py-1 text-[11px] font-bold text-sky-300 hover:bg-sky-500/25"
                      >
                        <Eye size={12} />
                        {tAdmin(locale, "feedback.inspect")}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* Pagination */}
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-400">
            <span className="tabular-nums">
              {tAdmin(locale, "common.totalResults", { total: data.total })}
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={data.page <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                className="cursor-pointer rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1 text-xs font-semibold text-slate-200 disabled:cursor-not-allowed disabled:opacity-40"
              >
                {tAdmin(locale, "common.previous")}
              </button>
              <span className="tabular-nums">
                {tAdmin(locale, "common.pageOf", {
                  page: data.page,
                  totalPages: data.totalPages,
                })}
              </span>
              <button
                type="button"
                disabled={data.page >= data.totalPages}
                onClick={() => setPage((p) => Math.min(data.totalPages, p + 1))}
                className="cursor-pointer rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1 text-xs font-semibold text-slate-200 disabled:cursor-not-allowed disabled:opacity-40"
              >
                {tAdmin(locale, "common.next")}
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {/* Detail & Triage Drawer */}
      {detail ? (
        <div
          data-testid="sa04-feedback-detail"
          className="mt-5 rounded-xl border border-sky-500/35 bg-slate-950/85 p-4"
        >
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 pb-3">
            <div>
              <h3 className="m-0 text-sm font-extrabold text-slate-50">
                {tAdmin(locale, "feedback.detailTitle")}
              </h3>
              <div className="mt-0.5 text-[11px] tabular-nums text-slate-400">
                ID: <code className="text-slate-300">{detail.feedback.id}</code> ·{" "}
                {detail.feedback.userEmail} ·{" "}
                {detail.feedback.userName || tAdmin(locale, "common.none")} ·{" "}
                {formatAdminDate(detail.feedback.createdAt, locale)}
              </div>
            </div>
            <button
              type="button"
              onClick={() => {
                setDetail(null);
                setSaveError(null);
                setSaveSuccess(null);
              }}
              className="cursor-pointer rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1 text-xs font-semibold text-slate-300"
            >
              {tAdmin(locale, "common.close")}
            </button>
          </div>

          <div className="mb-4 grid grid-cols-1 gap-3 lg:grid-cols-3">
            <div className="rounded-lg border border-slate-800 bg-slate-900/70 p-3 lg:col-span-2">
              <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-bold text-sky-300">
                  {detail.feedback.title}
                </span>
                <span className="text-xs font-bold tabular-nums text-amber-300">
                  {detail.feedback.rating} / 5 ★ ·{" "}
                  {translateCategory(locale, detail.feedback.category)}
                </span>
              </div>
              <div className="mt-2 text-[11px] font-bold uppercase text-slate-400">
                {tAdmin(locale, "feedback.detailUserMessage")}
              </div>
              <p className="mt-1 mb-0 whitespace-pre-wrap text-xs leading-relaxed text-slate-200">
                {detail.feedback.message}
              </p>
            </div>

            <div className="rounded-lg border border-slate-800 bg-slate-900/70 p-3 text-xs">
              <div className="mb-1.5 text-[11px] font-bold uppercase text-slate-400">
                {tAdmin(locale, "feedback.detailProfileContext")}
              </div>
              {detail.profile ? (
                <div className="space-y-1 text-slate-300">
                  <div>
                    <strong className="text-slate-100">{detail.profile.name}</strong>
                  </div>
                  <div>
                    Role: <code className="text-sky-300">{detail.profile.role}</code> ·{" "}
                    <span>{detail.profile.status}</span>
                  </div>
                  <div>
                    Plan: {detail.profile.accountType} ({detail.profile.subscriptionPlan})
                  </div>
                  {detail.profile.company ? (
                    <div>Company: {detail.profile.company}</div>
                  ) : null}
                  {detail.profile.country ? (
                    <div>
                      Country: {detail.profile.country} ({detail.profile.countryCode})
                    </div>
                  ) : null}
                </div>
              ) : (
                <div className="text-slate-400">
                  user_id: <code>{detail.feedback.userId}</code>
                </div>
              )}
            </div>
          </div>

          {saveSuccess ? (
            <div
              data-testid="sa04-feedback-save-success"
              className="mb-3 flex items-center gap-2 rounded-lg border border-emerald-500/40 bg-emerald-950/40 px-3 py-2 text-xs text-emerald-200"
            >
              <CheckCircle2 size={14} className="shrink-0 text-emerald-400" />
              <span>{saveSuccess}</span>
            </div>
          ) : null}

          {saveError ? (
            <div
              data-testid="sa04-feedback-save-error"
              role="alert"
              className="mb-3 flex items-center gap-2 rounded-lg border border-rose-500/40 bg-rose-950/40 px-3 py-2 text-xs text-rose-200"
            >
              <AlertTriangle size={14} className="shrink-0 text-rose-400" />
              <span>{saveError}</span>
            </div>
          ) : null}

          <form onSubmit={handleSaveTriage} className="space-y-3">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-[11px] font-bold uppercase text-slate-400">
                  {tAdmin(locale, "feedback.statusLabel")}
                </label>
                <select
                  data-testid="sa04-feedback-edit-status"
                  value={draftStatus}
                  disabled={!canManageContent || saving}
                  onChange={(e) =>
                    setDraftStatus(e.target.value as Sa04FeedbackStatus)
                  }
                  className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-slate-100 focus:border-sky-500 focus:outline-none disabled:opacity-60"
                >
                  <option value={detail.feedback.status}>
                    {translateStatus(locale, detail.feedback.status)}
                  </option>
                  {detail.feedback.allowedNextStatuses.map((nextSt) => (
                    <option key={nextSt} value={nextSt}>
                      {translateStatus(locale, nextSt)}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="mb-1 block text-[11px] font-bold uppercase text-slate-400">
                  {tAdmin(locale, "feedback.reasonLabel")}
                </label>
                <input
                  type="text"
                  data-testid="sa04-feedback-edit-reason"
                  value={draftReason}
                  disabled={!canManageContent || saving}
                  onChange={(e) => setDraftReason(e.target.value)}
                  maxLength={300}
                  placeholder={tAdmin(locale, "feedback.reasonPlaceholder")}
                  className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-slate-100 placeholder-slate-500 focus:border-sky-500 focus:outline-none disabled:opacity-60"
                />
              </div>
            </div>

            <div>
              <div className="mb-1 flex items-center justify-between">
                <label className="text-[11px] font-bold uppercase text-slate-400">
                  {tAdmin(locale, "feedback.adminNotesLabel")}
                </label>
                <span className="text-[11px] tabular-nums text-slate-400">
                  {draftNotes.length} / {SA04_FEEDBACK_MAX_ADMIN_NOTES_LENGTH}
                </span>
              </div>
              <textarea
                data-testid="sa04-feedback-edit-notes"
                rows={3}
                value={draftNotes}
                disabled={!canManageContent || saving}
                onChange={(e) => setDraftNotes(e.target.value)}
                placeholder={tAdmin(locale, "feedback.adminNotesPlaceholder")}
                className="w-full rounded-lg border border-slate-700 bg-slate-900 p-2.5 text-xs text-slate-100 placeholder-slate-500 focus:border-sky-500 focus:outline-none disabled:opacity-60"
              />
            </div>

            <div className="flex justify-end">
              <button
                type="submit"
                data-testid="sa04-feedback-save-button"
                disabled={
                  !canManageContent ||
                  saving ||
                  (draftStatus === detail.feedback.status &&
                    draftNotes.trim() === (detail.feedback.adminNotes ?? ""))
                }
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-emerald-500/50 bg-emerald-600/25 px-4 py-2 text-xs font-extrabold text-emerald-200 hover:bg-emerald-600/35 disabled:cursor-not-allowed disabled:opacity-45"
              >
                <Save size={14} />
                {saving
                  ? tAdmin(locale, "feedback.savingButton")
                  : tAdmin(locale, "feedback.saveButton")}
              </button>
            </div>
          </form>
        </div>
      ) : null}
    </section>
  );
};
