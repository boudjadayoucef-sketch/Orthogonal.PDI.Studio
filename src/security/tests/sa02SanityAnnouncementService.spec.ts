import { describe, expect, it, vi } from "vitest";
import {
  createSanityAnnouncementService,
  type AnnouncementInput,
} from "../../server/sanityAnnouncementService";
import type { SanityGateway } from "../../server/sanityClient";

const validInput: AnnouncementInput = {
  title: "Nouvelle version disponible",
  slug: "nouvelle-version-disponible",
  tag: "feature",
  content: "Une amélioration du produit est maintenant disponible.",
  author: "Équipe PD&I",
  publishedAt: "2026-12-10T10:00:00Z",
};

function doc(id: string, revision: string, overrides: Record<string, unknown> = {}) {
  return {
    _id: id,
    _rev: revision,
    _type: "announcement",
    title: "Annonce de test",
    slug: { _type: "slug", current: "annonce-de-test" },
    tag: "info",
    status: id.startsWith("drafts.") ? "draft" : "published",
    content: "Contenu éditorial suffisamment long pour les tests.",
    ...overrides,
  };
}

function createGateway(seed: Record<string, Record<string, unknown>> = {}) {
  const documents = new Map(Object.entries(seed));
  const gateway = {
    getConfigStatus: vi.fn(),
    queryPublic: vi.fn(),
    queryAdmin: vi.fn(async () => [] as Record<string, unknown>[]),
    getDocumentById: vi.fn(async (id: string) => documents.get(id) ?? null),
    createDocument: vi.fn(async (payload: Record<string, unknown>) => {
      const created = { ...payload, _rev: "rev-created" };
      documents.set(String(payload._id), created);
      return created;
    }),
    patchDocument: vi.fn(async (id: string, patch: { set?: Record<string, unknown>; unset?: string[] }) => {
      const current = documents.get(id);
      if (!current) throw new Error("missing");
      const updated = { ...current, ...(patch.set ?? {}), _rev: "rev-updated" };
      for (const key of patch.unset ?? []) delete updated[key];
      documents.set(id, updated);
      return updated;
    }),
    publishDocument: vi.fn(async () => ({
      transactionId: "tx-publish",
      documentIds: ["announcement-1"],
    })),
    unpublishDocument: vi.fn(async () => ({
      transactionId: "tx-unpublish",
      documentIds: ["announcement-1"],
    })),
    deleteDocuments: vi.fn(async () => ({
      transactionId: "tx-delete",
      documentIds: ["announcement-1"],
    })),
  };
  return {
    gateway: gateway as unknown as SanityGateway,
    mocks: gateway,
    documents,
    service: createSanityAnnouncementService(gateway as unknown as SanityGateway),
  };
}

