import React, { useCallback, useEffect, useState } from "react";
import { Loader2, RefreshCw, Search } from "lucide-react";
import {
  fetchSupabaseAdminSubscriberUsage,
  type Sa02ClientSubscriberUsageResponse,
  type Sa02SubscriberUsageQueryParams,
} from "../../lib/supabaseSuperAdminSa02Api";
import { PdiSupabaseAuthError } from "../../lib/supabaseAuth";
import {
  DEFAULT_SUPER_ADMIN_LOCALE,
  formatAdminDate,
  tAdmin,
  type SuperAdminLocale,
} from "./i18n";

export interface Sa02SubscriberUsageSectionProps {
  readonly locale?: SuperAdminLocale;
  readonly listSubscriberUsage?: (
    params: Sa02SubscriberUsageQueryParams
  ) => Promise<Sa02ClientSubscriberUsageResponse>;
  readonly initialData?: Sa02ClientSubscriberUsageResponse | null;
  readonly initialError?: string | null;
  readonly initialLoading?: boolean;
}

function extractErrorMessage(err: unknown): string {
  if (err instanceof PdiSupabaseAuthError) {
    return `${err.message} (${err.code})`;
  }
  if (err instanceof Error && err.message.trim().length > 0) {
    return err.message;
  }
  return "Unexpected error";
}

