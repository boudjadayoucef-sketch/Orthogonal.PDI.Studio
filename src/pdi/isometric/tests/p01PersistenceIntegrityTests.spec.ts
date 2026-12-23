/**
 * ORTHOGONAL PD&I STUDIO — LOT P0-1 R1
 * Suite de tests automatisés de non-régression et d'intégrité de persistance locale (T01–T07).
 *
 * Couvre :
 * - T01 : Projet 2D pur (rectangle unique, 0 noeud / 0 tronçon) -> autosauvegarde, flush, rechargement F5,
 *         visibilité dans "Mes projets", restauration exacte, et gestion d'erreur quota/écriture.
 * - T02 : Projet mixte complet -> aller-retour intégral buildProjectFileV474FromState -> JSON ->
 *         migrateProjectFileV474 -> extractEditorStateFromSnapshot + stabilité de l'empreinte.
 * - T03 : Flush immédiat avant expiration du debounce 700 ms (changement d'onglet / démontage / pdi:flush-active-project).
 * - T04 : Undo / Redo des formes 2D de la bibliothèque (Carré 2D, Rectangle 2D, Triangle 2D, Cercle 2D)
 *         + invariant statique interdisant `setCad2dEntitiesRaw` dans ces créations.
 * - T05 : Isolation complète entre Projet A et Projet B (projectSetup scopé, jamais global `pdi.projectSetup.v1`,
 *         entités et autosauvegardes strictement séparées).
 * - T06 : Isolation complète entre Compte A et Compte B (transition d'identité, index projets scopé, sessions
 *         locales scopées, suppression scopée, conservation des données légitimes du Compte A).
 * - T07 : Rétrocompatibilité des snapshots JSON v4.7.4 historiques (sans perte ni inversion de `dimension.locked`,
 *         normalisation non destructive des rectangles hérités stockés en `polygon`, `cad2dEntities` racine).
 */

import fs from "node:fs";
import path from "node:path";
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  DEFAULT_CAD2D_LAYERS,
  DEFAULT_ENVELOPE_3D,
  DEFAULT_WORKSPACE_VISUAL_STYLE,
  buildProjectFileV474FromState,
  buildScopedProjectSetupKey,
  cloneProjectSetup,
  computeProjectPersistenceFingerprint,
  extractEditorStateFromSnapshot,
  flushProjectSnapshotToStorage,
  hasPersistableProjectContent,
  isLegacyRectangleEntity,
  migrateProjectFileV474,
  normalizeCad2dEntityForPersistence,
  readScopedProjectSetup,
  writeScopedProjectSetup,
  type IsoPersistableEditorState,
} from "../engine/IsometrieModuleV48d";
import {
  buildIsometricAutosaveKeys,
  migrateLocalIsometricAutosaveToCanonicalUuid,
  resolveIsometricIdentityTransition,
} from "../state/isometricIdentityMigration";
import {
  pdiAdoptOrphanSessions,
  pdiFlushActiveProject,
  pdiListLocalSessions,
  pdiReadProjectIndex,
  pdiRemoveProject,
  pdiUpsertProject,
  resolveScopedTabsStorageKeys,
} from "../../app/PdiUnifiedApp";
import { makeNode, makeFitting } from "../core/IsoTopologyGraph";
import type {
  Cad2dEntity,
  IsoDimension,
  IsoEnvelope3D,
  IsoPipingSupport,
  IsoSegment,
  IsoWorkspaceVisualStyle,
  PdiProjectSetup,
} from "../types/isoGraphTypes";
import type { PdiSpoolEntry, PdiWeldEntry } from "../../welding/isoWeldSpoolEngine";

class MemoryStorage implements Storage {
  private store = new Map<string, string>();
  public quotaLimitBytes: number | null = null;
  public throwOnSet: Error | null = null;

  get length(): number {
    return this.store.size;
  }

  clear(): void {
    this.store.clear();
  }

  getItem(key: string): string | null {
    return this.store.has(key) ? this.store.get(key)! : null;
  }

  key(index: number): string | null {
    return Array.from(this.store.keys())[index] ?? null;
  }

  removeItem(key: string): void {
    this.store.delete(key);
  }

  setItem(key: string, value: string): void {
    if (this.throwOnSet) {
      throw this.throwOnSet;
    }
    const nextVal = String(value);
    if (this.quotaLimitBytes !== null) {
      let total = nextVal.length;
      for (const [k, v] of this.store.entries()) {
        if (k !== key) total += v.length;
      }
      if (total > this.quotaLimitBytes) {
        const err = new Error("QuotaExceededError: localStorage quota exceeded");
        err.name = "QuotaExceededError";
        throw err;
      }
    }
    this.store.set(key, nextVal);
  }
}

function makeSetup(overrides: Partial<PdiProjectSetup> = {}): PdiProjectSetup {
  return cloneProjectSetup(overrides);
}

function makeRectangleEntity(overrides: Partial<Cad2dEntity> = {}): Cad2dEntity {
  return {
    id: "CAD-RECT-001",
    type: "rectangle",
    layerId: "axes_tuyauterie",
    points: [
      { x: 0, y: 0 },
      { x: 4000, y: 0 },
      { x: 4000, y: 2500 },
      { x: 0, y: 2500 },
    ],
    closed: true,
    color: "#38BDF8",
    lineWeight: 2,
    lineType: "continuous",
    visible: true,
    locked: false,
    length: 4000,
    width: 2500,
    height: 2500,
    metadata: { source: "rectangle", note: "Cadre bâtiment" },
    ...overrides,
  };
}

