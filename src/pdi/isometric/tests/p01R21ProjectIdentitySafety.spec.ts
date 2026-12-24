/**
 * ORTHOGONAL PD&I STUDIO — LOT P0-1 R2.1
 * PROJECT IDENTITY & AUTOSAVE SAFETY — SUITE DE TESTS OBLIGATOIRES (R21-T01 à R21-T12)
 *
 * Vérifie :
 * - Source unique d'identité (projectIdRef === activeProjectKey === snapshot.project.id).
 * - Garde-fou strict d'autosave (ownerUid, snapshot.project.id, engineProjectIdRef, clés dérivées, validité).
 * - Protection réelle des clés localStorage (.current, .previous, .corrupt, projectSetup).
 * - Export JSON v4.7.4 fidèle à activeProjectKey.
 * - Migration rétrocompatible d'un ancien JSON sans ID et récupération .previous / .corrupt.
 * - Zéro écriture tardive lors d'un changement de projet (< 700 ms).
 * - Unicité des identifiants générés pour les nouveaux projets.
 */

import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_CAD2D_LAYERS,
  DEFAULT_ENVELOPE_3D,
  DEFAULT_WORKSPACE_VISUAL_STYLE,
  alignLegacyRecoveredSnapshotToProjectSlot,
  buildProjectFileV474FromState,
  buildScopedProjectSetupKey,
  cloneProjectSetup,
  extractEditorStateFromSnapshot,
  flushProjectSnapshotToStorage,
  migrateProjectFileV474,
  readScopedProjectSetup,
  resolveEngineProjectIdentity,
  validateAutosaveIdentityGuard,
  writeGuardedScopedProjectSetup,
  writeScopedProjectSetup,
  type IsoPersistableEditorState,
} from "../engine/IsometrieModuleV48d";
import { buildIsometricAutosaveKeys } from "../state/isometricIdentityMigration";
import { generateUniquePdiProjectId, pdiFlushActiveProject } from "../../app/PdiUnifiedApp";
import { makeNode } from "../core/IsoTopologyGraph";
import type {
  Cad2dEntity,
  IsoDimension,
  IsoSegment,
  PdiProjectSetup,
  PipingLine,
} from "../types/isoGraphTypes";

class MemoryStorage implements Storage {
  private map = new Map<string, string>();

  get length(): number {
    return this.map.size;
  }

  clear(): void {
    this.map.clear();
  }

  getItem(key: string): string | null {
    return this.map.has(key) ? this.map.get(key)! : null;
  }

  key(index: number): string | null {
    return Array.from(this.map.keys())[index] ?? null;
  }

  removeItem(key: string): void {
    this.map.delete(key);
  }

  setItem(key: string, value: string): void {
    this.map.set(key, String(value));
  }

  keys(): string[] {
    return Array.from(this.map.keys());
  }
}

const PROD_ENV = { MODE: "production" };
const DEV_ENV = { MODE: "development" };
const UID_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const UID_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

function makeSetup(overrides: Partial<PdiProjectSetup> = {}): PdiProjectSetup {
  return cloneProjectSetup({
    client: "Sonatrach",
    projectName: "Station Compression Nord",
    projectCode: "PRJ-R21-001",
    ...overrides,
  });
}

function makeLine(id = "LINE-DEFAULT"): PipingLine {
  return {
    id,
    lineNumber: "4\"-NG-101-A1",
    service: "GAZ",
    dn: 100,
    nps: '4"',
    material: "ASTM A106 Gr.B",
    pressureClass: "300#",
    schedule: "40",
    designPressure: 40,
    color: "#38BDF8",
  };
}

function makeRect(id: string, length = 3200, width = 1800): Cad2dEntity {
  return {
    id,
    type: "rectangle",
    layerId: "axes_tuyauterie",
    points: [
      { x: 0, y: 0 },
      { x: length, y: 0 },
      { x: length, y: width },
      { x: 0, y: width },
    ],
    closed: true,
    length,
    width,
    color: "#22D3EE",
    lineWeight: 2,
    visible: true,
    locked: false,
  };
}

