import React, { useCallback, useEffect, useState } from "react";
import { AlertTriangle, CheckCircle2, Loader2, Lock, Plus, RefreshCw, Save, Send, Trash2, Undo2 } from "lucide-react";
import {
  createSanityAnnouncement,
  deleteSanityAnnouncement,
  listSanityAnnouncements,
  publishSanityAnnouncement,
  unpublishSanityAnnouncement,
  updateSanityAnnouncement,
  type SanityAnnouncement,
  type SanityAnnouncementInput,
  type SanityAnnouncementTag,
} from "../../lib/sanityAnnouncementAdminApi";
import { PdiSupabaseAuthError } from "../../lib/supabaseAuth";
import { DEFAULT_SUPER_ADMIN_LOCALE, type SuperAdminLocale } from "./i18n";

interface DraftForm {
  title: string;
  slug: string;
  tag: SanityAnnouncementTag;
  content: string;
  author: string;
  publishedAt: string;
}
const EMPTY_FORM: DraftForm = { title: "", slug: "", tag: "info", content: "", author: "", publishedAt: "" };

function toForm(item?: SanityAnnouncement | null): DraftForm {
  return item ? {
    title: item.title, slug: item.slug, tag: item.tag, content: item.content,
    author: item.author ?? "", publishedAt: item.publishedAt ? item.publishedAt.slice(0, 10) : "",
  } : { ...EMPTY_FORM };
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

  const load = useCallback(async () => {
    setLoading(true); setError(null);
    try {
      const result = await listSanityAnnouncements();
      setItems(result.announcements);
      if (selected) {
        const refreshed = result.announcements.find((item) => item.id === selected.id) ?? null;
        setSelected(refreshed);
        if (refreshed) setForm(toForm(refreshed));
      }
    } catch (err) { setError(errorText(err)); setItems([]); }
    finally { setLoading(false); }
  }, [selected]);

  useEffect(() => { void load(); }, [load]);

  const beginCreate = () => {
    setSelected(null); setCreating(true); setForm({ ...EMPTY_FORM }); setError(null); setSuccess(null);
  };
  const selectItem = (item: SanityAnnouncement) => {
    setSelected(item); setCreating(false); setForm(toForm(item)); setError(null); setSuccess(null);
  };
  const save = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!canManageContent || saving) return;
    setSaving(true); setError(null); setSuccess(null);
    const payload: SanityAnnouncementInput = {
      title: form.title.trim(), slug: form.slug.trim(), tag: form.tag,
      content: form.content.trim(),
      ...(form.author.trim() ? { author: form.author.trim() } : {}),
      ...(form.publishedAt ? { publishedAt: new Date(`${form.publishedAt}T00:00:00.000Z`).toISOString() } : {}),
    };
    try {
      const result = creating
        ? await createSanityAnnouncement(payload)
        : selected?.nativeState === "draft"
          ? await updateSanityAnnouncement(selected.id, payload, selected.revision)
          : null;
      if (!result) throw new Error("Une annonce publiée doit être dépubliée avant modification.");
      setSelected(result.announcement); setCreating(false); setForm(toForm(result.announcement));
      setSuccess(creating ? "Brouillon créé." : "Brouillon enregistré.");
      await load(); onContentMutated?.();
    } catch (err) { setError(errorText(err)); }
    finally { setSaving(false); }
  };

  const runAction = async (action: "publish" | "unpublish" | "delete") => {
    if (!selected || !canManageContent || saving) return;
    const labels = { publish: "publier", unpublish: "dépublier", delete: "supprimer définitivement" };
    if (!window.confirm(`Confirmer : ${labels[action]} « ${selected.title} » ?`)) return;
    setSaving(true); setError(null); setSuccess(null);
    try {
      if (action === "publish") {
        await publishSanityAnnouncement(selected.id, selected.revision);
      } else if (action === "unpublish") {
        await unpublishSanityAnnouncement(selected.id, selected.revision);
      } else {
        await deleteSanityAnnouncement(selected.id, {
          confirmed: true,
          ...(selected.nativeState === "draft" ? { ifDraftRevisionId: selected.revision } : {}),
          ...(selected.nativeState === "published" ? { ifPublishedRevisionId: selected.revision } : {}),
        });
      }
      setSelected(null); setCreating(false); setForm({ ...EMPTY_FORM });
      setSuccess(action === "delete" ? "Annonce supprimée." : action === "publish" ? "Annonce publiée." : "Annonce dépubliée.");
      await load(); onContentMutated?.();
    } catch (err) { setError(errorText(err)); }
    finally { setSaving(false); }
  };

  const inputClass = "w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100 placeholder-slate-500 focus:border-sky-500 focus:outline-none disabled:opacity-50";
  const canEditSelected = canManageContent && (!selected || selected.nativeState === "draft");
  const language = locale === "fr";

  return (
    <section data-testid="supabase-admin-section-sanity_cms" className="rounded-2xl border border-slate-700/60 bg-slate-900/95 p-5 text-slate-100">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="m-0 text-base font-extrabold text-slate-50">Sanity CMS — {language ? "Communications & annonces" : "Editorial announcements"}</h2>
          <p className="mt-1 mb-0 text-xs text-slate-400">API serveur protégée · Supabase Auth · audit obligatoire · Sanity credentials côté serveur uniquement</p>
        </div>
        <div className="flex gap-2">
          <button type="button" data-testid="sa02-sanity-refresh" onClick={() => void load()} disabled={loading || saving} className="inline-flex items-center gap-1.5 rounded-lg border border-slate-600 px-3 py-2 text-xs font-bold text-slate-200 disabled:opacity-50"><RefreshCw size={13}/>{language ? "Actualiser" : "Refresh"}</button>
          <button type="button" data-testid="sa02-sanity-create" onClick={beginCreate} disabled={!canManageContent || saving} className="inline-flex items-center gap-1.5 rounded-lg border border-sky-500/50 bg-sky-600/20 px-3 py-2 text-xs font-bold text-sky-200 disabled:opacity-40"><Plus size={13}/>{language ? "Nouvelle annonce" : "New announcement"}</button>
        </div>
      </div>

      {!canManageContent ? <div data-testid="sa02-sanity-forbidden" role="alert" className="mb-4 flex items-center gap-2 rounded-lg border border-rose-500/40 bg-rose-950/30 p-3 text-xs text-rose-200"><Lock size={15}/>Accès refusé : capacité admin.content_communications.manage absente.</div> : null}
      {error ? <div data-testid="sa02-sanity-error" role="alert" className="mb-3 flex items-start gap-2 rounded-lg border border-rose-500/40 bg-rose-950/30 p-3 text-xs text-rose-200"><AlertTriangle size={15}/><span>{error}</span></div> : null}
      {success ? <div data-testid="sa02-sanity-success" role="status" className="mb-3 flex items-center gap-2 rounded-lg border border-emerald-500/40 bg-emerald-950/30 p-3 text-xs text-emerald-200"><CheckCircle2 size={15}/>{success}</div> : null}

      <div className="grid grid-cols-1 gap-4 xl:grid-cols-[minmax(260px,0.8fr)_minmax(0,1.5fr)]">
        <div className="overflow-hidden rounded-xl border border-slate-800 bg-slate-950/50">
          <div className="border-b border-slate-800 px-3 py-2 text-xs font-bold text-slate-300">{language ? "Annonces" : "Announcements"} ({items.length})</div>
          {loading ? <div className="flex items-center justify-center gap-2 p-8 text-xs text-slate-400"><Loader2 size={15} className="animate-spin"/>Chargement…</div> : items.length === 0 ? <div data-testid="sa02-sanity-empty" className="p-6 text-center text-xs text-slate-500">{language ? "Aucune annonce éditoriale." : "No editorial announcements."}</div> : (
            <ul className="m-0 max-h-[560px] list-none divide-y divide-slate-800 overflow-y-auto p-0">
              {items.map((item) => <li key={item.id}>
                <button type="button" data-testid={`sa02-sanity-item-${item.id}`} onClick={() => selectItem(item)} className={`w-full p-3 text-left hover:bg-slate-900 ${selected?.id === item.id ? "bg-slate-900" : ""}`}>
                  <div className="flex items-center justify-between gap-2"><strong className="truncate text-xs text-slate-100">{item.title}</strong><span className={`shrink-0 rounded px-2 py-0.5 text-[10px] font-bold ${item.nativeState === "draft" ? "bg-amber-500/15 text-amber-300" : "bg-emerald-500/15 text-emerald-300"}`}>{item.nativeState === "draft" ? "Draft" : "Published"}</span></div>
                  <div className="mt-1 text-[10px] text-slate-500">{item.tag} · {dateLabel(item.updatedAt)}</div>
                </button>
              </li>)}
            </ul>
          )}
        </div>

        {(creating || selected) ? <form onSubmit={save} data-testid="sa02-sanity-editor" className="space-y-3 rounded-xl border border-slate-800 bg-slate-950/50 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2"><h3 className="m-0 text-sm font-extrabold text-slate-100">{creating ? "Créer un brouillon" : selected?.title}</h3>{selected ? <span className="text-[10px] text-slate-500">Révision {selected.revision}</span> : null}</div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label className="text-[11px] font-semibold text-slate-400">Titre<input data-testid="sa02-sanity-title" className={inputClass+" mt-1"} value={form.title} onChange={(e) => setForm((v) => ({...v,title:e.target.value}))} minLength={3} maxLength={180} required disabled={!canEditSelected || saving}/></label>
            <label className="text-[11px] font-semibold text-slate-400">Slug (kebab-case)<input data-testid="sa02-sanity-slug" className={inputClass+" mt-1"} value={form.slug} onChange={(e) => setForm((v) => ({...v,slug:e.target.value}))} pattern="[a-z0-9]+(-[a-z0-9]+)*" minLength={2} maxLength={120} required disabled={!canEditSelected || saving}/></label>
            <label className="text-[11px] font-semibold text-slate-400">Catégorie<select data-testid="sa02-sanity-tag" className={inputClass+" mt-1"} value={form.tag} onChange={(e) => setForm((v) => ({...v,tag:e.target.value as SanityAnnouncementTag}))} disabled={!canEditSelected || saving}><option value="info">Info</option><option value="feature">Feature</option><option value="maintenance">Maintenance</option></select></label>
            <label className="text-[11px] font-semibold text-slate-400">Auteur<input data-testid="sa02-sanity-author" className={inputClass+" mt-1"} value={form.author} onChange={(e) => setForm((v) => ({...v,author:e.target.value}))} maxLength={100} disabled={!canEditSelected || saving}/></label>
          </div>
          <label className="block text-[11px] font-semibold text-slate-400">Contenu<textarea data-testid="sa02-sanity-content" className={inputClass+" mt-1"} rows={7} value={form.content} onChange={(e) => setForm((v) => ({...v,content:e.target.value}))} minLength={10} maxLength={10000} required disabled={!canEditSelected || saving}/></label>
          <label className="block text-[11px] font-semibold text-slate-400">Date de publication (facultative)<input data-testid="sa02-sanity-published-at" type="date" className={inputClass+" mt-1"} value={form.publishedAt} onChange={(e) => setForm((v) => ({...v,publishedAt:e.target.value}))} disabled={!canEditSelected || saving}/></label>
          {selected?.nativeState === "published" ? <p className="m-0 rounded-lg border border-amber-500/30 bg-amber-950/20 p-3 text-xs text-amber-200">Cette annonce est publiée et en lecture seule. Dépubliez-la avant de modifier son contenu.</p> : null}
          <div className="flex flex-wrap justify-between gap-2 border-t border-slate-800 pt-3">
            <div className="flex flex-wrap gap-2">
              {selected ? <>
                {selected.nativeState === "draft" ? <button type="button" data-testid="sa02-sanity-publish" onClick={() => void runAction("publish")} disabled={!canManageContent || saving} className="inline-flex items-center gap-1 rounded-lg border border-emerald-500/40 bg-emerald-600/20 px-3 py-2 text-xs font-bold text-emerald-200 disabled:opacity-40"><Send size={13}/>Publier</button> : <button type="button" data-testid="sa02-sanity-unpublish" onClick={() => void runAction("unpublish")} disabled={!canManageContent || saving} className="inline-flex items-center gap-1 rounded-lg border border-amber-500/40 bg-amber-600/20 px-3 py-2 text-xs font-bold text-amber-200 disabled:opacity-40"><Undo2 size={13}/>Dépublier</button>}
                <button type="button" data-testid="sa02-sanity-delete" onClick={() => void runAction("delete")} disabled={!canManageContent || saving} className="inline-flex items-center gap-1 rounded-lg border border-rose-500/40 bg-rose-600/15 px-3 py-2 text-xs font-bold text-rose-200 disabled:opacity-40"><Trash2 size={13}/>Supprimer</button>
              </> : null}
            </div>
            <button type="submit" data-testid="sa02-sanity-save" disabled={!canEditSelected || saving} className="inline-flex items-center gap-1.5 rounded-lg border border-sky-500/50 bg-sky-600/20 px-4 py-2 text-xs font-bold text-sky-200 disabled:opacity-40"><Save size={13}/>{saving ? "Enregistrement…" : creating ? "Créer le brouillon" : "Enregistrer"}</button>
          </div>
        </form> : <div className="flex min-h-48 items-center justify-center rounded-xl border border-dashed border-slate-700 p-6 text-center text-xs text-slate-500">Sélectionnez une annonce ou créez un nouveau brouillon.</div>}
      </div>
    </section>
  );
};