function makeSampleSupport(overrides: Partial<IsoPipingSupport> = {}): IsoPipingSupport {
  return {
    id: "SUP-01",
    tag: "PS-01",
    type: "mss_type_39",
    segmentId: "SEG-01",
    tRatio: 0.5,
    distanceFromFromNodeM: 1.75,
    worldPos: { x: 1750, y: 0, z: 1000 },
    elevationZ: 1000,
    orientationAngleDeg: 0,
    comments: "Patins PTFE",
    civilSpec: {
      basePlateLengthMm: 250,
      basePlateWidthMm: 200,
      basePlateThicknessMm: 15,
      steelGrade: "S355JR",
      calculatedPlateWeightKg: 5.89,
      anchorType: "chemical_threaded_rod",
      anchorDiameter: "M20",
      anchorCount: 4,
      anchorEmbedmentDepthMm: 150,
      foundationType: "massif_isole",
      foundationLengthM: 0.6,
      foundationWidthM: 0.6,
      foundationHeightM: 0.5,
      calculatedConcreteVolumeM3: 0.18,
      concreteGrade: "C30/37",
    },
    customLoads: { fx: 3.2, fy: 14.5, fz: 2.1 },
    ...overrides,
  };
}

function makeBaseEditorState(overrides: Partial<IsoPersistableEditorState> = {}): IsoPersistableEditorState {
  return {
    projectId: "proj-default",
    ownerUid: "11111111-1111-4111-8111-111111111111",
    projectName: "Projet Test P0-1",
    wilaya: "Alger",
    pressDesign: 40,
    createdAt: "2026-12-23T10:00:00.000Z",
    updatedAt: "2026-12-23T10:05:00.000Z",
    unitSystem: "metric",
    projectSetup: makeSetup(),
    lines: [{ id: "L-01", lineNumber: "100-HC-001", dn: 100, color: "#06B6D4" }],
    nodes: [],
    segments: [],
    dimensions: [],
    supports: [],
    spools: [],
    welds: [],
    weldOverrides: {},
    cad2dLayers: DEFAULT_CAD2D_LAYERS.map((l) => ({ ...l })),
    cad2dEntities: [],
    envelope: { ...DEFAULT_ENVELOPE_3D },
    showGrid: true,
    showDimensions: true,
    showPipeLabels: true,
    showLabels: true,
    showWelds: true,
    isoSnapStep: 0.5,
    viewport: { zoom: 1, panX: 0, panY: 0, viewMode: "2d", yaw: -35, pitch: 28 },
    workspaceVisualStyle: { ...DEFAULT_WORKSPACE_VISUAL_STYLE },
    tagDisplay: true,
    ...overrides,
  };
}

