/**
 * Orthogonal PD&I Studio — S02-B1
 * Service éditorial des annonces Sanity.
 *
 * Couche serveur/orchestration uniquement : aucune route HTTP n'est montée ici.
 * L'autorisation Supabase et l'audit obligatoire seront ajoutés en S02-C.
 * Toutes les mutations passent par SanityGateway (pas d'accès SDK direct).
 */

import { randomUUID } from "node:crypto";
import {
  LEGACY_ANNOUNCEMENT_DISTRIBUTION,
  normalizeAnnouncementDistribution,
  normalizeAnnouncementMedia,
  type AnnouncementDistribution,
  type AnnouncementEditorialMedia,
} from "./sanityAnnouncementContract.js";
import type {
  SanityDocumentWritePayload,
  SanityGateway,
  SanityMutationResultSummary,
} from "./sanityClient.js";

const DOCUMENT_TYPE = "announcement" as const;
const MAX_LIST_ITEMS = 100;
const SAFE_ID = /^[a-zA-Z0-9_][a-zA-Z0-9._-]{0,127}$/;
const SAFE_SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export type AnnouncementTag = "feature" | "maintenance" | "info";
export type AnnouncementStatus = "draft" | "published";

export interface AnnouncementInput {
  readonly title: string;
  readonly slug: string;
  readonly tag: AnnouncementTag;
  readonly content: string;
  readonly author?: string;
  readonly publishedAt?: string;
  readonly distribution?: AnnouncementDistribution;
  readonly editorialMedia?: AnnouncementEditorialMedia;
}

export interface AnnouncementPatch {
  readonly title?: string;
  readonly slug?: string;
  readonly tag?: AnnouncementTag;
  readonly content?: string;
  readonly author?: string | null;
  readonly publishedAt?: string | null;
  readonly distribution?: AnnouncementDistribution;
  readonly editorialMedia?: AnnouncementEditorialMedia;
}

export interface AnnouncementSummary {
  readonly id: string;
  readonly revision: string;
  readonly title: string;
  readonly slug: string;
  readonly tag: AnnouncementTag;
  readonly content: string;
  readonly status: AnnouncementStatus;
  readonly author?: string;
  readonly publishedAt?: string;
  readonly archivedAt?: string;
  readonly updatedAt?: string;
  readonly nativeState: "draft" | "published";
  readonly draftRevision?: string;
  readonly publishedRevision?: string;
  readonly distribution: AnnouncementDistribution;
  readonly editorialMedia: AnnouncementEditorialMedia;
}

export interface AnnouncementDeleteConfirmation {
  readonly confirmed: true;
  readonly ifDraftRevisionId?: string;
  readonly ifPublishedRevisionId?: string;
}

export interface SanityAnnouncementService {
  listAnnouncements(): Promise<AnnouncementSummary[]>;
  resolveMediaAsset(assetId: string): Promise<{ readonly assetId: string; readonly kind: "image" | "document"; readonly url: string; readonly mimeType?: string; readonly filename?: string } | null>;
  listPublishedAnnouncements(): Promise<AnnouncementSummary[]>;
  getAnnouncement(id: string): Promise<AnnouncementSummary | null>;
  createAnnouncementDraft(input: AnnouncementInput): Promise<AnnouncementSummary>;
  updateAnnouncementDraft(
    id: string,
    patch: AnnouncementPatch,
    ifRevisionId: string
  ): Promise<AnnouncementSummary>;
  publishAnnouncement(
    id: string,
    ifDraftRevisionId: string,
    ifPublishedRevisionId?: string
  ): Promise<SanityMutationResultSummary>;
  unpublishAnnouncement(
    id: string,
    ifPublishedRevisionId: string
  ): Promise<SanityMutationResultSummary>;
  archiveAnnouncement(id: string, ifPublishedRevisionId: string): Promise<AnnouncementSummary>;
  restoreAnnouncement(id: string, ifPublishedRevisionId: string): Promise<AnnouncementSummary>;
  deleteAnnouncement(
    id: string,
    confirmation: AnnouncementDeleteConfirmation
  ): Promise<SanityMutationResultSummary>;
}

type SanityAnnouncementDocument = Record<string, unknown> & {
  _id: string;
  _rev: string;
  _type: typeof DOCUMENT_TYPE;
  title?: string;
  slug?: { current?: string };
  tag?: AnnouncementTag;
  content?: string;
  status?: AnnouncementStatus;
  author?: string;
  publishedAt?: string;
  archivedAt?: string;
  _updatedAt?: string;
  distribution?: unknown;
  editorialMedia?: unknown;
};

function invalid(message: string): never {
  throw new TypeError(message);
}

