import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const MODULE_ROOT = path.resolve(__dirname, "../..");
const REPO_ROOT = path.resolve(MODULE_ROOT, "../..");

interface VercelHeaderRule {
  source: string;
  headers: Array<{ key: string; value: string }>;
}

interface VercelConfig {
  framework?: string;
  buildCommand?: string;
  outputDirectory?: string;
  rewrites?: Array<{ source: string; destination: string }>;
  headers?: VercelHeaderRule[];
}

describe("LP-05 — Configuration Vercel indépendante & documentation de staging", () => {
  it("1. définit apps/marketing-site/vercel.json autonome avec uniquement le proxy public des annonces", () => {
    const marketingVercelPath = path.join(MODULE_ROOT, "vercel.json");
    expect(fs.existsSync(marketingVercelPath)).toBe(true);

    const cfg = JSON.parse(
      fs.readFileSync(marketingVercelPath, "utf8")
    ) as VercelConfig;

    expect(cfg.framework).toBe("vite");
    expect(cfg.buildCommand).toBe("npm run build");
    expect(cfg.outputDirectory).toBe("dist");

    expect(Array.isArray(cfg.rewrites)).toBe(true);
    expect(cfg.rewrites).toContainEqual({
      source: "/((?!assets/).*)",
      destination: "/index.html",
    });

    const serialized = JSON.stringify(cfg);
    expect(cfg.rewrites).toContainEqual({
      source: "/api/public/announcements",
      destination: "https://orthogonal-pdi-studio.vercel.app/api/public/announcements",
    });
    const apiRewrites = cfg.rewrites?.filter((rule) => rule.source.startsWith("/api/")) ?? [];
    expect(apiRewrites).toHaveLength(1);
    expect(apiRewrites[0].destination).toBe(
      "https://orthogonal-pdi-studio.vercel.app/api/public/announcements"
    );
    expect(serialized).not.toContain("build:vercel-api");
  });

  it("2. applique des en-têtes HTTP de sécurité stricts et compatibles avec les ressources réelles", () => {
    const cfg = JSON.parse(
      fs.readFileSync(path.join(MODULE_ROOT, "vercel.json"), "utf8")
    ) as VercelConfig;

    const rootHeaders = cfg.headers?.find((h) => h.source === "/(.*)")?.headers ?? [];
    const headerMap = new Map(rootHeaders.map((h) => [h.key, h.value]));

    expect(headerMap.get("X-Content-Type-Options")).toBe("nosniff");
    expect(headerMap.get("X-Frame-Options")).toBe("DENY");
    expect(headerMap.get("Referrer-Policy")).toBe("strict-origin-when-cross-origin");
    expect(headerMap.get("Cross-Origin-Opener-Policy")).toBe("same-origin");
    expect(headerMap.get("Cross-Origin-Resource-Policy")).toBe("same-origin");
    expect(headerMap.get("Permissions-Policy")).toContain("camera=()");

    const csp = headerMap.get("Content-Security-Policy") ?? "";
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("script-src 'self'");
    expect(csp).toContain("style-src 'self'");
    expect(csp).toContain("font-src 'self'");
    expect(csp).toContain("img-src 'self'");
    expect(csp).toContain("connect-src 'self'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("object-src 'none'");

    // Aucun wildcard permissif ni autorisation non justifiée
    expect(csp).not.toContain("*");
    expect(csp).not.toContain("unsafe-inline");
    expect(csp).not.toContain("unsafe-eval");
    expect(csp).not.toContain("clarity.ms");
    expect(csp).not.toContain("sanity.io");
    expect(csp).not.toContain("supabase");
  });

  it("3. préserve intégralement le vercel.json racine du SaaS et les placeholders .env.example", () => {
    const rootVercel = JSON.parse(
      fs.readFileSync(path.join(REPO_ROOT, "vercel.json"), "utf8")
    ) as VercelConfig;
    expect(rootVercel.buildCommand).toBe("npm run build:vercel-api && vite build");
    expect(rootVercel.rewrites).toContainEqual({
      source: "/api/(.*)",
      destination: "/api",
    });

    const envExample = fs.readFileSync(path.join(MODULE_ROOT, ".env.example"), "utf8");
    expect(envExample).toContain("VITE_MARKETING_PUBLIC_URL=\n");
    expect(envExample).toContain(
      "VITE_SAAS_APP_URL=https://orthogonal-pdi-studio.vercel.app"
    );
    expect(envExample).toContain("VITE_SAAS_HANDOFF_ENABLED=true");
    expect(envExample).toContain("VITE_PUBLIC_API_BASE_URL=\n");
    expect(envExample).toContain("VITE_PUBLIC_ANNOUNCEMENTS_ENABLED=false");
    expect(envExample).toContain("VITE_CLARITY_CONSENT_ENABLED=false");
    expect(envExample).toContain("VITE_CLARITY_PROJECT_ID=\n");
    expect(envExample).not.toMatch(/TOKEN|SECRET|SERVICE_ROLE|PASSWORD/i);
  });

  it("4. documente les 13 sections attendues dans docs/LP05_STAGING_DEPLOYMENT.md sans secret", () => {
    const docPath = path.join(MODULE_ROOT, "docs/LP05_STAGING_DEPLOYMENT.md");
    expect(fs.existsSync(docPath)).toBe(true);

    const doc = fs.readFileSync(docPath, "utf8");
    const requiredHeadings = [
      "## 1. Architecture de déploiement indépendant",
      "## 2. Root Directory Vercel",
      "## 3. Build Command",
      "## 4. Output Directory",
      "## 5. Version Node requise",
      "## 6. Variables d'environnement et valeurs placeholders",
      "## 7. Headers de sécurité configurés",
      "## 8. Procédure de création du projet Vercel séparé",
      "## 9. Procédure de déploiement Preview / Staging",
      "## 10. Contrôles post-déploiement",
      "## 11. Procédure de rollback du projet marketing",
      "## 12. Liste des prérequis restant à valider avant staging réel",
      "## 13. Distinction entre Preview, Staging et Production",
    ];
    for (const heading of requiredHeadings) {
      expect(doc).toContain(heading);
    }

    expect(doc).toContain("apps/marketing-site");
    expect(doc).toContain("22.x");
    expect(doc).toContain("VITE_PUBLIC_API_BASE_URL");
    expect(doc).not.toMatch(/sb_secret_|SUPABASE_SERVICE_ROLE_KEY|SANITY_API_TOKEN|-----BEGIN/);
  });
});