describe("S02-B2 — service éditorial des annonces Sanity", () => {
  describe("lecture et déduplication", () => {
    it("liste les annonces, déduplique draft/published et préfère le brouillon", async () => {
      const { service, mocks } = createGateway();
      mocks.queryAdmin.mockResolvedValue([
        doc("announcement-1", "rev-published", { title: "Version publiée" }),
        doc("drafts.announcement-1", "rev-draft", { title: "Version brouillon" }),
        doc("announcement-2", "rev-2"),
      ]);

      const result = await service.listAnnouncements();

      expect(result).toHaveLength(2);
      expect(result.find((item) => item.id === "announcement-1")).toMatchObject({
        title: "Version brouillon",
        revision: "rev-draft",
        nativeState: "draft",
      });
      expect(mocks.queryAdmin).toHaveBeenCalledWith(
        '*[_type == $type] | order(_updatedAt desc)[0...100]',
        { type: "announcement" },
        { perspective: "raw" }
      );
    });

    it("retourne le brouillon prioritaire et lit les deux variantes natives", async () => {
      const { service, mocks } = createGateway({
        "drafts.announcement-1": doc("drafts.announcement-1", "rev-draft"),
        "announcement-1": doc("announcement-1", "rev-published"),
      });

      await expect(service.getAnnouncement("announcement-1")).resolves.toMatchObject({
        id: "announcement-1",
        revision: "rev-draft",
        nativeState: "draft",
      });
      expect(mocks.getDocumentById).toHaveBeenNthCalledWith(1, "drafts.announcement-1");
      expect(mocks.getDocumentById).toHaveBeenNthCalledWith(2, "announcement-1");
    });

    it("retourne null si aucune variante n'existe", async () => {
      const { service } = createGateway();
      await expect(service.getAnnouncement("missing-1")).resolves.toBeNull();
    });

    it("rejette les identifiants invalides avant toute lecture", async () => {
      const { service, mocks } = createGateway();
      await expect(service.getAnnouncement("drafts.bad-id")).rejects.toThrow(
        "Identifiant d'annonce invalide"
      );
      expect(mocks.getDocumentById).not.toHaveBeenCalled();
    });
  });

  describe("création et validation", () => {
    it("crée un brouillon natif avec les champs validés et normalise la date", async () => {
      const { service, mocks } = createGateway();
      const result = await service.createAnnouncementDraft(validInput);

      expect(result).toMatchObject({
        title: validInput.title,
        slug: validInput.slug,
        tag: "feature",
        status: "draft",
        nativeState: "draft",
        revision: "rev-created",
      });
      const payload = mocks.createDocument.mock.calls[0][0];
      expect(payload._id).toMatch(/^drafts\.[0-9a-f-]{36}$/i);
      expect(payload._type).toBe("announcement");
      expect(payload.publishedAt).toBe("2026-12-10T10:00:00.000Z");
      expect(payload.distribution).toMatchObject({ channels: ["footer"], audience: { type: "all" }, priority: "normal" });
      expect(payload.editorialMedia).toEqual({ images: [], attachments: [] });
    });

    it.each([
      ["titre trop court", { ...validInput, title: "ab" }],
      ["slug non kebab-case", { ...validInput, slug: "Bad Slug" }],
      ["tag inconnu", { ...validInput, tag: "urgent" }],
      ["contenu trop court", { ...validInput, content: "court" }],
      ["date invalide", { ...validInput, publishedAt: "pas-une-date" }],
      ["auteur vide", { ...validInput, author: "   " }],
    ])("refuse une entrée invalide (%s) sans mutation", async (_label, input) => {
      const { service, mocks } = createGateway();
      await expect(service.createAnnouncementDraft(input as AnnouncementInput)).rejects.toThrow();
      expect(mocks.createDocument).not.toHaveBeenCalled();
    });
  });

  describe("modification et contrôle de révision", () => {
    it("modifie uniquement le brouillon en transmettant la révision attendue", async () => {
      const { service, mocks } = createGateway({
        "drafts.announcement-1": doc("drafts.announcement-1", "rev-1"),
      });

      const result = await service.updateAnnouncementDraft(
        "announcement-1",
        { title: "Titre corrigé", author: null },
        "rev-1"
      );

      expect(result).toMatchObject({ title: "Titre corrigé", nativeState: "draft" });
      expect(mocks.patchDocument).toHaveBeenCalledWith(
        "drafts.announcement-1",
        { set: { title: "Titre corrigé", author: null } },
        { ifRevisionId: "rev-1" }
      );
    });

    it("exige une révision avant toute lecture ou modification", async () => {
      const { service, mocks } = createGateway({
        "drafts.announcement-1": doc("drafts.announcement-1", "rev-1"),
      });
      await expect(
        service.updateAnnouncementDraft("announcement-1", { title: "Titre corrigé" }, "")
      ).rejects.toThrow("révision Sanity valide");
      expect(mocks.getDocumentById).not.toHaveBeenCalled();
      expect(mocks.patchDocument).not.toHaveBeenCalled();
    });

    it("refuse de modifier une annonce publiée sans brouillon", async () => {
      const { service, mocks } = createGateway({
        "announcement-1": doc("announcement-1", "rev-published"),
      });
      await expect(
        service.updateAnnouncementDraft("announcement-1", { title: "Titre corrigé" }, "rev-1")
      ).rejects.toThrow("Brouillon introuvable");
      expect(mocks.patchDocument).not.toHaveBeenCalled();
    });

    it("refuse un patch vide et propage sans altération un conflit de révision", async () => {
      const conflict = Object.assign(new Error("revision conflict"), { statusCode: 409 });
      const { service, mocks } = createGateway({
        "drafts.announcement-1": doc("drafts.announcement-1", "rev-1"),
      });
      await expect(
        service.updateAnnouncementDraft("announcement-1", {}, "rev-1")
      ).rejects.toThrow("Aucun champ éditorial");
      mocks.patchDocument.mockRejectedValueOnce(conflict);
      await expect(
        service.updateAnnouncementDraft("announcement-1", { title: "Titre corrigé" }, "rev-1")
      ).rejects.toBe(conflict);
    });
  });

  describe("cycle de publication", () => {
    it("publie le brouillon avec contrôle de sa révision", async () => {
      const { service, mocks } = createGateway({
        "drafts.announcement-1": doc("drafts.announcement-1", "rev-draft"),
      });
      await expect(
        service.publishAnnouncement("announcement-1", "rev-draft")
      ).resolves.toMatchObject({ transactionId: "tx-publish" });
      expect(mocks.publishDocument).toHaveBeenCalledWith(expect.objectContaining({
        draftId: "drafts.announcement-1",
        publishedId: "announcement-1",
        ifDraftRevisionId: "rev-draft",
        document: expect.objectContaining({ status: "published" }),
      }));
    });

    it("exige la révision publiée lors du remplacement d'une version existante", async () => {
      const { service, mocks } = createGateway({
        "drafts.announcement-1": doc("drafts.announcement-1", "rev-draft"),
        "announcement-1": doc("announcement-1", "rev-published"),
      });
      await expect(
        service.publishAnnouncement("announcement-1", "rev-draft")
      ).rejects.toThrow("révision publiée est obligatoire");
      expect(mocks.publishDocument).not.toHaveBeenCalled();

      await service.publishAnnouncement("announcement-1", "rev-draft", "rev-published");
      expect(mocks.publishDocument).toHaveBeenCalledWith(expect.objectContaining({
        ifDraftRevisionId: "rev-draft",
        ifPublishedRevisionId: "rev-published",
      }));
    });

    it("dépublie uniquement une annonce publiée sans brouillon préexistant", async () => {
      const publishedOnly = createGateway({
        "announcement-1": doc("announcement-1", "rev-published"),
      });
      await expect(
        publishedOnly.service.unpublishAnnouncement("announcement-1", "rev-published")
      ).resolves.toMatchObject({ transactionId: "tx-unpublish" });
      expect(publishedOnly.mocks.unpublishDocument).toHaveBeenCalledWith(expect.objectContaining({
        draftId: "drafts.announcement-1",
        publishedId: "announcement-1",
        ifPublishedRevisionId: "rev-published",
        document: expect.objectContaining({ status: "draft" }),
      }));

      const both = createGateway({
        "drafts.announcement-1": doc("drafts.announcement-1", "rev-draft"),
        "announcement-1": doc("announcement-1", "rev-published"),
      });
      await expect(
        both.service.unpublishAnnouncement("announcement-1", "rev-published")
      ).rejects.toThrow("Un brouillon existe déjà");
      expect(both.mocks.unpublishDocument).not.toHaveBeenCalled();
    });
  });

  describe("archivage non destructif", () => {
    it("archive une annonce publiée avec contrôle de révision et conserve le document", async () => {
      const { service, mocks, documents } = createGateway({
        "announcement-1": doc("announcement-1", "rev-published"),
      });
      const result = await service.archiveAnnouncement("announcement-1", "rev-published");
      expect(result).toMatchObject({ id: "announcement-1", nativeState: "published", archivedAt: expect.any(String) });
      expect(mocks.patchDocument).toHaveBeenCalledWith(
        "announcement-1",
        { set: { archivedAt: expect.any(String) } },
        { ifRevisionId: "rev-published" }
      );
      expect(documents.has("announcement-1")).toBe(true);
    });

    it("restaure une annonce archivée sans supprimer son contenu", async () => {
      const { service, mocks, documents } = createGateway({
        "announcement-1": doc("announcement-1", "rev-archived", { archivedAt: "2026-12-15T10:00:00.000Z" }),
      });
      const result = await service.restoreAnnouncement("announcement-1", "rev-archived");
      expect(result.archivedAt).toBeUndefined();
      expect(mocks.patchDocument).toHaveBeenCalledWith(
        "announcement-1",
        { unset: ["archivedAt"] },
        { ifRevisionId: "rev-archived" }
      );
      expect(documents.has("announcement-1")).toBe(true);
    });

    it("refuse l'archivage en présence d'un brouillon ou avec une révision manquante", async () => {
      const { service, mocks } = createGateway({
        "drafts.announcement-1": doc("drafts.announcement-1", "rev-draft"),
        "announcement-1": doc("announcement-1", "rev-published"),
      });
      await expect(service.archiveAnnouncement("announcement-1", "rev-published")).rejects.toThrow("Un brouillon existe déjà");
      await expect(service.archiveAnnouncement("announcement-1", "")).rejects.toThrow("révision Sanity");
      expect(mocks.patchDocument).not.toHaveBeenCalled();
    });
  });

  describe("archivage non destructif", () => {
    it("archive une annonce publiée en conservant le document et en contrôlant la révision", async () => {
      const { service, mocks, documents } = createGateway({
        "announcement-1": doc("announcement-1", "rev-published"),
      });
      const archived = await service.archiveAnnouncement("announcement-1", "rev-published");
      expect(archived).toMatchObject({ id: "announcement-1", nativeState: "published" });
      expect(archived.archivedAt).toBeTruthy();
      expect(documents.has("announcement-1")).toBe(true);
      expect(mocks.patchDocument).toHaveBeenCalledWith(
        "announcement-1",
        { set: { archivedAt: expect.any(String) } },
        { ifRevisionId: "rev-published" }
      );
      expect(mocks.deleteDocuments).not.toHaveBeenCalled();
    });

    it("restaure une annonce archivée sans supprimer son contenu", async () => {
      const { service, mocks, documents } = createGateway({
        "announcement-1": doc("announcement-1", "rev-archived", { archivedAt: "2026-12-15T10:00:00.000Z" }),
      });
      const restored = await service.restoreAnnouncement("announcement-1", "rev-archived");
      expect(restored.archivedAt).toBeUndefined();
      expect(documents.has("announcement-1")).toBe(true);
      expect(mocks.patchDocument).toHaveBeenCalledWith(
        "announcement-1",
        { unset: ["archivedAt"] },
        { ifRevisionId: "rev-archived" }
      );
      expect(mocks.deleteDocuments).not.toHaveBeenCalled();
    });

    it("refuse archive et restauration en cas de brouillon concurrent ou de révision invalide", async () => {
      const both = createGateway({
        "drafts.announcement-1": doc("drafts.announcement-1", "rev-draft"),
        "announcement-1": doc("announcement-1", "rev-published"),
      });
      await expect(both.service.archiveAnnouncement("announcement-1", "rev-published")).rejects.toThrow("Un brouillon existe déjà");
      await expect(both.service.restoreAnnouncement("announcement-1", "rev-published")).rejects.toThrow("Un brouillon existe déjà");
      expect(both.mocks.patchDocument).not.toHaveBeenCalled();

      const archived = createGateway({
        "announcement-1": doc("announcement-1", "rev-archived", { archivedAt: "2026-12-15T10:00:00.000Z" }),
      });
      await expect(archived.service.restoreAnnouncement("announcement-1", "")).rejects.toThrow("révision Sanity valide");
      expect(archived.mocks.patchDocument).not.toHaveBeenCalled();
    });
  });

  describe("suppression protégée", () => {
    it("exige une confirmation explicite avant lecture ou suppression", async () => {
      const { service, mocks } = createGateway({
        "drafts.announcement-1": doc("drafts.announcement-1", "rev-draft"),
      });
      await expect(
        service.deleteAnnouncement("announcement-1", { confirmed: false } as never)
      ).rejects.toThrow("confirmation explicite");
      expect(mocks.getDocumentById).not.toHaveBeenCalled();
      expect(mocks.deleteDocuments).not.toHaveBeenCalled();
    });

    it("supprime draft et published avec leurs révisions distinctes", async () => {
      const { service, mocks } = createGateway({
        "drafts.announcement-1": doc("drafts.announcement-1", "rev-draft"),
        "announcement-1": doc("announcement-1", "rev-published"),
      });
      await expect(service.deleteAnnouncement("announcement-1", {
        confirmed: true,
        ifDraftRevisionId: "rev-draft",
        ifPublishedRevisionId: "rev-published",
      })).resolves.toMatchObject({ transactionId: "tx-delete" });
      expect(mocks.deleteDocuments).toHaveBeenCalledWith({
        documentIds: ["drafts.announcement-1", "announcement-1"],
        ifRevisionIds: {
          "drafts.announcement-1": "rev-draft",
          "announcement-1": "rev-published",
        },
      });
    });

    it("refuse la suppression si une révision requise manque ou si le document est absent", async () => {
      const draftOnly = createGateway({
        "drafts.announcement-1": doc("drafts.announcement-1", "rev-draft"),
      });
      await expect(draftOnly.service.deleteAnnouncement("announcement-1", {
        confirmed: true,
      })).rejects.toThrow("révision du brouillon est obligatoire");
      expect(draftOnly.mocks.deleteDocuments).not.toHaveBeenCalled();

      const empty = createGateway();
      await expect(empty.service.deleteAnnouncement("announcement-1", {
        confirmed: true,
      })).rejects.toThrow("Annonce introuvable");
      expect(empty.mocks.deleteDocuments).not.toHaveBeenCalled();
    });

    it("propage les conflits de révision de suppression sans les masquer", async () => {
      const conflict = new Error("delete revision conflict");
      const { service, mocks } = createGateway({
        "announcement-1": doc("announcement-1", "rev-published"),
      });
      mocks.deleteDocuments.mockRejectedValueOnce(conflict);
      await expect(service.deleteAnnouncement("announcement-1", {
        confirmed: true,
        ifPublishedRevisionId: "rev-published",
      })).rejects.toBe(conflict);
    });
  });

  it("n'effectue aucune opération réseau réelle : toutes les interactions passent par le gateway simulé", async () => {
    const { service, mocks } = createGateway({
      "drafts.announcement-1": doc("drafts.announcement-1", "rev-draft"),
    });
    await service.getAnnouncement("announcement-1");
    expect(mocks.getDocumentById).toHaveBeenCalled();
    expect(mocks.createDocument).not.toHaveBeenCalled();
    expect(mocks.publishDocument).not.toHaveBeenCalled();
    expect(mocks.unpublishDocument).not.toHaveBeenCalled();
    expect(mocks.deleteDocuments).not.toHaveBeenCalled();
  });
});


