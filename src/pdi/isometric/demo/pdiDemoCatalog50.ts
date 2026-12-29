/**
 * ORTHOGONAL - ENG · PIPING DESIGN & ISOMETRICS (PD&I)
 * COPYRIGHT (C) 2026 ORTHOGONAL - ENG. ALL RIGHTS RESERVED.
 * BIBLIOTHÈQUE DE 50 PLANS ISOMÉTRIQUES DE DÉMONSTRATION INDUSTRIELLE
 *
 * Couvre :
 * - 7 sous-groupes métiers : Oil & Gaz, Hydrogène (ASME B31.12), Procédés (ASME B31.3),
 *   Hydraulique & Eau, Génie Civil / Chambres & Volumes, Racks Denses Multi-Niveaux,
 *   Réductions / Vannes & MSS SP-58.
 * - Orientations multiples : colonnes verticales (risers), boucles/lyres horizontales,
 *   décrochés et changements d'axes X, Y, Z, nappes parallèles multi-niveaux.
 * - Réseaux simples et denses, DN25 à DN700, PN10 à Class 2500, 4 à 700 bar.
 * - Tous les 7 supports MSS SP-58 (Type 1, 8, 26, 35, 39, 51, 57) et 4 fondations GC.
 * - Enveloppes / chambres / volumes 3D dédiés et fonds de plan CAD 2D structurels.
 */

import {
  DIAMETER_BY_DN,
  FITTING_LABELS,
  type Cad2dEntity,
  type Cad2dLayer,
  type IsoDimension,
  type IsoFitting,
  type IsoFittingType,
  type IsoNode,
  type IsoNodeType,
  type IsoSegment,
  type PipingLine,
} from "../types/isoGraphTypes";
import {
  calculateBasePlateWeight,
  calculateConcreteVolume,
  createDefaultCivilSpecForDn,
  type CivilEngineeringSpec,
  type IsoPipingSupport,
  type MssSupportCode,
} from "../supports/pdiMssSupportEngine";
import type { NewDemoData } from "./pdiNewDemos";
import { normalizedGraphPorts } from "../core/IsoTopologyGraph";

export type DemoPlanCategoryId =
  | "oil_gas"
  | "hydrogen_b3112"
  | "process_b313"
  | "hydraulic_water"
  | "civil_chambers"
  | "dense_racks"
  | "reductions_valves";

export interface DemoPlanCategory {
  id: DemoPlanCategoryId;
  label: string;
  shortLabel: string;
  norm: string;
  accentColor: string;
  description: string;
}

export interface DemoPlanDescriptor {
  id: string;
  code: string;
  title: string;
  subtitle: string;
  categoryId: DemoPlanCategoryId;
  norm: string;
  sector: string;
  complexity: "simple" | "intermediaire" | "dense";
  orientationSummary: string;
  dnRange: string;
  pressureClass: string;
  designPressureBar: number;
  material: string;
  envelopePreset: string;
  tags: string[];
  build: () => NewDemoData;
}

export const PDI_DEMO_CATEGORIES: DemoPlanCategory[] = [
  {
    id: "oil_gas",
    label: "Oil & Gaz / Pipelines",
    shortLabel: "Oil & Gaz",
    norm: "ASME B31.8 / B31.4",
    accentColor: "#F59E0B",
    description: "Gares racleurs, manifolds puits, séparation, compression, torchère et boucles pipeline.",
  },
  {
    id: "hydrogen_b3112",
    label: "Hydrogène — ASME B31.12",
    shortLabel: "Hydrogène",
    norm: "ASME B31.12",
    accentColor: "#22D3EE",
    description: "Réseaux H2 haute pression 350/700 bar, électrolyseur PEM, purge N2 et stockage.",
  },
  {
    id: "process_b313",
    label: "Procédés — ASME B31.3",
    shortLabel: "Procédés B31.3",
    norm: "ASME B31.3",
    accentColor: "#A78BFA",
    description: "Colonnes, échangeurs, vapeur HP, lignes acides inox 316L, utilités et réacteurs.",
  },
  {
    id: "hydraulic_water",
    label: "Hydraulique, Eau & Incendie",
    shortLabel: "Hydraulique",
    norm: "NFPA / EN 13480",
    accentColor: "#38BDF8",
    description: "Pompage incendie, eau glacée, refroidissement, filtration, osmose et drainage.",
  },
  {
    id: "civil_chambers",
    label: "Génie Civil, Chambres & Volumes",
    shortLabel: "Génie Civil",
    norm: "EN 1992-4 / ACI 318",
    accentColor: "#34D399",
    description: "Chambres de vanne, locaux confinés, fosses, caniveaux, corbeaux BA et radiers.",
  },
  {
    id: "dense_racks",
    label: "Racks Denses & Multi-Niveaux",
    shortLabel: "Racks Denses",
    norm: "ASME B31.3 / MSS SP-58",
    accentColor: "#FB923C",
    description: "Pipe-racks 3 niveaux, lyres de dilatation, risers verticaux et carrefours X/Y/Z.",
  },
  {
    id: "reductions_valves",
    label: "Réductions, Vannes & MSS SP-58",
    shortLabel: "Vannes & MSS",
    norm: "API 6D / MSS SP-58",
    accentColor: "#F472B6",
    description: "Réductions concentriques/excentriques, régulation, PSV, instrumentation et brides.",
  },
];

type Vec3 = [number, number, number];
type TopologyPattern =
  | "l_bend_xyz"
  | "vertical_column"
  | "horizontal_loop"
  | "expansion_lyre"
  | "parallel_manifold"
  | "bypass_station"
  | "tier_rack_dense"
  | "chamber_cross_wall"
  | "branch_tree"
  | "step_reduction_line"
  | "double_loop_3d"
  | "u_shaft_riser";

interface DemoSpec {
  id: string;
  code: string;
  title: string;
  subtitle: string;
  categoryId: DemoPlanCategoryId;
  norm: string;
  sector: string;
  complexity: "simple" | "intermediaire" | "dense";
  orientationSummary: string;
  wilaya: string;
  pressDesign: number;
  tempC: number;
  dnPrimary: number;
  dnSecondary?: number;
  dnBranch?: number;
  pressureClass: string;
  schedule: string;
  material: string;
  service: string;
  serviceCode: string;
  color: string;
  secondaryColor?: string;
  pattern: TopologyPattern;
  fittingsMain: IsoFittingType[];
  fittingsAlt?: IsoFittingType[];
  supports: MssSupportCode[];
  foundationType: CivilEngineeringSpec["foundationType"];
  steelGrade?: CivilEngineeringSpec["steelGrade"];
  envelope: { length: number; width: number; height: number; x: number; y: number; z: number; label: string };
  scale?: number;
  extraLines?: number;
  tags?: string[];
  slopePercent?: number;
}

const DEFAULT_LAYERS = (accent: string): Cad2dLayer[] => [
  { id: "axes_tuyauterie", name: "Axes & Lignes", color: accent, visible: true, locked: false },
  { id: "genie_civil", name: "Génie Civil & Chambres", color: "#64748B", visible: true, locked: false },
  { id: "annotations", name: "Annotations & Repères", color: "#94A3B8", visible: true, locked: false },
];

function npsForDn(dn: number): string {
  return DIAMETER_BY_DN[dn]?.inch || `${Math.max(1, Math.round(dn / 25))}"`;
}

function makeCivilSpec(
  dn: number,
  foundationType: CivilEngineeringSpec["foundationType"],
  steelGrade: CivilEngineeringSpec["steelGrade"] = "S355JR",
  idx = 0
): CivilEngineeringSpec {
  const base = createDefaultCivilSpecForDn(dn);
  const bump = idx % 2 === 0 ? 0 : 0.1;
  const fL = Number((base.foundationLengthM + bump).toFixed(2));
  const fW = Number((base.foundationWidthM + bump).toFixed(2));
  const fH = Number((foundationType === "dalle_existante" ? 0.25 : base.foundationHeightM + (foundationType === "corbeau_ba" ? 0.15 : 0)).toFixed(2));
  return {
    ...base,
    steelGrade,
    foundationType,
    foundationLengthM: fL,
    foundationWidthM: fW,
    foundationHeightM: fH,
    calculatedPlateWeightKg: calculateBasePlateWeight(
      base.basePlateLengthMm,
      base.basePlateWidthMm,
      base.basePlateThicknessMm
    ),
    calculatedConcreteVolumeM3: calculateConcreteVolume(fL, fW, fH),
    concreteGrade: foundationType === "structure_metallique" ? "C25/30" : "C30/37",
    anchorType:
      foundationType === "dalle_existante"
        ? "mechanical_expansion"
        : foundationType === "corbeau_ba"
          ? "cast_in_place_j_bolt"
          : "chemical_threaded_rod",
  };
}

function dist3(a: Vec3, b: Vec3): number {
  return Math.max(0.2, Number(Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]).toFixed(2)));
}

function classifySegType(a: Vec3, b: Vec3, isBranch = false): IsoSegment["type"] {
  if (isBranch) return "branch";
  const dz = Math.abs(b[2] - a[2]);
  const dxy = Math.hypot(b[0] - a[0], b[1] - a[1]);
  if (dz > dxy * 1.1) return "riser";
  return "straight";
}

