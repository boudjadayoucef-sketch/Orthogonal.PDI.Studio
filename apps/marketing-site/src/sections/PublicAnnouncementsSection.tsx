import React, { useEffect, useState } from "react";
import type { Language } from "../i18n/types";

type AnnouncementTag = "feature" | "maintenance" | "info";
type AnnouncementPriority = "normal" | "important" | "urgent";

interface PublicAnnouncement {
  title: string;
  slug: string;
  tag: AnnouncementTag;
  content: string;
  author?: string;
  publishedAt?: string;
  priority: AnnouncementPriority;
  images: Array<{ url: string; alt?: string; caption?: string }>;
  videoUrl?: string;
}

interface PublicAnnouncementsResponse {
  ok: boolean;
  featured?: PublicAnnouncement[];
  footer?: PublicAnnouncement[];
}

export interface PublicAnnouncementsSectionProps {
  language: Language;
  channel: "featured" | "footer";
}

export function PublicAnnouncementsSection({
  language,
  channel,
}: PublicAnnouncementsSectionProps): React.ReactElement | null {
  const [announcements, setAnnouncements] = useState<PublicAnnouncement[]>([]);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/public/announcements", {
      method: "GET",
      headers: { Accept: "application/json" },
      cache: "default",
      signal: controller.signal,
    })
      .then(async (response) => {
        if (!response.ok) throw new Error("Announcements unavailable");
        return response.json() as Promise<PublicAnnouncementsResponse>;
      })
      .then((body) => {
        const selected = channel === "featured" ? body.featured : body.footer;
        if (body.ok && Array.isArray(selected)) {
          setAnnouncements(selected.filter((item) =>
            item &&
            typeof item.title === "string" &&
            typeof item.content === "string" &&
            typeof item.slug === "string" &&
            Array.isArray(item.images)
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
  }, [channel]);

  if (!loaded || announcements.length === 0) return null;

  const isFrench = language === "fr";
  const isFeatured = channel === "featured";
  const dateFormatter = new Intl.DateTimeFormat(isFrench ? "fr-FR" : "en-GB", {
    dateStyle: "medium",
  });

  return (
    <section
      id={isFeatured ? "announcements-featured" : "announcements-footer"}
      className={`oe-announcements-section ${isFeatured ? "oe-announcements-section--featured" : "oe-announcements-section--footer"}`}
      aria-labelledby={isFeatured ? "oe-announcements-featured-title" : "oe-announcements-footer-title"}
      data-announcement-channel={channel}
    >
      <div className="oe-announcements-container">
        <p className="oe-announcements-eyebrow">
          {isFeatured
            ? (isFrench ? "À LA UNE" : "FEATURED")
            : (isFrench ? "ACTUALITÉS DU STUDIO" : "STUDIO UPDATES")}
        </p>
        <h2 id={isFeatured ? "oe-announcements-featured-title" : "oe-announcements-footer-title"}>
          {isFeatured
            ? (isFrench ? "À la une" : "Featured")
            : (isFrench ? "Actualités & annonces" : "News & announcements")}
        </h2>
        <div className="oe-announcements-grid">
          {announcements.map((announcement) => (
            <article className="oe-announcement-card" key={announcement.slug}>
              <div className="oe-announcement-meta">
                <span className="oe-announcement-tag">
                  {announcement.priority === "urgent"
                    ? "Urgent"
                    : announcement.priority === "important"
                      ? (isFrench ? "Important" : "Important")
                      : announcement.tag === "feature"
                        ? (isFrench ? "Nouveauté" : "Feature")
                        : announcement.tag === "maintenance"
                          ? "Maintenance"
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
              {announcement.images.length > 0 && (
                <div className="oe-announcement-media-grid">
                  {announcement.images.map((image) => (
                    <figure key={image.url}>
                      <img
                        src={image.url}
                        alt={
                          image.alt?.trim() ||
                          `${announcement.title} — Orthogonal PD&I Studio`
                        }
                        loading="lazy"
                        decoding="async"
                      />
                      {image.caption && <figcaption>{image.caption}</figcaption>}
                    </figure>
                  ))}
                </div>
              )}
              {announcement.videoUrl && (
                <p className="oe-announcement-video">
                  <a href={announcement.videoUrl} target="_blank" rel="noopener noreferrer">
                    {isFrench ? "Voir la vidéo" : "Watch video"}
                  </a>
                </p>
              )}
              {announcement.author && <p className="oe-announcement-author">{announcement.author}</p>}
            </article>
          ))}
        </div>
      </div>
    </section>
  );
}

export default PublicAnnouncementsSection;
