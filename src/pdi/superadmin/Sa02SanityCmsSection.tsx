import React, { useCallback, useEffect, useMemo, useState } from "react";
import { AlertTriangle, CheckCircle2, FileText, Image as ImageIcon, Loader2, Lock, Plus, RefreshCw, Save, Send, Trash2, Undo2 } from "lucide-react";
import {
  archiveSanityAnnouncement,
  restoreSanityAnnouncement,
  createSanityAnnouncement,
  deleteSanityAnnouncement,
  listSanityAnnouncements,
  publishSanityAnnouncement,
  resolveSanityAnnouncementAsset,
  unpublishSanityAnnouncement,
  updateSanityAnnouncement,
  DEFAULT_ANNOUNCEMENT_DISTRIBUTION,
  type AnnouncementChannel,
  type AnnouncementDistribution,
  type AnnouncementEditorialMedia,
  type AnnouncementMedia,
  type AnnouncementPlan,
  type AnnouncementPriority,
  type SanityAnnouncement,
  type SanityAnnouncementInput,
  type SanityAnnouncementTag,
} from "../../lib/sanityAnnouncementAdminApi";
import { PdiSupabaseAuthError } from "../../lib/supabaseAuth";
import { getAnnouncementLifecycleStatus, type AnnouncementLifecycleStatus } from "../../lib/sanityAnnouncementLifecycle";
import { DEFAULT_SUPER_ADMIN_LOCALE, type SuperAdminLocale } from "./i18n";

interface DraftForm {
  title: string;
  slug: string;
  tag: SanityAnnouncementTag;
  content: string;
  author: string;
  publishedAt: string;
  channels: AnnouncementChannel[];
  startsAt: string;
  endsAt: string;
  audienceType: "all" | "plans";
  plans: AnnouncementPlan[];
  priority: AnnouncementPriority;
  imageAssetIds: string;
  attachmentAssetIds: string;
  videoUrl: string;
}
const EMPTY_FORM: DraftForm = {
  title: "", slug: "", tag: "info", content: "", author: "", publishedAt: "",
  channels: [...DEFAULT_ANNOUNCEMENT_DISTRIBUTION.channels],
  startsAt: "", endsAt: "", audienceType: "all", plans: [], priority: "normal",
  imageAssetIds: "", attachmentAssetIds: "", videoUrl: "",
};
const CHANNELS: Array<{ id: AnnouncementChannel; fr: string; en: string }> = [
  { id: "featured", fr: "À la Une", en: "Featured" },
  { id: "footer", fr: "Bas de page", en: "Footer" },
  { id: "client_notification", fr: "Notifications clients", en: "Client notifications" },
];
const PLANS: AnnouncementPlan[] = ["starter", "pro", "team"];
const LIFECYCLE_FILTERS: Array<"all" | AnnouncementLifecycleStatus> = [
  "all", "draft", "pending", "scheduled", "active", "expired", "archived",
];
function lifecycleLabel(status: AnnouncementLifecycleStatus, language: boolean): string {
  const labels: Record<AnnouncementLifecycleStatus, [string, string]> = {
    draft: ["Brouillon", "Draft"],
    pending: ["Modification en attente", "Pending revision"],
    scheduled: ["Programmée", "Scheduled"],
    active: ["En diffusion", "Active"],
    expired: ["Expirée", "Expired"],
    archived: ["Archivée", "Archived"],
  };
  return labels[status][language ? 0 : 1];
}