function buildPlanFromSpec(spec: DemoSpec): NewDemoData {
  const s = spec.scale ?? 1;
  const nodes: IsoNode[] = [];
  const segments: IsoSegment[] = [];
  const supports: IsoPipingSupport[] = [];
  const dimensions: IsoDimension[] = [];
  const lines: PipingLine[] = [];

  const dn1 = spec.dnPrimary;
  const dn2 = spec.dnSecondary ?? Math.max(25, dn1 === 700 ? 600 : dn1 >= 300 ? dn1 - 100 : dn1 >= 100 ? dn1 - 25 : dn1);
  const dnB = spec.dnBranch ?? Math.max(25, Math.min(dn2, Math.round(dn1 * 0.5 / 25) * 25 || 25));

  const mainLineId = `${spec.id}_L1`;
  lines.push({
    id: mainLineId,
    lineNumber: `${spec.code}-${spec.serviceCode}-${dn1}-${spec.pressureClass.replace(/\s+/g, "")}`,
    service: spec.service,
    dn: dn1,
    nps: npsForDn(dn1),
    material: spec.material,
    pressureClass: spec.pressureClass,
    schedule: spec.schedule,
    designPressure: spec.pressDesign,
    designTemperature: spec.tempC,
    color: spec.color,
  });

  const makeLine = (idx: number, dn: number, suffix: string, color: string): string => {
    const id = `${spec.id}_L${idx}`;
    lines.push({
      id,
      lineNumber: `${spec.code}-${spec.serviceCode}${suffix}-${dn}-${spec.pressureClass.replace(/\s+/g, "")}`,
      service: `${spec.service} (${suffix})`,
      dn,
      nps: npsForDn(dn),
      material: spec.material,
      pressureClass: spec.pressureClass,
      schedule: spec.schedule,
      designPressure: spec.pressDesign,
      designTemperature: spec.tempC,
      color,
    });
    return id;
  };

  let nIdx = 1;
  let segIdx = 1;
  let fitIdx = 1;

  const addNode = (name: string, pos: Vec3, type: IsoNodeType = "normal", lineId = mainLineId, dn = dn1): IsoNode => {
    const n: IsoNode = {
      id: `${spec.id}_n${String(nIdx++).padStart(2, "0")}`,
      name,
      x: Number(pos[0].toFixed(2)),
      y: Number(pos[1].toFixed(2)),
      z: Number(pos[2].toFixed(2)),
      type,
      lineId,
      dn,
      pn: spec.pressureClass,
      material: spec.material,
      schedule: spec.schedule,
      designPressureBar: spec.pressDesign,
      designTemperatureC: spec.tempC,
      service: spec.serviceCode,
    };
    nodes.push(n);
    return n;
  };

  const makeFittingAt = (type: IsoFittingType, localRatio: number, cumulativeM: number, dn: number): IsoFitting => ({
    id: `${spec.id}_f${String(fitIdx++).padStart(2, "0")}`,
    type,
    label: `${FITTING_LABELS[type]} DN${dn}`,
    localPosition: Number(Math.max(0.08, Math.min(0.92, localRatio)).toFixed(3)),
    cumulativePosition: Number(cumulativeM.toFixed(2)),
    dn,
    pn: spec.pressureClass,
    material: spec.material,
    schedule: spec.schedule,
  });

  const connect = (
    from: IsoNode,
    to: IsoNode,
    dn: number,
    lineId: string,
    fittingTypes: IsoFittingType[] = [],
    options?: { isBranch?: boolean; color?: string; reducedDn?: number; note?: string }
  ): IsoSegment => {
    const a: Vec3 = [from.x, from.y, from.z];
    const b: Vec3 = [to.x, to.y, to.z];
    const len = dist3(a, b);
    const fittings: IsoFitting[] = fittingTypes.map((ft, i) => {
      const ratio = (i + 1) / (fittingTypes.length + 1);
      return makeFittingAt(ft, ratio, len * ratio, dn);
    });
    const seg: IsoSegment = {
      id: `${spec.id}_s${String(segIdx++).padStart(2, "0")}`,
      fromNodeId: from.id,
      toNodeId: to.id,
      dn,
      reducedDn: options?.reducedDn,
      pn: spec.pressureClass,
      pressureClass: spec.pressureClass,
      material: spec.material,
      schedule: spec.schedule,
      length: len,
      type: classifySegType(a, b, options?.isBranch),
      fittings,
      lineId,
      color: options?.color,
      service: spec.serviceCode,
      designPressureBar: spec.pressDesign,
      designTemperatureC: spec.tempC,
      slopePercent: spec.slopePercent,
      slopeDirection: spec.slopePercent ? "down" : undefined,
      notes: options?.note ?? `${spec.norm} · ${spec.pressureClass}`,
    };
    segments.push(seg);
    return seg;
  };

  const altFittings: IsoFittingType[] = spec.fittingsAlt && spec.fittingsAlt.length ? spec.fittingsAlt : ["coude_90", "vanne_opercule"];
  const altColor = spec.secondaryColor || "#94A3B8";

  const addChain = (
    pts: Array<{ name: string; pos: Vec3; type?: IsoNodeType }>,
    dn: number,
    lineId: string,
    fitPool: IsoFittingType[],
    color?: string
  ): IsoNode[] => {
    const created = pts.map((p) => addNode(p.name, p.pos, p.type || "normal", lineId, dn));
    for (let i = 0; i < created.length - 1; i++) {
      const f1 = fitPool[i % fitPool.length];
      const f2 = fitPool[(i + 1) % fitPool.length];
      const segFits = i % 2 === 0 ? [f1, f2] : [f1];
      connect(created[i], created[i + 1], dn, lineId, segFits, { color });
    }
    return created;
  };

  // Construction de géométries 3D réellement variées selon la topologie
  switch (spec.pattern) {
    case "l_bend_xyz": {
      const pts: Array<{ name: string; pos: Vec3; type?: IsoNodeType }> = [
        { name: `Entrée ${spec.serviceCode} DN${dn1}`, pos: [0, 0, 0.8 * s], type: "entree_poste" },
        { name: "Changement axe X→Y", pos: [3.2 * s, 0, 0.8 * s] },
        { name: "Pied colonne montante Z+", pos: [3.2 * s, 2.4 * s, 0.8 * s] },
        { name: "Tête colonne Z+2.8", pos: [3.2 * s, 2.4 * s, 3.2 * s] },
        { name: "Coude direction X+", pos: [6.0 * s, 2.4 * s, 3.2 * s] },
        { name: `Sortie ${spec.serviceCode}`, pos: [6.0 * s, 4.2 * s, 2.2 * s], type: "sortie_poste" },
      ];
      addChain(pts, dn1, mainLineId, spec.fittingsMain, spec.color);
      break;
    }

    case "vertical_column": {
      const l2 = makeLine(2, dn2, "R2", altColor);
      const colPts: Array<{ name: string; pos: Vec3; type?: IsoNodeType }> = [
        { name: "Alimentation pied colonne", pos: [0, 0, 0.6], type: "entree_poste" },
        { name: "Coude entrée colonne", pos: [1.8 * s, 0, 0.6] },
        { name: "Colonne Niveau +2m", pos: [1.8 * s, 0, 2.4 * s] },
        { name: "Té prise intermédiaire", pos: [1.8 * s, 0, 4.4 * s], type: "tee" },
        { name: "Colonne Sommet +6.5m", pos: [1.8 * s, 0, 6.2 * s] },
        { name: "Retour tête colonne", pos: [4.2 * s, 0, 6.2 * s] },
        { name: "Descente collecte", pos: [4.2 * s, 1.8 * s, 6.2 * s] },
        { name: "Sortie tête / condenseur", pos: [4.2 * s, 1.8 * s, 2.6 * s], type: "sortie_poste" },
      ];
      const mainNodes = addChain(colPts, dn1, mainLineId, spec.fittingsMain, spec.color);
      mainNodes[3].equipmentType = dn2 < dn1 ? "te_reduit" : "te_egal";
      mainNodes[3].equipmentLabel = FITTING_LABELS[mainNodes[3].equipmentType];
      mainNodes[3].runDn = dn1;
      mainNodes[3].branchDn = dn2;
      const b1 = addNode("Dérivation plateau DN" + dn2, [1.8 * s, 2.2 * s, 4.4 * s], "piquage", l2, dn2);
      b1.equipmentType = "weldolet";
      b1.equipmentLabel = FITTING_LABELS.weldolet;
      const b2 = addNode("Descente plateau", [1.8 * s, 2.2 * s, 1.6 * s], "normal", l2, dn2);
      const b3 = addNode("Sortie plateau", [3.8 * s, 2.2 * s, 1.6 * s], "sortie_poste", l2, dn2);
      connect(mainNodes[3], b1, dn2, l2, [altFittings[0], "vanne_opercule"], { isBranch: true, color: altColor });
      connect(b1, b2, dn2, l2, ["coude_90"], { color: altColor });
      connect(b2, b3, dn2, l2, ["bride_wn", "manometre"], { color: altColor });
      break;
    }

    case "horizontal_loop": {
      const pts: Array<{ name: string; pos: Vec3; type?: IsoNodeType }> = [
        { name: "Arrivée boucle", pos: [0, 0, 1.2 * s], type: "entree_poste" },
        { name: "Branche Sud-Est", pos: [3.0 * s, 0, 1.2 * s] },
        { name: "Angle boucle Est", pos: [6.0 * s, 0, 1.2 * s] },
        { name: "Traverse Nord", pos: [6.0 * s, 3.6 * s, 1.2 * s] },
        { name: "Collecteur Nord", pos: [2.8 * s, 3.6 * s, 1.2 * s], type: "tee" },
        { name: "Angle Ouest", pos: [0.4 * s, 3.6 * s, 1.2 * s] },
        { name: "Bouclage retour", pos: [0.4 * s, 1.6 * s, 1.2 * s] },
        { name: "Sortie boucle", pos: [3.0 * s, 1.6 * s, 1.2 * s], type: "sortie_poste" },
      ];
      const loopNodes = addChain(pts, dn1, mainLineId, spec.fittingsMain, spec.color);
      loopNodes[4].equipmentType = dnB < dn1 ? "te_reduit" : "te_egal";
      loopNodes[4].equipmentLabel = FITTING_LABELS[loopNodes[4].equipmentType];
      loopNodes[4].runDn = dn1;
      loopNodes[4].branchDn = dnB;
      const l2 = makeLine(2, dnB, "B1", altColor);
      const br = addNode("Purge / Départ dérivé", [2.8 * s, 5.2 * s, 0.8 * s], "sortie_poste", l2, dnB);
      connect(loopNodes[4], br, dnB, l2, ["purge"], { isBranch: true, color: altColor });
      break;
    }

    case "expansion_lyre": {
      const pts: Array<{ name: string; pos: Vec3; type?: IsoNodeType }> = [
        { name: "Ancrage Ouest (Fixe)", pos: [0, 0, 2.2 * s], type: "entree_poste" },
        { name: "Guide approche lyre", pos: [2.2 * s, 0, 2.2 * s] },
        { name: "Montée lyre A", pos: [2.2 * s, 0, 4.4 * s] },
        { name: "Déport latéral Y+", pos: [2.2 * s, 1.8 * s, 4.4 * s] },
        { name: "Chapeau lyre", pos: [5.4 * s, 1.8 * s, 4.4 * s] },
        { name: "Retour latéral Y-", pos: [5.4 * s, 0, 4.4 * s] },
        { name: "Descente lyre B", pos: [5.4 * s, 0, 2.2 * s] },
        { name: "Ancrage Est (Fixe)", pos: [8.0 * s, 0, 2.2 * s], type: "sortie_poste" },
      ];
      addChain(pts, dn1, mainLineId, spec.fittingsMain, spec.color);
      if (spec.extraLines && spec.extraLines >= 2) {
        const l2 = makeLine(2, dn2, "RET", altColor);
        const pts2: Array<{ name: string; pos: Vec3; type?: IsoNodeType }> = [
          { name: "Retour Ouest", pos: [0, 2.4 * s, 1.8 * s], type: "entree_poste" },
          { name: "Entrée lyre retour", pos: [2.8 * s, 2.4 * s, 1.8 * s] },
          { name: "Tête lyre retour", pos: [2.8 * s, 3.8 * s, 1.8 * s] },
          { name: "Sommet lyre retour", pos: [5.0 * s, 3.8 * s, 1.8 * s] },
          { name: "Descente lyre retour", pos: [5.0 * s, 2.4 * s, 1.8 * s] },
          { name: "Sortie retour Est", pos: [8.0 * s, 2.4 * s, 1.8 * s], type: "sortie_poste" },
        ];
        addChain(pts2, dn2, l2, altFittings, altColor);
      }
      break;
    }

    case "parallel_manifold": {
      const count = spec.extraLines ?? 3;
      const headerIn = addNode("Collecteur Entrée A", [0, 0, 1.2 * s], "entree_poste", mainLineId, dn1);
      const headerOut = addNode("Collecteur Sortie B", [6.2 * s, 0, 1.2 * s], "sortie_poste", mainLineId, dn1);
      const prevIn: IsoNode[] = [headerIn];
      const prevOut: IsoNode[] = [headerOut];
      const palette = [spec.color, altColor, "#10B981", "#F59E0B", "#EC4899"];
      for (let i = 0; i < count; i++) {
        const y = (i + 1) * 1.4 * s;
        const z = (1.2 + (i % 2) * 0.6) * s;
        const lid = i === 0 ? mainLineId : makeLine(i + 1, i === 0 ? dn1 : dn2, `F${i + 1}`, palette[i % palette.length]);
        const lineDn = i === 0 ? dn1 : dn2;
        const hIn = addNode(`Té entrée file ${i + 1}`, [0, y, 1.2 * s], "tee", mainLineId, dn1);
        const hOut = addNode(`Té sortie file ${i + 1}`, [6.2 * s, y, 1.2 * s], "tee", mainLineId, dn1);
        const teeKind: IsoFittingType = lineDn < dn1 ? "te_reduit" : "te_egal";
        hIn.equipmentType = teeKind;
        hIn.equipmentLabel = FITTING_LABELS[teeKind];
        hIn.runDn = dn1;
        hIn.branchDn = lineDn;
        hOut.equipmentType = teeKind;
        hOut.equipmentLabel = FITTING_LABELS[teeKind];
        hOut.runDn = dn1;
        hOut.branchDn = lineDn;
        const m1 = addNode(`File ${i + 1} amont`, [1.4 * s, y, z], "normal", lid, lineDn);
        const m2 = addNode(`File ${i + 1} équipement`, [4.8 * s, y, z], "normal", lid, lineDn);

        connect(prevIn[prevIn.length - 1], hIn, dn1, mainLineId, ["te_egal"], { color: spec.color });
        connect(prevOut[prevOut.length - 1], hOut, dn1, mainLineId, ["te_egal"], { color: spec.color });
        connect(hIn, m1, lineDn, lid, ["vanne_passage_total", "bride_wn"], { isBranch: true, color: palette[i % palette.length] });
        connect(m1, m2, lineDn, lid, [spec.fittingsMain[i % spec.fittingsMain.length], altFittings[i % altFittings.length]], { color: palette[i % palette.length] });
        connect(m2, hOut, lineDn, lid, ["clapet", "vanne_opercule"], { isBranch: true, color: palette[i % palette.length] });
        prevIn.push(hIn);
        prevOut.push(hOut);
      }
      break;
    }

    case "bypass_station": {
      const a = addNode("Entrée station", [0, 0, 1.4 * s], "entree_poste", mainLineId, dn1);
      const b = addNode("Té amont bypass", [1.8 * s, 0, 1.4 * s], "tee", mainLineId, dn1);
      b.equipmentType = dnB < dn1 ? "te_reduit" : "te_egal";
      b.equipmentLabel = FITTING_LABELS[b.equipmentType];
      b.runDn = dn1;
      b.branchDn = dnB;
      const c = addNode("Équipement / Régulateur", [4.0 * s, 0, 1.4 * s], "normal", mainLineId, dn2);
      const d = addNode("Té aval bypass", [6.2 * s, 0, 1.4 * s], "tee", mainLineId, dn1);
      d.equipmentType = dnB < dn1 ? "te_reduit" : "te_egal";
      d.equipmentLabel = FITTING_LABELS[d.equipmentType];
      d.runDn = dn1;
      d.branchDn = dnB;
      const e = addNode("Sortie station", [8.0 * s, 0, 1.4 * s], "sortie_poste", mainLineId, dn1);
      connect(a, b, dn1, mainLineId, ["jmi", "bride_wn"], { color: spec.color });
      connect(b, c, dn2, mainLineId, ["reduction_concentrique", "vanne_soupape"], { color: spec.color, reducedDn: dn2 });
      connect(c, d, dn2, mainLineId, ["manometre", "reduction_excentrique"], { color: spec.color });
      connect(d, e, dn1, mainLineId, ["vanne_passage_total", "bride_wn"], { color: spec.color });

      const bpLineId = makeLine(2, dnB, "BYP", altColor);
      const bp1 = addNode("Montée bypass amont", [1.8 * s, 1.8 * s, 2.4 * s], "normal", bpLineId, dnB);
      const bp2 = addNode("Vanne réglage bypass", [6.2 * s, 1.8 * s, 2.4 * s], "normal", bpLineId, dnB);
      connect(b, bp1, dnB, bpLineId, ["coude_90"], { isBranch: true, color: altColor });
      connect(bp1, bp2, dnB, bpLineId, ["vanne_opercule", "diaphragme"], { color: altColor });
      connect(bp2, d, dnB, bpLineId, ["coude_90", "event"], { isBranch: true, color: altColor });
      break;
    }

    case "tier_rack_dense": {
      const tiers = spec.extraLines ?? 3;
      const linesPerTier = 2;
      const palette = [spec.color, altColor, "#34D399", "#FBBF24", "#F472B6", "#60A5FA"];
      for (let t = 0; t < tiers; t++) {
        const z = 1.6 + t * 1.4;
        for (let j = 0; j < linesPerTier; j++) {
          const idx = t * linesPerTier + j;
          const y = j * 1.6 * s + t * 0.25;
          const lineDn = idx % 3 === 0 ? dn1 : idx % 3 === 1 ? dn2 : dnB;
          const lid = idx === 0 ? mainLineId : makeLine(idx + 1, lineDn, `R${t + 1}${j + 1}`, palette[idx % palette.length]);
          const pts: Array<{ name: string; pos: Vec3; type?: IsoNodeType }> = [
            { name: `Rack N${t + 1}-${j + 1} Début`, pos: [0, y, z], type: "entree_poste" },
            { name: `Rack N${t + 1}-${j + 1} Coude`, pos: [4.2 * s, y, z] },
            { name: `Rack N${t + 1}-${j + 1} Décroché`, pos: [4.2 * s, y + 1.1 * s, z + (j % 2 === 0 ? 0.5 : -0.4)] },
            { name: `Rack N${t + 1}-${j + 1} Fin`, pos: [8.4 * s, y + 1.1 * s, z + (j % 2 === 0 ? 0.5 : -0.4)], type: "sortie_poste" },
          ];
          addChain(pts, lineDn, lid, idx % 2 === 0 ? spec.fittingsMain : altFittings, palette[idx % palette.length]);
        }
      }
      break;
    }

    case "chamber_cross_wall": {
      const l2 = makeLine(2, dn2, "RET", altColor);
      const wallA: Array<{ name: string; pos: Vec3; type?: IsoNodeType }> = [
        { name: "Traversée mur Ouest (Aller)", pos: [-0.8, 0.8 * s, 0.7 * s], type: "entree_poste" },
        { name: "Vanne isolement intérieur", pos: [1.4 * s, 0.8 * s, 0.7 * s] },
        { name: "Pied colonne chambre", pos: [3.2 * s, 0.8 * s, 0.7 * s] },
        { name: "Tête colonne chambre", pos: [3.2 * s, 0.8 * s, 2.2 * s] },
        { name: "Traversée mur Est (Aller)", pos: [5.4 * s, 0.8 * s, 2.2 * s], type: "sortie_poste" },
      ];
      addChain(wallA, dn1, mainLineId, spec.fittingsMain, spec.color);
      const wallB: Array<{ name: string; pos: Vec3; type?: IsoNodeType }> = [
        { name: "Traversée mur Est (Retour)", pos: [5.4 * s, 2.2 * s, 1.0 * s], type: "entree_poste" },
        { name: "Clapet anti-retour local", pos: [2.8 * s, 2.2 * s, 1.0 * s] },
        { name: "Déport plafond local", pos: [2.8 * s, 2.2 * s, 2.1 * s] },
        { name: "Traversée mur Ouest (Retour)", pos: [-0.8, 2.2 * s, 2.1 * s], type: "sortie_poste" },
      ];
      addChain(wallB, dn2, l2, altFittings, altColor);
      break;
    }

    case "branch_tree": {
      const mainPts: Array<{ name: string; pos: Vec3; type?: IsoNodeType }> = [
        { name: "Origine collecteur", pos: [0, 0, 1.6 * s], type: "entree_poste" },
        { name: "Piquage A", pos: [2.2 * s, 0, 1.6 * s], type: "tee" },
        { name: "Piquage B", pos: [4.6 * s, 0, 1.6 * s], type: "tee" },
        { name: "Piquage C", pos: [7.0 * s, 0, 1.6 * s], type: "tee" },
        { name: "Fond bombé / Fin", pos: [8.8 * s, 0, 1.6 * s], type: "sortie_poste" },
      ];
      const mNodes = addChain(mainPts, dn1, mainLineId, spec.fittingsMain, spec.color);
      const brDefs = [
        { idx: 1, y: 2.2 * s, z: 2.8 * s, dn: dn2, label: "Antenne Haute A", col: altColor },
        { idx: 2, y: -2.0 * s, z: 0.9 * s, dn: dnB, label: "Antenne Basse B", col: "#10B981" },
        { idx: 3, y: 2.4 * s, z: 0.6 * s, dn: dnB, label: "Antenne Vidange C", col: "#F59E0B" },
      ];
      brDefs.forEach((bd, k) => {
        const lid = makeLine(k + 2, bd.dn, `D${k + 1}`, bd.col);
        const teeNode = mNodes[bd.idx];
        teeNode.equipmentType = bd.dn < dn1 ? "te_reduit" : "te_egal";
        teeNode.equipmentLabel = FITTING_LABELS[teeNode.equipmentType];
        teeNode.runDn = dn1;
        teeNode.branchDn = bd.dn;
        const pMid = addNode(`${bd.label} - coude`, [teeNode.x, bd.y, teeNode.z], "piquage", lid, bd.dn);
        pMid.equipmentType = "weldolet";
        pMid.equipmentLabel = FITTING_LABELS.weldolet;
        const pEnd = addNode(`${bd.label} - sortie`, [teeNode.x + 1.2 * s, bd.y, bd.z], "sortie_poste", lid, bd.dn);
        connect(teeNode, pMid, bd.dn, lid, ["vanne_boisseau"], { isBranch: true, color: bd.col });
        connect(pMid, pEnd, bd.dn, lid, [altFittings[k % altFittings.length], "bride_wn"], { color: bd.col });
      });
      break;
    }

    case "step_reduction_line": {
      const l2 = makeLine(2, dn2, "RED1", altColor);
      const l3 = makeLine(3, dnB, "RED2", "#34D399");
      const n1 = addNode(`Entrée DN${dn1}`, [0, 0, 1.4 * s], "entree_poste", mainLineId, dn1);
      const n2 = addNode(`Réduction DN${dn1}→DN${dn2}`, [2.6 * s, 0, 1.4 * s], "normal", mainLineId, dn1);
      n2.equipmentType = "reduction_concentrique";
      n2.equipmentLabel = FITTING_LABELS.reduction_concentrique;
      n2.reducedDn = dn2;
      const n3 = addNode(`Palier intermédiaire DN${dn2}`, [4.8 * s, 1.2 * s, 1.4 * s], "normal", l2, dn2);
      const n4 = addNode(`Réduction DN${dn2}→DN${dnB}`, [4.8 * s, 1.2 * s, 2.8 * s], "normal", l2, dn2);
      n4.equipmentType = "reduction_excentrique";
      n4.equipmentLabel = FITTING_LABELS.reduction_excentrique;
      n4.reducedDn = dnB;
      const n5 = addNode(`Sortie instrumentation DN${dnB}`, [7.6 * s, 1.2 * s, 2.8 * s], "sortie_poste", l3, dnB);
      connect(n1, n2, dn1, mainLineId, spec.fittingsMain.slice(0, 2), { color: spec.color, reducedDn: dn2 });
      connect(n2, n3, dn2, l2, ["reduction_concentrique", "vanne_opercule"], { color: altColor, reducedDn: dnB });
      connect(n3, n4, dn2, l2, ["coude_90", "manometre"], { color: altColor });
      connect(n4, n5, dnB, l3, ["reduction_excentrique", "robinet_pointeau", "bride_sw"], { color: "#34D399" });
      break;
    }

    case "double_loop_3d": {
      const pts: Array<{ name: string; pos: Vec3; type?: IsoNodeType }> = [
        { name: "Entrée 3D", pos: [0, 0, 0.8], type: "entree_poste" },
        { name: "Montée niveau 1", pos: [1.8 * s, 0, 0.8] },
        { name: "Niveau 1 Est", pos: [1.8 * s, 0, 2.6 * s] },
        { name: "Traversée Y+", pos: [4.6 * s, 0, 2.6 * s] },
        { name: "Boucle supérieure", pos: [4.6 * s, 2.6 * s, 2.6 * s] },
        { name: "Descente étagée", pos: [4.6 * s, 2.6 * s, 4.2 * s] },
        { name: "Retour Ouest haut", pos: [1.4 * s, 2.6 * s, 4.2 * s] },
        { name: "Chute finale", pos: [1.4 * s, 4.0 * s, 1.8 * s] },
        { name: "Sortie 3D", pos: [5.4 * s, 4.0 * s, 1.8 * s], type: "sortie_poste" },
      ];
      addChain(pts, dn1, mainLineId, spec.fittingsMain, spec.color);
      break;
    }

    case "u_shaft_riser": {
      const pts: Array<{ name: string; pos: Vec3; type?: IsoNodeType }> = [
        { name: "Collecte basse entrée", pos: [0, 0, 0.6], type: "entree_poste" },
        { name: "Coude entrée fosse", pos: [2.0 * s, 0, 0.6] },
        { name: "Descente fosse -2.4m", pos: [2.0 * s, 0, -1.8 * s] },
        { name: "Fond de fosse / siphon", pos: [4.6 * s, 0, -1.8 * s] },
        { name: "Remontée fosse", pos: [4.6 * s, 0, 1.6 * s] },
        { name: "Passage supérieur Y+", pos: [4.6 * s, 2.2 * s, 1.6 * s] },
        { name: "Sortie aval", pos: [7.2 * s, 2.2 * s, 1.6 * s], type: "sortie_poste" },
      ];
      addChain(pts, dn1, mainLineId, spec.fittingsMain, spec.color);
      break;
    }
  }

  // Supports MSS SP-58 & Génie Civil positionnés dynamiquement sur les vrais segments
  const supportCodes: MssSupportCode[] = spec.supports.length ? spec.supports : ["mss_type_39", "mss_type_35", "mss_type_57"];
  const maxSupports = Math.min(Math.max(3, Math.ceil(segments.length * 0.7)), 10);
  for (let i = 0; i < maxSupports && segments.length > 0; i++) {
    const seg = segments[Math.floor((i * segments.length) / maxSupports)];
    const fn = nodes.find((n) => n.id === seg.fromNodeId);
    const tn = nodes.find((n) => n.id === seg.toNodeId);
    if (!fn || !tn) continue;
    const tRatio = seg.type === "riser" ? 0.5 : i % 2 === 0 ? 0.35 : 0.65;
    const wx = Number((fn.x + (tn.x - fn.x) * tRatio).toFixed(2));
    const wy = Number((fn.y + (tn.y - fn.y) * tRatio).toFixed(2));
    const wz = Number((fn.z + (tn.z - fn.z) * tRatio).toFixed(2));
    const chosenCode: MssSupportCode =
      seg.type === "riser" && supportCodes.includes("mss_type_8")
        ? "mss_type_8"
        : supportCodes[i % supportCodes.length];
    supports.push({
      id: `${spec.id}_sup${String(i + 1).padStart(2, "0")}`,
      tag: `SUP-${spec.code}-${String(i + 1).padStart(2, "0")}`,
      type: chosenCode,
      segmentId: seg.id,
      tRatio,
      distanceFromFromNodeM: Number((seg.length * tRatio).toFixed(2)),
      worldPos: { x: wx, y: wy, z: wz },
      elevationZ: wz,
      orientationAngleDeg: seg.type === "riser" ? 90 : 0,
      comments: `${chosenCode.toUpperCase()} · ${spec.foundationType} · ${spec.norm}`,
      civilSpec: makeCivilSpec(seg.dn, spec.foundationType, spec.steelGrade || "S355JR", i),
      customLoads: {
        fx: chosenCode === "mss_type_57" ? 12.5 : 1.5,
        fy: chosenCode === "mss_type_35" ? 8.2 : 1.2,
        fz: Number(((seg.dn / 50) * 3.8 + 2.4).toFixed(1)),
      },
    });
  }

  // Cotations ISO automatiques sur les segments principaux
  for (let i = 0; i < Math.min(segments.length, 5); i++) {
    const seg = segments[i];
    dimensions.push({
      id: `${spec.id}_dim${String(i + 1).padStart(2, "0")}`,
      type: "distance",
      a: { kind: "node", nodeId: seg.fromNodeId },
      b: { kind: "node", nodeId: seg.toNodeId },
      label: `${Math.round(seg.length * 1000)} mm`,
      offset: { x: 0, y: i % 2 === 0 ? -36 : 36 },
      unit: "mm",
    });
  }

  // Plan CAD 2D structurel (emprise génie civil / radier / murs / massifs / cartouche texte)
  const env = spec.envelope;
  const cad2dEntities: Cad2dEntity[] = [
    {
      id: `${spec.id}_cad_slab`,
      type: "rectangle",
      layerId: "genie_civil",
      color: "#64748B",
      length: env.length,
      width: env.width,
      closed: true,
      fill: "#1E293B",
      fillOpacity: 0.22,
      lineWeight: 2,
      lineType: "dashed",
      visible: true,
      points: [
        { x: env.x, y: env.y },
        { x: env.x + env.length, y: env.y },
        { x: env.x + env.length, y: env.y + env.width },
        { x: env.x, y: env.y + env.width },
      ],
      metadata: { intent: "draft", source: "demo_civil_envelope", nonBlocking: true },
    },
    {
      id: `${spec.id}_cad_axis`,
      type: "line",
      layerId: "axes_tuyauterie",
      color: spec.color,
      lineWeight: 1,
      lineType: "center",
      visible: true,
      points: [
        { x: env.x, y: env.y + env.width * 0.5 },
        { x: env.x + env.length, y: env.y + env.width * 0.5 },
      ],
      metadata: { intent: "pipe_axis" },
    },
    {
      id: `${spec.id}_cad_title`,
      type: "text",
      layerId: "annotations",
      color: "#E2E8F0",
      text: `${spec.code} · ${env.label} (${spec.norm} · ${spec.pressureClass})`,
      fontSize: 9,
      visible: true,
      points: [{ x: env.x, y: env.y - 0.5 }],
      metadata: { intent: "annotation" },
    },
  ];

  // Massifs béton 2D sous les 2 premiers supports
  supports.slice(0, 3).forEach((sup, idx) => {
    const fl = sup.civilSpec.foundationLengthM;
    const fw = sup.civilSpec.foundationWidthM;
    cad2dEntities.push({
      id: `${spec.id}_cad_pad_${idx + 1}`,
      type: "rectangle",
      layerId: "genie_civil",
      color: "#94A3B8",
      length: fl,
      width: fw,
      closed: true,
      fill: "#334155",
      fillOpacity: 0.35,
      lineWeight: 1.5,
      visible: true,
      points: [
        { x: sup.worldPos.x - fl / 2, y: sup.worldPos.y - fw / 2 },
        { x: sup.worldPos.x + fl / 2, y: sup.worldPos.y - fw / 2 },
        { x: sup.worldPos.x + fl / 2, y: sup.worldPos.y + fw / 2 },
        { x: sup.worldPos.x - fl / 2, y: sup.worldPos.y + fw / 2 },
      ],
      metadata: { intent: "draft", source: "demo_foundation_pad", nonBlocking: true },
    });
  });

  const normalized = normalizedGraphPorts(nodes, segments);

  return {
    projectName: `[${spec.code}] ${spec.title}`,
    wilaya: spec.wilaya,
    pressDesign: spec.pressDesign,
    lines,
    nodes: normalized.nodes,
    segments: normalized.segments,
    dimensions,
    supports,
    cad2dEntities,
    cad2dLayers: DEFAULT_LAYERS(spec.color),
    envelopeActive: true,
    envelopeLength: env.length,
    envelopeWidth: env.width,
    envelopeHeight: env.height,
    envelopeX: env.x,
    envelopeY: env.y,
    envelopeZ: env.z,
    envelopePreset: "custom",
  };
}

