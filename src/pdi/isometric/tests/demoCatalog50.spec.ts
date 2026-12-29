import { describe, expect, it } from "vitest";
import {
  PDI_DEMO_CATEGORIES,
  PDI_DEMO_PLANS_50,
  generateDemoPlanById,
  getDemoPlansByCategory,
} from "../demo/pdiDemoCatalog50";
import { validateProjectGraph } from "../core/IsoTopologyGraph";
import { FITTING_LABELS } from "../types/isoGraphTypes";
import { PDI_INTERNATIONAL_PIPING_CATALOG } from "../../catalog/trouvayCauvinCatalog";

describe("Catalogue des 50 plans démo isométriques (PD&I Studio)", () => {
  it("contient exactement 50 plans uniques répartis sur les 7 sous-groupes", () => {
    expect(PDI_DEMO_CATEGORIES.length).toBe(7);
    expect(PDI_DEMO_PLANS_50.length).toBe(50);

    const ids = new Set(PDI_DEMO_PLANS_50.map((p) => p.id));
    const codes = new Set(PDI_DEMO_PLANS_50.map((p) => p.code));
    const titles = new Set(PDI_DEMO_PLANS_50.map((p) => p.title));
    expect(ids.size).toBe(50);
    expect(codes.size).toBe(50);
    expect(titles.size).toBe(50);

    const totalByCat = PDI_DEMO_CATEGORIES.reduce(
      (sum, cat) => sum + getDemoPlansByCategory(cat.id).length,
      0
    );
    expect(totalByCat).toBe(50);
    for (const cat of PDI_DEMO_CATEGORIES) {
      expect(getDemoPlansByCategory(cat.id).length).toBeGreaterThanOrEqual(6);
    }
  });

  it("génère chaque plan sans erreur de graphe ni référence cassée", () => {
    for (const descriptor of PDI_DEMO_PLANS_50) {
      const demo = generateDemoPlanById(descriptor.id);
      expect(demo, `Plan introuvable : ${descriptor.id}`).not.toBeNull();
      if (!demo) continue;

      const nodeIds = new Set(demo.nodes.map((n) => n.id));
      const segIds = new Set(demo.segments.map((s) => s.id));
      const lineIds = new Set(demo.lines.map((l) => l.id));

      expect(nodeIds.size).toBe(demo.nodes.length);
      expect(segIds.size).toBe(demo.segments.length);
      expect(lineIds.size).toBe(demo.lines.length);
      expect(demo.nodes.length).toBeGreaterThanOrEqual(4);
      expect(demo.segments.length).toBeGreaterThanOrEqual(3);
      expect(demo.lines.length).toBeGreaterThanOrEqual(1);
      expect(demo.supports.length).toBeGreaterThanOrEqual(3);
      expect(demo.dimensions.length).toBeGreaterThanOrEqual(1);
      expect(demo.cad2dEntities.length).toBeGreaterThanOrEqual(1);
      expect(demo.envelopeActive).toBe(true);
      expect(demo.envelopePreset).toBe("custom");
      expect(demo.envelopeLength).toBeGreaterThan(0);
      expect(demo.envelopeWidth).toBeGreaterThan(0);
      expect(demo.envelopeHeight).toBeGreaterThan(0);

      for (const seg of demo.segments) {
        expect(nodeIds.has(seg.fromNodeId), `${descriptor.code}: fromNodeId absent`).toBe(true);
        expect(nodeIds.has(seg.toNodeId), `${descriptor.code}: toNodeId absent`).toBe(true);
        expect(lineIds.has(seg.lineId), `${descriptor.code}: lineId absent`).toBe(true);
        expect(seg.length).toBeGreaterThan(0);
      }

      for (const sup of demo.supports) {
        expect(segIds.has(sup.segmentId), `${descriptor.code}: support segmentId absent`).toBe(true);
        expect(
          Number.isFinite(sup.worldPos.x) &&
            Number.isFinite(sup.worldPos.y) &&
            Number.isFinite(sup.worldPos.z)
        ).toBe(true);
      }

      for (const dim of demo.dimensions) {
        expect(nodeIds.has(dim.a.nodeId), `${descriptor.code}: dim.a nodeId absent`).toBe(true);
        expect(nodeIds.has(dim.b.nodeId), `${descriptor.code}: dim.b nodeId absent`).toBe(true);
      }

      const issues = validateProjectGraph(demo.nodes, demo.segments, demo.lines);
      const blockingErrors = issues.filter((i) => i.severity === "error");
      expect(
        blockingErrors,
        `${descriptor.code} (${descriptor.title}) possède des erreurs de graphe: ${JSON.stringify(blockingErrors)}`
      ).toEqual([]);
    }
  });

  it("couvre tous les supports MSS SP-58, fondations GC, orientations X/Y/Z, DN, pressions et normes", () => {
    const mssTypes = new Set<string>();
    const foundations = new Set<string>();
    const norms = new Set<string>();
    const segTypes = new Set<string>();
    let minDn = Infinity;
    let maxDn = -Infinity;
    let minPressure = Infinity;
    let maxPressure = -Infinity;
    let hasDx = false;
    let hasDy = false;
    let hasDz = false;

    for (const descriptor of PDI_DEMO_PLANS_50) {
      norms.add(descriptor.norm);
      const demo = generateDemoPlanById(descriptor.id)!;
      minPressure = Math.min(minPressure, demo.pressDesign);
      maxPressure = Math.max(maxPressure, demo.pressDesign);

      const nodeById = new Map(demo.nodes.map((n) => [n.id, n]));
      for (const seg of demo.segments) {
        segTypes.add(seg.type);
        minDn = Math.min(minDn, seg.dn);
        maxDn = Math.max(maxDn, seg.dn);
        const a = nodeById.get(seg.fromNodeId)!;
        const b = nodeById.get(seg.toNodeId)!;
        if (Math.abs(b.x - a.x) > 0.1) hasDx = true;
        if (Math.abs(b.y - a.y) > 0.1) hasDy = true;
        if (Math.abs(b.z - a.z) > 0.1) hasDz = true;
      }

      for (const sup of demo.supports) {
        mssTypes.add(sup.type);
        if (sup.civilSpec?.foundationType) {
          foundations.add(sup.civilSpec.foundationType);
        }
      }
    }

    for (const expectedMss of [
      "mss_type_1",
      "mss_type_8",
      "mss_type_26",
      "mss_type_35",
      "mss_type_39",
      "mss_type_51",
      "mss_type_57",
    ]) {
      expect(mssTypes.has(expectedMss), `MSS manquant : ${expectedMss}`).toBe(true);
    }

    for (const expectedFoundation of [
      "dalle_existante",
      "massif_isole",
      "corbeau_ba",
      "structure_metallique",
    ]) {
      expect(foundations.has(expectedFoundation), `Fondation GC manquante : ${expectedFoundation}`).toBe(true);
    }

    expect(hasDx).toBe(true);
    expect(hasDy).toBe(true);
    expect(hasDz).toBe(true);
    expect(segTypes.has("riser")).toBe(true);
    expect(minDn).toBeLessThanOrEqual(25);
    expect(maxDn).toBeGreaterThanOrEqual(700);
    expect(minPressure).toBeLessThanOrEqual(10);
    expect(maxPressure).toBeGreaterThanOrEqual(350);

    const normsJoined = Array.from(norms).join(" | ");
    expect(normsJoined).toContain("ASME B31.3");
    expect(normsJoined).toContain("ASME B31.12");
    expect(normsJoined).toContain("ASME B31.8");
    expect(normsJoined).toContain("ASME B31.4");
    expect(normsJoined).toContain("EN 13480");
    expect(normsJoined).toContain("NFPA");
  });

  it("retourne null pour un identifiant inexistant", () => {
    expect(generateDemoPlanById("inexistant_999")).toBeNull();
  });

  it("synchronise tous les éléments des 50 démos avec la bibliothèque sans anomalie de branchement", () => {
    const usedTypes = new Set<string>();
    const newFive = [
      "filtre_y",
      "lunette_isolement",
      "compensateur_dilatation",
      "thermometre",
      "debitmetre",
    ];

    for (const descriptor of PDI_DEMO_PLANS_50) {
      const demo = generateDemoPlanById(descriptor.id)!;

      const issues = validateProjectGraph(demo.nodes, demo.segments, demo.lines);
      const dnWarnings = issues.filter((i) => i.code === "DN_MISMATCH");
      expect(
        dnWarnings,
        `${descriptor.code} contient des DN_MISMATCH: ${JSON.stringify(dnWarnings)}`
      ).toEqual([]);

      for (const node of demo.nodes) {
        if (node.type === "tee") {
          expect(node.equipmentType, `${descriptor.code}: noeud tee sans equipmentType`).toBeTruthy();
        }
        if (node.equipmentType) {
          usedTypes.add(node.equipmentType);
          expect(node.equipmentType in FITTING_LABELS, `Label manquant: ${node.equipmentType}`).toBe(true);
          expect(
            node.equipmentType in PDI_INTERNATIONAL_PIPING_CATALOG,
            `Catalogue manquant: ${node.equipmentType}`
          ).toBe(true);
        }
      }

      for (const seg of demo.segments) {
        for (const f of seg.fittings || []) {
          usedTypes.add(f.type);
          expect(f.localPosition, `${descriptor.code}/${f.id}: localPosition hors [0,1]`).toBeGreaterThanOrEqual(0);
          expect(f.localPosition, `${descriptor.code}/${f.id}: localPosition hors [0,1]`).toBeLessThanOrEqual(1);
          expect(f.cumulativePosition ?? 0).toBeGreaterThanOrEqual(0);
          expect(f.type in FITTING_LABELS, `Label manquant: ${f.type}`).toBe(true);
          expect(f.type in PDI_INTERNATIONAL_PIPING_CATALOG, `Catalogue manquant: ${f.type}`).toBe(true);
        }
      }

      for (const ent of demo.cad2dEntities) {
        const src = (ent.metadata as Record<string, unknown> | undefined)?.source;
        if (src === "demo_civil_envelope" || src === "demo_foundation_pad") {
          expect(
            (ent.metadata as Record<string, unknown> | undefined)?.nonBlocking,
            `${descriptor.code}/${ent.id}: enveloppe GC bloquante`
          ).toBe(true);
        }
      }
    }

    for (const type of newFive) {
      expect(type in FITTING_LABELS, `Nouveau label manquant: ${type}`).toBe(true);
      expect(type in PDI_INTERNATIONAL_PIPING_CATALOG, `Nouveau catalogue manquant: ${type}`).toBe(true);
      expect(usedTypes.has(type), `Nouveau composant non illustré dans les démos: ${type}`).toBe(true);
    }
  });
});