function localDateTime(value?: string): string {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const offset = date.getTimezoneOffset();
  return new Date(date.getTime() - offset * 60_000).toISOString().slice(0, 16);
}
function parseAssetIds(value: string): string[] {
  return [...new Set(value.split(/[\n,;]+/).map((item) => item.trim()).filter(Boolean))];
}
function toMedia(ids: string[], kind: "image" | "document"): AnnouncementMedia[] {
  return ids.map((assetId) => ({ assetId, kind }));
}
function toForm(item?: SanityAnnouncement | null): DraftForm {
  if (!item) return { ...EMPTY_FORM, channels: [...EMPTY_FORM.channels], plans: [] };
  const distribution = item.distribution ?? DEFAULT_ANNOUNCEMENT_DISTRIBUTION;
  const media = item.editorialMedia;
  return {
    title: item.title, slug: item.slug, tag: item.tag, content: item.content,
    author: item.author ?? "", publishedAt: item.publishedAt ? item.publishedAt.slice(0, 10) : "",
    channels: [...distribution.channels],
    startsAt: localDateTime(distribution.startsAt), endsAt: localDateTime(distribution.endsAt),
    audienceType: distribution.audience.type,
    plans: distribution.audience.type === "plans" ? [...(distribution.audience.plans ?? [])] : [],
    priority: distribution.priority,
    imageAssetIds: media.images.map((entry) => entry.assetId).join("\n"),
    attachmentAssetIds: media.attachments.map((entry) => entry.assetId).join("\n"),
    videoUrl: media.videoUrl ?? "",
  };
}
function errorText(error: unknown): string {
  if (error instanceof PdiSupabaseAuthError) return `${error.message} (${error.code})`;
  return error instanceof Error ? error.message : "Erreur inattendue.";
}
function dateLabel(value?: string): string {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString("fr-FR");
}
function buildPayload(form: DraftForm): SanityAnnouncementInput {
  const distribution: AnnouncementDistribution = {
    channels: form.channels,
    ...(form.startsAt ? { startsAt: new Date(form.startsAt).toISOString() } : {}),
    ...(form.endsAt ? { endsAt: new Date(form.endsAt).toISOString() } : {}),
    audience: form.audienceType === "all" ? { type: "all" } : { type: "plans", plans: form.plans },
    priority: form.priority,
  };
  const editorialMedia: AnnouncementEditorialMedia = {
    images: toMedia(parseAssetIds(form.imageAssetIds), "image"),
    attachments: toMedia(parseAssetIds(form.attachmentAssetIds), "document"),
    ...(form.videoUrl.trim() ? { videoUrl: form.videoUrl.trim() } : {}),
  };
  return {
    title: form.title.trim(), slug: form.slug.trim(), tag: form.tag,
    content: form.content.trim(),
    ...(form.author.trim() ? { author: form.author.trim() } : {}),
    ...(form.publishedAt ? { publishedAt: new Date(`${form.publishedAt}T00:00:00.000Z`).toISOString() } : {}),
    distribution, editorialMedia,
  };
}