function makeEditorState(overrides: Partial<IsoPersistableEditorState> = {}): IsoPersistableEditorState {
  const n1 = makeNode("N1", 0, 0, 1000);
  const n2 = makeNode("N2", 4000, 0, 1000);
  const seg1: IsoSegment = {
    id: "SEG-1",
    fromNodeId: n1.id,
    toNodeId: n2.id,
    fromPortId: n1.ports?.[1]?.id,
    toPortId: n2.ports?.[0]?.id,
    length: 4000,
    dn: 100,
    pn: "PN40",
    schedule: "40",
    material: "ASTM A106 Gr.B",
    type: "straight",
    lineId: "LINE-DEFAULT",
    fittings: [],
  };
  const dim1: IsoDimension = {
    id: "DIM-1",
    type: "distance",
    a: { kind: "node", nodeId: n1.id },
    b: { kind: "node", nodeId: n2.id },
    unit: "mm",
    label: "4000 mm",
    locked: true,
    offset: { x: 0, y: -250 },
  };
  return {
    projectId: "project-alpha-01",
    ownerUid: UID_A,
    projectName: "Projet Alpha",
    wilaya: "Alger",
    pressDesign: 42,
    createdAt: "2026-12-24T01:00:00.000Z",
    updatedAt: "2026-12-24T02:00:00.000Z",
    unitSystem: "metric",
    projectSetup: makeSetup(),
    lines: [makeLine()],
    nodes: [n1, n2],
    segments: [seg1],
    dimensions: [dim1],
    supports: [],
    spools: [],
    welds: [],
    weldOverrides: {},
    cad2dLayers: DEFAULT_CAD2D_LAYERS.map((l) => ({ ...l })),
    cad2dEntities: [makeRect("RECT-ALPHA")],
    envelope: { ...DEFAULT_ENVELOPE_3D },
    showGrid: true,
    showDimensions: true,
    showPipeLabels: true,
    showLabels: true,
    showWelds: true,
    isoSnapStep: 0.5,
    viewport: { zoom: 1.2, panX: 10, panY: -20, viewMode: "iso", yaw: -0.785, pitch: 0.523 },
    workspaceVisualStyle: { ...DEFAULT_WORKSPACE_VISUAL_STYLE },
    tagDisplay: true,
    ...overrides,
  };
}