export const Sa02SubscriberUsageSection: React.FC<Sa02SubscriberUsageSectionProps> = ({
  locale = DEFAULT_SUPER_ADMIN_LOCALE,
  listSubscriberUsage = fetchSupabaseAdminSubscriberUsage,
  initialData = null,
  initialError = null,
  initialLoading,
}) => {
  const [search, setSearch] = useState("");
  const [moduleFilter, setModuleFilter] = useState("");
  const [fromDate, setFromDate] = useState("");
  const [toDate, setToDate] = useState("");
  const [page, setPage] = useState(1);

  const [data, setData] = useState<Sa02ClientSubscriberUsageResponse | null>(initialData);
  const [loading, setLoading] = useState<boolean>(
    initialLoading !== undefined ? initialLoading : initialData === null && initialError === null
  );
  const [error, setError] = useState<string | null>(initialError);

  const loadUsage = useCallback(
    async (targetPage = page) => {
      setLoading(true);
      setError(null);
      try {
        const res = await listSubscriberUsage({
          search: search.trim() || undefined,
          module: moduleFilter.trim() || undefined,
          from: fromDate || undefined,
          to: toDate || undefined,
          sortDir: "desc",
          page: targetPage,
          pageSize: 20,
        });
        setData(res);
      } catch (err) {
        setError(extractErrorMessage(err));
        setData(null);
      } finally {
        setLoading(false);
      }
    },
    [fromDate, listSubscriberUsage, moduleFilter, page, search, toDate]
  );

  useEffect(() => {
    if (initialData !== null || initialError !== null || initialLoading !== undefined) {
      return;
    }
    void loadUsage(page);
  }, [initialData, initialError, initialLoading, loadUsage, page]);

  const items = data?.items ?? [];
  const hasRealData = Boolean(data && data.hasData && items.length > 0 && data.aggregations);

  return (
    <section
      data-testid="supabase-admin-section-subscriber_usage"
      style={{
        padding: 18,
        borderRadius: 14,
        background: "rgba(15, 23, 42, 0.92)",
        border: "1px solid rgba(148, 163, 184, 0.24)",
      }}
    >
      <div
        style={{
          display: "flex",
          flexWrap: "wrap",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 12,
          marginBottom: 12,
        }}
      >
        <div>
          <h2 style={{ margin: 0, fontSize: 16, fontWeight: 900, color: "#F8FAFC" }}>
            {tAdmin(locale, "usage.title")}
          </h2>
          <p style={{ margin: "4px 0 0", fontSize: 12, color: "#94A3B8" }}>
            {tAdmin(locale, "usage.subtitle")}
          </p>
        </div>
        <button
          type="button"
          data-testid="sa02-usage-refresh"
          onClick={() => void loadUsage(page)}
          disabled={loading}
          style={{
            display: "inline-flex",
            alignItems: "center",
            gap: 6,
            padding: "7px 12px",
            borderRadius: 8,
            border: "1px solid rgba(56, 189, 248, 0.45)",
            background: "rgba(2, 132, 199, 0.2)",
            color: "#7DD3FC",
            fontSize: 12,
            fontWeight: 800,
            cursor: loading ? "wait" : "pointer",
          }}
        >
          <RefreshCw size={13} />
          {loading ? tAdmin(locale, "common.refreshing") : tAdmin(locale, "common.refresh")}
        </button>
      </div>

      <div
        data-testid="sa02-usage-schema-notice"
        style={{
          padding: "8px 12px",
          borderRadius: 8,
          background: "rgba(56, 189, 248, 0.08)",
          border: "1px solid rgba(56, 189, 248, 0.25)",
          color: "#93C5FD",
          fontSize: 11.5,
          marginBottom: 14,
        }}
      >
        {tAdmin(locale, "usage.schemaNotice")}
      </div>

      {/* Filters */}
      <div
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(auto-fit, minmax(160px, 1fr))",
          gap: 10,
          marginBottom: 14,
        }}
      >
        <div style={{ position: "relative" }}>
          <Search
            size={14}
            color="#94A3B8"
            style={{ position: "absolute", left: 10, top: 10, pointerEvents: "none" }}
          />
          <input
            type="text"
            data-testid="sa02-usage-search"
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setPage(1);
            }}
            placeholder={tAdmin(locale, "usage.searchPlaceholder")}
            style={{
              width: "100%",
              padding: "8px 10px 8px 30px",
              borderRadius: 8,
              border: "1px solid rgba(148, 163, 184, 0.28)",
              background: "rgba(2, 6, 23, 0.72)",
              color: "#F8FAFC",
              fontSize: 12,
            }}
          />
        </div>

        <input
          type="text"
          aria-label={tAdmin(locale, "usage.filterModule")}
          data-testid="sa02-usage-module-filter"
          value={moduleFilter}
          onChange={(e) => {
            setModuleFilter(e.target.value);
            setPage(1);
          }}
          placeholder={tAdmin(locale, "usage.filterModule")}
          style={{
            padding: "8px 10px",
            borderRadius: 8,
            border: "1px solid rgba(148, 163, 184, 0.28)",
            background: "rgba(2, 6, 23, 0.72)",
            color: "#F8FAFC",
            fontSize: 12,
          }}
        />

        <input
          type="date"
          aria-label={tAdmin(locale, "usage.filterFrom")}
          data-testid="sa02-usage-from"
          value={fromDate}
          onChange={(e) => {
            setFromDate(e.target.value);
            setPage(1);
          }}
          style={{
            padding: "8px 10px",
            borderRadius: 8,
            border: "1px solid rgba(148, 163, 184, 0.28)",
            background: "rgba(2, 6, 23, 0.72)",
            color: "#F8FAFC",
            fontSize: 12,
          }}
        />

        <input
          type="date"
          aria-label={tAdmin(locale, "usage.filterTo")}
          data-testid="sa02-usage-to"
          value={toDate}
          onChange={(e) => {
            setToDate(e.target.value);
            setPage(1);
          }}
          style={{
            padding: "8px 10px",
            borderRadius: 8,
            border: "1px solid rgba(148, 163, 184, 0.28)",
            background: "rgba(2, 6, 23, 0.72)",
            color: "#F8FAFC",
            fontSize: 12,
          }}
        />
      </div>

      {loading ? (
        <div
          data-testid="sa02-usage-loading"
          role="status"
          style={{
            display: "flex",
            alignItems: "center",
            gap: 10,
            padding: "24px 16px",
            color: "#94A3B8",
            fontSize: 13,
          }}
        >
          <Loader2 size={18} color="#38BDF8" />
          <span>{tAdmin(locale, "usage.loading")}</span>
        </div>
      ) : error ? (
        <div
          data-testid="sa02-usage-error"
          role="alert"
          style={{
            padding: "16px 18px",
            borderRadius: 10,
            background: "rgba(239, 68, 68, 0.12)",
            border: "1px solid rgba(239, 68, 68, 0.4)",
            color: "#FCA5A5",
          }}
        >
          <div style={{ fontWeight: 900, fontSize: 13, marginBottom: 4 }}>
            {tAdmin(locale, "usage.errorTitle")}
          </div>
          <div style={{ fontSize: 12, marginBottom: 10 }}>{error}</div>
          <button
            type="button"
            onClick={() => void loadUsage(page)}
            style={{
              padding: "6px 12px",
              borderRadius: 6,
              border: "1px solid rgba(248, 113, 113, 0.55)",
              background: "rgba(127, 29, 29, 0.35)",
              color: "#FEE2E2",
              fontSize: 12,
              fontWeight: 800,
              cursor: "pointer",
            }}
          >
            {tAdmin(locale, "common.retry")}
          </button>
        </div>
      ) : !hasRealData ? (
        /* Explicit empty state: NO KPI cards rendered when 0 real rows exist */
        <div
          data-testid="sa02-usage-empty"
          style={{
            padding: "24px 16px",
            borderRadius: 10,
            background: "rgba(2, 6, 23, 0.55)",
            border: "1px solid rgba(148, 163, 184, 0.18)",
            color: "#94A3B8",
            fontSize: 13,
          }}
        >
          {tAdmin(locale, "usage.empty")}
        </div>
      ) : (
        <>
          {/* Verifiable real KPI cards rendered ONLY when real rows exist */}
          <div
            data-testid="sa02-usage-aggregations"
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))",
              gap: 12,
              marginBottom: 16,
            }}
          >
            <div
              style={{
                padding: "12px 14px",
                borderRadius: 10,
                background: "rgba(2, 6, 23, 0.65)",
                border: "1px solid rgba(148, 163, 184, 0.2)",
              }}
            >
              <div style={{ fontSize: 11, color: "#94A3B8", fontWeight: 700 }}>
                {tAdmin(locale, "usage.kpiTotalEvents")}
              </div>
              <div style={{ fontSize: 22, fontWeight: 900, color: "#F8FAFC" }}>
                {data!.aggregations!.totalEvents}
              </div>
            </div>
            <div
              style={{
                padding: "12px 14px",
                borderRadius: 10,
                background: "rgba(2, 6, 23, 0.65)",
                border: "1px solid rgba(148, 163, 184, 0.2)",
              }}
            >
              <div style={{ fontSize: 11, color: "#94A3B8", fontWeight: 700 }}>
                {tAdmin(locale, "usage.kpiDistinctUsers")}
              </div>
              <div style={{ fontSize: 22, fontWeight: 900, color: "#34D399" }}>
                {data!.aggregations!.distinctUsers}
              </div>
            </div>
            <div
              style={{
                padding: "12px 14px",
                borderRadius: 10,
                background: "rgba(2, 6, 23, 0.65)",
                border: "1px solid rgba(148, 163, 184, 0.2)",
              }}
            >
              <div style={{ fontSize: 11, color: "#94A3B8", fontWeight: 700 }}>
                {tAdmin(locale, "usage.kpiDistinctModules")}
              </div>
              <div style={{ fontSize: 22, fontWeight: 900, color: "#7DD3FC" }}>
                {data!.aggregations!.distinctModules}
              </div>
            </div>
          </div>

          {/* Module & Subscriber breakdown */}
          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fit, minmax(280px, 1fr))",
              gap: 14,
              marginBottom: 16,
            }}
          >
            <div
              style={{
                padding: 12,
                borderRadius: 10,
                background: "rgba(2, 6, 23, 0.6)",
                border: "1px solid rgba(148, 163, 184, 0.16)",
              }}
            >
              <div style={{ fontSize: 12, fontWeight: 800, color: "#E2E8F0", marginBottom: 8 }}>
                {tAdmin(locale, "usage.moduleBreakdownTitle")}
              </div>
              {data!.aggregations!.moduleBreakdown.map((m) => (
                <div
                  key={m.module}
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    fontSize: 12,
                    color: "#CBD5E1",
                    padding: "4px 0",
                  }}
                >
                  <span>{m.module}</span>
                  <strong>{m.eventsCount}</strong>
                </div>
              ))}
            </div>

            <div
              style={{
                padding: 12,
                borderRadius: 10,
                background: "rgba(2, 6, 23, 0.6)",
                border: "1px solid rgba(148, 163, 184, 0.16)",
              }}
            >
              <div style={{ fontSize: 12, fontWeight: 800, color: "#E2E8F0", marginBottom: 8 }}>
                {tAdmin(locale, "usage.topUsersTitle")}
              </div>
              {data!.aggregations!.topUsers.map((u) => (
                <div
                  key={u.userId}
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    gap: 8,
                    fontSize: 12,
                    color: "#CBD5E1",
                    padding: "4px 0",
                  }}
                >
                  <span>
                    {u.userEmail}
                    {u.accountType ? ` (${u.accountType})` : ""}
                  </span>
                  <strong>
                    {u.eventsCount} · {u.projectsCount ?? 0}p / {u.storageUsedKb ?? 0}KB
                  </strong>
                </div>
              ))}
            </div>
          </div>

          {/* Usage Event Stream */}
          <h3 style={{ margin: "0 0 8px", fontSize: 13, fontWeight: 800, color: "#E2E8F0" }}>
            {tAdmin(locale, "usage.eventsTableTitle")}
          </h3>
          <div style={{ overflowX: "auto" }}>
            <table
              data-testid="sa02-usage-table"
              style={{ width: "100%", borderCollapse: "collapse", fontSize: 12 }}
            >
              <thead>
                <tr
                  style={{
                    textAlign: "left",
                    color: "#94A3B8",
                    borderBottom: "1px solid rgba(148, 163, 184, 0.22)",
                  }}
                >
                  <th style={{ padding: "8px 6px" }}>{tAdmin(locale, "usage.colOccurredAt")}</th>
                  <th style={{ padding: "8px 6px" }}>{tAdmin(locale, "usage.colUser")}</th>
                  <th style={{ padding: "8px 6px" }}>{tAdmin(locale, "usage.colProfilePlan")}</th>
                  <th style={{ padding: "8px 6px" }}>{tAdmin(locale, "usage.colModule")}</th>
                  <th style={{ padding: "8px 6px" }}>{tAdmin(locale, "usage.colAction")}</th>
                  <th style={{ padding: "8px 6px" }}>{tAdmin(locale, "usage.colDetails")}</th>
                </tr>
              </thead>
              <tbody>
                {items.map((ev) => (
                  <tr
                    key={ev.id}
                    style={{ borderBottom: "1px solid rgba(148, 163, 184, 0.12)" }}
                  >
                    <td style={{ padding: "9px 6px", color: "#CBD5E1" }}>
                      {formatAdminDate(ev.occurredAt, locale)}
                    </td>
                    <td style={{ padding: "9px 6px", color: "#F8FAFC" }}>
                      <div style={{ fontWeight: 700 }}>{ev.userEmail}</div>
                      {ev.userName ? (
                        <div style={{ fontSize: 11, color: "#94A3B8" }}>{ev.userName}</div>
                      ) : null}
                    </td>
                    <td style={{ padding: "9px 6px", color: "#94A3B8" }}>
                      {ev.accountType ?? tAdmin(locale, "common.none")} /{" "}
                      {ev.subscriptionPlan ?? tAdmin(locale, "common.none")}
                    </td>
                    <td style={{ padding: "9px 6px", color: "#7DD3FC", fontWeight: 700 }}>
                      {ev.module}
                    </td>
                    <td style={{ padding: "9px 6px", color: "#E2E8F0" }}>{ev.action}</td>
                    <td style={{ padding: "9px 6px", color: "#94A3B8" }}>
                      {ev.details ?? tAdmin(locale, "common.none")}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div
            data-testid="sa02-usage-pagination"
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              flexWrap: "wrap",
              gap: 10,
              marginTop: 14,
              fontSize: 12,
              color: "#94A3B8",
            }}
          >
            <span>
              {tAdmin(locale, "common.totalResults", { total: data?.total ?? items.length })} ·{" "}
              {tAdmin(locale, "common.pageOf", {
                page: data?.page ?? page,
                totalPages: Math.max(1, data?.totalPages ?? 1),
              })}
            </span>
            <div style={{ display: "flex", gap: 8 }}>
              <button
                type="button"
                disabled={(data?.page ?? page) <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                style={{
                  padding: "5px 10px",
                  borderRadius: 6,
                  border: "1px solid rgba(148, 163, 184, 0.3)",
                  background: "rgba(2, 6, 23, 0.65)",
                  color: "#E2E8F0",
                  fontSize: 11.5,
                  cursor: (data?.page ?? page) <= 1 ? "not-allowed" : "pointer",
                  opacity: (data?.page ?? page) <= 1 ? 0.5 : 1,
                }}
              >
                {tAdmin(locale, "common.previous")}
              </button>
              <button
                type="button"
                disabled={(data?.page ?? page) >= (data?.totalPages ?? 1)}
                onClick={() => setPage((p) => p + 1)}
                style={{
                  padding: "5px 10px",
                  borderRadius: 6,
                  border: "1px solid rgba(148, 163, 184, 0.3)",
                  background: "rgba(2, 6, 23, 0.65)",
                  color: "#E2E8F0",
                  fontSize: 11.5,
                  cursor:
                    (data?.page ?? page) >= (data?.totalPages ?? 1)
                      ? "not-allowed"
                      : "pointer",
                  opacity: (data?.page ?? page) >= (data?.totalPages ?? 1) ? 0.5 : 1,
                }}
              >
                {tAdmin(locale, "common.next")}
              </button>
            </div>
          </div>
        </>
      )}
    </section>
  );
};
