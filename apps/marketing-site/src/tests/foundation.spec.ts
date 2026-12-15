import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const MODULE_ROOT = path.resolve(__dirname, "../..");
const REPO_ROOT = path.resolve(MODULE_ROOT, "../..");

function listFilesRecursively(dirPath: string): string[] {
  if (!fs.existsSync(dirPath)) return [];
  const entries = fs.readdirSync(dirPath, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    const full = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      files.push(...listFilesRecursively(full));
    } else {
      files.push(full);
    }
  }
  return files;
}

function sha256File(filePath: string): string {
  return crypto.createHash("sha256").update(fs.readFileSync(filePath)).digest("hex");
}

describe("LP-02 — Socle autonome apps/marketing-site, extraction assets & isolation", () => {
  it("contient les 7 ressources uniques extraites avec signatures MIME et SHA-256 exacts", () => {
    const expectedAssets = [
      {
        rel: "public/assets/favicon-64.png",
        size: 4845,
        sha256: "76e0167b874bdd12c6e0f9832a63162a0440bac21ad8dfc3a15b9ddaad9c725b",
        magicHex: "89504e47",
      },
      {
        rel: "public/assets/favicon.svg",
        size: 388,
        sha256: "902a76642a497f9b503b96fc2c6aaa9cf45389beb56a12789e82e93a5e352da5",
        svgContains: "<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 64 64'>",
      },
      {
        rel: "public/assets/apple-touch-icon.png",
        size: 19998,
        sha256: "b3e74dd560a58862f2025ad366c476707bf683797ff5f165b60c3ed942116892",
        magicHex: "89504e47",
      },
      {
        rel: "src/assets/orthogonai-logo.png",
        size: 18259,
        sha256: "b073a058619435b81333f944acdfc328b132277b4f432c6aeb769e70349a13e6",
        magicHex: "89504e47",
      },
      {
        rel: "src/assets/pdi-badge.jpg",
        size: 15498,
        sha256: "168c39ca990516963fc8a39eecd9194962196873ccb4f4b4060da0d92ee20d35",
        magicHex: "ffd8ff",
      },
      {
        rel: "src/assets/iso-editor-real.png",
        size: 322417,
        sha256: "4b3a35386ff5b8be4db255f067e1418c26a1c9b842a291a5b6059e00b8e21691",
        magicHex: "89504e47",
      },
      {
        rel: "src/assets/view3d-supports.jpg",
        size: 88585,
        sha256: "1b52d8143fff479aa0011332dfbf47b5cd6ad297c9fcf41d44aaba4f4b235f8e",
        magicHex: "ffd8ff",
      },
    ];

    for (const asset of expectedAssets) {
      const fullPath = path.join(MODULE_ROOT, asset.rel);
      expect(fs.existsSync(fullPath)).toBe(true);
      const buf = fs.readFileSync(fullPath);
      expect(buf.length).toBe(asset.size);
      expect(sha256File(fullPath)).toBe(asset.sha256);

      if (asset.magicHex) {
        expect(buf.subarray(0, asset.magicHex.length / 2).toString("hex")).toBe(
          asset.magicHex
        );
      }
      if (asset.svgContains) {
        expect(buf.toString("utf8")).toContain(asset.svgContains);
      }
    }
  });

  it("n'embarque aucune URI Base64 d'origine dans index.html ou src/", () => {
    const htmlEntry = fs.readFileSync(path.join(MODULE_ROOT, "index.html"), "utf8");
    expect(htmlEntry).not.toMatch(/data:image\//i);
    expect(htmlEntry).toContain("/assets/favicon-64.png");
    expect(htmlEntry).toContain("/assets/favicon.svg");
    expect(htmlEntry).toContain("/assets/apple-touch-icon.png");

    const srcFiles = listFilesRecursively(path.join(MODULE_ROOT, "src")).filter(
      (f) => /\.(ts|tsx|css)$/.test(f)
    );
    for (const file of srcFiles) {
      const content = fs.readFileSync(file, "utf8");
      expect(content).not.toMatch(/data:image\/[^;]+;base64,/i);
    }
  });

  it("archive le HTML de référence hors de public/ et confirme l'absence de public/assets/aistudio/", () => {
    const refHtml = path.join(
      MODULE_ROOT,
      "docs/source-reference/orthogonal_engineering_landing_v3_3_5_updated.html"
    );
    expect(fs.existsSync(refHtml)).toBe(true);
    expect(fs.statSync(refHtml).size).toBe(1402377);

    expect(fs.existsSync(path.join(REPO_ROOT, "public/assets/aistudio"))).toBe(false);
  });

  it("respecte strictement l'isolation CSS sous .oe-marketing-root et corrige #studio-live en #FFFFFF", () => {
    const cssPath = path.join(MODULE_ROOT, "src/styles/marketing.css");
    const rawCss = fs.readFileSync(cssPath, "utf8");
    const cssWithoutComments = rawCss.replace(/\/\*[\s\S]*?\*\//g, "");

    expect(cssWithoutComments).toContain(".oe-marketing-root");
    expect(cssWithoutComments).toContain("#0A0D10");
    expect(cssWithoutComments).toContain("#FFFFFF");
    expect(cssWithoutComments).toContain(".oe-studio-live-surface");

    expect(rawCss).not.toContain("#46da84");
    expect(cssWithoutComments).not.toContain("#020617");
    expect(cssWithoutComments).not.toMatch(/(?:^|\n)\s*(\*|html|body|:root)\s*[,{]/);
  });

  it("ne contient aucun import du cœur SaaS, SDK Auth, Sanity, Clarity ou secret dans src/", () => {
    const forbiddenPatterns = [
      /src\/pdi\//,
      /@\/src\//,
      /@supabase\/supabase-js/,
      /@sanity\/client/,
      /@microsoft\/clarity/,
      /HomePdi/,
      /PdiUnifiedApp/,
      /PdiAuthPage/,
      /PdiInfoModals/,
      /NetworkAnimation/,
      /api\.sanity\.io/,
      /apicdn\.sanity\.io/,
      /VITE_SANITY_/,
      /SANITY_API_TOKEN/,
      /SANITY_WRITE_TOKEN/,
    ];

    const codeFiles = listFilesRecursively(path.join(MODULE_ROOT, "src")).filter(
      (f) => /\.(ts|tsx)$/.test(f) && !f.endsWith(".spec.ts")
    );
    for (const file of codeFiles) {
      const content = fs.readFileSync(file, "utf8");
      for (const pattern of forbiddenPatterns) {
        expect(content).not.toMatch(pattern);
      }
    }

    const envExample = fs.readFileSync(path.join(MODULE_ROOT, ".env.example"), "utf8");
    expect(envExample).toContain("VITE_SAAS_APP_URL=");
    expect(envExample).toContain("VITE_PUBLIC_API_BASE_URL=");
    expect(envExample).not.toMatch(/TOKEN|SECRET|SERVICE_ROLE/i);
  });
});