describe("COM-02 — médias Sanity et diffusion éditoriale", () => {
  it("résout un asset image uniquement depuis le CDN Sanity", async () => {
    const { service, mocks } = createGateway();
    mocks.queryAdmin.mockResolvedValueOnce({
      _id: "image-test-123-jpg",
      _type: "sanity.imageAsset",
      url: "https://cdn.sanity.io/images/project/production/image-test-123.jpg",
      mimeType: "image/jpeg",
      originalFilename: "visuel.jpg",
    } as unknown as Record<string, unknown>[]);
    await expect(service.resolveMediaAsset("image-test-123-jpg")).resolves.toMatchObject({
      assetId: "image-test-123-jpg",
      kind: "image",
      url: "https://cdn.sanity.io/images/project/production/image-test-123.jpg",
      filename: "visuel.jpg",
    });
    expect(mocks.queryAdmin).toHaveBeenCalledWith(
      '*[_id == $assetId && _type in ["sanity.imageAsset", "sanity.fileAsset"]][0]{_id, _type, url, mimeType, originalFilename}',
      { assetId: "image-test-123-jpg" },
      { perspective: "raw" }
    );
  });

  it("rejette les références hostiles et les URLs externes lors de la résolution média", async () => {
    const { service, mocks } = createGateway();
    await expect(service.resolveMediaAsset("../outside")).rejects.toThrow("Référence d'asset Sanity invalide");
    expect(mocks.queryAdmin).not.toHaveBeenCalled();
    mocks.queryAdmin.mockResolvedValueOnce({
      _id: "image-test-123-jpg", _type: "sanity.imageAsset",
      url: "https://attacker.example/image.jpg",
    } as unknown as Record<string, unknown>[]);
    await expect(service.resolveMediaAsset("image-test-123-jpg")).resolves.toBeNull();
  });

  it("persiste canaux, ciblage et médias dans le brouillon Sanity", async () => {
    const { service, mocks } = createGateway();
    await service.createAnnouncementDraft({
      ...validInput,
      distribution: {
        channels: ["featured", "client_notification"],
        startsAt: "2026-12-16T10:00:00.000Z",
        endsAt: "2026-12-20T10:00:00.000Z",
        audience: { type: "plans", plans: ["pro", "team"] },
        priority: "urgent",
      },
      editorialMedia: {
        images: [{ assetId: "image-hero-123-jpg", kind: "image", alt: "Visuel principal" }],
        attachments: [{ assetId: "file-spec-123-pdf", kind: "document" }],
        videoUrl: "https://youtu.be/abcdefghijk",
      },
    });
    const payload = mocks.createDocument.mock.calls[0][0];
    expect(payload.distribution).toMatchObject({
      channels: ["featured", "client_notification"],
      audience: { type: "plans", plans: ["pro", "team"] },
      priority: "urgent",
    });
    expect(payload.editorialMedia).toMatchObject({
      images: [{ assetId: "image-hero-123-jpg", kind: "image" }],
      attachments: [{ assetId: "file-spec-123-pdf", kind: "document" }],
      videoUrl: "https://youtu.be/abcdefghijk",
    });
  });
});

describe("S02-B3 — lecture publique des annonces Sanity", () => {
  it("ne retourne que les documents publiés via la perspective publique", async () => {
    const { service, mocks } = createGateway();
    mocks.queryPublic.mockResolvedValue([
      doc("announcement-1", "rev-published", {
        status: "published",
        publishedAt: "2026-12-10T10:00:00.000Z",
      }),
    ]);
    await expect(service.listPublishedAnnouncements()).resolves.toMatchObject([
      {
        id: "announcement-1",
        status: "published",
        nativeState: "published",
        title: "Annonce de test",
      },
    ]);
    expect(mocks.queryPublic).toHaveBeenCalledWith(
      '*[_type == $type && status == "published" && defined(publishedAt) && !defined(archivedAt)] | order(publishedAt desc)[0...20]',
      { type: "announcement" }
    );
  });

  it("ne retourne aucun document si le dataset public est vide", async () => {
    const { service, mocks } = createGateway();
    mocks.queryPublic.mockResolvedValue([]);
    await expect(service.listPublishedAnnouncements()).resolves.toEqual([]);
  });
});