const DEMO_SPECS_50: DemoSpec[] = [
  // =========================================================================
  // 1. OIL & GAZ / PIPELINES (8 PLANS)
  // =========================================================================
  {
    id: "demo_01_og_gare_hp",
    code: "OG-01",
    title: "Gare Racleur Départ HP DN600",
    subtitle: "API 5L X65 · Class 600 · Ligne raclable & bypass",
    categoryId: "oil_gas",
    norm: "ASME B31.8",
    sector: "Oil & Gaz",
    complexity: "dense",
    orientationSummary: "X/Y/Z + bypass + riser",
    wilaya: "Hassi Messaoud",
    pressDesign: 100,
    tempC: 60,
    dnPrimary: 600,
    dnSecondary: 500,
    dnBranch: 200,
    pressureClass: "Class 600",
    schedule: "XS",
    material: "API 5L X65",
    service: "Gaz Naturel HP",
    serviceCode: "NG",
    color: "#F59E0B",
    secondaryColor: "#FCD34D",
    pattern: "bypass_station",
    fittingsMain: ["gare_racleur_depart", "vanne_passage_total", "te_barre", "coude_5d", "jmi"],
    fittingsAlt: ["vanne_opercule", "manometre", "event"],
    supports: ["mss_type_57", "mss_type_39", "mss_type_35"],
    foundationType: "massif_isole",
    envelope: { length: 10.0, width: 4.5, height: 3.8, x: -1.0, y: -1.0, z: 0, label: "Aire Gare Racleur" },
    scale: 1.05,
  },
  {
    id: "demo_02_og_manifold_puits",
    code: "OG-02",
    title: "Manifold Collecte 4 Puits",
    subtitle: "Brut multiphasique · API 5L X52 · 4 files parallèles",
    categoryId: "oil_gas",
    norm: "ASME B31.4",
    sector: "Oil & Gaz",
    complexity: "dense",
    orientationSummary: "Collecteur parallèle 4 files",
    wilaya: "Hassi R'Mel",
    pressDesign: 65,
    tempC: 75,
    dnPrimary: 300,
    dnSecondary: 150,
    pressureClass: "Class 300",
    schedule: "40",
    material: "API 5L X52",
    service: "Pétrole Brut",
    serviceCode: "CR",
    color: "#EA580C",
    secondaryColor: "#FBBF24",
    pattern: "parallel_manifold",
    extraLines: 4,
    fittingsMain: ["vanne_boisseau", "clapet", "bride_wn", "te_reduit"],
    fittingsAlt: ["vanne_opercule", "manometre", "prise_pression"],
    supports: ["mss_type_39", "mss_type_57", "mss_type_35"],
    foundationType: "massif_isole",
    envelope: { length: 8.5, width: 7.2, height: 3.0, x: -1.0, y: -0.8, z: 0, label: "Skid Manifold Puits" },
  },
  {
    id: "demo_03_og_separateur_tri",
    code: "OG-03",
    title: "Sorties Séparateur Triphasique",
    subtitle: "Gaz, Brut & Eau de production · Arbre de piquage",
    categoryId: "oil_gas",
    norm: "ASME B31.3",
    sector: "Oil & Gaz",
    complexity: "intermediaire",
    orientationSummary: "Collecteur + 3 antennes X/Y/Z",
    wilaya: "In Salah",
    pressDesign: 45,
    tempC: 85,
    dnPrimary: 250,
    dnSecondary: 150,
    dnBranch: 100,
    pressureClass: "Class 300",
    schedule: "40",
    material: "ASTM A106 Gr.B",
    service: "Production Triphasique",
    serviceCode: "HC",
    color: "#D97706",
    secondaryColor: "#38BDF8",
    pattern: "branch_tree",
    fittingsMain: ["vanne_passage_total", "soupape", "debitmetre", "lunette_isolement", "fond_bombe"],
    fittingsAlt: ["clapet", "purge", "bride_wn"],
    supports: ["mss_type_39", "mss_type_35", "mss_type_8"],
    foundationType: "dalle_existante",
    envelope: { length: 10.5, width: 6.5, height: 4.0, x: -1.0, y: -3.0, z: 0, label: "Zone Séparation" },
  },
  {
    id: "demo_04_og_compression_gaz",
    code: "OG-04",
    title: "Refoulement Compresseur Gaz HP",
    subtitle: "Duplex 2205 · Class 900 · Double boucle 3D anti-vibratoire",
    categoryId: "oil_gas",
    norm: "ASME B31.8",
    sector: "Oil & Gaz",
    complexity: "dense",
    orientationSummary: "Boucle 3D multi-niveaux X/Y/Z",
    wilaya: "Skikda",
    pressDesign: 145,
    tempC: 115,
    dnPrimary: 200,
    pressureClass: "Class 900",
    schedule: "80",
    material: "Duplex UNS S31803",
    service: "Gaz Comprimé HP",
    serviceCode: "NG",
    color: "#FBBF24",
    pattern: "double_loop_3d",
    fittingsMain: ["coude_3d", "vanne_boisseau", "clapet_bille", "bride_wn", "prise_pression"],
    supports: ["mss_type_51", "mss_type_26", "mss_type_57", "mss_type_35"],
    foundationType: "massif_isole",
    envelope: { length: 7.5, width: 5.8, height: 5.4, x: -0.8, y: -0.8, z: 0, label: "Cage Compression" },
  },
  {
    id: "demo_05_og_torchere_flare",
    code: "OG-05",
    title: "Collecteur Torche / Flare DN500",
    subtitle: "Colonne verticale vers mât de torchère · Pente 0.5%",
    categoryId: "oil_gas",
    norm: "ASME B31.3",
    sector: "Oil & Gaz",
    complexity: "intermediaire",
    orientationSummary: "Colonne verticale + dérivation plateau",
    wilaya: "Arzew",
    pressDesign: 10,
    tempC: 180,
    dnPrimary: 500,
    dnSecondary: 200,
    pressureClass: "Class 150",
    schedule: "STD",
    material: "ASTM A333 Gr.6",
    service: "Gaz de Torche",
    serviceCode: "FL",
    color: "#EF4444",
    secondaryColor: "#FCA5A5",
    pattern: "vertical_column",
    slopePercent: 0.5,
    fittingsMain: ["coude_90", "bride_wn", "soupape", "purge"],
    fittingsAlt: ["coude_45", "vanne_papillon"],
    supports: ["mss_type_8", "mss_type_51", "mss_type_39"],
    foundationType: "structure_metallique",
    envelope: { length: 6.5, width: 4.0, height: 7.2, x: -1.0, y: -1.0, z: 0, label: "Fût Torche Flare" },
  },
  {
    id: "demo_06_og_lyre_pipeline",
    code: "OG-06",
    title: "Lyre d'Expansion Gazoduc DN700",
    subtitle: "API 5L X65 · Class 600 · Compensation thermique",
    categoryId: "oil_gas",
    norm: "ASME B31.8",
    sector: "Oil & Gaz",
    complexity: "intermediaire",
    orientationSummary: "Lyre de dilatation X/Y/Z",
    wilaya: "Laghouat",
    pressDesign: 92,
    tempC: 70,
    dnPrimary: 700,
    dnSecondary: 400,
    pressureClass: "Class 600",
    schedule: "XS",
    material: "API 5L X65",
    service: "Gazoduc Transport",
    serviceCode: "NG",
    color: "#D97706",
    secondaryColor: "#94A3B8",
    pattern: "expansion_lyre",
    extraLines: 2,
    fittingsMain: ["coude_5d", "bride_wn", "vanne_passage_total", "jmi"],
    fittingsAlt: ["coude_90", "vanne_opercule"],
    supports: ["mss_type_57", "mss_type_35", "mss_type_39"],
    foundationType: "massif_isole",
    envelope: { length: 10.5, width: 5.5, height: 5.5, x: -1.0, y: -1.0, z: 0, label: "Corridor Gazoduc" },
  },
  {
    id: "demo_07_og_dechargement_gpl",
    code: "OG-07",
    title: "Bras Déchargement GPL",
    subtitle: "Boucle horizontale double retour · Soupape sécurité",
    categoryId: "oil_gas",
    norm: "ASME B31.4",
    sector: "Oil & Gaz",
    complexity: "intermediaire",
    orientationSummary: "Boucle horizontale + dérivation",
    wilaya: "Béjaïa",
    pressDesign: 25,
    tempC: 35,
    dnPrimary: 100,
    dnBranch: 50,
    pressureClass: "Class 300",
    schedule: "80",
    material: "ASTM A333 Gr.6",
    service: "GPL Liquéfié",
    serviceCode: "LPG",
    color: "#F97316",
    secondaryColor: "#FED7AA",
    pattern: "horizontal_loop",
    fittingsMain: ["vanne_boisseau", "clapet", "coude_90", "soupape", "manometre"],
    supports: ["mss_type_39", "mss_type_35", "mss_type_57"],
    foundationType: "dalle_existante",
    envelope: { length: 7.5, width: 6.2, height: 2.8, x: -0.8, y: -0.8, z: 0, label: "Poste GPL Citerne" },
  },
  {
    id: "demo_08_og_glycol_skid",
    code: "OG-08",
    title: "Déshydratation Gaz au Glycol (TEG)",
    subtitle: "Colonne contacteur & régénération · Ligne calorifugée",
    categoryId: "oil_gas",
    norm: "ASME B31.3",
    sector: "Oil & Gaz",
    complexity: "simple",
    orientationSummary: "Routage L multi-axes X/Y/Z",
    wilaya: "El Oued",
    pressDesign: 40,
    tempC: 205,
    dnPrimary: 150,
    pressureClass: "Class 300",
    schedule: "40",
    material: "ASTM A106 Gr.B",
    service: "Glycol TEG",
    serviceCode: "HC",
    color: "#B45309",
    pattern: "l_bend_xyz",
    fittingsMain: ["coude_90", "bride_wn", "vanne_soupape", "prise_pression", "purge"],
    supports: ["mss_type_26", "mss_type_51", "mss_type_39"],
    foundationType: "structure_metallique",
    envelope: { length: 7.6, width: 5.8, height: 4.4, x: -0.8, y: -0.8, z: 0, label: "Skid TEG" },
  },

  // =========================================================================
  // 2. HYDROGÈNE — ASME B31.12 (7 PLANS)
  // =========================================================================
  {
    id: "demo_09_h2_comp_350",
    code: "H2-01",
    title: "Station Compression H2 350 bar",
    subtitle: "ASME B31.12 · Inox 316L · Class 2500",
    categoryId: "hydrogen_b3112",
    norm: "ASME B31.12",
    sector: "Hydrogène",
    complexity: "dense",
    orientationSummary: "Double boucle 3D anti-pulsation",
    wilaya: "Oran",
    pressDesign: 350,
    tempC: 50,
    dnPrimary: 50,
    pressureClass: "Class 2500",
    schedule: "XXS",
    material: "ASTM A312 TP316L",
    service: "Hydrogène HP 350 bar",
    serviceCode: "H2",
    color: "#22D3EE",
    pattern: "double_loop_3d",
    fittingsMain: ["coude_3d", "robinet_pointeau", "clapet_bille", "soupape", "bride_wn"],
    supports: ["mss_type_57", "mss_type_35", "mss_type_26"],
    foundationType: "structure_metallique",
    steelGrade: "AISI 316",
    envelope: { length: 7.2, width: 5.2, height: 5.0, x: -0.8, y: -0.8, z: 0, label: "Enceinte Compresseur H2" },
  },
  {
    id: "demo_10_h2_electrolyseur",
    code: "H2-02",
    title: "Skid Électrolyseur PEM Multi-Stacks",
    subtitle: "ASME B31.12 · Collecteur H2/O2/Eau déminéralisée",
    categoryId: "hydrogen_b3112",
    norm: "ASME B31.12",
    sector: "Hydrogène",
    complexity: "dense",
    orientationSummary: "Manifold parallèle 3 files",
    wilaya: "Tlemcen",
    pressDesign: 30,
    tempC: 65,
    dnPrimary: 80,
    dnSecondary: 50,
    pressureClass: "Class 300",
    schedule: "40S",
    material: "ASTM A312 TP316L",
    service: "Hydrogène Sortie PEM",
    serviceCode: "H2",
    color: "#06B6D4",
    secondaryColor: "#67E8F9",
    pattern: "parallel_manifold",
    extraLines: 3,
    fittingsMain: ["vanne_boisseau", "clapet", "event", "bride_sw"],
    fittingsAlt: ["diaphragme", "manometre"],
    supports: ["mss_type_39", "mss_type_35", "mss_type_1"],
    foundationType: "dalle_existante",
    steelGrade: "AISI 316",
    envelope: { length: 7.8, width: 5.6, height: 3.2, x: -0.8, y: -0.8, z: 0, label: "Skid Électrolyseur" },
  },
  {
    id: "demo_11_h2_rack_700",
    code: "H2-03",
    title: "Rack Distribution H2 700 bar",
    subtitle: "ASME B31.12 · DN25 très haute pression · 3 étages",
    categoryId: "hydrogen_b3112",
    norm: "ASME B31.12",
    sector: "Hydrogène",
    complexity: "dense",
    orientationSummary: "Rack dense 3 niveaux X/Y/Z",
    wilaya: "Alger",
    pressDesign: 700,
    tempC: 40,
    dnPrimary: 25,
    dnSecondary: 25,
    dnBranch: 25,
    pressureClass: "Class 2500",
    schedule: "XXS",
    material: "ASTM A312 TP316Ti",
    service: "Hydrogène UHP 700 bar",
    serviceCode: "H2",
    color: "#0891B2",
    secondaryColor: "#A5F3FC",
    pattern: "tier_rack_dense",
    extraLines: 3,
    fittingsMain: ["coude_3d", "robinet_pointeau", "bride_sw", "prise_pression"],
    fittingsAlt: ["clapet_bille", "purge"],
    supports: ["mss_type_35", "mss_type_57", "mss_type_1"],
    foundationType: "structure_metallique",
    steelGrade: "AISI 316",
    envelope: { length: 9.8, width: 4.5, height: 5.6, x: -0.8, y: -0.8, z: 0, label: "Rack H2 Blindé" },
  },
  {
    id: "demo_12_h2_purge_n2",
    code: "H2-04",
    title: "Boucle d'Inertage & Purge N2/H2",
    subtitle: "Double sécurité vannes & évent haut · ASME B31.12",
    categoryId: "hydrogen_b3112",
    norm: "ASME B31.12",
    sector: "Hydrogène",
    complexity: "intermediaire",
    orientationSummary: "Station bypass + purge",
    wilaya: "Annaba",
    pressDesign: 45,
    tempC: 30,
    dnPrimary: 100,
    dnSecondary: 50,
    dnBranch: 25,
    pressureClass: "Class 300",
    schedule: "80",
    material: "ASTM A312 TP316L",
    service: "Azote Purge H2",
    serviceCode: "N2",
    color: "#14B8A6",
    secondaryColor: "#22D3EE",
    pattern: "bypass_station",
    fittingsMain: ["vanne_passage_total", "clapet_bille", "event", "bride_wn"],
    fittingsAlt: ["robinet_pointeau", "manometre"],
    supports: ["mss_type_39", "mss_type_35", "mss_type_57"],
    foundationType: "dalle_existante",
    steelGrade: "AISI 316",
    envelope: { length: 9.5, width: 3.8, height: 3.6, x: -0.8, y: -0.8, z: 0, label: "Poste Purge H2/N2" },
  },
  {
    id: "demo_13_h2_stockage_tubes",
    code: "H2-05",
    title: "Manifold Stockage Cadres H2",
    subtitle: "Distribution 4 cadres bouteilles · Réductions progressives",
    categoryId: "hydrogen_b3112",
    norm: "ASME B31.12",
    sector: "Hydrogène",
    complexity: "intermediaire",
    orientationSummary: "Arbre de piquage 3 antennes",
    wilaya: "Sétif",
    pressDesign: 200,
    tempC: 45,
    dnPrimary: 100,
    dnSecondary: 50,
    dnBranch: 25,
    pressureClass: "Class 1500",
    schedule: "80",
    material: "ASTM A312 TP316L",
    service: "Stockage H2",
    serviceCode: "H2",
    color: "#38BDF8",
    secondaryColor: "#67E8F9",
    pattern: "branch_tree",
    fittingsMain: ["vanne_boisseau", "soupape", "manometre", "fond_bombe"],
    fittingsAlt: ["sockolet", "clapet_bille"],
    supports: ["mss_type_57", "mss_type_39", "mss_type_35"],
    foundationType: "massif_isole",
    steelGrade: "AISI 316",
    envelope: { length: 10.5, width: 6.5, height: 3.8, x: -1.0, y: -3.0, z: 0, label: "Parc Cadres H2" },
  },
  {
    id: "demo_14_h2_pile_combustible",
    code: "H2-06",
    title: "Alimentation Pile à Combustible",
    subtitle: "Chambre technique ventilée · Traversées étanches ATEX",
    categoryId: "hydrogen_b3112",
    norm: "ASME B31.12",
    sector: "Hydrogène",
    complexity: "intermediaire",
    orientationSummary: "Local fermé traversées X",
    wilaya: "Constantine",
    pressDesign: 16,
    tempC: 35,
    dnPrimary: 50,
    dnSecondary: 50,
    pressureClass: "PN25",
    schedule: "40S",
    material: "ASTM A312 TP316L",
    service: "Hydrogène Alimentation FC",
    serviceCode: "H2",
    color: "#0EA5E9",
    secondaryColor: "#34D399",
    pattern: "chamber_cross_wall",
    fittingsMain: ["vanne_boisseau", "clapet", "event", "bride_wn"],
    fittingsAlt: ["manometre", "purge"],
    supports: ["mss_type_1", "mss_type_35", "mss_type_39"],
    foundationType: "dalle_existante",
    steelGrade: "AISI 316",
    envelope: { length: 6.4, width: 3.6, height: 3.0, x: -1.0, y: 0.0, z: 0, label: "Local Fuel Cell" },
  },
  {
    id: "demo_15_h2_colonne_vent",
    code: "H2-07",
    title: "Colonne Évent Hydrogène H+6.2m",
    subtitle: "Rejet vertical sécurisé · Collier de colonne MSS Type 8",
    categoryId: "hydrogen_b3112",
    norm: "ASME B31.12",
    sector: "Hydrogène",
    complexity: "simple",
    orientationSummary: "Colonne verticale montante Z+",
    wilaya: "Adrar",
    pressDesign: 20,
    tempC: 25,
    dnPrimary: 150,
    dnSecondary: 80,
    pressureClass: "Class 150",
    schedule: "40S",
    material: "ASTM A312 TP316L",
    service: "Évent H2",
    serviceCode: "FL",
    color: "#67E8F9",
    secondaryColor: "#94A3B8",
    pattern: "vertical_column",
    fittingsMain: ["coude_90", "event", "bride_wn", "purge"],
    fittingsAlt: ["vanne_boisseau", "clapet"],
    supports: ["mss_type_8", "mss_type_57", "mss_type_1"],
    foundationType: "corbeau_ba",
    steelGrade: "AISI 316",
    envelope: { length: 6.0, width: 4.0, height: 7.0, x: -0.8, y: -0.8, z: 0, label: "Mât Évent H2" },
  },

  // =========================================================================
  // 3. PROCÉDÉS — ASME B31.3 (8 PLANS)
  // =========================================================================
  {
    id: "demo_16_pr_distillation",
    code: "PR-01",
    title: "Colonne Distillation & Reflux",
    subtitle: "ASME B31.3 · Colonne verticale + soutirage plateau",
    categoryId: "process_b313",
    norm: "ASME B31.3",
    sector: "Procédés",
    complexity: "dense",
    orientationSummary: "Colonne Z+ + dérivation plateau",
    wilaya: "Skikda",
    pressDesign: 28,
    tempC: 240,
    dnPrimary: 350,
    dnSecondary: 150,
    pressureClass: "Class 300",
    schedule: "40",
    material: "ASTM A106 Gr.B",
    service: "Vapeur Hydrocarbure",
    serviceCode: "HC",
    color: "#A78BFA",
    secondaryColor: "#F472B6",
    pattern: "vertical_column",
    fittingsMain: ["coude_90", "bride_wn", "diaphragme", "vanne_opercule"],
    fittingsAlt: ["vanne_soupape", "manometre"],
    supports: ["mss_type_8", "mss_type_51", "mss_type_26"],
    foundationType: "structure_metallique",
    envelope: { length: 6.5, width: 4.0, height: 7.2, x: -1.0, y: -1.0, z: 0, label: "Tour Distillation" },
  },
  {
    id: "demo_17_pr_vapeur_hp",
    code: "PR-02",
    title: "Lyre Vapeur HP 42 bar / 390°C",
    subtitle: "Alliage 16Mo3 · Ressorts variables MSS Type 51",
    categoryId: "process_b313",
    norm: "ASME B31.3",
    sector: "Procédés",
    complexity: "intermediaire",
    orientationSummary: "Lyre d'expansion X/Y/Z",
    wilaya: "Arzew",
    pressDesign: 42,
    tempC: 390,
    dnPrimary: 250,
    dnSecondary: 150,
    pressureClass: "Class 600",
    schedule: "80",
    material: "16Mo3",
    service: "Vapeur HP",
    serviceCode: "ST",
    color: "#F87171",
    secondaryColor: "#FCA5A5",
    pattern: "expansion_lyre",
    extraLines: 2,
    fittingsMain: ["coude_3d", "bride_wn", "vanne_soupape", "compensateur_dilatation", "thermometre", "purge"],
    fittingsAlt: ["coude_90", "clapet"],
    supports: ["mss_type_51", "mss_type_26", "mss_type_57", "mss_type_35"],
    foundationType: "structure_metallique",
    envelope: { length: 9.8, width: 5.2, height: 5.4, x: -0.8, y: -0.8, z: 0, label: "Couloir Vapeur HP" },
  },
  {
    id: "demo_18_pr_echangeur",
    code: "PR-03",
    title: "Boucle Échangeur Tubulaire",
    subtitle: "By-pass thermique + instrumentation pression",
    categoryId: "process_b313",
    norm: "ASME B31.3",
    sector: "Procédés",
    complexity: "intermediaire",
    orientationSummary: "Station bypass régulée",
    wilaya: "Alger",
    pressDesign: 22,
    tempC: 165,
    dnPrimary: 200,
    dnSecondary: 150,
    dnBranch: 100,
    pressureClass: "Class 300",
    schedule: "40",
    material: "ASTM A106 Gr.B",
    service: "Fluide Caloporteur",
    serviceCode: "HC",
    color: "#8B5CF6",
    secondaryColor: "#C4B5FD",
    pattern: "bypass_station",
    fittingsMain: ["vanne_soupape", "bride_wn", "manometre", "purge"],
    fittingsAlt: ["vanne_opercule", "diaphragme"],
    supports: ["mss_type_39", "mss_type_35", "mss_type_57"],
    foundationType: "massif_isole",
    envelope: { length: 9.6, width: 3.8, height: 3.6, x: -0.8, y: -0.8, z: 0, label: "Aire Échangeur" },
  },
  {
    id: "demo_19_pr_acide_316l",
    code: "PR-04",
    title: "Ligne Acide Inox 316L DN80",
    subtitle: "Bride Lap Joint · Purge basse sécurisée",
    categoryId: "process_b313",
    norm: "ASME B31.3",
    sector: "Procédés",
    complexity: "simple",
    orientationSummary: "Routage L multi-axes X/Y/Z",
    wilaya: "Oran",
    pressDesign: 16,
    tempC: 60,
    dnPrimary: 80,
    pressureClass: "PN16",
    schedule: "40S",
    material: "ASTM A312 TP316L",
    service: "Solution Acide",
    serviceCode: "CH",
    color: "#C084FC",
    pattern: "l_bend_xyz",
    slopePercent: 1.0,
    fittingsMain: ["bride_lap_joint", "vanne_boisseau", "coude_90", "purge"],
    supports: ["mss_type_1", "mss_type_39", "mss_type_35"],
    foundationType: "dalle_existante",
    steelGrade: "AISI 304",
    envelope: { length: 7.4, width: 5.6, height: 4.2, x: -0.8, y: -0.8, z: 0, label: "Zone Chimique" },
  },
  {
    id: "demo_20_pr_reacteur_batch",
    code: "PR-05",
    title: "Alimentation Réacteur Double Enveloppe",
    subtitle: "Boucle fermée + piquage auxiliaire · ASME B31.3",
    categoryId: "process_b313",
    norm: "ASME B31.3",
    sector: "Procédés",
    complexity: "intermediaire",
    orientationSummary: "Boucle horizontale + antenne",
    wilaya: "Sétif",
    pressDesign: 18,
    tempC: 140,
    dnPrimary: 125,
    dnBranch: 50,
    pressureClass: "PN25",
    schedule: "40",
    material: "ASTM A312 TP316L",
    service: "Réactif Procédé",
    serviceCode: "PR",
    color: "#9333EA",
    secondaryColor: "#D8B4FE",
    pattern: "horizontal_loop",
    fittingsMain: ["vanne_papillon", "coude_90", "manometre", "event"],
    supports: ["mss_type_1", "mss_type_35", "mss_type_39"],
    foundationType: "structure_metallique",
    envelope: { length: 7.5, width: 6.2, height: 3.0, x: -0.8, y: -0.8, z: 0, label: "Salle Réacteur" },
  },
  {
    id: "demo_21_pr_utilites_air_n2",
    code: "PR-06",
    title: "Collecteur Utilités Air / Azote",
    subtitle: "3 lignes utilités parallèles DN100/DN50",
    categoryId: "process_b313",
    norm: "ASME B31.3",
    sector: "Procédés",
    complexity: "intermediaire",
    orientationSummary: "Collecteur parallèle 3 files",
    wilaya: "Blida",
    pressDesign: 12,
    tempC: 35,
    dnPrimary: 100,
    dnSecondary: 50,
    pressureClass: "PN16",
    schedule: "40",
    material: "ASTM A106 Gr.B",
    service: "Air Instrument & N2",
    serviceCode: "AI",
    color: "#818CF8",
    secondaryColor: "#34D399",
    pattern: "parallel_manifold",
    extraLines: 3,
    fittingsMain: ["vanne_boisseau", "bride_so", "purge", "manometre"],
    fittingsAlt: ["robinet_pointeau", "clapet"],
    supports: ["mss_type_1", "mss_type_35"],
    foundationType: "structure_metallique",
    envelope: { length: 8.2, width: 5.8, height: 3.0, x: -0.8, y: -0.8, z: 0, label: "Galerie Utilités" },
  },
  {
    id: "demo_22_pr_dosage_chimique",
    code: "PR-07",
    title: "Station Dosage Chimique Précision",
    subtitle: "Réductions étagées DN100 → DN50 → DN25",
    categoryId: "process_b313",
    norm: "ASME B31.3",
    sector: "Procédés",
    complexity: "simple",
    orientationSummary: "Ligne à réductions étagées X/Y/Z",
    wilaya: "Mostaganem",
    pressDesign: 25,
    tempC: 45,
    dnPrimary: 100,
    dnSecondary: 50,
    dnBranch: 25,
    pressureClass: "Class 300",
    schedule: "80",
    material: "ASTM A312 TP316L",
    service: "Inhibiteur Corrosion",
    serviceCode: "CH",
    color: "#7C3AED",
    secondaryColor: "#A78BFA",
    pattern: "step_reduction_line",
    fittingsMain: ["vanne_soupape", "reduction_concentrique", "bride_sw"],
    supports: ["mss_type_39", "mss_type_35", "mss_type_57"],
    foundationType: "dalle_existante",
    envelope: { length: 9.0, width: 3.2, height: 4.0, x: -0.8, y: -1.0, z: 0, label: "Skid Dosage" },
  },
  {
    id: "demo_23_pr_pompes_centrifuges",
    code: "PR-08",
    title: "Aspiration & Refoulement Pompes",
    subtitle: "Arbre 3 branches · Réductions excentriques",
    categoryId: "process_b313",
    norm: "ASME B31.3",
    sector: "Procédés",
    complexity: "dense",
    orientationSummary: "Collecteur + 3 dérivations",
    wilaya: "Béjaïa",
    pressDesign: 32,
    tempC: 95,
    dnPrimary: 300,
    dnSecondary: 200,
    dnBranch: 150,
    pressureClass: "Class 300",
    schedule: "40",
    material: "ASTM A106 Gr.B",
    service: "Procédé Liquide",
    serviceCode: "HC",
    color: "#6366F1",
    secondaryColor: "#38BDF8",
    pattern: "branch_tree",
    fittingsMain: ["reduction_excentrique", "filtre_y", "clapet", "vanne_opercule", "manometre"],
    fittingsAlt: ["coude_90", "bride_wn"],
    supports: ["mss_type_39", "mss_type_57", "mss_type_35"],
    foundationType: "massif_isole",
    envelope: { length: 10.5, width: 6.5, height: 3.8, x: -1.0, y: -3.0, z: 0, label: "Dalle Pompes" },
  },

  // =========================================================================
  // 4. HYDRAULIQUE, EAU & INCENDIE (7 PLANS)
  // =========================================================================
  {
    id: "demo_24_hy_incendie_nfpa",
    code: "HY-01",
    title: "Station Pompage Incendie NFPA",
    subtitle: "Collecteur DN250 · 4 départs sprinklers · Class 150",
    categoryId: "hydraulic_water",
    norm: "NFPA 13/24",
    sector: "Hydraulique",
    complexity: "dense",
    orientationSummary: "Collecteur parallèle 4 files",
    wilaya: "Alger",
    pressDesign: 16,
    tempC: 25,
    dnPrimary: 250,
    dnSecondary: 150,
    pressureClass: "PN16",
    schedule: "40",
    material: "ASTM A106 Gr.B",
    service: "Eau Incendie",
    serviceCode: "FW",
    color: "#DC2626",
    secondaryColor: "#F87171",
    pattern: "parallel_manifold",
    extraLines: 4,
    fittingsMain: ["vanne_opercule", "clapet", "soupape", "manometre"],
    fittingsAlt: ["bride_so", "vanne_papillon"],
    supports: ["mss_type_39", "mss_type_57", "mss_type_35"],
    foundationType: "massif_isole",
    envelope: { length: 8.5, width: 7.2, height: 3.2, x: -1.0, y: -0.8, z: 0, label: "Local Incendie NFPA" },
  },
  {
    id: "demo_25_hy_eau_glacee",
    code: "HY-02",
    title: "Boucle Eau Glacée Aller / Retour",
    subtitle: "CVC industriel · DN150/DN100 · Traversée local",
    categoryId: "hydraulic_water",
    norm: "EN 13480",
    sector: "Hydraulique",
    complexity: "intermediaire",
    orientationSummary: "2 lignes parallèles en local fermé",
    wilaya: "Oran",
    pressDesign: 10,
    tempC: 7,
    dnPrimary: 150,
    dnSecondary: 100,
    pressureClass: "PN16",
    schedule: "40",
    material: "P265GH",
    service: "Eau Glacée",
    serviceCode: "CW",
    color: "#0284C7",
    secondaryColor: "#38BDF8",
    pattern: "chamber_cross_wall",
    fittingsMain: ["vanne_papillon", "coude_90", "event", "bride_so"],
    fittingsAlt: ["clapet", "manometre"],
    supports: ["mss_type_1", "mss_type_39", "mss_type_35"],
    foundationType: "dalle_existante",
    envelope: { length: 6.8, width: 3.8, height: 3.2, x: -1.0, y: 0.0, z: 0, label: "Chambre CVC" },
  },
  {
    id: "demo_26_hy_refroidissement",
    code: "HY-03",
    title: "Boucle Eau de Refroidissement DN400",
    subtitle: "Tours aéroréfrigérantes · Composite GRE",
    categoryId: "hydraulic_water",
    norm: "ASME B31.3",
    sector: "Hydraulique",
    complexity: "intermediaire",
    orientationSummary: "Boucle horizontale fermée",
    wilaya: "Skikda",
    pressDesign: 10,
    tempC: 32,
    dnPrimary: 400,
    dnBranch: 150,
    pressureClass: "PN10",
    schedule: "STD",
    material: "GRE ISO 14692",
    service: "Eau Refroidissement",
    serviceCode: "CW",
    color: "#0EA5E9",
    secondaryColor: "#7DD3FC",
    pattern: "horizontal_loop",
    fittingsMain: ["vanne_papillon", "coude_90", "event", "purge"],
    supports: ["mss_type_39", "mss_type_35", "mss_type_57"],
    foundationType: "massif_isole",
    envelope: { length: 8.2, width: 6.8, height: 3.2, x: -1.0, y: -1.0, z: 0, label: "Bassin Refroidissement" },
  },
  {
    id: "demo_27_hy_filtration_sable",
    code: "HY-04",
    title: "Batterie Filtration Sable & Charbon",
    subtitle: "Bypass lavage contre-courant · DN200",
    categoryId: "hydraulic_water",
    norm: "EN 13480",
    sector: "Hydraulique",
    complexity: "intermediaire",
    orientationSummary: "Station bypass double ligne",
    wilaya: "Ouargla",
    pressDesign: 8,
    tempC: 25,
    dnPrimary: 200,
    dnSecondary: 150,
    dnBranch: 100,
    pressureClass: "PN16",
    schedule: "40",
    material: "PE100",
    service: "Eau Traitée",
    serviceCode: "WA",
    color: "#38BDF8",
    secondaryColor: "#0284C7",
    pattern: "bypass_station",
    fittingsMain: ["vanne_papillon", "reduction_concentrique", "clapet", "manometre"],
    fittingsAlt: ["vanne_opercule", "purge"],
    supports: ["mss_type_39", "mss_type_35"],
    foundationType: "dalle_existante",
    envelope: { length: 9.6, width: 4.0, height: 3.6, x: -0.8, y: -0.8, z: 0, label: "Skid Filtration Eau" },
  },
  {
    id: "demo_28_hy_osmose_inverse",
    code: "HY-05",
    title: "Station Osmose Inverse HP",
    subtitle: "Inox 316L · 65 bar · Réseau dense 2 étages",
    categoryId: "hydraulic_water",
    norm: "ASME B31.3",
    sector: "Hydraulique",
    complexity: "dense",
    orientationSummary: "Rack dense 2 niveaux",
    wilaya: "Tipaza",
    pressDesign: 65,
    tempC: 28,
    dnPrimary: 150,
    dnSecondary: 100,
    dnBranch: 50,
    pressureClass: "Class 600",
    schedule: "80",
    material: "ASTM A312 TP316L",
    service: "Eau Dessalée HP",
    serviceCode: "WA",
    color: "#0369A1",
    secondaryColor: "#38BDF8",
    pattern: "tier_rack_dense",
    extraLines: 2,
    fittingsMain: ["vanne_boisseau", "diaphragme", "bride_wn", "manometre"],
    fittingsAlt: ["clapet", "purge"],
    supports: ["mss_type_39", "mss_type_35", "mss_type_57"],
    foundationType: "structure_metallique",
    steelGrade: "AISI 316",
    envelope: { length: 9.8, width: 4.4, height: 4.4, x: -0.8, y: -0.8, z: 0, label: "Hall Osmose" },
  },
  {
    id: "demo_29_hy_drainage_siphon",
    code: "HY-06",
    title: "Collecteur Drainage & Siphon Fosse",
    subtitle: "Descente en fosse Z-2.4m · Pente 1.5%",
    categoryId: "hydraulic_water",
    norm: "EN 13480",
    sector: "Hydraulique",
    complexity: "intermediaire",
    orientationSummary: "Siphon vertical U-shaft",
    wilaya: "Constantine",
    pressDesign: 4,
    tempC: 22,
    dnPrimary: 250,
    pressureClass: "PN10",
    schedule: "STD",
    material: "PE100",
    service: "Eau Pluviale / Drainage",
    serviceCode: "WA",
    color: "#06B6D4",
    pattern: "u_shaft_riser",
    slopePercent: 1.5,
    fittingsMain: ["coude_90", "coude_45", "clapet", "purge"],
    supports: ["mss_type_8", "mss_type_39", "mss_type_35"],
    foundationType: "corbeau_ba",
    envelope: { length: 9.0, width: 4.2, height: 4.8, x: -0.8, y: -1.0, z: -2.2, label: "Fosse Siphon Drainage" },
  },
  {
    id: "demo_30_hy_surpresseur",
    code: "HY-07",
    title: "Surpresseur Eau Potable DN125",
    subtitle: "Double courbe 3D + clapets anti-bélier",
    categoryId: "hydraulic_water",
    norm: "EN 13480",
    sector: "Hydraulique",
    complexity: "simple",
    orientationSummary: "Routage L multi-axes X/Y/Z",
    wilaya: "Tizi Ouzou",
    pressDesign: 12,
    tempC: 20,
    dnPrimary: 125,
    pressureClass: "PN16",
    schedule: "40",
    material: "P265GH",
    service: "Eau Potable",
    serviceCode: "WA",
    color: "#2563EB",
    pattern: "l_bend_xyz",
    fittingsMain: ["clapet", "vanne_papillon", "coude_90", "manometre", "event"],
    supports: ["mss_type_39", "mss_type_1", "mss_type_35"],
    foundationType: "dalle_existante",
    envelope: { length: 7.4, width: 5.4, height: 4.0, x: -0.8, y: -0.8, z: 0, label: "Station Surpression" },
  },

  // =========================================================================
  // 5. GÉNIE CIVIL, CHAMBRES & VOLUMES (7 PLANS)
  // =========================================================================
  {
    id: "demo_31_gc_chambre_vanne",
    code: "GC-01",
    title: "Chambre de Vanne Enterrée BA",
    subtitle: "Béton C30/37 · Traversées étanches & radier",
    categoryId: "civil_chambers",
    norm: "EN 1992-4",
    sector: "Génie Civil",
    complexity: "intermediaire",
    orientationSummary: "Volume fermé traversées X",
    wilaya: "Alger",
    pressDesign: 16,
    tempC: 20,
    dnPrimary: 300,
    dnSecondary: 200,
    pressureClass: "PN16",
    schedule: "40",
    material: "P265GH",
    service: "Eau / Réseau Enterré",
    serviceCode: "WA",
    color: "#10B981",
    secondaryColor: "#34D399",
    pattern: "chamber_cross_wall",
    fittingsMain: ["vanne_opercule", "bride_wn", "event", "purge"],
    fittingsAlt: ["clapet", "jmi"],
    supports: ["mss_type_57", "mss_type_39", "mss_type_35"],
    foundationType: "massif_isole",
    envelope: { length: 6.4, width: 3.8, height: 3.0, x: -1.0, y: 0.0, z: 0, label: "Chambre Vanne BA" },
  },
  {
    id: "demo_32_gc_fosse_huileuse",
    code: "GC-02",
    title: "Fosse de Rétention & Égout Huileux",
    subtitle: "Descente enterrée Z-2.0m · Corbeaux béton armé",
    categoryId: "civil_chambers",
    norm: "ACI 318",
    sector: "Génie Civil",
    complexity: "intermediaire",
    orientationSummary: "Siphon U enterré",
    wilaya: "Hassi Messaoud",
    pressDesign: 6,
    tempC: 40,
    dnPrimary: 200,
    pressureClass: "PN10",
    schedule: "STD",
    material: "ASTM A106 Gr.B",
    service: "Effluent Huileux",
    serviceCode: "OW",
    color: "#059669",
    pattern: "u_shaft_riser",
    slopePercent: 1.0,
    fittingsMain: ["coude_90", "coude_45", "purge", "bride_so"],
    supports: ["mss_type_8", "mss_type_39", "mss_type_57"],
    foundationType: "corbeau_ba",
    envelope: { length: 8.8, width: 4.0, height: 4.6, x: -0.8, y: -1.0, z: -2.2, label: "Fosse Rétention BA" },
  },
  {
    id: "demo_33_gc_caniveau_tech",
    code: "GC-03",
    title: "Caniveau Technique Multi-Réseaux",
    subtitle: "2 niveaux enterrés · 4 tuyauteries sur corbeaux",
    categoryId: "civil_chambers",
    norm: "EN 1992-4",
    sector: "Génie Civil",
    complexity: "dense",
    orientationSummary: "Rack enterré 2 niveaux",
    wilaya: "Oran",
    pressDesign: 25,
    tempC: 55,
    dnPrimary: 200,
    dnSecondary: 150,
    dnBranch: 100,
    pressureClass: "PN25",
    schedule: "40",
    material: "P265GH",
    service: "Utilités Caniveau",
    serviceCode: "UT",
    color: "#34D399",
    secondaryColor: "#6EE7B7",
    pattern: "tier_rack_dense",
    extraLines: 2,
    fittingsMain: ["coude_90", "vanne_opercule", "bride_wn"],
    fittingsAlt: ["coude_45", "purge"],
    supports: ["mss_type_39", "mss_type_35", "mss_type_57"],
    foundationType: "corbeau_ba",
    envelope: { length: 10.0, width: 4.6, height: 4.2, x: -0.8, y: -0.8, z: 0, label: "Caniveau BA" },
  },
  {
    id: "demo_34_gc_abri_regulation",
    code: "GC-04",
    title: "Abri Régulation Gaz sur Radier",
    subtitle: "Volume confiné + station détente & bypass",
    categoryId: "civil_chambers",
    norm: "ASME B31.8",
    sector: "Génie Civil",
    complexity: "intermediaire",
    orientationSummary: "Bypass confiné sur radier",
    wilaya: "Ghardaïa",
    pressDesign: 40,
    tempC: 35,
    dnPrimary: 150,
    dnSecondary: 100,
    dnBranch: 50,
    pressureClass: "PN40",
    schedule: "40",
    material: "ASTM A106 Gr.B",
    service: "Gaz Détendu",
    serviceCode: "NG",
    color: "#047857",
    secondaryColor: "#F59E0B",
    pattern: "bypass_station",
    fittingsMain: ["poste_detente", "vanne_passage_total", "soupape", "manometre"],
    fittingsAlt: ["vanne_opercule", "event"],
    supports: ["mss_type_57", "mss_type_39"],
    foundationType: "dalle_existante",
    envelope: { length: 9.6, width: 3.8, height: 3.4, x: -0.8, y: -0.8, z: 0, label: "Abri Régulation BA" },
  },
  {
    id: "demo_35_gc_massif_ancrage",
    code: "GC-05",
    title: "Massif Isolé & Ancrage Lourd DN500",
    subtitle: "Platine 450×350×25 · Goujons chimiques M24",
    categoryId: "civil_chambers",
    norm: "ACI 318",
    sector: "Génie Civil",
    complexity: "simple",
    orientationSummary: "Lyre ancrée sur massifs lourds",
    wilaya: "Biskra",
    pressDesign: 55,
    tempC: 90,
    dnPrimary: 500,
    pressureClass: "Class 300",
    schedule: "40",
    material: "API 5L X52",
    service: "Transport Eau / Hydrocarbure",
    serviceCode: "HC",
    color: "#15803D",
    pattern: "expansion_lyre",
    fittingsMain: ["coude_3d", "bride_wn", "vanne_passage_total"],
    supports: ["mss_type_57", "mss_type_39", "mss_type_35"],
    foundationType: "massif_isole",
    envelope: { length: 9.8, width: 4.5, height: 5.5, x: -0.8, y: -1.0, z: 0, label: "Massifs Béton C30/37" },
  },
  {
    id: "demo_36_gc_local_pomperie",
    code: "GC-06",
    title: "Local Pomperie Traversée Voiles",
    subtitle: "Enveloppe fermée 6.4×4.0m · Supports plafond & sol",
    categoryId: "civil_chambers",
    norm: "EN 1992-4",
    sector: "Génie Civil",
    complexity: "intermediaire",
    orientationSummary: "Aller/retour traversées voiles BA",
    wilaya: "Batna",
    pressDesign: 16,
    tempC: 30,
    dnPrimary: 200,
    dnSecondary: 150,
    pressureClass: "PN16",
    schedule: "40",
    material: "P265GH",
    service: "Eau Technique",
    serviceCode: "CW",
    color: "#0D9488",
    secondaryColor: "#5EEAD4",
    pattern: "chamber_cross_wall",
    fittingsMain: ["vanne_papillon", "clapet", "coude_90", "bride_wn"],
    fittingsAlt: ["manometre", "purge"],
    supports: ["mss_type_1", "mss_type_39", "mss_type_57"],
    foundationType: "dalle_existante",
    envelope: { length: 6.8, width: 4.0, height: 3.4, x: -1.0, y: 0.0, z: 0, label: "Local Pomperie BA" },
  },
  {
    id: "demo_37_gc_galerie_souterraine",
    code: "GC-07",
    title: "Galerie Souterraine & Puissance Z",
    subtitle: "Montée cage technique +6.2m sur consoles BA",
    categoryId: "civil_chambers",
    norm: "EN 1992-4",
    sector: "Génie Civil",
    complexity: "intermediaire",
    orientationSummary: "Colonne verticale en gaine BA",
    wilaya: "Annaba",
    pressDesign: 20,
    tempC: 45,
    dnPrimary: 250,
    dnSecondary: 125,
    pressureClass: "PN25",
    schedule: "40",
    material: "P265GH",
    service: "Distribution Principale",
    serviceCode: "UT",
    color: "#14B8A6",
    secondaryColor: "#99F6E4",
    pattern: "vertical_column",
    fittingsMain: ["coude_90", "vanne_opercule", "bride_wn", "event"],
    fittingsAlt: ["coude_45", "purge"],
    supports: ["mss_type_8", "mss_type_57", "mss_type_35"],
    foundationType: "corbeau_ba",
    envelope: { length: 6.2, width: 4.0, height: 7.0, x: -0.8, y: -0.8, z: 0, label: "Gaine Verticale BA" },
  },

  // =========================================================================
  // 6. RACKS DENSES & MULTI-NIVEAUX (7 PLANS)
  // =========================================================================
  {
    id: "demo_38_rk_3niveaux_6lignes",
    code: "RK-01",
    title: "Pipe-Rack Dense 3 Niveaux (6 Lignes)",
    subtitle: "Charpente métallique · DN300 à DN100 · Décrochés Z",
    categoryId: "dense_racks",
    norm: "ASME B31.3",
    sector: "Pipe-Rack",
    complexity: "dense",
    orientationSummary: "3 niveaux × 2 nappes parallèles",
    wilaya: "Hassi Messaoud",
    pressDesign: 45,
    tempC: 120,
    dnPrimary: 300,
    dnSecondary: 200,
    dnBranch: 100,
    pressureClass: "Class 300",
    schedule: "40",
    material: "ASTM A106 Gr.B",
    service: "Inter-Unités",
    serviceCode: "UT",
    color: "#FB923C",
    secondaryColor: "#38BDF8",
    pattern: "tier_rack_dense",
    extraLines: 3,
    fittingsMain: ["coude_90", "bride_wn", "vanne_opercule"],
    fittingsAlt: ["coude_45", "vanne_boisseau"],
    supports: ["mss_type_39", "mss_type_35", "mss_type_57", "mss_type_51"],
    foundationType: "structure_metallique",
    envelope: { length: 10.2, width: 4.8, height: 5.8, x: -0.8, y: -0.8, z: 0, label: "Pipe-Rack Principal" },
  },
  {
    id: "demo_39_rk_pont_unites",
    code: "RK-02",
    title: "Pont Tuyauterie Inter-Unités",
    subtitle: "4 niveaux étagés (8 lignes) · Réseau ultra-dense",
    categoryId: "dense_racks",
    norm: "ASME B31.3",
    sector: "Pipe-Rack",
    complexity: "dense",
    orientationSummary: "4 niveaux × 2 nappes (8 lignes)",
    wilaya: "Skikda",
    pressDesign: 60,
    tempC: 160,
    dnPrimary: 250,
    dnSecondary: 150,
    dnBranch: 80,
    pressureClass: "Class 300",
    schedule: "40",
    material: "ASTM A106 Gr.B",
    service: "Transfert Procédé",
    serviceCode: "PR",
    color: "#F97316",
    secondaryColor: "#A78BFA",
    pattern: "tier_rack_dense",
    extraLines: 4,
    fittingsMain: ["coude_90", "vanne_passage_total", "diaphragme"],
    fittingsAlt: ["bride_wn", "clapet"],
    supports: ["mss_type_39", "mss_type_35", "mss_type_26", "mss_type_51"],
    foundationType: "structure_metallique",
    envelope: { length: 10.4, width: 5.0, height: 7.2, x: -0.8, y: -0.8, z: 0, label: "Pont Inter-Unités" },
  },
  {
    id: "demo_40_rk_nappe_collecteurs",
    code: "RK-03",
    title: "Nappe 5 Collecteurs Parallèles",
    subtitle: "Distribution compacte · Vannes alignées sur rack",
    categoryId: "dense_racks",
    norm: "MSS SP-58",
    sector: "Pipe-Rack",
    complexity: "dense",
    orientationSummary: "5 lignes parallèles + collecteurs",
    wilaya: "Arzew",
    pressDesign: 35,
    tempC: 80,
    dnPrimary: 200,
    dnSecondary: 125,
    pressureClass: "Class 300",
    schedule: "40",
    material: "ASTM A106 Gr.B",
    service: "Collecte Produits",
    serviceCode: "HC",
    color: "#EA580C",
    secondaryColor: "#22D3EE",
    pattern: "parallel_manifold",
    extraLines: 5,
    fittingsMain: ["vanne_boisseau", "clapet", "bride_wn", "te_egal"],
    fittingsAlt: ["vanne_opercule", "manometre"],
    supports: ["mss_type_39", "mss_type_35", "mss_type_57"],
    foundationType: "structure_metallique",
    envelope: { length: 8.6, width: 8.6, height: 3.2, x: -1.0, y: -0.8, z: 0, label: "Nappe Collecteurs" },
  },
  {
    id: "demo_41_rk_lyre_double",
    code: "RK-04",
    title: "Double Lyre Thermique Superposée",
    subtitle: "Aller/retour vapeur & condensat · Guides + points fixes",
    categoryId: "dense_racks",
    norm: "ASME B31.3",
    sector: "Pipe-Rack",
    complexity: "intermediaire",
    orientationSummary: "2 lyres parallèles X/Y/Z",
    wilaya: "El Tarf",
    pressDesign: 32,
    tempC: 260,
    dnPrimary: 200,
    dnSecondary: 100,
    pressureClass: "Class 300",
    schedule: "80",
    material: "P265GH",
    service: "Vapeur & Condensat",
    serviceCode: "ST",
    color: "#EF4444",
    secondaryColor: "#F59E0B",
    pattern: "expansion_lyre",
    extraLines: 2,
    fittingsMain: ["coude_3d", "vanne_soupape", "bride_wn"],
    fittingsAlt: ["coude_90", "purge"],
    supports: ["mss_type_51", "mss_type_35", "mss_type_57"],
    foundationType: "structure_metallique",
    envelope: { length: 9.8, width: 5.5, height: 5.4, x: -0.8, y: -0.8, z: 0, label: "Zone Lyre Thermique" },
  },
  {
    id: "demo_42_rk_carrefour_xyz",
    code: "RK-05",
    title: "Carrefour 3D Complex X / Y / Z",
    subtitle: "8 changements d'axe successifs · Multi-élévations",
    categoryId: "dense_racks",
    norm: "ASME B31.3",
    sector: "Pipe-Rack",
    complexity: "dense",
    orientationSummary: "Double boucle 3D sur 3 élévations",
    wilaya: "In Amenas",
    pressDesign: 50,
    tempC: 95,
    dnPrimary: 250,
    pressureClass: "Class 300",
    schedule: "40",
    material: "API 5L X52",
    service: "Boucle Transfert",
    serviceCode: "HC",
    color: "#F59E0B",
    pattern: "double_loop_3d",
    fittingsMain: ["coude_90", "coude_45", "coude_180", "vanne_passage_total", "bride_wn"],
    supports: ["mss_type_51", "mss_type_35", "mss_type_1", "mss_type_57"],
    foundationType: "structure_metallique",
    envelope: { length: 7.8, width: 5.6, height: 5.4, x: -0.8, y: -0.8, z: 0, label: "Carrefour 3D Rack" },
  },
  {
    id: "demo_43_rk_colonne_riser",
    code: "RK-06",
    title: "Colonne Montante Multi-Niveaux",
    subtitle: "Riser vertical DN300 · Colliers MSS Type 8 & pendards",
    categoryId: "dense_racks",
    norm: "MSS SP-58",
    sector: "Pipe-Rack",
    complexity: "intermediaire",
    orientationSummary: "Riser vertical Z+6.2m + branche",
    wilaya: "Béjaïa",
    pressDesign: 25,
    tempC: 70,
    dnPrimary: 300,
    dnSecondary: 150,
    pressureClass: "PN25",
    schedule: "40",
    material: "ASTM A106 Gr.B",
    service: "Montée Principale",
    serviceCode: "UT",
    color: "#D97706",
    secondaryColor: "#38BDF8",
    pattern: "vertical_column",
    fittingsMain: ["coude_90", "vanne_papillon", "bride_wn", "event"],
    fittingsAlt: ["coude_45", "manometre"],
    supports: ["mss_type_8", "mss_type_1", "mss_type_35"],
    foundationType: "structure_metallique",
    envelope: { length: 6.4, width: 4.0, height: 7.0, x: -0.8, y: -0.8, z: 0, label: "Tour Riser" },
  },
  {
    id: "demo_44_rk_faisceau_condensat",
    code: "RK-07",
    title: "Faisceau Condensat 3 Branches",
    subtitle: "Pente 1% · Collecte multiple sur rack bas",
    categoryId: "dense_racks",
    norm: "ASME B31.3",
    sector: "Pipe-Rack",
    complexity: "intermediaire",
    orientationSummary: "Arbre 3 piquages en pente",
    wilaya: "Skikda",
    pressDesign: 16,
    tempC: 110,
    dnPrimary: 150,
    dnSecondary: 80,
    dnBranch: 50,
    pressureClass: "Class 150",
    schedule: "40",
    material: "P265GH",
    service: "Condensat Vapeur",
    serviceCode: "ST",
    color: "#FB7185",
    secondaryColor: "#FDBA74",
    pattern: "branch_tree",
    slopePercent: 1.0,
    fittingsMain: ["weldolet", "vanne_soupape", "purge", "fond_bombe"],
    fittingsAlt: ["coude_90", "clapet"],
    supports: ["mss_type_39", "mss_type_1", "mss_type_35"],
    foundationType: "structure_metallique",
    envelope: { length: 10.2, width: 6.4, height: 3.8, x: -1.0, y: -3.0, z: 0, label: "Collecte Condensat" },
  },

  // =========================================================================
  // 7. RÉDUCTIONS, VANNES & MSS SP-58 (6 PLANS)
  // =========================================================================
  {
    id: "demo_45_rv_banc_reduction",
    code: "RV-01",
    title: "Banc de Réductions Concentrique / Excentrique",
    subtitle: "DN400 → DN200 → DN100 · Contrôle pertes de charge",
    categoryId: "reductions_valves",
    norm: "ASME B16.9",
    sector: "Robinetterie",
    complexity: "intermediaire",
    orientationSummary: "Réductions étagées X/Y/Z",
    wilaya: "Alger",
    pressDesign: 40,
    tempC: 60,
    dnPrimary: 400,
    dnSecondary: 200,
    dnBranch: 100,
    pressureClass: "Class 300",
    schedule: "40",
    material: "ASTM A106 Gr.B",
    service: "Banc Réduction",
    serviceCode: "PR",
    color: "#EC4899",
    secondaryColor: "#F472B6",
    pattern: "step_reduction_line",
    fittingsMain: ["reduction_concentrique", "reduction_excentrique", "bride_wn"],
    supports: ["mss_type_39", "mss_type_35", "mss_type_57"],
    foundationType: "dalle_existante",
    envelope: { length: 9.2, width: 3.2, height: 4.0, x: -0.8, y: -1.0, z: 0, label: "Banc Réduction" },
  },
  {
    id: "demo_46_rv_instrumentation",
    code: "RV-02",
    title: "Ligne Instrumentation Complète",
    subtitle: "Manomètre, diaphragme, prise P, purge & évent",
    categoryId: "reductions_valves",
    norm: "ASME MFC-3M",
    sector: "Instrumentation",
    complexity: "simple",
    orientationSummary: "Boucle mesure horizontale",
    wilaya: "Hassi R'Mel",
    pressDesign: 50,
    tempC: 45,
    dnPrimary: 150,
    dnBranch: 25,
    pressureClass: "Class 600",
    schedule: "80",
    material: "ASTM A312 TP316L",
    service: "Boucle Mesure",
    serviceCode: "IN",
    color: "#DB2777",
    secondaryColor: "#F9A8D4",
    pattern: "horizontal_loop",
    fittingsMain: ["diaphragme", "debitmetre", "thermometre", "manometre", "prise_pression", "purge", "event", "robinet_pointeau"],
    supports: ["mss_type_39", "mss_type_35"],
    foundationType: "dalle_existante",
    steelGrade: "AISI 316",
    envelope: { length: 7.5, width: 6.2, height: 2.8, x: -0.8, y: -0.8, z: 0, label: "Poste Mesure" },
  },
  {
    id: "demo_47_rv_regulation_psv",
    code: "RV-03",
    title: "Station Régulation Double File & PSV",
    subtitle: "API 526 / API 6D · Bypass complet & soupape sécurité",
    categoryId: "reductions_valves",
    norm: "API 6D / API 526",
    sector: "Robinetterie",
    complexity: "dense",
    orientationSummary: "Station double file + bypass",
    wilaya: "Arzew",
    pressDesign: 80,
    tempC: 65,
    dnPrimary: 200,
    dnSecondary: 150,
    dnBranch: 100,
    pressureClass: "Class 600",
    schedule: "80",
    material: "API 5L X52",
    service: "Régulation Pression",
    serviceCode: "NG",
    color: "#BE185D",
    secondaryColor: "#F472B6",
    pattern: "bypass_station",
    fittingsMain: ["vanne_soupape", "soupape", "poste_detente", "vanne_boisseau"],
    fittingsAlt: ["clapet_bille", "manometre", "event"],
    supports: ["mss_type_57", "mss_type_39", "mss_type_35"],
    foundationType: "massif_isole",
    envelope: { length: 9.6, width: 3.8, height: 3.6, x: -0.8, y: -0.8, z: 0, label: "Station Régulation" },
  },
  {
    id: "demo_48_rv_mss_all_7",
    code: "RV-04",
    title: "Catalogue Complet 7 Supports MSS SP-58",
    subtitle: "Types 1, 8, 26, 35, 39, 51 & 57 sur un seul réseau",
    categoryId: "reductions_valves",
    norm: "MSS SP-58 / SP-69",
    sector: "Supportage MSS",
    complexity: "dense",
    orientationSummary: "Double boucle 3D avec 7 types MSS",
    wilaya: "Oran",
    pressDesign: 40,
    tempC: 180,
    dnPrimary: 200,
    pressureClass: "Class 300",
    schedule: "40",
    material: "ASTM A106 Gr.B",
    service: "Démo Supportage MSS",
    serviceCode: "MS",
    color: "#F472B6",
    pattern: "double_loop_3d",
    fittingsMain: ["coude_90", "bride_wn", "vanne_opercule", "clapet", "manometre"],
    supports: [
      "mss_type_1",
      "mss_type_8",
      "mss_type_26",
      "mss_type_35",
      "mss_type_39",
      "mss_type_51",
      "mss_type_57",
    ],
    foundationType: "massif_isole",
    envelope: { length: 7.5, width: 5.6, height: 5.4, x: -0.8, y: -0.8, z: 0, label: "Banc MSS SP-58" },
  },
  {
    id: "demo_49_rv_test_hydro_hp",
    code: "RV-05",
    title: "Banc Épreuve Hydraulique 150 bar",
    subtitle: "Brides pleines, vannes aiguilles & manomètres étalonnés",
    categoryId: "reductions_valves",
    norm: "ASME B31.3",
    sector: "Essais HP",
    complexity: "simple",
    orientationSummary: "Ligne simple à réductions & purge",
    wilaya: "Sétif",
    pressDesign: 150,
    tempC: 25,
    dnPrimary: 100,
    dnSecondary: 50,
    dnBranch: 25,
    pressureClass: "Class 900",
    schedule: "XXS",
    material: "ASTM A106 Gr.B",
    service: "Test Hydrostatique",
    serviceCode: "HT",
    color: "#E11D48",
    secondaryColor: "#FB7185",
    pattern: "step_reduction_line",
    fittingsMain: ["bride_pleine", "lunette_isolement", "vanne_boisseau", "manometre", "robinet_pointeau"],
    supports: ["mss_type_57", "mss_type_39"],
    foundationType: "dalle_existante",
    envelope: { length: 9.0, width: 3.0, height: 4.0, x: -0.8, y: -1.0, z: 0, label: "Fosse Test Hydro" },
  },
  {
    id: "demo_50_rv_brides_multi_types",
    code: "RV-06",
    title: "Collecteur Multi-Brides WN / SO / SW / LJ",
    subtitle: "Toutes technologies d'assemblages bridés ASME B16.5",
    categoryId: "reductions_valves",
    norm: "ASME B16.5",
    sector: "Assemblages Bridés",
    complexity: "intermediaire",
    orientationSummary: "Arbre 3 branches multi-brides",
    wilaya: "Constantine",
    pressDesign: 35,
    tempC: 90,
    dnPrimary: 200,
    dnSecondary: 100,
    dnBranch: 50,
    pressureClass: "Class 300",
    schedule: "40",
    material: "ASTM A106 Gr.B",
    service: "Assemblages Bridés",
    serviceCode: "BR",
    color: "#9D174D",
    secondaryColor: "#F472B6",
    pattern: "branch_tree",
    fittingsMain: ["bride_wn", "bride_so", "bride_sw", "bride_lap_joint", "joint", "jmi"],
    fittingsAlt: ["vanne_opercule", "bride_pleine"],
    supports: ["mss_type_39", "mss_type_35", "mss_type_57"],
    foundationType: "massif_isole",
    envelope: { length: 10.2, width: 6.4, height: 3.8, x: -1.0, y: -3.0, z: 0, label: "Banc Brides ASME" },
  },
];