function requireText(value: unknown, field: string, min: number, max: number): string {
  if (typeof value !== "string") invalid(`${field} doit être une chaîne.`);
  const clean = value.trim();
  if (clean.length < min || clean.length > max) {
    invalid(`${field} doit contenir entre ${min} et ${max} caractères.`);
  }
  return clean;
}

function validateTag(value: unknown): AnnouncementTag {
  if (value !== "feature" && value !== "maintenance" && value !== "info") {
    invalid("tag doit être feature, maintenance ou info.");
  }
  return value;
}

function validateSlug(value: unknown): string {
  const slug = requireText(value, "slug", 2, 120);
  if (!SAFE_SLUG.test(slug)) invalid("slug doit être en kebab-case minuscule.");
  return slug;
}

function validateOptionalDate(value: unknown): string | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value !== "string" || !Number.isFinite(Date.parse(value))) {
    invalid("publishedAt doit être une date ISO valide.");
  }
  return new Date(value).toISOString();
}

function validateId(id: string): string {
  if (
    typeof id !== "string" ||
    !SAFE_ID.test(id) ||
    id.startsWith("drafts.") ||
    id.includes("..")
  ) {
    invalid("Identifiant d'annonce invalide.");
  }
  return id;
}

function normalizeDocument(
  document: Record<string, unknown>,
  nativeState: "draft" | "published"
): AnnouncementSummary {
  const doc = document as SanityAnnouncementDocument;
  if (
    doc._type !== DOCUMENT_TYPE ||
    typeof doc._id !== "string" ||
    typeof doc._rev !== "string"
  ) {
    invalid("Document Sanity announcement invalide.");
  }
  const title = requireText(doc.title, "title", 3, 180);
  const slug = validateSlug(doc.slug?.current);
  const tag = validateTag(doc.tag);
  const content = requireText(doc.content, "content", 10, 10_000);
  const status = doc.status === "published" ? "published" : "draft";

  return {
    id: nativeState === "draft" ? doc._id.slice("drafts.".length) : doc._id,
    revision: doc._rev,
    title,
    slug,
    tag,
    content,
    status,
    ...(typeof doc.author === "string" && doc.author.length > 0
      ? { author: doc.author }
      : {}),
    ...(typeof doc.publishedAt === "string"
      ? { publishedAt: doc.publishedAt }
      : {}),
    ...(typeof doc.archivedAt === "string"
      ? { archivedAt: doc.archivedAt }
      : {}),
    ...(typeof doc._updatedAt === "string"
      ? { updatedAt: doc._updatedAt }
      : {}),
    nativeState,
    distribution: normalizeAnnouncementDistribution(doc.distribution),
    editorialMedia: normalizeAnnouncementMedia(doc.editorialMedia),
  };
}

function toWritePayload(
  id: string,
  input: AnnouncementInput,
  status: AnnouncementStatus
): SanityDocumentWritePayload {
  return {
    _id: id,
    _type: DOCUMENT_TYPE,
    title: requireText(input.title, "title", 3, 180),
    slug: { _type: "slug", current: validateSlug(input.slug) },
    tag: validateTag(input.tag),
    status,
    content: requireText(input.content, "content", 10, 10_000),
    ...(input.author !== undefined
      ? { author: requireText(input.author, "author", 1, 100) }
      : {}),
    ...(validateOptionalDate(input.publishedAt)
      ? { publishedAt: validateOptionalDate(input.publishedAt) }
      : {}),
    distribution: normalizeAnnouncementDistribution(input.distribution ?? LEGACY_ANNOUNCEMENT_DISTRIBUTION),
    editorialMedia: normalizeAnnouncementMedia(input.editorialMedia),
  };
}

function ensureRevision(revision: string): string {
  if (typeof revision !== "string" || revision.trim().length < 1 || revision.length > 128) {
    invalid("Une révision Sanity valide est obligatoire.");
  }
  return revision.trim();
}

