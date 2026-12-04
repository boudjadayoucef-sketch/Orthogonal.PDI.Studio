import React, { useCallback, useEffect, useState } from "react";
import { Loader2, RefreshCw, Search } from "lucide-react";
import {
  fetchSa03CommercialVisits,
  type Sa03ClientCommercialVisitsResponse,
} from "../../lib/supabaseSuperAdminSa03Api";
import { PdiSupabaseAuthError } from "../../lib/supabaseAuth";
import {
  DEFAULT_SUPER_ADMIN_LOCALE,
  formatAdminDate,
  tAdmin,
  type SuperAdminLocale,
} from "./i18n";

export interface Sa03CommercialVisitsSectionProps {
  readonly locale?: SuperAdminLocale;
  readonly listCommercialVisits?: (params: {
    search?: string;
    countryCode?: string;
    source?: string;
    from?: string;
    to?: string;
    sortDir?: "asc" | "desc";
    page?: number;
    pageSize?: number;
  }) => Promise<Sa03ClientCommercialVisitsResponse>;
  readonly initialData?: Sa03ClientCommercialVisitsResponse | null;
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

export const Sa03CommercialVisitsSection: React.FC<
  Sa03CommercialVisitsSectionProps
> = ({
  locale = DEFAULT_SUPER_ADMIN_LOCALE,
  listCommercialVisits = fetchSa03CommercialVisits,
  initialData = null,
  initialError = null,
  initialLoading,
}) => {
  const [search, setSearch] = useState("");
  const [countryCode, setCountryCode] = useState("");
  const [sourceFilter, setSourceFilter] = useState("");
  const [fromDate, setFromDate] = useState("");
  const [toDate, setToDate] = useState("");
  const [page, setPage] = useState(1);

  const [data, setData] = useState<Sa03ClientCommercialVisitsResponse | null>(
    initialData
  );
  const [loading, setLoading] = useState<boolean>(
    initialLoading !== undefined
      ? initialLoading
      : initialData === null && initialError === null
  );
  const [error, setError] = useState<string | null>(initialError);

  const loadVisits = useCallback(
    async (targetPage = page) => {
      setLoading(true);
      setError(null);
      try {
        const res = await listCommercialVisits({
          search: search.trim() || undefined,
          countryCode: countryCode.trim() || undefined,
          source: sourceFilter.trim() || undefined,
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
    [countryCode, fromDate, listCommercialVisits, page, search, sourceFilter, toDate]
  );

  useEffect(() => {
    if (
      initialData !== null ||
      initialError !== null ||
      initialLoading !== undefined
    ) {
      return;
    }
    void loadVisits(page);
  }, [initialData, initialError, initialLoading, loadVisits, page]);

  const items = data?.items ?? [];
  const hasRealData = Boolean(
    data && data.hasData && items.length > 0 && data.aggregations
  );

  return (
    <section
      data-testid="supabase-admin-section-commercial_visits"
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
            {tAdmin(locale, "visits.title")}
          </h2>
          <p style={{ margin: "4px 0 0", fontSize: 12, color: "#94A3B8" }}>
            {tAdmin(locale, "visits.subtitle")}
          </p>
        </div>
        <button
          type="button"
          data-testid="sa03-visits-refresh"
          onClick={() => void loadVisits(page)}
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
          {loading
            ? tAdmin(locale, "common.refreshing")
            : tAdmin(locale, "common.refresh")}
        </button>
      </div>

      <div
        data-testid="sa03-visits-schema-notice"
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
        {tAdmin(locale, "visits.schemaNotice")}
      </div>

      {/* Filters */}
      <div
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(auto-fit, minmax(145px, 1fr))",
          gap: 10,
          marginBottom: 14,
        }}
      >
        <div style={{ position: "relative" }}>
          <Search
            size={14}
            color="#94A3B8"
            style={{
              position: "absolute",
              left: 10,
              top: 10,
              pointerEvents: "none",
            }}
          />
          <input
            type="text"
            data-testid="sa03-visits-search"
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setPage(1);
            }}
            placeholder={tAdmin(locale, "visits.searchPlaceholder")}
            style={{
              width: "100%",
              padding: "8px 10px 8px 30px",
              borderRadius: 8,
              border: "1px solid rgba(148, 163, 184, 0.28)",
              background: "rgba(2, 6, 23, 0.7)",
              color: "#F8FAFC",
              fontSize: 12,
              boxSizing: "border-box",
            }}
          />
        </div>

        <input
          type="text"
          maxLength={2}
          data-testid="sa03-visits-country-filter"
          value={countryCode}
          onChange={(e) => {
            setCountryCode(e.target.value.toUpperCase());
            setPage(1);
          }}
          placeholder={tAdmin(locale, "visits.filterCountryCode")}
          style={{
            padding: "8px 10px",
            borderRadius: 8,
            border: "1px solid rgba(148, 163, 184, 0.28)",
            background: "rgba(2, 6, 23, 0.7)",
            color: "#F8FAFC",
            fontSize: 12,
          }}
        />

        <input
          type="text"
          data-testid="sa03-visits-source-filter"
          value={sourceFilter}
          onChange={(e) => {
            setSourceFilter(e.target.value);
            setPage(1);
          }}
          placeholder={tAdmin(locale, "visits.filterSource")}
          style={{
            padding: "8px 10px",
            borderRadius: 8,
            border: "1px solid rgba(148, 163, 184, 0.28)",
            background: "rgba(2, 6, 23, 0.7)",
            color: "#F8FAFC",
            fontSize: 12,
          }}
        />

        <input
          type="date"
          aria-label={tAdmin(locale, "visits.filterFrom")}
          value={fromDate}
          onChange={(e) => {
            setFromDate(e.target.value);
            setPage(1);
          }}
          style={{
            padding: "8px 10px",
            borderRadius: 8,
            border: "1px solid rgba(148, 163, 184, 0.28)",
            background: "rgba(2, 6, 23, 0.7)",
            color: "#F8FAFC",
            fontSize: 12,
          }}
        />

        <input
          type="date"
          aria-label={tAdmin(locale, "visits.filterTo")}
          value={toDate}
          onChange={(e) => {
            setToDate(e.target.value);
            setPage(1);
          }}
          style={{
            padding: "8px 10px",
            borderRadius: 8,
            border: "1px solid rgba(148, 163, 184, 0.28)",
            background: "rgba(2, 6, 23, 0.7)",
            color: "#F8FAFC",
            fontSize: 12,
          }}
        />
      </div>

      {loading ? (
        <div
          data-testid="sa03-visits-loading"
          style={{
            padding: 24,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            gap: 10,
            color: "#94A3B8",
            fontSize: 13,
          }}
        >
          <Loader2 size={18} />
          <span>{tAdmin(locale, "visits.loading")}</span>
        </div>
      ) : null}

      {!loading && error ? (
        <div
          data-testid="sa03-visits-error"
          role="alert"
          style={{
            padding: 16,
            borderRadius: 10,
            background: "rgba(239, 68, 68, 0.14)",
            border: "1px solid rgba(239, 68, 68, 0.45)",
            color: "#FECACA",
            fontSize: 12.5,
          }}
        >
          <div style={{ fontWeight: 900, marginBottom: 4 }}>
            {tAdmin(locale, "visits.errorTitle")}
          </div>
          <div>{error}</div>
        </div>
      ) : null}

      {/* Strict empty state — zero fake stats/KPIs */}
      {!loading && !error && !hasRealData ? (
        <div
          data-testid="sa03-visits-empty"
          style={{
            padding: 24,
            borderRadius: 10,
            background: "rgba(2, 6, 23, 0.55)",
            border: "1px solid rgba(148, 163, 184, 0.2)",
            color: "#94A3B8",
            fontSize: 13,
            textAlign: "center",
          }}
        >
          {tAdmin(locale, "visits.empty")}
        </div>
      ) : null}

      {!loading && !error && hasRealData && data?.aggregations ? (
        <>
          <div
            data-testid="sa03-visits-kpis"
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))",
              gap: 10,
              marginBottom: 14,
            }}
          >
            {[
              {
                label: tAdmin(locale, "visits.kpiTotalVisits"),
                val: String(data.aggregations.totalVisits),
                color: "#7DD3FC",
              },
              {
                label: tAdmin(locale, "visits.kpiLinkedProfiles"),
                val: String(data.aggregations.linkedProfileVisitsCount),
                color: "#6EE7B7",
              },
              {
                label: tAdmin(locale, "visits.kpiCountries"),
                val: String(data.aggregations.distinctCountries),
                color: "#FCD34D",
              },
              {
                label: tAdmin(locale, "visits.kpiSources"),
                val: String(data.aggregations.distinctSources),
                color: "#C084FC",
              },
            ].map((kpi) => (
              <div
                key={kpi.label}
                style={{
                  padding: "10px 12px",
                  borderRadius: 10,
                  background: "rgba(2, 6, 23, 0.65)",
                  border: "1px solid rgba(148, 163, 184, 0.2)",
                }}
              >
                <div style={{ fontSize: 11, color: "#94A3B8", fontWeight: 700 }}>
                  {kpi.label}
                </div>
                <div
                  style={{
                    fontSize: 20,
                    fontWeight: 900,
                    color: kpi.color,
                    marginTop: 2,
                  }}
                >
                  {kpi.val}
                </div>
              </div>
            ))}
          </div>

          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))",
              gap: 10,
              marginBottom: 14,
            }}
          >
            <div
              style={{
                padding: 12,
                borderRadius: 10,
                background: "rgba(2, 6, 23, 0.55)",
                border: "1px solid rgba(148, 163, 184, 0.2)",
              }}
            >
              <div style={{ fontSize: 12, fontWeight: 800, color: "#E2E8F0", marginBottom: 6 }}>
                {tAdmin(locale, "visits.topSourcesTitle")}
              </div>
              {data.aggregations.topSources.map((src) => (
                <div
                  key={src.source}
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    fontSize: 11.5,
                    color: "#CBD5E1",
                    marginTop: 3,
                  }}
                >
                  <span>{src.source}</span>
                  <strong>{src.count}</strong>
                </div>
              ))}
            </div>
            <div
              style={{
                padding: 12,
                borderRadius: 10,
                background: "rgba(2, 6, 23, 0.55)",
                border: "1px solid rgba(148, 163, 184, 0.2)",
              }}
            >
              <div style={{ fontSize: 12, fontWeight: 800, color: "#E2E8F0", marginBottom: 6 }}>
                {tAdmin(locale, "visits.topCountriesTitle")}
              </div>
              {data.aggregations.topCountries.map((c) => (
                <div
                  key={c.country}
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    fontSize: 11.5,
                    color: "#CBD5E1",
                    marginTop: 3,
                  }}
                >
                  <span>{c.country}</span>
                  <strong>{c.count}</strong>
                </div>
              ))}
            </div>
          </div>

          <div style={{ overflowX: "auto" }}>
            <table
              data-testid="sa03-visits-table"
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
                  <th style={{ padding: "8px 6px" }}>
                    {tAdmin(locale, "visits.colOccurredAt")}
                  </th>
                  <th style={{ padding: "8px 6px" }}>
                    {tAdmin(locale, "visits.colVisitor")}
                  </th>
                  <th style={{ padding: "8px 6px" }}>
                    {tAdmin(locale, "visits.colLocation")}
                  </th>
                  <th style={{ padding: "8px 6px" }}>
                    {tAdmin(locale, "visits.colSourcePath")}
                  </th>
                  <th style={{ padding: "8px 6px" }}>
                    {tAdmin(locale, "visits.colUserAgent")}
                  </th>
                </tr>
              </thead>
              <tbody>
                {items.map((row) => (
                  <tr
                    key={row.id}
                    data-testid={`sa03-visit-row-${row.id}`}
                    style={{
                      borderBottom: "1px solid rgba(148, 163, 184, 0.12)",
                    }}
                  >
                    <td style={{ padding: "8px 6px", color: "#94A3B8" }}>
                      {formatAdminDate(row.createdAt, locale)}
                    </td>
                    <td style={{ padding: "8px 6px", color: "#F8FAFC" }}>
                      <div style={{ fontWeight: 700 }}>
                        {row.visitorEmail || tAdmin(locale, "common.none")}
                      </div>
                      <div style={{ fontSize: 10.5, color: "#64748B" }}>
                        {row.visitorName || row.visitorRole || tAdmin(locale, "common.none")}
                      </div>
                    </td>
                    <td style={{ padding: "8px 6px", color: "#CBD5E1" }}>
                      {[row.city, row.country, row.countryCode]
                        .filter(Boolean)
                        .join(", ") || tAdmin(locale, "common.none")}
                    </td>
                    <td style={{ padding: "8px 6px", color: "#7DD3FC" }}>
                      <div>{row.source || tAdmin(locale, "common.none")}</div>
                      <div style={{ fontSize: 10.5, color: "#94A3B8" }}>
                        {row.pagePath || tAdmin(locale, "common.none")}
                      </div>
                    </td>
                    <td style={{ padding: "8px 6px", color: "#94A3B8" }}>
                      {row.userAgent || tAdmin(locale, "common.none")}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              marginTop: 12,
              fontSize: 11.5,
              color: "#94A3B8",
            }}
          >
            <span>
              {tAdmin(locale, "common.totalResults", { total: data.total })} ·{" "}
              {tAdmin(locale, "common.pageOf", {
                page: data.page,
                totalPages: data.totalPages,
              })}
            </span>
            <div style={{ display: "flex", gap: 6 }}>
              <button
                type="button"
                disabled={page <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                style={{
                  padding: "5px 10px",
                  borderRadius: 6,
                  border: "1px solid rgba(148, 163, 184, 0.25)",
                  background: "rgba(2, 6, 23, 0.65)",
                  color: "#E2E8F0",
                  cursor: page <= 1 ? "not-allowed" : "pointer",
                  opacity: page <= 1 ? 0.45 : 1,
                }}
              >
                {tAdmin(locale, "common.previous")}
              </button>
              <button
                type="button"
                disabled={page >= data.totalPages}
                onClick={() => setPage((p) => p + 1)}
                style={{
                  padding: "5px 10px",
                  borderRadius: 6,
                  border: "1px solid rgba(148, 163, 184, 0.25)",
                  background: "rgba(2, 6, 23, 0.65)",
                  color: "#E2E8F0",
                  cursor: page >= data.totalPages ? "not-allowed" : "pointer",
                  opacity: page >= data.totalPages ? 0.45 : 1,
                }}
              >
                {tAdmin(locale, "common.next")}
              </button>
            </div>
          </div>
        </>
      ) : null}
    </section>
  );
};
