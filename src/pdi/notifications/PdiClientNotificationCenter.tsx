import React, { useCallback, useEffect, useState } from "react";
import {
  listClientAnnouncementNotifications,
  markAllClientAnnouncementNotificationsRead,
  markClientAnnouncementNotificationRead,
  type ClientAnnouncementNotification,
} from "../../lib/clientAnnouncementNotificationsApi";

export function PdiClientNotificationCenter({ onClose }: { onClose: () => void }) {
  const [items, setItems] = useState<ClientAnnouncementNotification[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState("");

  const refresh = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const result = await listClientAnnouncementNotifications();
      setItems(result.notifications);
      setUnreadCount(result.unreadCount);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Impossible de charger les notifications.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void refresh(); }, [refresh]);

  const markRead = async (item: ClientAnnouncementNotification) => {
    if (item.readAt) return;
    setBusy(item.id);
    try {
      const result = await markClientAnnouncementNotificationRead(item.id);
      setItems((current) => current.map((entry) => entry.id === item.id ? { ...entry, readAt: result.readAt } : entry));
      setUnreadCount((count) => Math.max(0, count - 1));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Impossible de marquer la notification comme lue.");
    } finally {
      setBusy(null);
    }
  };

  const markAllRead = async () => {
    setBusy("all");
    try {
      await markAllClientAnnouncementNotificationsRead();
      const now = new Date().toISOString();
      setItems((current) => current.map((entry) => ({ ...entry, readAt: entry.readAt ?? now })));
      setUnreadCount(0);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Impossible de mettre à jour les notifications.");
    } finally {
      setBusy(null);
    }
  };

  return (
    <div role="dialog" aria-modal="true" aria-label="Centre de notifications" className="fixed inset-0 z-[100000] flex justify-end bg-black/60" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <section className="flex h-full w-full max-w-xl flex-col border-l border-slate-700 bg-[#101720] text-slate-100 shadow-2xl">
        <header className="flex items-center justify-between border-b border-slate-800 px-5 py-4">
          <div><div className="text-xs font-bold uppercase tracking-widest text-cyan-400">PD&I · SaaS</div><h2 className="mt-1 text-lg font-semibold">Notifications <span className="ml-1 rounded-full bg-cyan-500/15 px-2 py-0.5 text-xs text-cyan-300">{unreadCount}</span></h2></div>
          <button type="button" onClick={onClose} aria-label="Fermer" className="rounded-md px-3 py-2 text-slate-400 hover:bg-slate-800">✕</button>
        </header>
        <div className="flex items-center justify-between border-b border-slate-800 px-5 py-3">
          <span className="text-xs text-slate-400">{items.length} notification(s)</span>
          <button type="button" disabled={unreadCount === 0 || busy !== null} onClick={() => void markAllRead()} className="text-xs font-semibold text-cyan-300 disabled:opacity-40">Tout marquer comme lu</button>
        </div>
        {error && <div role="alert" className="mx-5 mt-4 rounded-lg border border-rose-800 bg-rose-950/40 p-3 text-xs text-rose-300">{error}</div>}
        <div className="min-h-0 flex-1 overflow-y-auto p-4">
          {loading ? <p className="p-6 text-center text-sm text-slate-400">Chargement des notifications…</p> :
            items.length === 0 ? <p className="p-8 text-center text-sm text-slate-400">Aucune notification disponible.</p> :
            <div className="space-y-3">{items.map((item) => (
              <article key={item.id} className={`rounded-xl border p-4 ${item.readAt ? "border-slate-800 bg-slate-900/40" : "border-cyan-800/70 bg-cyan-950/20"}`}>
                <div className="flex items-center justify-between gap-3"><span className="text-[10px] font-bold uppercase tracking-wider text-cyan-300">{item.priority === "urgent" ? "Urgent" : item.priority === "important" ? "Important" : item.tag}</span><span className="text-[10px] text-slate-500">{item.publishedAt ? new Date(item.publishedAt).toLocaleDateString() : ""}</span></div>
                <h3 className="mt-2 text-sm font-semibold">{item.title}</h3>
                <p className="mt-2 whitespace-pre-wrap text-xs leading-5 text-slate-300">{item.content}</p>
                <div className="mt-3 flex items-center justify-between gap-3"><span className="text-[10px] text-slate-500">{item.author ?? "Orthogonal PD&I Studio"}</span>
                  {!item.readAt && <button type="button" disabled={busy !== null} onClick={() => void markRead(item)} className="rounded-md border border-cyan-800 px-3 py-1.5 text-[10px] font-semibold text-cyan-300 hover:bg-cyan-950 disabled:opacity-40">{busy === item.id ? "Mise à jour…" : "Marquer comme lu"}</button>}
                  {item.readAt && <span className="text-[10px] text-emerald-400">✓ Lu</span>}
                </div>
              </article>
            ))}</div>
          }
        </div>
        <footer className="border-t border-slate-800 px-5 py-3 text-[10px] text-slate-500">Les notifications sont liées à votre session Supabase et à l’audience de votre compte.</footer>
      </section>
    </div>
  );
}