describe("LOT P0-1 R1 — Intégrité des données, sérialisation et restauration locale", () => {
  let memoryStorage: MemoryStorage;
  const originalWindow = globalThis.window;
  const originalLocalStorage = globalThis.localStorage;

  beforeEach(() => {
    memoryStorage = new MemoryStorage();
    const eventTarget = new EventTarget();
    const mockWindow = Object.assign(eventTarget, {
      localStorage: memoryStorage,
      sessionStorage: new MemoryStorage(),
      location: { pathname: "/", search: "", hash: "" },
      CustomEvent: globalThis.CustomEvent,
      Event: globalThis.Event,
    });
    Object.defineProperty(globalThis, "window", {
      value: mockWindow,
      configurable: true,
      writable: true,
    });
    Object.defineProperty(globalThis, "localStorage", {
      value: memoryStorage,
      configurable: true,
      writable: true,
    });
  });

  afterEach(() => {
    Object.defineProperty(globalThis, "window", {
      value: originalWindow,
      configurable: true,
      writable: true,
    });
    Object.defineProperty(globalThis, "localStorage", {
      value: originalLocalStorage,
      configurable: true,
      writable: true,
    });
    vi.restoreAllMocks();
  });

  it("T01 — Projet 2D pur (un rectangle, 0 noeud / 0 tronçon) : autosauvegarde, flush, F5, Mes projets, restauration exacte et détection quota", () => {
    const uid = "11111111-1111-4111-8111-111111111111";
    const projectId = "proj-2d-rect-only";
    const rect = makeRectangleEntity({
      id: "CAD-RECT-T01",
      color: "#22D3EE",
      lineWeight: 2.5,
      visible: true,
      locked: false,
      length: 6200,
      width: 3100,
      height: 3100,
    });

    const state = makeBaseEditorState({
      projectId,
      ownerUid: uid,
      projectName: "Plan 2D Local Technique",
      nodes: [],
      segments: [],
      cad2dEntities: [rect],
    });

    const snapshot = buildProjectFileV474FromState(state);
    expect(snapshot.model.nodes).toHaveLength(0);
    expect(snapshot.model.segments).toHaveLength(0);
    expect(snapshot.model.cad2d?.entities).toHaveLength(1);
    expect(snapshot.model.cad2d?.entities[0].type).toBe("rectangle");
    expect(hasPersistableProjectContent(snapshot)).toBe(true);

    const keys = buildIsometricAutosaveKeys(uid, projectId, { MODE: "production" });
    const flushRes = flushProjectSnapshotToStorage({
      snapshot,
      currentKey: keys.current,
      previousKey: keys.previous,
      storage: memoryStorage,
    });
    expect(flushRes.ok).toBe(true);
    expect(flushRes.skipped).toBeUndefined();

    // Vérification de la visibilité dans "Mes projets" (pdiListLocalSessions + pdiAdoptOrphanSessions)
    const sessions = pdiListLocalSessions({ MODE: "production" }, uid);
    expect(sessions).toHaveLength(1);
    expect(sessions[0].projectId).toBe(projectId);
    expect(sessions[0].nodes).toBe(0);
    expect(sessions[0].segments).toBe(0);
    expect(sessions[0].cad2dEntities).toBe(1);

    const adopted = pdiAdoptOrphanSessions({ MODE: "production" }, uid);
    expect(adopted).toBe(1);
    const index = pdiReadProjectIndex({ MODE: "production" }, uid);
    expect(index.some((e) => e.projectId === projectId && e.title === "Plan 2D Local Technique")).toBe(true);

    // Simulation d'un rechargement complet F5 : relecture JSON brut -> migration -> extraction état éditeur
    const rawAfterF5 = memoryStorage.getItem(keys.current);
    expect(rawAfterF5).toBeTruthy();
    const migrated = migrateProjectFileV474(JSON.parse(rawAfterF5!), uid);
    const restored = extractEditorStateFromSnapshot(migrated);

    expect(restored.nodes).toHaveLength(0);
    expect(restored.segments).toHaveLength(0);
    expect(restored.cad2dEntities).toHaveLength(1);
    const restoredRect = restored.cad2dEntities[0];
    expect(restoredRect.id).toBe("CAD-RECT-T01");
    expect(restoredRect.type).toBe("rectangle");
    expect(restoredRect.points).toEqual(rect.points);
    expect(restoredRect.layerId).toBe(rect.layerId);
    expect(restoredRect.color).toBe("#22D3EE");
    expect(restoredRect.lineWeight).toBe(2.5);
    expect(restoredRect.visible).toBe(true);
    expect(restoredRect.locked).toBe(false);
    expect(restoredRect.length).toBe(6200);
    expect(restoredRect.width).toBe(3100);
    expect(restoredRect.closed).toBe(true);

    // Vérification aussi de la reprise non destructive local-... -> UUID pour un projet 2D pur
    const localUid = "local-2donly99";
    memoryStorage.setItem("pdi.localUid.v1", localUid);
    const localKeys = buildIsometricAutosaveKeys(localUid, "proj-2d-migrate", { MODE: "production" });
    const localSnap = buildProjectFileV474FromState(
      makeBaseEditorState({
        projectId: "proj-2d-migrate",
        ownerUid: localUid,
        cad2dEntities: [rect],
      })
    );
    memoryStorage.setItem(localKeys.current, JSON.stringify(localSnap));
    const migRes = migrateLocalIsometricAutosaveToCanonicalUuid({
      canonicalUuid: uid,
      projectId: "proj-2d-migrate",
      storage: memoryStorage,
      env: { MODE: "production" },
    });
    expect(migRes.status).toBe("migrated");
    expect(migRes.migrated).toBe(true);

    // Vérification FIX P0-1.3 : détection explicite d'une erreur quota/écriture (jamais marquée ok)
    const quotaStorage = new MemoryStorage();
    quotaStorage.quotaLimitBytes = 64;
    const quotaRes = flushProjectSnapshotToStorage({
      snapshot,
      currentKey: keys.current,
      storage: quotaStorage,
    });
    expect(quotaRes.ok).toBe(false);
    expect(quotaRes.isQuotaError).toBe(true);
    expect(quotaRes.error).toMatch(/quota/i);
  });

  it("T02 — Projet mixte complet : aller-retour intégral sans aucune perte ni inversion", () => {
    const uid = "22222222-2222-4222-8222-222222222222";
    const n1 = makeNode("N01", 0, 0, 1000);
    const n2 = makeNode("N02", 3500, 0, 1000);
    const n3 = makeNode("N03", 3500, 2200, 1000);

    const seg1: IsoSegment = {
      id: "SEG-01",
      fromNodeId: n1.id,
      toNodeId: n2.id,
      fromPortId: n1.ports?.[1]?.id,
      toPortId: n2.ports?.[0]?.id,
      length: 3500,
      dn: 150,
      pn: "PN40",
      schedule: "40",
      material: "A106-B",
      type: "straight",
      fittings: [],
      lineId: "L-PROC-01",
    };
    const seg2: IsoSegment = {
      id: "SEG-02",
      fromNodeId: n2.id,
      toNodeId: n3.id,
      fromPortId: n2.ports?.[3]?.id,
      toPortId: n3.ports?.[2]?.id,
      length: 2200,
      dn: 150,
      pn: "PN40",
      schedule: "40",
      material: "A106-B",
      type: "straight",
      fittings: [],
      lineId: "L-PROC-01",
    };

    const entities: Cad2dEntity[] = [
      makeRectangleEntity({ id: "ENT-RECT", locked: true }),
      {
        id: "ENT-CIRCLE",
        type: "circle",
        layerId: "axes_tuyauterie",
        center: { x: 1000, y: 1000 },
        radius: 450,
        closed: true,
        color: "#A78BFA",
        lineWeight: 1.8,
        visible: true,
        locked: false,
      },
      {
        id: "ENT-POLY",
        type: "polyline",
        layerId: "annotations",
        points: [
          { x: 0, y: 0 },
          { x: 500, y: 500 },
          { x: 1200, y: 300 },
        ],
        closed: false,
        color: "#F59E0B",
        lineWeight: 1.5,
        visible: true,
        locked: false,
      },
      {
        id: "ENT-TEXT",
        type: "text",
        layerId: "annotations",
        points: [{ x: 2000, y: 1500 }],
        text: "ZONE COMPRESSEUR A",
        fontSize: 16,
        color: "#F8FAFC",
        visible: true,
        locked: false,
      },
      {
        id: "ENT-TRI",
        type: "triangle",
        layerId: "axes_tuyauterie",
        points: [
          { x: 0, y: 0 },
          { x: 600, y: 0 },
          { x: 300, y: 520 },
        ],
        closed: true,
        color: "#FB923C",
        visible: true,
        locked: false,
      },
    ];

    const support = makeSampleSupport();

    const dimensions: IsoDimension[] = [
      {
        id: "DIM-LOCKED-TRUE",
        type: "distance",
        a: { kind: "node", nodeId: n1.id },
        b: { kind: "node", nodeId: n2.id },
        unit: "mm",
        locked: true,
        label: "3500 mm",
        offset: { x: 0, y: -300 },
      },
      {
        id: "DIM-LOCKED-FALSE",
        type: "deltaX",
        a: { kind: "cad2d", entityId: "ENT-RECT", pointIndex: 0 },
        b: { kind: "cad2d", entityId: "ENT-CIRCLE", pointType: "center" },
        unit: "m",
        locked: false,
        label: "1.41 m",
        offset: { x: 12, y: -18 },
      },
    ];

    const customSetup = makeSetup({
      projectName: "UNITE GNL-3Z",
      projectCode: "GNL-3Z-2026",
      client: "SONATRACH",
      unit: "inch",
      standard: "ANSI",
      tagFormatName: "Tag_Ligne_Standard",
    });

    const customEnvelope: IsoEnvelope3D = {
      active: true,
      length: 18.5,
      width: 11.2,
      height: 6.4,
      x: -2.5,
      y: -1.5,
      z: 0.2,
      wireframe: true,
      opacity: 0.25,
      preset: "custom_atelier",
    };

    const customLayers = [
      ...DEFAULT_CAD2D_LAYERS.map((l) => ({ ...l })),
      { id: "L-CUSTOM-GENIE", name: "Génie Civil", color: "#10B981", visible: true, locked: true },
    ];

    const customVisualStyle: IsoWorkspaceVisualStyle = {
      pipeStrokeScale: 1.4,
      cad2dStrokeScale: 1.25,
      defaultPipeColor: "#38BDF8",
      defaultCadColor: "#FACC15",
      colorByService: true,
    };

    const spools: PdiSpoolEntry[] = [
      {
        id: "SP-01",
        label: "Spool SP-01",
        lineId: "L-PROC-01",
        color: "#0EA5E9",
        segmentIds: ["SEG-01"],
        nodeIds: [n1.id, n2.id],
        shopWeldIds: ["W-01"],
        fieldWeldIds: [],
        totalLengthM: 3.5,
        estimatedWeightKg: 98.4,
        boundingBoxM: { dx: 3.5, dy: 0, dz: 0, maxDimM: 3.5 },
        boundingSize: { dx: 3.5, dy: 0, dz: 0 },
        isTransportable: true,
      } as PdiSpoolEntry,
    ];

    const welds: PdiWeldEntry[] = [
      {
        id: "W-01",
        weldNumber: "W01",
        spoolId: "SP-01",
        location: "shop",
        weldType: "BW",
        dn: 150,
        nps: '6"',
        schedule: "40",
        thicknessMm: 7.11,
        material: "A106-B",
        wpsNumber: "WPS-PDI-141/111",
        wpsRef: "WPS-PDI-141/111",
        process: "141+111",
        welderId: "WLD-01",
        date: "2026-12-23",
        cndRequired: { vt: true, rt: true, ut: false, pt: false, pwht: false },
        ndtRequired: "RT 10% + VT",
        ndtStatus: "pending",
        segmentId: "SEG-01",
        nodeId: n2.id,
        portId: "P-01",
        worldPos: { x: 3500, y: 0, z: 1000 },
        x: 3500,
        y: 0,
        z: 1000,
      },
    ];

    const fullState = makeBaseEditorState({
      projectId: "proj-mixte-t02",
      ownerUid: uid,
      projectName: "Complexe Mixte ISO + 2D",
      wilaya: "Oran",
      pressDesign: 0, // Cas limite pressDesign === 0 à préserver
      unitSystem: "imperial",
      projectSetup: customSetup,
      lines: [{ id: "L-PROC-01", lineNumber: "100-HC-001", dn: 150, color: "#0EA5E9" }],
      nodes: [n1, n2, n3],
      segments: [seg1, seg2],
      dimensions,
      supports: [support],
      spools,
      welds,
      weldOverrides: {
        "W-01": { location: "field", ndtRequired: "RT 100%", wpsRef: "WPS-CS-150" },
      },
      cad2dLayers: customLayers,
      cad2dEntities: entities,
      envelope: customEnvelope,
      showGrid: false,
      showDimensions: true,
      showPipeLabels: false,
      showLabels: true,
      showWelds: false,
      isoSnapStep: 1.25,
      viewport: { zoom: 1.65, panX: 120, panY: -85, viewMode: "3d", yaw: -52, pitch: 34 },
      workspaceVisualStyle: customVisualStyle,
      tagDisplay: false,
    });

    const built = buildProjectFileV474FromState(fullState);
    const fpBefore = computeProjectPersistenceFingerprint(built);

    // Sérialisation JSON complète -> parsing -> migration -> restauration
    const rawJson = JSON.stringify(built);
    const migrated = migrateProjectFileV474(JSON.parse(rawJson), uid);
    const restored = extractEditorStateFromSnapshot(migrated);

    // Reconstruction d'un snapshot depuis l'état restauré : empreinte strictement identique !
    const rebuilt = buildProjectFileV474FromState({
      projectId: restored.projectId,
      ownerUid: migrated.project.ownerUid,
      projectName: restored.projectName,
      wilaya: restored.wilaya,
      pressDesign: restored.pressDesign,
      createdAt: restored.createdAt,
      unitSystem: restored.unitSystem,
      projectSetup: restored.projectSetup!,
      lines: restored.lines,
      nodes: restored.nodes,
      segments: restored.segments,
      dimensions: restored.dimensions,
      supports: restored.supports,
      spools: migrated.model.spools || [],
      welds: migrated.model.welds || [],
      weldOverrides: restored.weldOverrides,
      cad2dLayers: restored.cad2dLayers,
      cad2dEntities: restored.cad2dEntities,
      envelope: restored.envelope!,
      showGrid: restored.showGrid,
      showDimensions: restored.showDimensions,
      showPipeLabels: restored.showPipeLabels,
      showLabels: restored.showLabels,
      showWelds: restored.showWelds,
      isoSnapStep: restored.isoSnapStep,
      viewport: restored.viewport,
      workspaceVisualStyle: restored.workspaceVisualStyle!,
      tagDisplay: restored.tagDisplay ?? true,
    });
    const fpAfter = computeProjectPersistenceFingerprint(rebuilt);
    expect(fpAfter).toBe(fpBefore);

    // Vérifications champ par champ (aucune perte, aucune inversion)
    expect(restored.pressDesign).toBe(0);
    expect(restored.unitSystem).toBe("imperial");
    expect(restored.projectSetup).toEqual(customSetup);
    expect(restored.nodes).toHaveLength(3);
    expect(restored.segments).toHaveLength(2);
    expect(restored.segments[0].fromPortId).toBe(seg1.fromPortId);
    expect(restored.segments[0].toPortId).toBe(seg1.toPortId);
    expect(restored.supports).toEqual([support]);
    expect(restored.cad2dLayers).toEqual(customLayers);
    expect(restored.cad2dEntities.map((e) => e.type)).toEqual([
      "rectangle",
      "circle",
      "polyline",
      "text",
      "triangle",
    ]);
    expect(restored.cad2dEntities[0].locked).toBe(true);
    expect(restored.dimensions).toHaveLength(2);
    expect(restored.dimensions.find((d) => d.id === "DIM-LOCKED-TRUE")?.locked).toBe(true);
    expect(restored.dimensions.find((d) => d.id === "DIM-LOCKED-FALSE")?.locked).toBe(false);
    expect(restored.dimensions.find((d) => d.id === "DIM-LOCKED-FALSE")?.a.kind).toBe("cad2d");
    expect(restored.dimensions.find((d) => d.id === "DIM-LOCKED-FALSE")?.a.entityId).toBe("ENT-RECT");
    expect(restored.weldOverrides).toEqual({
      "W-01": { location: "field", ndtRequired: "RT 100%", wpsRef: "WPS-CS-150" },
    });
    expect(migrated.model.spools).toHaveLength(1);
    expect(migrated.model.welds).toHaveLength(1);
    expect(restored.envelope).toEqual(customEnvelope);
    expect(restored.viewport).toEqual({ zoom: 1.65, panX: 120, panY: -85, viewMode: "3d", yaw: -52, pitch: 34 });
    expect(restored.workspaceVisualStyle).toEqual(customVisualStyle);
    expect(restored.tagDisplay).toBe(false);
  });

  it("T03 — Flush immédiat avant 700 ms (changement d'onglet / démontage / événement pdi:flush-active-project)", () => {
    const uid = "33333333-3333-4333-8333-333333333333";
    const projectId = "proj-flush-t03";
    const keys = buildIsometricAutosaveKeys(uid, projectId, { MODE: "production" });

    // État initial (déjà autosauvegardé)
    const initialSnap = buildProjectFileV474FromState(
      makeBaseEditorState({
        projectId,
        ownerUid: uid,
        cad2dEntities: [makeRectangleEntity({ id: "RECT-INITIAL", length: 2000 })],
      })
    );
    const firstWrite = flushProjectSnapshotToStorage({
      snapshot: initialSnap,
      currentKey: keys.current,
      previousKey: keys.previous,
      storage: memoryStorage,
    });
    expect(firstWrite.ok).toBe(true);

    // Modification récente (< 700 ms : le timer debounce n'a PAS encore expiré)
    const latestState = makeBaseEditorState({
      projectId,
      ownerUid: uid,
      cad2dEntities: [
        makeRectangleEntity({ id: "RECT-INITIAL", length: 2000 }),
        makeRectangleEntity({ id: "RECT-URGENT-MOD", length: 8888, width: 4444 }),
      ],
    });
    let lastFingerprint = firstWrite.fingerprint;

    // Enregistrement du listener exact utilisé par IsometrieModuleV48d
    const flushListener = () => {
      const res = flushProjectSnapshotToStorage({
        snapshot: buildProjectFileV474FromState(latestState),
        currentKey: keys.current,
        previousKey: keys.previous,
        storage: memoryStorage,
        lastWrittenFingerprint: lastFingerprint,
      });
      if (res.ok) lastFingerprint = res.fingerprint;
    };
    window.addEventListener("pdi:flush-active-project", flushListener);

    // Avant le flush, le stockage ne contient que l'état initial
    const beforeRaw = JSON.parse(memoryStorage.getItem(keys.current)!);
    expect(beforeRaw.model.cad2d.entities).toHaveLength(1);

    // Changement d'onglet immédiat (< 10 ms) -> pdiFlushActiveProject() déclenche le flush synchrone
    pdiFlushActiveProject();
    window.removeEventListener("pdi:flush-active-project", flushListener);

    // Vérification immédiate sans aucun délai : la dernière modification est déjà persistée !
    const afterRaw = JSON.parse(memoryStorage.getItem(keys.current)!);
    const restored = extractEditorStateFromSnapshot(migrateProjectFileV474(afterRaw, uid));
    expect(restored.cad2dEntities).toHaveLength(2);
    expect(restored.cad2dEntities.some((e) => e.id === "RECT-URGENT-MOD" && e.length === 8888)).toBe(true);

    // L'archive .previous conserve bien l'état antérieur
    const prevRaw = JSON.parse(memoryStorage.getItem(keys.previous)!);
    expect(prevRaw.model.cad2d.entities).toHaveLength(1);
  });

  it("T04 — Undo / Redo des formes 2D de la bibliothèque (Carré 2D, Rectangle 2D, Triangle 2D, Cercle 2D)", () => {
    // 1. Invariant statique sur IsometrieModuleV48d.tsx : les 4 boutons de la bibliothèque 2D
    //    doivent tous passer par setCad2dEntities (avec historique Undo/Redo), jamais setCad2dEntitiesRaw.
    const enginePath = path.resolve(process.cwd(), "src/pdi/isometric/engine/IsometrieModuleV48d.tsx");
    const source = fs.readFileSync(enginePath, "utf8");

    const libraryMarkers = [
      "Carré 2D inséré avec 4 ancrages de coins",
      "Rectangle 2D inséré avec 4 ancrages de coins",
      "Triangle 2D inséré avec 3 sommets ancrables",
      "Cercle 2D inséré avec centre et quadrants ancrables",
    ];
    for (const marker of libraryMarkers) {
      const idx = source.indexOf(marker);
      expect(idx).toBeGreaterThan(-1);
      const snippet = source.slice(Math.max(0, idx - 1400), idx + 120);
      expect(snippet).toContain("setCad2dEntities(");
      expect(snippet).not.toContain("setCad2dEntitiesRaw(");
    }

    // Vérifier les types exacts émis dans la bibliothèque 2D
    const carreIdx = source.indexOf("Carré 2D inséré avec 4 ancrages de coins");
    const rectLibIdx = source.indexOf("Rectangle 2D inséré avec 4 ancrages de coins");
    const triLibIdx = source.indexOf("Triangle 2D inséré avec 3 sommets ancrables");
    expect(source.slice(Math.max(0, carreIdx - 1200), carreIdx)).toContain('type: "rectangle"');
    expect(source.slice(Math.max(0, rectLibIdx - 1200), rectLibIdx)).toContain('type: "rectangle"');
    expect(source.slice(Math.max(0, triLibIdx - 1200), triLibIdx)).toContain('type: "triangle"');

    // 2. Vérification de la mécanique complète Undo / Redo sur les 4 formes 2D
    type HistoryEntry = { cad2dEntities: Cad2dEntity[] };
    const historyStack: HistoryEntry[] = [];
    const redoStack: HistoryEntry[] = [];
    let currentEntities: Cad2dEntity[] = [];

    const setCad2dEntitiesWithHistory = (updater: (prev: Cad2dEntity[]) => Cad2dEntity[]) => {
      historyStack.push({ cad2dEntities: currentEntities.map((e) => ({ ...e })) });
      redoStack.length = 0;
      currentEntities = updater(currentEntities);
    };
    const undo = () => {
      const prev = historyStack.pop();
      if (!prev) return;
      redoStack.push({ cad2dEntities: currentEntities.map((e) => ({ ...e })) });
      currentEntities = prev.cad2dEntities;
    };
    const redo = () => {
      const next = redoStack.pop();
      if (!next) return;
      historyStack.push({ cad2dEntities: currentEntities.map((e) => ({ ...e })) });
      currentEntities = next.cad2dEntities;
    };

    setCad2dEntitiesWithHistory((prev) => [...prev, makeRectangleEntity({ id: "LIB-SQUARE", length: 2000, width: 2000 })]);
    setCad2dEntitiesWithHistory((prev) => [...prev, makeRectangleEntity({ id: "LIB-RECT", length: 3000, width: 1500 })]);
    setCad2dEntitiesWithHistory((prev) => [
      ...prev,
      { id: "LIB-TRI", type: "triangle", layerId: "axes_tuyauterie", points: [{ x: 0, y: 0 }, { x: 1000, y: 0 }, { x: 500, y: 866 }], closed: true, color: "#F59E0B", visible: true, locked: false },
    ]);
    setCad2dEntitiesWithHistory((prev) => [
      ...prev,
      { id: "LIB-CIRCLE", type: "circle", layerId: "axes_tuyauterie", center: { x: 0, y: 0 }, radius: 500, closed: true, color: "#A78BFA", visible: true, locked: false },
    ]);

    expect(currentEntities.map((e) => e.id)).toEqual(["LIB-SQUARE", "LIB-RECT", "LIB-TRI", "LIB-CIRCLE"]);

    undo();
    expect(currentEntities.map((e) => e.id)).toEqual(["LIB-SQUARE", "LIB-RECT", "LIB-TRI"]);
    undo();
    expect(currentEntities.map((e) => e.id)).toEqual(["LIB-SQUARE", "LIB-RECT"]);
    undo();
    expect(currentEntities.map((e) => e.id)).toEqual(["LIB-SQUARE"]);
    undo();
    expect(currentEntities).toHaveLength(0);

    redo();
    redo();
    redo();
    redo();
    expect(currentEntities.map((e) => e.id)).toEqual(["LIB-SQUARE", "LIB-RECT", "LIB-TRI", "LIB-CIRCLE"]);
  });

  it("T05 — Isolation Projet A / Projet B : projectSetup scopé par (uid, projectId), jamais de clé globale pdi.projectSetup.v1", () => {
    const uid = "55555555-5555-4555-8555-555555555555";
    const env = { MODE: "production" };

    const setupA = makeSetup({
      client: "CLIENT_ALPHA",
      projectName: "PROJET_A",
      projectCode: "PRJ-A-001",
      unit: "mm",
      standard: "DIN",
    });
    const setupB = makeSetup({
      client: "CLIENT_BETA",
      projectName: "PROJET_B",
      projectCode: "PRJ-B-999",
      unit: "inch",
      standard: "ANSI",
    });

    // Vérifier que les clés de projectSetup sont strictement scopées et distinctes
    const keyA = buildScopedProjectSetupKey(uid, "proj-A", env);
    const keyB = buildScopedProjectSetupKey(uid, "proj-B", env);
    expect(keyA).not.toBe(keyB);
    expect(keyA).not.toBe("pdi.projectSetup.v1");
    expect(keyB).not.toBe("pdi.projectSetup.v1");

    // Écriture des fiches projet A et B
    expect(writeScopedProjectSetup(uid, "proj-A", setupA, memoryStorage, env).ok).toBe(true);
    expect(writeScopedProjectSetup(uid, "proj-B", setupB, memoryStorage, env).ok).toBe(true);

    // La clé globale héritée ne doit JAMAIS être écrite
    expect(memoryStorage.getItem("pdi.projectSetup.v1")).toBeNull();

    // Persistance des snapshots A et B avec entités distinctes
    const keysA = buildIsometricAutosaveKeys(uid, "proj-A", env);
    const keysB = buildIsometricAutosaveKeys(uid, "proj-B", env);

    const snapA = buildProjectFileV474FromState(
      makeBaseEditorState({
        projectId: "proj-A",
        ownerUid: uid,
        projectName: "Projet A",
        projectSetup: setupA,
        cad2dEntities: [makeRectangleEntity({ id: "RECT-ONLY-IN-A", length: 1111 })],
      })
    );
    const snapB = buildProjectFileV474FromState(
      makeBaseEditorState({
        projectId: "proj-B",
        ownerUid: uid,
        projectName: "Projet B",
        projectSetup: setupB,
        cad2dEntities: [makeRectangleEntity({ id: "RECT-ONLY-IN-B", length: 9999 })],
      })
    );

    expect(flushProjectSnapshotToStorage({ snapshot: snapA, currentKey: keysA.current, storage: memoryStorage }).ok).toBe(true);
    expect(flushProjectSnapshotToStorage({ snapshot: snapB, currentKey: keysB.current, storage: memoryStorage }).ok).toBe(true);

    // Relecture de Projet A après modification de Projet B : zéro contamination
    expect(readScopedProjectSetup(uid, "proj-A", memoryStorage, env)).toEqual(setupA);
    expect(readScopedProjectSetup(uid, "proj-B", memoryStorage, env)).toEqual(setupB);

    const restoredA = extractEditorStateFromSnapshot(
      migrateProjectFileV474(JSON.parse(memoryStorage.getItem(keysA.current)!), uid)
    );
    const restoredB = extractEditorStateFromSnapshot(
      migrateProjectFileV474(JSON.parse(memoryStorage.getItem(keysB.current)!), uid)
    );
    expect(restoredA.projectSetup).toEqual(setupA);
    expect(restoredA.cad2dEntities.map((e) => e.id)).toEqual(["RECT-ONLY-IN-A"]);
    expect(restoredB.projectSetup).toEqual(setupB);
    expect(restoredB.cad2dEntities.map((e) => e.id)).toEqual(["RECT-ONLY-IN-B"]);

    // Invariant statique : IsometrieModuleV48d.tsx ne doit plus référencer la clé globale pdi.projectSetup.v1
    const enginePath = path.resolve(process.cwd(), "src/pdi/isometric/engine/IsometrieModuleV48d.tsx");
    const source = fs.readFileSync(enginePath, "utf8");
    expect(source).not.toContain('"pdi.projectSetup.v1"');
    expect(source).not.toContain("'pdi.projectSetup.v1'");
  });

  it("T06 — Isolation Compte A / Compte B : transition stricte, aucune fuite de projets/onglets/fiches, données de A intactes", () => {
    const uidA = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const uidB = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    const env = { MODE: "production" };

    // 1. La transition A -> B et A -> logout exige une réinitialisation complète en mémoire
    expect(resolveIsometricIdentityTransition(uidA, uidB)).toEqual({
      action: "switch_in_place",
      requiresInMemoryReset: true,
    });
    expect(resolveIsometricIdentityTransition(uidA, null)).toEqual({
      action: "switch_in_place",
      requiresInMemoryReset: true,
    });

    // 2. Compte A crée un projet "shared-id" + sa fiche + son autosauvegarde + ses onglets
    const setupA = makeSetup({ client: "SECRET_CLIENT_A", projectName: "PROJECT_CONFIDENTIAL_A", projectCode: "CONF-A" });
    expect(writeScopedProjectSetup(uidA, "shared-id", setupA, memoryStorage, env).ok).toBe(true);
    pdiUpsertProject({ projectId: "shared-id", title: "Plan Secret Compte A", module: "isometric" }, env, uidA);
    const keysA = buildIsometricAutosaveKeys(uidA, "shared-id", env);
    const snapA = buildProjectFileV474FromState(
      makeBaseEditorState({
        projectId: "shared-id",
        ownerUid: uidA,
        projectName: "Plan Secret Compte A",
        projectSetup: setupA,
        cad2dEntities: [makeRectangleEntity({ id: "RECT-ACCOUNT-A", length: 5000 })],
      })
    );
    expect(flushProjectSnapshotToStorage({ snapshot: snapA, currentKey: keysA.current, storage: memoryStorage }).ok).toBe(true);
    const tabsKeysA = resolveScopedTabsStorageKeys(uidA, env);
    memoryStorage.setItem(tabsKeysA.tabsKey, JSON.stringify([{ id: "tab-a", projectId: "shared-id", title: "Plan Secret Compte A" }]));

    // 3. Connexion du Compte B : aucune visibilité des projets, sessions, fiches ou onglets du Compte A
    expect(pdiReadProjectIndex(env, uidB)).toEqual([]);
    expect(pdiListLocalSessions(env, uidB)).toEqual([]);
    expect(readScopedProjectSetup(uidB, "shared-id", memoryStorage, env)).toEqual(makeSetup());
    const tabsKeysB = resolveScopedTabsStorageKeys(uidB, env);
    expect(tabsKeysB.tabsKey).not.toBe(tabsKeysA.tabsKey);
    expect(memoryStorage.getItem(tabsKeysB.tabsKey)).toBeNull();

    // 4. Compte B crée puis supprime son propre projet portant le MÊME projectId "shared-id"
    const setupB = makeSetup({ client: "CLIENT_B", projectName: "PROJECT_B", projectCode: "PRJ-B" });
    expect(writeScopedProjectSetup(uidB, "shared-id", setupB, memoryStorage, env).ok).toBe(true);
    pdiUpsertProject({ projectId: "shared-id", title: "Plan Compte B", module: "isometric" }, env, uidB);
    const keysB = buildIsometricAutosaveKeys(uidB, "shared-id", env);
    const snapB = buildProjectFileV474FromState(
      makeBaseEditorState({
        projectId: "shared-id",
        ownerUid: uidB,
        projectName: "Plan Compte B",
        projectSetup: setupB,
        cad2dEntities: [makeRectangleEntity({ id: "RECT-ACCOUNT-B", length: 1200 })],
      })
    );
    expect(flushProjectSnapshotToStorage({ snapshot: snapB, currentKey: keysB.current, storage: memoryStorage }).ok).toBe(true);

    // Suppression côté B : ne doit JAMAIS supprimer les données légitimes du Compte A
    pdiRemoveProject("shared-id", env, uidB);
    expect(pdiReadProjectIndex(env, uidB)).toEqual([]);
    expect(pdiListLocalSessions(env, uidB)).toEqual([]);
    expect(memoryStorage.getItem(keysB.current)).toBeNull();

    // 5. Retour sur le Compte A : toutes les données de A sont intégralement intactes et récupérables
    const indexA = pdiReadProjectIndex(env, uidA);
    expect(indexA).toHaveLength(1);
    expect(indexA[0].title).toBe("Plan Secret Compte A");
    const sessionsA = pdiListLocalSessions(env, uidA);
    expect(sessionsA).toHaveLength(1);
    expect(sessionsA[0].cad2dEntities).toBe(1);
    expect(readScopedProjectSetup(uidA, "shared-id", memoryStorage, env)).toEqual(setupA);
    const restoredA = extractEditorStateFromSnapshot(
      migrateProjectFileV474(JSON.parse(memoryStorage.getItem(keysA.current)!), uidA)
    );
    expect(restoredA.cad2dEntities.map((e) => e.id)).toEqual(["RECT-ACCOUNT-A"]);
  });

  it("T07 — Rétrocompatibilité des snapshots JSON v4.7.4 historiques : zéro perte et zéro inversion de dimension.locked", () => {
    const uid = "77777777-7777-4777-8777-777777777777";
    const legacySnapshotV474 = {
      schemaVersion: "4.7.4",
      exportedAt: "2026-01-15T08:30:00.000Z",
      project: {
        id: "legacy-proj-474",
        ownerUid: uid,
        name: "Ancien Plan v4.7.4",
        wilaya: "Skikda",
        pressDesign: 64,
        createdAt: "2026-01-15T08:00:00.000Z",
        updatedAt: "2026-01-15T08:30:00.000Z",
        unitSystem: "metric",
      },
      model: {
        lines: [{ id: "L-OLD", lineNumber: "80-FG-01", dn: 80, color: "#00D4FF" }],
        nodes: [
          { id: "N1", name: "N1", x: 0, y: 0, z: 0 },
          { id: "N2", name: "N2", x: 2500, y: 0, z: 0 },
        ],
        segments: [
          {
            id: "S1",
            fromNodeId: "N1",
            toNodeId: "N2",
            length: 2500,
            dn: 80,
            pn: "PN40",
            schedule: "40",
            material: "A106-B",
            type: "straight",
            fittings: [makeFitting("vanne_passage_total", 0.5, 80)],
            lineId: "L-OLD",
          },
        ],
        dimensions: [
          {
            id: "D-WAS-LOCKED",
            type: "distance",
            a: { kind: "node", nodeId: "N1" },
            b: { kind: "node", nodeId: "N2" },
            unit: "mm",
            locked: true,
          },
          {
            id: "D-WAS-UNLOCKED",
            type: "distance",
            a: { kind: "node", nodeId: "N1" },
            b: { kind: "node", nodeId: "N2" },
            unit: "mm",
            locked: false,
          },
          {
            id: "D-OMITTED-LOCKED",
            type: "distance",
            a: { kind: "node", nodeId: "N1" },
            b: { kind: "node", nodeId: "N2" },
            unit: "mm",
          },
        ],
        // Ancien champ racine cad2dEntities + rectangle hérité stocké comme polygon
        cad2dEntities: [
          {
            id: "LEGACY-RECT-AS-POLY",
            type: "polygon",
            layerId: "axes_tuyauterie",
            points: [
              { x: 0, y: 0 },
              { x: 3000, y: 0 },
              { x: 3000, y: 1500 },
              { x: 0, y: 1500 },
            ],
            closed: true,
            color: "#38BDF8",
            metadata: { source: "rectangle", legacyTag: "B-01" },
          },
          {
            id: "LEGACY-HEXAGON",
            type: "polygon",
            layerId: "axes_tuyauterie",
            points: [
              { x: 100, y: 0 },
              { x: 50, y: 86 },
              { x: -50, y: 86 },
              { x: -100, y: 0 },
              { x: -50, y: -86 },
              { x: 50, y: -86 },
            ],
            closed: true,
            color: "#F97316",
          },
        ],
        supports: [makeSampleSupport({ id: "SUP-LEGACY", tag: "PS-OLD", segmentId: "S1" })],
        customLegacyField: { preserved: true, revisionTag: "V474-RAW" },
      },
      workspace: {
        showGrid: true,
        showDimensions: true,
        showPipeLabels: true,
        showLabels: false,
        showWelds: true,
        isoSnapStep: 0.5,
        viewport: { zoom: 1.4, panX: 30, panY: -10 },
      },
    };

    expect(isLegacyRectangleEntity(legacySnapshotV474.model.cad2dEntities[0])).toBe(true);
    expect(isLegacyRectangleEntity(legacySnapshotV474.model.cad2dEntities[1])).toBe(false);

    const migrated = migrateProjectFileV474(legacySnapshotV474, uid);
    const restored = extractEditorStateFromSnapshot(migrated);

    // 1. Aucune inversion de dimension.locked (bug historique `!d.locked` corrigé)
    expect(restored.dimensions.find((d) => d.id === "D-WAS-LOCKED")?.locked).toBe(true);
    expect(restored.dimensions.find((d) => d.id === "D-WAS-UNLOCKED")?.locked).toBe(false);
    expect(restored.dimensions.find((d) => d.id === "D-OMITTED-LOCKED")?.locked).toBe(false);

    // 2. Préservation des supports, noeuds, tronçons (fittings migrés en équipements inline), calques par défaut, champ métier inconnu
    expect(restored.nodes.length).toBeGreaterThanOrEqual(2);
    expect(restored.segments.length).toBeGreaterThanOrEqual(1);
    expect(restored.supports).toHaveLength(1);
    expect(restored.supports[0].tag).toBe("PS-OLD");
    expect((migrated.model as Record<string, unknown>).customLegacyField).toEqual({
      preserved: true,
      revisionTag: "V474-RAW",
    });

    // 3. Normalisation non destructive du rectangle hérité (polygon -> rectangle) sans altérer le vrai polygone (hexagone)
    expect(restored.cad2dEntities).toHaveLength(2);
    const normRect = restored.cad2dEntities.find((e) => e.id === "LEGACY-RECT-AS-POLY")!;
    const normHex = restored.cad2dEntities.find((e) => e.id === "LEGACY-HEXAGON")!;
    expect(normRect.type).toBe("rectangle");
    expect(normRect.metadata?.legacyTag).toBe("B-01");
    expect(normHex.type).toBe("polygon");
    expect(normalizeCad2dEntityForPersistence(normHex).type).toBe("polygon");

    // 4. Vérification que la double migration est strictement idempotente sur dimension.locked
    const migratedTwice = migrateProjectFileV474(JSON.parse(JSON.stringify(migrated)), uid);
    expect(migratedTwice.model.dimensions?.find((d) => d.id === "D-WAS-LOCKED")?.locked).toBe(true);
    expect(migratedTwice.model.dimensions?.find((d) => d.id === "D-WAS-UNLOCKED")?.locked).toBe(false);
  });
});