export interface Sa02SanityCmsSectionProps {
  readonly locale?: SuperAdminLocale;
  readonly canManageContent?: boolean;
  readonly onContentMutated?: () => void;
}
export const Sa02SanityCmsSection: React.FC<Sa02SanityCmsSectionProps> = ({
  locale = DEFAULT_SUPER_ADMIN_LOCALE,
  canManageContent = false,
  onContentMutated,
}) => {
  const [items, setItems] = useState<SanityAnnouncement[]>([]);
  const [selected, setSelected] = useState<SanityAnnouncement | null>(null);
  const [form, setForm] = useState<DraftForm>({ ...EMPTY_FORM });
  const [creating, setCreating] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [assetPreviews, setAssetPreviews] = useState<Record<string, { kind: "image" | "document"; url: string; filename?: string } | null>>({});
  const [lifecycleFilter, setLifecycleFilter] = useState<"all" | AnnouncementLifecycleStatus>("all");
  const language = locale === "fr";
  const text = (fr: string, en: string) => language ? fr : en;
  const canEditSelected = canManageContent && (!selected || (selected.nativeState === "draft" && !selected.publishedRevision));
  const lifecycleCounts = useMemo(() => {
    const counts: Record<AnnouncementLifecycleStatus, number> = {
      draft: 0, pending: 0, scheduled: 0, active: 0, expired: 0, archived: 0,
    };
    for (const item of items) counts[getAnnouncementLifecycleStatus(item)] += 1;
    return counts;
  }, [items]);
  const visibleItems = useMemo(() => lifecycleFilter === "all"
    ? items
    : items.filter((item) => getAnnouncementLifecycleStatus(item) === lifecycleFilter),
  [items, lifecycleFilter]);

  const load = useCallback(async () => {
    setLoading(true); setError(null);
    try {
      const result = await listSanityAnnouncements();
      setItems(result.announcements);
    } catch (err) { setError(errorText(err)); setItems([]); }
    finally { setLoading(false); }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const assetIds = useMemo(() => [
    ...parseAssetIds(form.imageAssetIds),
    ...parseAssetIds(form.attachmentAssetIds),
  ], [form.imageAssetIds, form.attachmentAssetIds]);
  useEffect(() => {
    let active = true;
    const resolve = async () => {
      const entries = await Promise.all(assetIds.map(async (assetId) => {
        try {
          const result = await resolveSanityAnnouncementAsset(assetId);
          return [assetId, result.asset] as const;
        } catch { return [assetId, null] as const; }
      }));
      if (active) setAssetPreviews((previous) => ({ ...previous, ...Object.fromEntries(entries.map(([id, asset]) => [id, asset ? { kind: asset.kind, url: asset.url, filename: asset.filename } : null])) }));
    };
    if (assetIds.length) void resolve();
    return () => { active = false; };
  }, [assetIds]);

  const beginCreate = () => {
    setSelected(null); setCreating(true); setForm(toForm()); setError(null); setSuccess(null);
  };
  const selectItem = (item: SanityAnnouncement) => {
    setSelected(item); setCreating(false); setForm(toForm(item)); setError(null); setSuccess(null);
  };
  const save = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!canManageContent || saving) return;
    if (!form.channels.length) { setError(text("Sélectionnez au moins un canal de diffusion.", "Select at least one distribution channel.")); return; }
    if (form.audienceType === "plans" && !form.plans.length) { setError(text("Sélectionnez au moins une formule.", "Select at least one plan.")); return; }
    if (form.startsAt && form.endsAt && new Date(form.endsAt) <= new Date(form.startsAt)) { setError(text("La fin doit être postérieure au début.", "End date must be later than start date.")); return; }
    setSaving(true); setError(null); setSuccess(null);
    try {
      const payload = buildPayload(form);
      const result = creating
        ? await createSanityAnnouncement(payload)
        : selected?.nativeState === "draft"
          ? await updateSanityAnnouncement(selected.id, payload, selected.revision)
          : null;
      if (!result) throw new Error(text("Dépubliez l'annonce avant de modifier son contenu.", "Unpublish the announcement before editing it."));
      setSelected(result.announcement); setCreating(false); setForm(toForm(result.announcement));
      setSuccess(text("Brouillon enregistré avec sa diffusion et ses médias.", "Draft saved with distribution and media settings."));
      await load(); onContentMutated?.();
    } catch (err) { setError(errorText(err)); }
    finally { setSaving(false); }
  };

  const runAction = async (action: "publish" | "unpublish" | "archive" | "restore" | "delete") => {
    if (!selected || !canManageContent || saving) return;
    const labels = { publish: text("publier", "publish"), unpublish: text("dépublier", "unpublish"), archive: text("archiver", "archive"), restore: text("restaurer", "restore"), delete: text("supprimer définitivement", "permanently delete") };
    if (!window.confirm(`${text("Confirmer", "Confirm")} : ${labels[action]} « ${selected.title} » ?`)) return;
    setSaving(true); setError(null); setSuccess(null);
    try {
      if (action === "publish") await publishSanityAnnouncement(selected.id, selected.draftRevision ?? selected.revision, selected.publishedRevision);
      else if (action === "unpublish") await unpublishSanityAnnouncement(selected.id, selected.revision);
      else if (action === "archive") await archiveSanityAnnouncement(selected.id, selected.publishedRevision ?? selected.revision);
      else if (action === "restore") await restoreSanityAnnouncement(selected.id, selected.publishedRevision ?? selected.revision);
      else await deleteSanityAnnouncement(selected.id, {
        confirmed: true,
        ...(selected.draftRevision || selected.nativeState === "draft" ? { ifDraftRevisionId: selected.draftRevision ?? selected.revision } : {}),
        ...(selected.publishedRevision || selected.nativeState === "published" ? { ifPublishedRevisionId: selected.publishedRevision ?? selected.revision } : {}),
      });
      setSelected(null); setCreating(false); setForm(toForm());
      setSuccess(action === "delete" ? text("Annonce supprimée.", "Announcement deleted.") : action === "publish" ? text("Annonce publiée.", "Announcement published.") : action === "unpublish" ? text("Annonce dépubliée.", "Announcement unpublished.") : action === "archive" ? text("Annonce archivée sans suppression.", "Announcement archived without deletion.") : text("Annonce restaurée.", "Announcement restored."));
      await load(); onContentMutated?.();
    } catch (err) { setError(errorText(err)); }
    finally { setSaving(false); }
  };

  const inputClass = "mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100 placeholder-slate-500 focus:border-sky-500 focus:outline-none disabled:opacity-50";
  const previewIds = (ids: string[], expected: "image" | "document") => ids.map((id) => {
    const preview = assetPreviews[id];
    return <div key={id} data-testid={`sa02-sanity-media-${id}`} className="flex items-center gap-3 rounded-lg border border-slate-800 bg-slate-900/70 p-2">
      {preview?.kind === "image" && expected === "image" ? <img src={preview.url} alt="" loading="lazy" referrerPolicy="no-referrer" className="h-14 w-20 rounded object-cover"/> : expected === "document" ? <FileText size={22} className="text-sky-300"/> : <ImageIcon size={22} className="text-slate-500"/>}
      <div className="min-w-0 flex-1"><div className="truncate text-[11px] font-semibold text-slate-200">{preview?.filename ?? id}</div><div className="text-[10px] text-slate-500">{preview ? preview.kind : text("Asset introuvable ou chargement…", "Asset unavailable or loading…")}</div></div>
      {preview?.kind === "document" && expected === "document" ? <a href={preview.url} target="_blank" rel="noreferrer" className="text-[10px] font-bold text-sky-300">{text("Ouvrir", "Open")}</a> : null}
      {preview && preview.kind !== expected ? <span className="text-[10px] text-rose-300">{text("Type incorrect", "Wrong type")}</span> : null}
    </div>;
  });

  return (
    <section data-testid="supabase-admin-section-sanity_cms" className="rounded-2xl border border-slate-700/60 bg-slate-900/95 p-5 text-slate-100">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div><h2 className="m-0 text-base font-extrabold text-slate-50">Sanity CMS — {text("Éditeur de communications", "Communications editor")}</h2><p className="mt-1 mb-0 text-xs text-slate-400">{text("Session Supabase · capacité Super Admin · audit fail-closed · médias résolus côté serveur", "Supabase session · Super Admin capability · fail-closed audit · server-resolved media")}</p></div>
        <div className="flex gap-2">
          <button type="button" data-testid="sa02-sanity-refresh" onClick={() => void load()} disabled={loading || saving} className="inline-flex items-center gap-1.5 rounded-lg border border-slate-600 px-3 py-2 text-xs font-bold text-slate-200 disabled:opacity-50"><RefreshCw size={13}/>{text("Actualiser", "Refresh")}</button>
          <button type="button" data-testid="sa02-sanity-create" onClick={beginCreate} disabled={!canManageContent || saving} className="inline-flex items-center gap-1.5 rounded-lg border border-sky-500/50 bg-sky-600/20 px-3 py-2 text-xs font-bold text-sky-200 disabled:opacity-40"><Plus size={13}/>{text("Nouvelle annonce", "New announcement")}</button>
        </div>
      </div>
      {!canManageContent ? <div data-testid="sa02-sanity-forbidden" role="alert" className="mb-4 flex items-center gap-2 rounded-lg border border-rose-500/40 bg-rose-950/30 p-3 text-xs text-rose-200"><Lock size={15}/>{text("Accès refusé : capacité admin.content_communications.manage absente.", "Access denied: admin.content_communications.manage capability is missing.")}</div> : null}
      {error ? <div data-testid="sa02-sanity-error" role="alert" className="mb-3 flex items-start gap-2 rounded-lg border border-rose-500/40 bg-rose-950/30 p-3 text-xs text-rose-200"><AlertTriangle size={15}/><span>{error}</span></div> : null}
      {success ? <div data-testid="sa02-sanity-success" role="status" className="mb-3 flex items-center gap-2 rounded-lg border border-emerald-500/40 bg-emerald-950/30 p-3 text-xs text-emerald-200"><CheckCircle2 size={15}/>{success}</div> : null}
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-[minmax(260px,0.8fr)_minmax(0,1.5fr)]">
        <div className="overflow-hidden rounded-xl border border-slate-800 bg-slate-950/50">
          <div className="border-b border-slate-800 px-3 py-3">
            <div className="mb-2 text-xs font-bold text-slate-300">{text("Annonces", "Announcements")} ({items.length})</div>
            <label className="block text-[10px] font-semibold text-slate-400">{text("Filtrer par cycle de vie", "Filter by lifecycle")}
              <select data-testid="sa02-sanity-lifecycle-filter" className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-900 px-2 py-2 text-xs text-slate-100" value={lifecycleFilter} onChange={(event) => setLifecycleFilter(event.target.value as "all" | AnnouncementLifecycleStatus)}>
                {LIFECYCLE_FILTERS.map((status) => <option key={status} value={status}>{status === "all" ? text("Toutes les annonces", "All announcements") : lifecycleLabel(status, language)}{status === "all" ? "" : ` (${lifecycleCounts[status]})`}</option>)}
              </select>
            </label>
            <div className="mt-2 flex flex-wrap gap-1.5" data-testid="sa02-sanity-lifecycle-counts">
              {(["draft", "pending", "scheduled", "active", "expired", "archived"] as AnnouncementLifecycleStatus[]).map((status) => <span key={status} className="rounded-md border border-slate-800 bg-slate-900 px-2 py-1 text-[9px] text-slate-400">{lifecycleLabel(status, language)}: {lifecycleCounts[status]}</span>)}
            </div>
          </div>
          {loading ? <div className="flex items-center justify-center gap-2 p-8 text-xs text-slate-400"><Loader2 size={15} className="animate-spin"/>Chargement…</div> : items.length === 0 ? <div data-testid="sa02-sanity-empty" className="p-6 text-center text-xs text-slate-500">{text("Aucune annonce éditoriale.", "No editorial announcements.")}</div> : visibleItems.length === 0 ? <div data-testid="sa02-sanity-filter-empty" className="p-6 text-center text-xs text-slate-500">{text("Aucune annonce dans cette catégorie.", "No announcements in this category.")}</div> : <ul className="m-0 max-h-[650px] list-none divide-y divide-slate-800 overflow-y-auto p-0">
            {visibleItems.map((item) => {
              const lifecycle = getAnnouncementLifecycleStatus(item);
              return <li key={item.id}><button type="button" data-testid={`sa02-sanity-item-${item.id}`} onClick={() => selectItem(item)} className={`w-full p-3 text-left hover:bg-slate-900 ${selected?.id === item.id ? "bg-slate-900" : ""}`}>
                <div className="flex items-center justify-between gap-2"><strong className="truncate text-xs text-slate-100">{item.title}</strong><span data-testid={`sa02-sanity-status-${item.id}`} className={`shrink-0 rounded px-2 py-0.5 text-[10px] font-bold ${lifecycle === "archived" || lifecycle === "expired" ? "bg-slate-700 text-slate-300" : lifecycle === "draft" || lifecycle === "pending" || lifecycle === "scheduled" ? "bg-amber-500/15 text-amber-300" : "bg-emerald-500/15 text-emerald-300"}`}>{lifecycleLabel(lifecycle, language)}</span></div>
                <div className="mt-1 text-[10px] text-slate-500">{item.tag} · {(item.distribution?.channels ?? ["footer"]).join(", ")} · {dateLabel(item.updatedAt)}</div>
              </button></li>;
            })}
          </ul>}
        </div>
        {(creating || selected) ? <form onSubmit={save} data-testid="sa02-sanity-editor" className="space-y-4 rounded-xl border border-slate-800 bg-slate-950/50 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2"><h3 className="m-0 text-sm font-extrabold text-slate-100">{creating ? text("Créer un brouillon", "Create draft") : selected?.title}</h3>{selected ? <span className="text-[10px] text-slate-500">Révision {selected.revision}</span> : null}</div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label className="text-[11px] font-semibold text-slate-400">{text("Titre", "Title")}<input data-testid="sa02-sanity-title" className={inputClass} value={form.title} onChange={(e) => setForm((v) => ({...v,title:e.target.value}))} minLength={3} maxLength={180} required disabled={!canEditSelected || saving}/></label>
            <label className="text-[11px] font-semibold text-slate-400">Slug<input data-testid="sa02-sanity-slug" className={inputClass} value={form.slug} onChange={(e) => setForm((v) => ({...v,slug:e.target.value}))} pattern="[a-z0-9]+(-[a-z0-9]+)*" minLength={2} maxLength={120} required disabled={!canEditSelected || saving}/></label>
            <label className="text-[11px] font-semibold text-slate-400">{text("Catégorie", "Category")}<select data-testid="sa02-sanity-tag" className={inputClass} value={form.tag} onChange={(e) => setForm((v) => ({...v,tag:e.target.value as SanityAnnouncementTag}))} disabled={!canEditSelected || saving}><option value="info">Info</option><option value="feature">Feature</option><option value="maintenance">Maintenance</option></select></label>
            <label className="text-[11px] font-semibold text-slate-400">{text("Auteur", "Author")}<input data-testid="sa02-sanity-author" className={inputClass} value={form.author} onChange={(e) => setForm((v) => ({...v,author:e.target.value}))} maxLength={100} disabled={!canEditSelected || saving}/></label>
          </div>
          <label className="block text-[11px] font-semibold text-slate-400">{text("Contenu", "Content")}<textarea data-testid="sa02-sanity-content" className={inputClass} rows={6} value={form.content} onChange={(e) => setForm((v) => ({...v,content:e.target.value}))} minLength={10} maxLength={10000} required disabled={!canEditSelected || saving}/></label>

          <fieldset className="rounded-lg border border-slate-800 p-3"><legend className="px-1 text-xs font-extrabold text-slate-200">{text("Canaux de diffusion", "Distribution channels")}</legend><div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
            {CHANNELS.map((channel) => <label key={channel.id} className="flex items-center gap-2 text-[11px] text-slate-300"><input type="checkbox" data-testid={`sa02-sanity-channel-${channel.id}`} checked={form.channels.includes(channel.id)} disabled={!canEditSelected || saving} onChange={(e) => setForm((v) => ({...v,channels:e.target.checked ? [...v.channels,channel.id] : v.channels.filter((item) => item !== channel.id)}))}/>{text(channel.fr, channel.en)}</label>)}
          </div></fieldset>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label className="text-[11px] font-semibold text-slate-400">{text("Début de diffusion", "Distribution starts")}<input type="datetime-local" data-testid="sa02-sanity-starts-at" className={inputClass} value={form.startsAt} onChange={(e) => setForm((v) => ({...v,startsAt:e.target.value}))} disabled={!canEditSelected || saving}/></label>
            <label className="text-[11px] font-semibold text-slate-400">{text("Fin de diffusion", "Distribution ends")}<input type="datetime-local" data-testid="sa02-sanity-ends-at" className={inputClass} value={form.endsAt} onChange={(e) => setForm((v) => ({...v,endsAt:e.target.value}))} disabled={!canEditSelected || saving}/></label>
            <label className="text-[11px] font-semibold text-slate-400">{text("Priorité", "Priority")}<select data-testid="sa02-sanity-priority" className={inputClass} value={form.priority} onChange={(e) => setForm((v) => ({...v,priority:e.target.value as AnnouncementPriority}))} disabled={!canEditSelected || saving}><option value="normal">{text("Normale", "Normal")}</option><option value="important">{text("Importante", "Important")}</option><option value="urgent">{text("Urgente", "Urgent")}</option></select></label>
            <label className="text-[11px] font-semibold text-slate-400">{text("Audience", "Audience")}<select data-testid="sa02-sanity-audience" className={inputClass} value={form.audienceType} onChange={(e) => setForm((v) => ({...v,audienceType:e.target.value as "all" | "plans"}))} disabled={!canEditSelected || saving}><option value="all">{text("Tous les comptes", "All accounts")}</option><option value="plans">{text("Par formule", "By plan")}</option></select></label>
          </div>
          {form.audienceType === "plans" ? <fieldset className="rounded-lg border border-slate-800 p-3"><legend className="px-1 text-[11px] font-bold text-slate-300">{text("Formules ciblées", "Target plans")}</legend><div className="flex flex-wrap gap-4">{PLANS.map((plan) => <label key={plan} className="flex items-center gap-2 text-xs text-slate-300"><input type="checkbox" data-testid={`sa02-sanity-plan-${plan}`} checked={form.plans.includes(plan)} disabled={!canEditSelected || saving} onChange={(e) => setForm((v) => ({...v,plans:e.target.checked ? [...v.plans,plan] : v.plans.filter((item) => item !== plan)}))}/>{plan.toUpperCase()}</label>)}</div></fieldset> : null}

          <fieldset className="space-y-3 rounded-lg border border-slate-800 p-3"><legend className="px-1 text-xs font-extrabold text-slate-200">{text("Médiathèque Sanity", "Sanity media library")}</legend>
            <div><label className="block text-[11px] font-semibold text-slate-400">{text("Identifiants des assets image (un par ligne)", "Image asset IDs (one per line)")}<textarea data-testid="sa02-sanity-image-assets" className={inputClass} rows={3} placeholder="image-…-jpg" value={form.imageAssetIds} onChange={(e) => setForm((v) => ({...v,imageAssetIds:e.target.value}))} disabled={!canEditSelected || saving}/></label><div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2">{previewIds(parseAssetIds(form.imageAssetIds), "image")}</div></div>
            <div><label className="block text-[11px] font-semibold text-slate-400">{text("Identifiants des documents (un par ligne)", "Document asset IDs (one per line)")}<textarea data-testid="sa02-sanity-document-assets" className={inputClass} rows={2} placeholder="file-…-pdf" value={form.attachmentAssetIds} onChange={(e) => setForm((v) => ({...v,attachmentAssetIds:e.target.value}))} disabled={!canEditSelected || saving}/></label><div className="mt-2 space-y-2">{previewIds(parseAssetIds(form.attachmentAssetIds), "document")}</div></div>
            <label className="block text-[11px] font-semibold text-slate-400">{text("Vidéo intégrée (YouTube/Vimeo HTTPS)", "Embedded video (HTTPS YouTube/Vimeo)") }<input data-testid="sa02-sanity-video-url" type="url" className={inputClass} placeholder="https://youtu.be/…" value={form.videoUrl} onChange={(e) => setForm((v) => ({...v,videoUrl:e.target.value}))} disabled={!canEditSelected || saving}/></label>
            <p className="m-0 text-[10px] text-slate-500">{text("Les assets doivent déjà exister dans Sanity. Cette étape permet de les associer et de prévisualiser leur URL CDN ; le téléversement direct sera traité dans un lot média dédié.", "Assets must already exist in Sanity. This step links them and previews their CDN URL; direct upload will be handled in a dedicated media lot.")}</p>
          </fieldset>

          <label className="block text-[11px] font-semibold text-slate-400">{text("Date éditoriale de publication (facultative)", "Editorial publication date (optional)")}<input data-testid="sa02-sanity-published-at" type="date" className={inputClass} value={form.publishedAt} onChange={(e) => setForm((v) => ({...v,publishedAt:e.target.value}))} disabled={!canEditSelected || saving}/></label>
          {selected?.nativeState === "published" ? <p className="m-0 rounded-lg border border-amber-500/30 bg-amber-950/20 p-3 text-xs text-amber-200">{text("Cette annonce est publiée et en lecture seule. Dépubliez-la avant de modifier son contenu.", "This announcement is published and read-only. Unpublish it before editing.")}</p> : null}
          <div className="flex flex-wrap justify-between gap-2 border-t border-slate-800 pt-3"><div className="flex flex-wrap gap-2">{selected ? <>
            {selected.nativeState === "draft" ? <button type="button" data-testid="sa02-sanity-publish" onClick={() => void runAction("publish")} disabled={!canManageContent || saving} className="inline-flex items-center gap-1 rounded-lg border border-emerald-500/40 bg-emerald-600/20 px-3 py-2 text-xs font-bold text-emerald-200 disabled:opacity-40"><Send size={13}/>{text("Publier", "Publish")}</button> : selected.archivedAt ? <button type="button" data-testid="sa02-sanity-restore" onClick={() => void runAction("restore")} disabled={!canManageContent || saving} className="inline-flex items-center gap-1 rounded-lg border border-sky-500/40 bg-sky-600/20 px-3 py-2 text-xs font-bold text-sky-200 disabled:opacity-40"><Undo2 size={13}/>{text("Restaurer", "Restore")}</button> : <><button type="button" data-testid="sa02-sanity-unpublish" onClick={() => void runAction("unpublish")} disabled={!canManageContent || saving} className="inline-flex items-center gap-1 rounded-lg border border-amber-500/40 bg-amber-600/20 px-3 py-2 text-xs font-bold text-amber-200 disabled:opacity-40"><Undo2 size={13}/>{text("Dépublier", "Unpublish")}</button><button type="button" data-testid="sa02-sanity-archive" onClick={() => void runAction("archive")} disabled={!canManageContent || saving} className="inline-flex items-center gap-1 rounded-lg border border-slate-500/40 bg-slate-700/40 px-3 py-2 text-xs font-bold text-slate-200 disabled:opacity-40">{text("Archiver", "Archive")}</button></>}
            <button type="button" data-testid="sa02-sanity-delete" onClick={() => void runAction("delete")} disabled={!canManageContent || saving} className="inline-flex items-center gap-1 rounded-lg border border-rose-500/40 bg-rose-600/15 px-3 py-2 text-xs font-bold text-rose-200 disabled:opacity-40"><Trash2 size={13}/>{text("Supprimer", "Delete")}</button>
          </> : null}</div><button type="submit" data-testid="sa02-sanity-save" disabled={!canEditSelected || saving} className="inline-flex items-center gap-1.5 rounded-lg border border-sky-500/50 bg-sky-600/20 px-4 py-2 text-xs font-bold text-sky-200 disabled:opacity-40"><Save size={13}/>{saving ? text("Enregistrement…", "Saving…") : text("Enregistrer le brouillon", "Save draft")}</button></div>
        </form> : <div className="flex min-h-64 items-center justify-center rounded-xl border border-dashed border-slate-800 p-8 text-center text-xs text-slate-500">{text("Sélectionnez une annonce ou créez un nouveau brouillon.", "Select an announcement or create a new draft.")}</div>}
      </div>
    </section>
  );
};