export function createSanityAnnouncementService(
  gateway: SanityGateway
): SanityAnnouncementService {
  async function readPair(id: string): Promise<{
    draft: SanityAnnouncementDocument | null;
    published: SanityAnnouncementDocument | null;
  }> {
    const safeId = validateId(id);
    const [draft, published] = await Promise.all([
      gateway.getDocumentById<SanityAnnouncementDocument>(`drafts.${safeId}`),
      gateway.getDocumentById<SanityAnnouncementDocument>(safeId),
    ]);
    return {
      draft: draft?._type === DOCUMENT_TYPE ? draft : null,
      published: published?._type === DOCUMENT_TYPE ? published : null,
    };
  }

  return {
    async resolveMediaAsset(assetId) {
      if (typeof assetId !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,180}$/.test(assetId)) {
        invalid("Référence d'asset Sanity invalide.");
      }
      const asset = await gateway.queryAdmin<Record<string, unknown> | null>(
        '*[_id == $assetId && _type in ["sanity.imageAsset", "sanity.fileAsset"]][0]{_id, _type, url, mimeType, originalFilename}',
        { assetId },
        { perspective: "raw" }
      );
      if (!asset || asset._id !== assetId || typeof asset.url !== "string") return null;
      let url: URL;
      try { url = new URL(asset.url); } catch { return null; }
      if (url.protocol !== "https:" || url.hostname !== "cdn.sanity.io") return null;
      const kind = asset._type === "sanity.imageAsset" ? "image" : asset._type === "sanity.fileAsset" ? "document" : null;
      if (!kind) return null;
      return {
        assetId,
        kind,
        url: url.toString(),
        ...(typeof asset.mimeType === "string" ? { mimeType: asset.mimeType.slice(0, 120) } : {}),
        ...(typeof asset.originalFilename === "string" ? { filename: asset.originalFilename.slice(0, 180) } : {}),
      };
    },

    async listPublishedAnnouncements() {
      const rows = await gateway.queryPublic<SanityAnnouncementDocument[]>(
        '*[_type == $type && status == "published" && defined(publishedAt) && !defined(archivedAt)] | order(publishedAt desc)[0...20]',
        { type: DOCUMENT_TYPE }
      );
      return rows
        .filter((row) =>
          row && row._type === DOCUMENT_TYPE &&
          typeof row._id === "string" &&
          !row._id.startsWith("drafts.")
        )
        .map((row) => normalizeDocument(row, "published"))
        .filter((row) => row.status === "published");
    },

    async listAnnouncements() {
      const rows = await gateway.queryAdmin<SanityAnnouncementDocument[]>(
        '*[_type == $type] | order(_updatedAt desc)[0...100]',
        { type: DOCUMENT_TYPE },
        { perspective: "raw" }
      );
      const versions = new Map<string, { draft: SanityAnnouncementDocument | null; published: SanityAnnouncementDocument | null }>();
      for (const row of rows) {
        if (!row || row._type !== DOCUMENT_TYPE || typeof row._id !== "string") continue;
        const isDraft = row._id.startsWith("drafts.");
        const id = isDraft ? row._id.slice("drafts.".length) : row._id;
        const pair = versions.get(id) ?? { draft: null, published: null };
        if (isDraft) pair.draft = row;
        else pair.published = row;
        versions.set(id, pair);
      }
      return Array.from(versions.entries())
        .slice(0, MAX_LIST_ITEMS)
        .map(([id, pair]) => {
          const selected = pair.draft ?? pair.published;
          if (!selected) throw new Error("Announcement version pair is empty.");
          return {
            ...normalizeDocument(selected, pair.draft ? "draft" : "published"),
            ...(pair.draft ? { draftRevision: pair.draft._rev } : {}),
            ...(pair.published ? { publishedRevision: pair.published._rev } : {}),
          };
        });
    },

    async getAnnouncement(id) {
      const pair = await readPair(id);
      const selected = pair.draft ?? pair.published;
      if (!selected) return null;
      return {
        ...normalizeDocument(selected, pair.draft ? "draft" : "published"),
        ...(pair.draft ? { draftRevision: pair.draft._rev } : {}),
        ...(pair.published ? { publishedRevision: pair.published._rev } : {}),
      };
    },

    async createAnnouncementDraft(input) {
      const id = randomUUID();
      const document = toWritePayload(`drafts.${id}`, input, "draft");
      const created = await gateway.createDocument<SanityAnnouncementDocument>(document);
      return normalizeDocument(created, "draft");
    },

    async updateAnnouncementDraft(id, patch, ifRevisionId) {
      const safeId = validateId(id);
      const revision = ensureRevision(ifRevisionId);
      const pair = await readPair(safeId);
      if (!pair.draft) {
        throw new Error("Brouillon introuvable ; une annonce publiée doit être dépubliée avant modification.");
      }

      const set: Record<string, unknown> = {};
      if (patch.title !== undefined) set.title = requireText(patch.title, "title", 3, 180);
      if (patch.slug !== undefined) set.slug = { _type: "slug", current: validateSlug(patch.slug) };
      if (patch.tag !== undefined) set.tag = validateTag(patch.tag);
      if (patch.content !== undefined) set.content = requireText(patch.content, "content", 10, 10_000);
      if (patch.author !== undefined) {
        if (patch.author === null || patch.author.trim() === "") set.author = null;
        else set.author = requireText(patch.author, "author", 1, 100);
      }
      if (patch.publishedAt !== undefined) {
        const date = validateOptionalDate(patch.publishedAt);
        set.publishedAt = date ?? null;
      }
      if (patch.distribution !== undefined) {
        set.distribution = normalizeAnnouncementDistribution(patch.distribution);
      }
      if (patch.editorialMedia !== undefined) {
        set.editorialMedia = normalizeAnnouncementMedia(patch.editorialMedia);
      }
      if (Object.keys(set).length === 0) invalid("Aucun champ éditorial à modifier.");

      const updated = await gateway.patchDocument<SanityAnnouncementDocument>(
        `drafts.${safeId}`,
        { set },
        { ifRevisionId: revision }
      );
      return normalizeDocument(updated, "draft");
    },

    async publishAnnouncement(id, ifDraftRevisionId, ifPublishedRevisionId) {
      const safeId = validateId(id);
      const pair = await readPair(safeId);
      if (!pair.draft) throw new Error("Brouillon introuvable.");
      if (pair.published && !ifPublishedRevisionId) {
        throw new Error("La révision publiée est obligatoire pour remplacer une version déjà publiée.");
      }
      const draftRevision = ensureRevision(ifDraftRevisionId);
      const document = {
        ...pair.draft,
        status: "published",
        publishedAt:
          typeof pair.draft.publishedAt === "string"
            ? pair.draft.publishedAt
            : new Date().toISOString(),
      };
      return gateway.publishDocument({
        draftId: `drafts.${safeId}`,
        publishedId: safeId,
        document,
        ifDraftRevisionId: draftRevision,
        ...(ifPublishedRevisionId
          ? { ifPublishedRevisionId: ensureRevision(ifPublishedRevisionId) }
          : {}),
      });
    },

    async unpublishAnnouncement(id, ifPublishedRevisionId) {
      const safeId = validateId(id);
      const pair = await readPair(safeId);
      if (!pair.published) throw new Error("Annonce publiée introuvable.");
      if (pair.draft) {
        throw new Error("Un brouillon existe déjà ; sa révision doit être traitée séparément avant dépublication.");
      }
      const document = {
        ...pair.published,
        status: "draft",
      };
      return gateway.unpublishDocument({
        draftId: `drafts.${safeId}`,
        publishedId: safeId,
        document,
        ifPublishedRevisionId: ensureRevision(ifPublishedRevisionId),
      });
    },

    async archiveAnnouncement(id, ifPublishedRevisionId) {
      const safeId = validateId(id);
      const revision = ensureRevision(ifPublishedRevisionId);
      const pair = await readPair(safeId);
      if (!pair.published) throw new Error("Annonce publiée introuvable.");
      if (pair.draft) throw new Error("Un brouillon existe déjà ; traitez-le avant l'archivage.");
      if (typeof pair.published.archivedAt === "string") throw new Error("Annonce déjà archivée.");
      const updated = await gateway.patchDocument<SanityAnnouncementDocument>(safeId, { set: { archivedAt: new Date().toISOString() } }, { ifRevisionId: revision });
      return normalizeDocument(updated, "published");
    },

    async restoreAnnouncement(id, ifPublishedRevisionId) {
      const safeId = validateId(id);
      const revision = ensureRevision(ifPublishedRevisionId);
      const pair = await readPair(safeId);
      if (!pair.published) throw new Error("Annonce publiée introuvable.");
      if (pair.draft) throw new Error("Un brouillon existe déjà ; traitez-le avant la restauration.");
      if (typeof pair.published.archivedAt !== "string") throw new Error("Annonce non archivée.");
      const updated = await gateway.patchDocument<SanityAnnouncementDocument>(safeId, { unset: ["archivedAt"] }, { ifRevisionId: revision });
      return normalizeDocument(updated, "published");
    },

    async deleteAnnouncement(id, confirmation) {
      const safeId = validateId(id);
      if (!confirmation || confirmation.confirmed !== true) {
        invalid("La confirmation explicite de suppression est obligatoire.");
      }
      const pair = await readPair(safeId);
      if (!pair.draft && !pair.published) {
        throw new Error("Annonce introuvable.");
      }
      const ids: string[] = [];
      const revisions: Record<string, string> = {};
      if (pair.draft) {
        const draftId = `drafts.${safeId}`;
        ids.push(draftId);
        if (!confirmation.ifDraftRevisionId) {
          throw new Error("La révision du brouillon est obligatoire pour supprimer l'annonce.");
        }
        revisions[draftId] = ensureRevision(confirmation.ifDraftRevisionId);
      }
      if (pair.published) {
        ids.push(safeId);
        if (!confirmation.ifPublishedRevisionId) {
          throw new Error("La révision publiée est obligatoire pour supprimer l'annonce.");
        }
        revisions[safeId] = ensureRevision(confirmation.ifPublishedRevisionId);
      }
      return gateway.deleteDocuments({
        documentIds: ids,
        ifRevisionIds: revisions,
      });
    },
  };
}