export const PDI_DEMO_PLANS_50: DemoPlanDescriptor[] = DEMO_SPECS_50.map((spec) => ({
  id: spec.id,
  code: spec.code,
  title: spec.title,
  subtitle: spec.subtitle,
  categoryId: spec.categoryId,
  norm: spec.norm,
  sector: spec.sector,
  complexity: spec.complexity,
  orientationSummary: spec.orientationSummary,
  dnRange:
    spec.dnBranch && spec.dnBranch !== spec.dnPrimary
      ? `DN${spec.dnPrimary}→DN${spec.dnBranch}`
      : spec.dnSecondary && spec.dnSecondary !== spec.dnPrimary
        ? `DN${spec.dnPrimary}/DN${spec.dnSecondary}`
        : `DN${spec.dnPrimary}`,
  pressureClass: spec.pressureClass,
  designPressureBar: spec.pressDesign,
  material: spec.material,
  envelopePreset: "custom",
  tags: spec.tags || [spec.norm, spec.pressureClass, spec.sector],
  build: () => buildPlanFromSpec(spec),
}));

export function getDemoPlansByCategory(categoryId: DemoPlanCategoryId): DemoPlanDescriptor[] {
  return PDI_DEMO_PLANS_50.filter((plan) => plan.categoryId === categoryId);
}

export function generateDemoPlanById(id: string): NewDemoData | null {
  const plan = PDI_DEMO_PLANS_50.find((item) => item.id === id);
  return plan ? plan.build() : null;
}