describe("P0-1 R2.1 — Project Identity & Autosave Safety (R21-T01 à R21-T12)", () => {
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

  it("R21-T01 — Montage avec un projectId fourni : identité du moteur strictement égale à celle du parent", () => {
    expect(resolveEngineProjectIdentity({ providedProjectId: "project-parent-42" })).toBe("project-parent-42");
    expect(resolveEngineProjectIdentity({ providedProjectId: "  project-trimmed-99  " })).toBe("project-trimmed-99");
    expect(resolveEngineProjectIdentity({ providedProjectId: "default" })).toBe("default");
    expect(resolveEngineProjectIdentity({ providedProjectId: "" })).toBe("default");
    expect(resolveEngineProjectIdentity({})).toBe("default");

    // Invariant statique dans IsometrieModuleV48d : projectIdRef ne génère plus un uid("project") divergent
    const enginePath = path.resolve(process.cwd(), "src/pdi/isometric/engine/IsometrieModuleV48d.tsx");
    const source = fs.readFileSync(enginePath, "utf8");
    expect(source).not.toContain('useRef(uid("project"))');
    expect(source).toContain("const projectIdRef = useRef<string>(activeProjectKey);");
  });

  it("R21-T02 — Snapshot A : seule la clé autosave de A est écrite, aucune autre clé n'est créée", () => {
    const keysA = buildIsometricAutosaveKeys(UID_A, "proj-A", PROD_ENV);
    const keysB = buildIsometricAutosaveKeys(UID_A, "proj-B", PROD_ENV);
    const keysDefault = buildIsometricAutosaveKeys(UID_A, "default", PROD_ENV);

    const snapA = buildProjectFileV474FromState(
      makeEditorState({
        projectId: "proj-A",
        ownerUid: UID_A,
        projectName: "Projet A Officiel",
        cad2dEntities: [makeRect("RECT-A-ONLY", 5500, 2200)],
      })
    );

    const res = flushProjectSnapshotToStorage({
      snapshot: snapA,
      currentKey: keysA.current,
      previousKey: keysA.previous,
      expectedUserUid: UID_A,
      activeProjectKey: "proj-A",
      engineProjectIdRef: "proj-A",
      storage: memoryStorage,
      env: PROD_ENV,
    });

    expect(res.ok).toBe(true);
    expect(res.blocked).toBeUndefined();

    // Vérification du contenu réel dans localStorage
    expect(memoryStorage.keys()).toEqual([keysA.current]);
    expect(memoryStorage.getItem(keysB.current)).toBeNull();
    expect(memoryStorage.getItem(keysDefault.current)).toBeNull();

    const persisted = JSON.parse(memoryStorage.getItem(keysA.current)!);
    expect(persisted.project.id).toBe("proj-A");
    expect(persisted.project.ownerUid).toBe(UID_A);
    expect(persisted.project.name).toBe("Projet A Officiel");
    expect(persisted.model.cad2d.entities[0].id).toBe("RECT-A-ONLY");
  });

  it("R21-T03 — Snapshot B présenté dans le contexte de A : écriture refusée, .current/.previous/projectSetup de A intacts", () => {
    const keysA = buildIsometricAutosaveKeys(UID_A, "proj-A", PROD_ENV);
    const keysDefault = buildIsometricAutosaveKeys(UID_A, "default", PROD_ENV);
    const setupA = makeSetup({ projectName: "Setup A Protégé", projectCode: "CODE-A" });
    const setupB = makeSetup({ projectName: "Setup B Intrus", projectCode: "CODE-B" });

    // État initial légitime de A (.previous + .current + projectSetup)
    const snapA1 = buildProjectFileV474FromState(
      makeEditorState({
        projectId: "proj-A",
        ownerUid: UID_A,
        projectName: "Projet A v1",
        projectSetup: setupA,
        cad2dEntities: [makeRect("RECT-A-V1", 1000, 500)],
      })
    );
    const snapA2 = buildProjectFileV474FromState(
      makeEditorState({
        projectId: "proj-A",
        ownerUid: UID_A,
        projectName: "Projet A v2",
        projectSetup: setupA,
        cad2dEntities: [makeRect("RECT-A-V2", 2000, 1000)],
      })
    );
    expect(
      flushProjectSnapshotToStorage({
        snapshot: snapA1,
        currentKey: keysA.current,
        previousKey: keysA.previous,
        expectedUserUid: UID_A,
        activeProjectKey: "proj-A",
        engineProjectIdRef: "proj-A",
        storage: memoryStorage,
        env: PROD_ENV,
      }).ok
    ).toBe(true);
    expect(
      flushProjectSnapshotToStorage({
        snapshot: snapA2,
        currentKey: keysA.current,
        previousKey: keysA.previous,
        expectedUserUid: UID_A,
        activeProjectKey: "proj-A",
        engineProjectIdRef: "proj-A",
        storage: memoryStorage,
        env: PROD_ENV,
      }).ok
    ).toBe(true);
    expect(writeScopedProjectSetup(UID_A, "proj-A", setupA, memoryStorage, PROD_ENV).ok).toBe(true);

    const beforeCurrentA = memoryStorage.getItem(keysA.current);
    const beforePreviousA = memoryStorage.getItem(keysA.previous);
    const setupKeyA = buildScopedProjectSetupKey(UID_A, "proj-A", PROD_ENV);
    const beforeSetupA = memoryStorage.getItem(setupKeyA);

    // Tentative d'écriture du snapshot B dans le contexte / slot de A (en mode dev pour vérifier le signalement)
    const consoleSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const snapB = buildProjectFileV474FromState(
      makeEditorState({
        projectId: "proj-B",
        ownerUid: UID_A,
        projectName: "Projet B Intrus",
        projectSetup: setupB,
        cad2dEntities: [makeRect("RECT-B-INTRUS", 9999, 9999)],
      })
    );

    const blockedRes = flushProjectSnapshotToStorage({
      snapshot: snapB,
      currentKey: keysA.current,
      previousKey: keysA.previous,
      expectedUserUid: UID_A,
      activeProjectKey: "proj-A",
      engineProjectIdRef: "proj-A",
      storage: memoryStorage,
      env: DEV_ENV,
    });

    expect(blockedRes.ok).toBe(false);
    expect(blockedRes.blocked).toBe(true);
    expect(blockedRes.guardCode).toBe("SNAPSHOT_PROJECT_ID_MISMATCH");
    expect(consoleSpy).toHaveBeenCalled();

    // Tentative d'écriture du projectSetup de B dans le contexte de A -> refusée aussi
    const blockedSetupRes = writeGuardedScopedProjectSetup({
      userUid: UID_A,
      activeProjectKey: "proj-A",
      engineProjectIdRef: "proj-A",
      snapshotProjectId: snapB.project.id,
      setup: setupB,
      storage: memoryStorage,
      env: DEV_ENV,
    });
    expect(blockedSetupRes.ok).toBe(false);
    expect(blockedSetupRes.blocked).toBe(true);

    // Vérification stricte de localStorage : zéro modification sur .current, .previous, projectSetup et zéro repli "default"
    expect(memoryStorage.getItem(keysA.current)).toBe(beforeCurrentA);
    expect(memoryStorage.getItem(keysA.previous)).toBe(beforePreviousA);
    expect(memoryStorage.getItem(setupKeyA)).toBe(beforeSetupA);
    expect(memoryStorage.getItem(keysDefault.current)).toBeNull();
  });

  it("R21-T04 — Mismatch projectIdRef.current / activeProjectKey : écriture autosave et projectSetup refusées", () => {
    const keysA = buildIsometricAutosaveKeys(UID_A, "proj-A", PROD_ENV);
    const setupA = makeSetup({ projectCode: "REF-A" });
    const setupMutated = makeSetup({ projectCode: "REF-MUTATED" });

    const snapA = buildProjectFileV474FromState(
      makeEditorState({ projectId: "proj-A", ownerUid: UID_A, projectSetup: setupA })
    );
    expect(
      flushProjectSnapshotToStorage({
        snapshot: snapA,
        currentKey: keysA.current,
        previousKey: keysA.previous,
        expectedUserUid: UID_A,
        activeProjectKey: "proj-A",
        engineProjectIdRef: "proj-A",
        storage: memoryStorage,
        env: PROD_ENV,
      }).ok
    ).toBe(true);
    expect(writeScopedProjectSetup(UID_A, "proj-A", setupA, memoryStorage, PROD_ENV).ok).toBe(true);

    const beforeCurrent = memoryStorage.getItem(keysA.current);
    const beforePrevious = memoryStorage.getItem(keysA.previous);

    const mutatedSnapA = buildProjectFileV474FromState(
      makeEditorState({
        projectId: "proj-A",
        ownerUid: UID_A,
        projectName: "Projet A Modifié sous Ref Désynchronisé",
        projectSetup: setupMutated,
      })
    );

    const res = flushProjectSnapshotToStorage({
      snapshot: mutatedSnapA,
      currentKey: keysA.current,
      previousKey: keysA.previous,
      expectedUserUid: UID_A,
      activeProjectKey: "proj-A",
      engineProjectIdRef: "proj-DESYNC-OTHER",
      storage: memoryStorage,
      env: PROD_ENV,
    });

    expect(res.ok).toBe(false);
    expect(res.blocked).toBe(true);
    expect(res.guardCode).toBe("ENGINE_PROJECT_REF_MISMATCH");

    const setupRes = writeGuardedScopedProjectSetup({
      userUid: UID_A,
      activeProjectKey: "proj-A",
      engineProjectIdRef: "proj-DESYNC-OTHER",
      setup: setupMutated,
      storage: memoryStorage,
      env: PROD_ENV,
    });
    expect(setupRes.ok).toBe(false);
    expect(setupRes.blocked).toBe(true);

    expect(memoryStorage.getItem(keysA.current)).toBe(beforeCurrent);
    expect(memoryStorage.getItem(keysA.previous)).toBe(beforePrevious);
    expect(readScopedProjectSetup(UID_A, "proj-A", memoryStorage, PROD_ENV)).toEqual(setupA);
  });

  it("R21-T05 — Mauvais ownerUid : écriture refusée et aucune clé utilisateur écrasée", () => {
    const keysUserA = buildIsometricAutosaveKeys(UID_A, "proj-shared", PROD_ENV);
    const keysUserB = buildIsometricAutosaveKeys(UID_B, "proj-shared", PROD_ENV);

    const validSnapA = buildProjectFileV474FromState(
      makeEditorState({ projectId: "proj-shared", ownerUid: UID_A, projectName: "Données Compte A" })
    );
    expect(
      flushProjectSnapshotToStorage({
        snapshot: validSnapA,
        currentKey: keysUserA.current,
        previousKey: keysUserA.previous,
        expectedUserUid: UID_A,
        activeProjectKey: "proj-shared",
        engineProjectIdRef: "proj-shared",
        storage: memoryStorage,
        env: PROD_ENV,
      }).ok
    ).toBe(true);

    const beforeRawA = memoryStorage.getItem(keysUserA.current);

    // Tentative d'écriture d'un snapshot appartenant à UID_B dans le slot de UID_A
    const snapWrongOwner = buildProjectFileV474FromState(
      makeEditorState({ projectId: "proj-shared", ownerUid: UID_B, projectName: "Intrus Compte B" })
    );
    const blockedRes = flushProjectSnapshotToStorage({
      snapshot: snapWrongOwner,
      currentKey: keysUserA.current,
      previousKey: keysUserA.previous,
      expectedUserUid: UID_A,
      activeProjectKey: "proj-shared",
      engineProjectIdRef: "proj-shared",
      storage: memoryStorage,
      env: PROD_ENV,
    });

    expect(blockedRes.ok).toBe(false);
    expect(blockedRes.blocked).toBe(true);
    expect(blockedRes.guardCode).toBe("OWNER_UID_MISMATCH");
    expect(memoryStorage.getItem(keysUserA.current)).toBe(beforeRawA);
    expect(memoryStorage.getItem(keysUserA.previous)).toBeNull();
    expect(memoryStorage.getItem(keysUserB.current)).toBeNull();
  });

  it("R21-T06 — Flush immédiat avant 700 ms : écriture synchrone dans le bon emplacement uniquement", () => {
    const keysA = buildIsometricAutosaveKeys(UID_A, "proj-fast-flush", PROD_ENV);
    const keysOther = buildIsometricAutosaveKeys(UID_A, "proj-other", PROD_ENV);

    const snapV1 = buildProjectFileV474FromState(
      makeEditorState({
        projectId: "proj-fast-flush",
        ownerUid: UID_A,
        cad2dEntities: [makeRect("RECT-V1", 1500, 900)],
      })
    );
    const write1 = flushProjectSnapshotToStorage({
      snapshot: snapV1,
      currentKey: keysA.current,
      previousKey: keysA.previous,
      expectedUserUid: UID_A,
      activeProjectKey: "proj-fast-flush",
      engineProjectIdRef: "proj-fast-flush",
      storage: memoryStorage,
      env: PROD_ENV,
    });
    expect(write1.ok).toBe(true);

    const snapV2 = buildProjectFileV474FromState(
      makeEditorState({
        projectId: "proj-fast-flush",
        ownerUid: UID_A,
        cad2dEntities: [makeRect("RECT-V1", 1500, 900), makeRect("RECT-V2-BEFORE-700MS", 4200, 2100)],
      })
    );

    const onFlush = () => {
      flushProjectSnapshotToStorage({
        snapshot: snapV2,
        currentKey: keysA.current,
        previousKey: keysA.previous,
        expectedUserUid: UID_A,
        activeProjectKey: "proj-fast-flush",
        engineProjectIdRef: "proj-fast-flush",
        lastWrittenFingerprint: write1.fingerprint,
        storage: memoryStorage,
        env: PROD_ENV,
      });
    };

    window.addEventListener("pdi:flush-active-project", onFlush);
    pdiFlushActiveProject();
    window.removeEventListener("pdi:flush-active-project", onFlush);

    const currentSaved = JSON.parse(memoryStorage.getItem(keysA.current)!);
    const prevSaved = JSON.parse(memoryStorage.getItem(keysA.previous)!);
    expect(currentSaved.project.id).toBe("proj-fast-flush");
    expect(currentSaved.model.cad2d.entities).toHaveLength(2);
    expect(currentSaved.model.cad2d.entities[1].id).toBe("RECT-V2-BEFORE-700MS");
    expect(prevSaved.model.cad2d.entities).toHaveLength(1);
    expect(memoryStorage.getItem(keysOther.current)).toBeNull();
  });

  it("R21-T07 — beforeunload et pagehide : appliquent strictement les mêmes contrôles d'identité", () => {
    const keysA = buildIsometricAutosaveKeys(UID_A, "proj-unload-A", PROD_ENV);
    const setupA = makeSetup({ projectCode: "UNLOAD-A" });

    const snapInitialA = buildProjectFileV474FromState(
      makeEditorState({
        projectId: "proj-unload-A",
        ownerUid: UID_A,
        projectName: "Projet Unload A",
        projectSetup: setupA,
      })
    );
    expect(
      flushProjectSnapshotToStorage({
        snapshot: snapInitialA,
        currentKey: keysA.current,
        previousKey: keysA.previous,
        expectedUserUid: UID_A,
        activeProjectKey: "proj-unload-A",
        engineProjectIdRef: "proj-unload-A",
        storage: memoryStorage,
        env: PROD_ENV,
      }).ok
    ).toBe(true);

    // 1. Cas valide sur beforeunload -> écriture autorisée dans keysA.current
    const snapValidUpdate = buildProjectFileV474FromState(
      makeEditorState({
        projectId: "proj-unload-A",
        ownerUid: UID_A,
        projectName: "Projet Unload A v2",
        projectSetup: setupA,
        cad2dEntities: [makeRect("RECT-VALID-UNLOAD", 7000, 3000)],
      })
    );
    let currentRefId = "proj-unload-A";
    let currentSnapshot = snapValidUpdate;
    const results: Array<{ ok: boolean; blocked?: boolean; guardCode?: string }> = [];

    const unloadFlushHandler = () => {
      const res = flushProjectSnapshotToStorage({
        snapshot: currentSnapshot,
        currentKey: keysA.current,
        previousKey: keysA.previous,
        expectedUserUid: UID_A,
        activeProjectKey: "proj-unload-A",
        engineProjectIdRef: currentRefId,
        storage: memoryStorage,
        env: PROD_ENV,
      });
      results.push({ ok: res.ok, blocked: res.blocked, guardCode: res.guardCode });
    };

    window.addEventListener("beforeunload", unloadFlushHandler);
    window.addEventListener("pagehide", unloadFlushHandler);

    window.dispatchEvent(new Event("beforeunload"));
    expect(results[0]).toEqual({ ok: true, blocked: undefined, guardCode: undefined });
    const afterValidUnload = memoryStorage.getItem(keysA.current)!;
    const afterValidPrev = memoryStorage.getItem(keysA.previous)!;
    expect(JSON.parse(afterValidUnload).model.cad2d.entities[0].id).toBe("RECT-VALID-UNLOAD");

    // 2. Cas désynchronisé sur pagehide (snapshot B dans slot A) -> écriture refusée, .current & .previous intacts
    currentRefId = "proj-unload-B";
    currentSnapshot = buildProjectFileV474FromState(
      makeEditorState({
        projectId: "proj-unload-B",
        ownerUid: UID_A,
        projectName: "Intrus Pagehide B",
      })
    );

    window.dispatchEvent(new Event("pagehide"));
    window.removeEventListener("beforeunload", unloadFlushHandler);
    window.removeEventListener("pagehide", unloadFlushHandler);

    expect(results[1].ok).toBe(false);
    expect(results[1].blocked).toBe(true);
    expect(results[1].guardCode).toBe("SNAPSHOT_PROJECT_ID_MISMATCH");
    expect(memoryStorage.getItem(keysA.current)).toBe(afterValidUnload);
    expect(memoryStorage.getItem(keysA.previous)).toBe(afterValidPrev);
  });

  it("R21-T08 — Export JSON : project.id strictement égal à activeProjectKey et cohérence complète v4.7.4", () => {
    const activeProjectKey = resolveEngineProjectIdentity({ providedProjectId: "project-export-77" });
    const setup = makeSetup({ projectName: "Export ISO 77", projectCode: "EXP-77", client: "EPC Global" });
    const exported = buildProjectFileV474FromState(
      makeEditorState({
        projectId: activeProjectKey,
        ownerUid: UID_A,
        projectName: "Export ISO 77",
        projectSetup: setup,
        cad2dEntities: [makeRect("RECT-EXP-77", 4800, 2600)],
        weldOverrides: { W01: { ndtRequired: "100% RT", wpsNumber: "WPS-R21-01" } },
      })
    );

    expect(exported.schemaVersion).toBe("4.7.4");
    expect(exported.project.id).toBe(activeProjectKey);
    expect(exported.project.ownerUid).toBe(UID_A);
    expect(exported.project.name).toBe("Export ISO 77");
    expect(exported.project.projectSetup).toEqual(setup);
    expect(exported.model.cad2d?.entities[0].id).toBe("RECT-EXP-77");
    expect(exported.model.nodes).toHaveLength(2);
    expect(exported.model.segments).toHaveLength(1);
    expect(exported.model.dimensions[0].locked).toBe(true);
    expect(exported.model.weldOverrides).toEqual({ W01: { ndtRequired: "100% RT", wpsNumber: "WPS-R21-01" } });

    // Roundtrip JSON sérialisé -> relecture
    const parsedBack = migrateProjectFileV474(JSON.parse(JSON.stringify(exported)), UID_A);
    expect(parsedBack.project.id).toBe("project-export-77");
    const restored = extractEditorStateFromSnapshot(parsedBack);
    expect(restored.projectId).toBe("project-export-77");
    expect(restored.dimensions[0].locked).toBe(true);
    expect(restored.projectSetup).toEqual(setup);
  });

  it("R21-T09 — Ancien JSON sans ID : migration rétrocompatible sans corruption et alignement explicite de slot", () => {
    const legacyN1 = makeNode("N1", 0, 0, 0);
    const legacyN2 = makeNode("N2", 3000, 0, 0);
    const legacyRawWithoutId = {
      schemaVersion: "4.7",
      project: {
        name: "Ancien Plan Sans ID",
        wilaya: "Oran",
        pressDesign: 25,
        customLegacyTag: "PRESERVE-ME-PROJECT",
      },
      model: {
        nodes: [legacyN1, legacyN2],
        segments: [
          {
            id: "S1",
            fromNodeId: legacyN1.id,
            toNodeId: legacyN2.id,
            fromPortId: legacyN1.ports?.[1]?.id,
            toPortId: legacyN2.ports?.[0]?.id,
            dn: 100,
            pn: "PN40",
            length: 3000,
            type: "straight",
            lineId: "L1",
            fittings: [],
          },
        ],
        lines: [makeLine("L1")],
        dimensions: [
          {
            id: "D1",
            type: "distance",
            a: { kind: "node", nodeId: legacyN1.id },
            b: { kind: "node", nodeId: legacyN2.id },
            unit: "mm",
            label: "3000 mm",
            locked: true,
          },
        ],
        cad2dEntities: [makeRect("RECT-LEGACY", 2400, 1200)],
        customModelMeta: { source: "legacy-v47" },
      },
      workspace: {
        viewport: { zoom: 1, panX: 0, panY: 0 },
        customWorkspaceFlag: "KEEP-ME",
      },
    };

    const migrated = migrateProjectFileV474(legacyRawWithoutId, UID_A);
    expect(migrated.schemaVersion).toBe("4.7.4");
    expect(typeof migrated.project.id).toBe("string");
    expect(migrated.project.id.length).toBeGreaterThan(0);
    expect((migrated.project as Record<string, unknown>).customLegacyTag).toBe("PRESERVE-ME-PROJECT");
    expect((migrated.model as Record<string, unknown>).customModelMeta).toEqual({ source: "legacy-v47" });
    expect((migrated.workspace as Record<string, unknown>).customWorkspaceFlag).toBe("KEEP-ME");
    expect(migrated.model.cad2d?.entities[0].id).toBe("RECT-LEGACY");
    expect(migrated.model.dimensions[0].locked).toBe(true);

    // Alignement explicite lors de la récupération dans le slot historique "default"
    const aligned = alignLegacyRecoveredSnapshotToProjectSlot(migrated, "default", UID_A);
    expect(aligned.project.id).toBe("default");
    expect(aligned.project.ownerUid).toBe(UID_A);
    expect((aligned.project as Record<string, unknown>).customLegacyTag).toBe("PRESERVE-ME-PROJECT");

    const defaultKeys = buildIsometricAutosaveKeys(UID_A, "default", PROD_ENV);
    const saveRes = flushProjectSnapshotToStorage({
      snapshot: aligned,
      currentKey: defaultKeys.current,
      previousKey: defaultKeys.previous,
      expectedUserUid: UID_A,
      activeProjectKey: "default",
      engineProjectIdRef: "default",
      storage: memoryStorage,
      env: PROD_ENV,
    });
    expect(saveRes.ok).toBe(true);
    expect(JSON.parse(memoryStorage.getItem(defaultKeys.current)!).project.id).toBe("default");
  });

  it("R21-T10 — Récupération .previous et .corrupt : quarantaine et restauration alignée préservées", () => {
    const keys = buildIsometricAutosaveKeys(UID_A, "proj-recovery-10", PROD_ENV);

    // Archive .previous valide (même issue d'un ancien format avec ID aléatoire pré-R2.1)
    const previousValidLegacy = buildProjectFileV474FromState(
      makeEditorState({
        projectId: "project_legacy_random_id",
        ownerUid: UID_A,
        projectName: "Sauvegarde Précédente Saine",
        cad2dEntities: [makeRect("RECT-PREV-HEALTHY", 3600, 1900)],
      })
    );
    const corruptPayload = "{ BROKEN_JSON_ARCHIVE_CORRUPT";

    memoryStorage.setItem(keys.previous, JSON.stringify(previousValidLegacy));
    memoryStorage.setItem(keys.current, corruptPayload);

    // Simulation du flux tryLoad de récupération (quarantaine .corrupt + fallback .previous + alignement)
    const rawCurrent = memoryStorage.getItem(keys.current);
    try {
      migrateProjectFileV474(JSON.parse(rawCurrent!), UID_A);
    } catch {
      memoryStorage.setItem(keys.corrupt, rawCurrent!);
    }
    const rawPrev = memoryStorage.getItem(keys.previous);
    const migratedPrev = migrateProjectFileV474(JSON.parse(rawPrev!), UID_A);
    const recovered = alignLegacyRecoveredSnapshotToProjectSlot(migratedPrev, "proj-recovery-10", UID_A);

    // Quarantaine intacte
    expect(memoryStorage.getItem(keys.corrupt)).toBe(corruptPayload);

    // Restauration dans .current via flush protégé
    const restoreWrite = flushProjectSnapshotToStorage({
      snapshot: recovered,
      currentKey: keys.current,
      previousKey: keys.previous,
      expectedUserUid: UID_A,
      activeProjectKey: "proj-recovery-10",
      engineProjectIdRef: "proj-recovery-10",
      forceEvenIfEmpty: true,
      storage: memoryStorage,
      env: PROD_ENV,
    });
    expect(restoreWrite.ok).toBe(true);

    const restoredFromDisk = JSON.parse(memoryStorage.getItem(keys.current)!);
    expect(restoredFromDisk.project.id).toBe("proj-recovery-10");
    expect(restoredFromDisk.model.cad2d.entities[0].id).toBe("RECT-PREV-HEALTHY");
    expect(memoryStorage.getItem(keys.corrupt)).toBe(corruptPayload);
  });

  it("R21-T11 — Changement de projet : aucune écriture tardive dans l'ancien ou le nouveau slot avec le mauvais snapshot", () => {
    vi.useFakeTimers();
    try {
      const keysA = buildIsometricAutosaveKeys(UID_A, "proj-switch-A", PROD_ENV);
      const keysB = buildIsometricAutosaveKeys(UID_A, "proj-switch-B", PROD_ENV);

      const snapA = buildProjectFileV474FromState(
        makeEditorState({
          projectId: "proj-switch-A",
          ownerUid: UID_A,
          projectName: "Projet A Initial",
          cad2dEntities: [makeRect("RECT-SWITCH-A", 1100, 800)],
        })
      );
      const snapB = buildProjectFileV474FromState(
        makeEditorState({
          projectId: "proj-switch-B",
          ownerUid: UID_A,
          projectName: "Projet B Initial",
          cad2dEntities: [makeRect("RECT-SWITCH-B", 8800, 4400)],
        })
      );

      expect(
        flushProjectSnapshotToStorage({
          snapshot: snapA,
          currentKey: keysA.current,
          expectedUserUid: UID_A,
          activeProjectKey: "proj-switch-A",
          engineProjectIdRef: "proj-switch-A",
          storage: memoryStorage,
          env: PROD_ENV,
        }).ok
      ).toBe(true);
      expect(
        flushProjectSnapshotToStorage({
          snapshot: snapB,
          currentKey: keysB.current,
          expectedUserUid: UID_A,
          activeProjectKey: "proj-switch-B",
          engineProjectIdRef: "proj-switch-B",
          storage: memoryStorage,
          env: PROD_ENV,
        }).ok
      ).toBe(true);

      const initialRawA = memoryStorage.getItem(keysA.current);
      const initialRawB = memoryStorage.getItem(keysB.current);

      // Simulation d'un timer autosave 700 ms armé sur A qui déclencherait tardivement après bascule sur B
      let activeProjectKeyRef = "proj-switch-A";
      let engineProjectIdRef = "proj-switch-A";
      const lateSnapA = buildProjectFileV474FromState(
        makeEditorState({
          projectId: "proj-switch-A",
          ownerUid: UID_A,
          projectName: "Projet A Modif Tardive",
          cad2dEntities: [makeRect("RECT-LATE-A", 5555, 2222)],
        })
      );

      let lateWriteIntoB: ReturnType<typeof flushProjectSnapshotToStorage> | null = null;
      let lateWriteIntoAWithRefB: ReturnType<typeof flushProjectSnapshotToStorage> | null = null;

      setTimeout(() => {
        // Tentative 1 : écrire le snapshot A tardif dans le nouveau slot B
        lateWriteIntoB = flushProjectSnapshotToStorage({
          snapshot: lateSnapA,
          currentKey: keysB.current,
          expectedUserUid: UID_A,
          activeProjectKey: activeProjectKeyRef,
          engineProjectIdRef,
          storage: memoryStorage,
          env: PROD_ENV,
        });
        // Tentative 2 : écrire le snapshot A tardif dans l'ancien slot A alors que le moteur est déjà sur B
        lateWriteIntoAWithRefB = flushProjectSnapshotToStorage({
          snapshot: lateSnapA,
          currentKey: keysA.current,
          expectedUserUid: UID_A,
          activeProjectKey: "proj-switch-A",
          engineProjectIdRef,
          storage: memoryStorage,
          env: PROD_ENV,
        });
      }, 700);

      // Bascule sur Projet B à t = 150 ms (avant expiration du timer 700 ms)
      vi.advanceTimersByTime(150);
      activeProjectKeyRef = "proj-switch-B";
      engineProjectIdRef = "proj-switch-B";

      // Expiration du timer tardif à t = 700 ms
      vi.advanceTimersByTime(600);

      expect(lateWriteIntoB?.ok).toBe(false);
      expect(lateWriteIntoB?.blocked).toBe(true);
      expect(lateWriteIntoB?.guardCode).toBe("SNAPSHOT_PROJECT_ID_MISMATCH");

      expect(lateWriteIntoAWithRefB?.ok).toBe(false);
      expect(lateWriteIntoAWithRefB?.blocked).toBe(true);
      expect(lateWriteIntoAWithRefB?.guardCode).toBe("ENGINE_PROJECT_REF_MISMATCH");

      // Vérification stricte de localStorage : ni A ni B n'ont été contaminés
      expect(memoryStorage.getItem(keysA.current)).toBe(initialRawA);
      expect(memoryStorage.getItem(keysB.current)).toBe(initialRawB);

      // Vérification additionnelle : clé vide refusée sans repli silencieux vers "default"
      const emptyKeyGuard = validateAutosaveIdentityGuard({
        snapshot: lateSnapA,
        expectedUserUid: UID_A,
        activeProjectKey: "",
        engineProjectIdRef: "proj-switch-A",
        currentKey: keysA.current,
        env: PROD_ENV,
      });
      expect(emptyKeyGuard.valid).toBe(false);
      expect(emptyKeyGuard.code).toBe("MISSING_PROJECT_KEY");
    } finally {
      vi.useRealTimers();
    }
  });

  it("R21-T12 — Deux créations successives (et rafale dans la même milliseconde) : identifiants strictement distincts", () => {
    const fixedTimestamp = 1798109209000;
    const id1 = generateUniquePdiProjectId(fixedTimestamp);
    const id2 = generateUniquePdiProjectId(fixedTimestamp);

    expect(id1).not.toBe(id2);
    expect(id1).toMatch(/^project-[a-z0-9]+-[a-z0-9]+$/);
    expect(id2).toMatch(/^project-[a-z0-9]+-[a-z0-9]+$/);

    // Rafale de 250 créations dans la même milliseconde : 0 collision
    const batch = new Set<string>();
    for (let i = 0; i < 250; i++) {
      batch.add(generateUniquePdiProjectId(fixedTimestamp));
    }
    expect(batch.size).toBe(250);
  });
});
