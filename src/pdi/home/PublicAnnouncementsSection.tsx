import React, { useCallback, useEffect, useState } from "react";
import { AlertCircle, Megaphone, RefreshCw } from "lucide-react";
import {
  getSanityAnnouncements,
  type SanityPublicAnnouncement,
  type SanityPublicAnnouncementsReadResult,
} from "../../lib/sanity";

export type PublicAnnouncementsDisplayState =
  | "unconfigured"
  | "empty"
  | "available"
  | "error";

export function resolvePublicAnnouncementsDisplayState(
  result: SanityPublicAnnouncementsReadResult
): PublicAnnouncementsDisplayState {
  if (result.status === "error" || result.status === "unavailable") return "error";
  if (result.status === "unconfigured") return "unconfigured";
  if (result.announcements.length === 0) return "empty";
  return "available";
}

export function formatPublicAnnouncementDate(value?: string | null): string {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat("fr-FR", {
    day: "2-digit",
    month: "long",
    year: "numeric",
  }).format(date);
}

function tagLabel(tag: SanityPublicAnnouncement["tag"]): string {
  switch (tag) {
    case "feature": return "Nouveauté";
    case "maintenance": return "Maintenance";
    default: return "Information";
  }
}

export const PublicAnnouncementsSection: React.FC = () => {
  const [result, setResult] = useState<SanityPublicAnnouncementsReadResult>({
    status: "unavailable",
    isConfigured: false,
    announcements: [],
    error: null,
  });
  const [loading, setLoading] = useState(true);

  const load = useCallback(async (signal?: { cancelled: boolean }) => {
    setLoading(true);
    const next = await getSanityAnnouncements();
    if (signal?.cancelled) return;
    setResult(next);
    setLoading(false);
  }, []);

  useEffect(() => {
    const signal = { cancelled: false };
    void load(signal);
    return () => { signal.cancelled = true; };
  }, [load]);

  const state = resolvePublicAnnouncementsDisplayState(result);

  return (
    <section
      data-testid="pdi-public-announcements"
      aria-labelledby="pdi-public-announcements-title"
      className="relative z-10 mx-auto w-full max-w-7xl border-t border-white/10 px-6 py-10"
    >
      <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
        <div>
          <span className="inline-flex items-center gap-2 text-xs font-mono font-bold uppercase tracking-wider text-orange-400">
            <Megaphone className="h-4 w-4" /> Actualités officielles
          </span>
          <h2 id="pdi-public-announcements-title" className="mt-1 text-2xl font-bold text-white">
            Annonces PD&I Studio
          </h2>
          <p className="mt-1 text-sm text-neutral-400">
            Informations et évolutions publiées par l’équipe PD&I.
          </p>
        </div>
        {!loading && state === "error" ? (
          <button
            type="button"
            data-testid="pdi-public-announcements-retry"
            onClick={() => void load()}
            className="inline-flex items-center gap-2 rounded-lg border border-white/15 px-3 py-2 text-xs font-semibold text-neutral-200 transition-colors hover:bg-white/10"
          >
            <RefreshCw className="h-3.5 w-3.5" /> Réessayer
          </button>
        ) : null}
      </div>

      {loading ? (
        <div data-testid="pdi-public-announcements-loading" role="status" className="rounded-xl border border-white/10 bg-white/[0.03] p-5 text-sm text-neutral-400">
          Chargement des annonces…
        </div>
      ) : state === "error" ? (
        <div data-testid="pdi-public-announcements-error" role="alert" className="flex items-start gap-3 rounded-xl border border-rose-500/30 bg-rose-950/20 p-5 text-sm text-rose-200">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
          <span>Les annonces ne sont pas disponibles pour le moment. Vous pouvez réessayer.</span>
        </div>
      ) : state === "unconfigured" || state === "empty" ? (
        <div
          data-testid={state === "unconfigured" ? "pdi-public-announcements-unconfigured" : "pdi-public-announcements-empty"}
          className="rounded-xl border border-white/10 bg-white/[0.03] p-5 text-sm text-neutral-400"
        >
          Aucune annonce publiée pour le moment.
        </div>
      ) : (
        <div data-testid="pdi-public-announcements-list" className="grid grid-cols-1 gap-4 md:grid-cols-2">
          {result.announcements.map((announcement) => (
            <article
              key={announcement.id}
              data-testid={`pdi-public-announcement-${announcement.id}`}
              className="rounded-xl border border-white/10 bg-gradient-to-br from-[#101014] to-[#09090c] p-5"
            >
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <span className="rounded-full border border-orange-500/25 bg-orange-500/10 px-2.5 py-1 text-[10px] font-bold uppercase tracking-wide text-orange-300">
                  {tagLabel(announcement.tag)}
                </span>
                {announcement.publishedAt ? (
                  <time dateTime={announcement.publishedAt} className="text-[11px] text-neutral-500">
                    {formatPublicAnnouncementDate(announcement.publishedAt)}
                  </time>
                ) : null}
              </div>
              <h3 className="text-base font-bold text-white">{announcement.title}</h3>
              <p className="mt-2 whitespace-pre-line text-sm leading-relaxed text-neutral-300">
                {announcement.content}
              </p>
              {announcement.author ? (
                <p className="mt-4 text-[11px] text-neutral-500">— {announcement.author}</p>
              ) : null}
            </article>
          ))}
        </div>
      )}
    </section>
  );
};

export default PublicAnnouncementsSection;
