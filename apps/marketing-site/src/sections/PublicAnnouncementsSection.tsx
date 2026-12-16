import React, { useEffect, useState } from "react";
import type { Language } from "../i18n/types";

interface PublicAnnouncement {
  title: string;
  slug: string;
  tag: "feature" | "maintenance" | "info";
  content: string;
  author?: string;
  publishedAt?: string;
}

interface PublicAnnouncementsResponse {
  ok: boolean;
  announcements?: PublicAnnouncement[];
}

export interface PublicAnnouncementsSectionProps {
  language: Language;
}

export function PublicAnnouncementsSection({
  language,
}: PublicAnnouncementsSectionProps): React.ReactElement | null {
  const [announcements, setAnnouncements] = useState<PublicAnnouncement[]>([]);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/public/announcements", {
      method: "GET",
      headers: { Accept: "application/json" },
      cache: "no-store",
      signal: controller.signal,
    })
      .then(async (response) => {
        if (!response.ok) throw new Error("Announcements unavailable");
        return response.json() as Promise<PublicAnnouncementsResponse>;
      })
      .then((body) => {
        if (body.ok && Array.isArray(body.announcements)) {
          setAnnouncements(body.announcements.filter((item) =>
            item &&
            typeof item.title === "string" &&
            typeof item.content === "string" &&
            typeof item.slug === "string"
          ));
        }
      })
      .catch(() => {
        // Editorial feed is optional: keep the marketing page usable on failure.
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoaded(true);
      });

    return () => controller.abort();
  }, []);

  if (!loaded || announcements.length === 0) return null;

  const isFrench = language === "fr";
  const dateFormatter = new Intl.DateTimeFormat(isFrench ? "fr-FR" : "en-GB", {
    dateStyle: "medium",
  });

  return (
    <section id="announcements" className="oe-announcements-section" aria-labelledby="oe-announcements-title">
      <div className="oe-announcements-container">
        <p className="oe-announcements-eyebrow">
          {isFrench ? "ACTUALITÉS DU STUDIO" : "STUDIO UPDATES"}
        </p>
        <h2 id="oe-announcements-title">
          {isFrench ? "Actualités & annonces" : "News & announcements"}
        </h2>
        <div className="oe-announcements-grid">
          {announcements.map((announcement) => (
            <article className="oe-announcement-card" key={announcement.slug}>
              <div className="oe-announcement-meta">
                <span className="oe-announcement-tag">
                  {announcement.tag === "feature"
                    ? (isFrench ? "Nouveauté" : "Feature")
                    : announcement.tag === "maintenance"
                      ? (isFrench ? "Maintenance" : "Maintenance")
                      : (isFrench ? "Information" : "Information")}
                </span>
                {announcement.publishedAt && Number.isFinite(Date.parse(announcement.publishedAt)) && (
                  <time dateTime={announcement.publishedAt}>
                    {dateFormatter.format(new Date(announcement.publishedAt))}
                  </time>
                )}
              </div>
              <h3>{announcement.title}</h3>
              <p>{announcement.content}</p>
              {announcement.author && <p className="oe-announcement-author">{announcement.author}</p>}
            </article>
          ))}
        </div>
      </div>
    </section>
  );
}

export default PublicAnnouncementsSection;
