/**
 * ORTHOGONAL - ENG · PIPING DESIGN & ISOMETRICS (PD&I)
 * COPYRIGHT (C) 2026 ORTHOGONAL - ENG. ALL RIGHTS RESERVED.
 * SECURE ENTERPRISE CAD APPLICATION SERVER (100 % SUPABASE BACKEND).
 * UNAUTHORIZED DUPLICATION OR USAGE IS STRICTLY PROHIBITED.
 */

import "dotenv/config";
import express from "express";
import type { Server } from "http";
import type { AddressInfo } from "net";
import path from "path";
import fs from "fs";
import type { createServer as CreateViteServerFn } from "vite";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  createRequireAuth,
  createRejectInStagingSandboxMode,
  type AuthRequest,
} from "./src/middleware/auth.js";
import {
  buildPublicBrowserRuntimeConfig,
  injectPublicRuntimeConfigIntoHtml,
} from "./src/lib/stagingSandbox.js";
import {
  createBoundedRateLimiter,
  verifyProductionConfig,
  resolveServerDeliveryMode,
  resolveTrustProxyConfig,
  buildContentSecurityPolicy,
  isSuspiciousRequestPath,
  validateAllowedOrigins,
  createPaddleWebhookBodyParser,
  createStandardJsonParser,
  createStandardUrlencodedParser,
  createGlobalExpressErrorHandler,
} from "./src/security/sec01SecurityService.js";
import type { PendingOrderRepository } from "./src/security/webhooks/pendingOrderRepository.js";
import type { WebhookIdempotencyRepository } from "./src/security/webhooks/webhookIdempotencyRepository.js";
import type { WebhookAdminAuth } from "./src/security/webhooks/webhookTypes.js";
import { createPaymentWebhookProcessor } from "./src/security/webhooks/paymentWebhookProcessor.js";
import { createPaddleWebhookHandler } from "./src/security/webhooks/paddleWebhookHandler.js";
import { createSlickPayWebhookHandler } from "./src/security/webhooks/slickPayWebhookHandler.js";
import { createPendingOrderRoute } from "./src/security/payments/pendingOrderRoute.js";
import {
  createSupabaseAdminClient,
  SupabaseAdminConfigError,
} from "./src/server/supabaseAdmin.js";
import {
  createRequireSupabaseAuth,
  detectForbiddenClientAdminOverride,
  requireSupabaseAdminCapability,
  requireSupabaseSuperAdmin,
  resolveSupabaseServerAuthGateway,
  verifySupabaseSessionFromBearerToken,
  type SupabaseAuthRequest,
  type SupabaseServerAuthGateway,
} from "./src/server/supabaseAuth.js";
import {
  recordSupabaseAdminAuditEvent,
  recordSupabaseAdminDeniedAccessBestEffort,
  SupabaseAdminAuditError,
} from "./src/server/supabaseAdminAudit.js";
import {
  hasSupabaseAdminCapability,
  isValidSupabaseAdminCapability,
  type SupabaseAdminCapability,
} from "./src/pdi/superadmin/supabaseSuperAdminFoundation.js";
import {
  classifyServerDatabaseError,
  createSupabaseBusinessActionsService,
  createSupabasePendingOrderRepository,
  createSupabaseProjectsService,
  createSupabaseStorageService,
  createSupabaseWebhookAuthAdapter,
  createSupabaseWebhookIdempotencyRepository,
  createUploadConcurrencyLimiter,
  PDI_ALLOWED_STORAGE_EXTENSIONS,
  PDI_ALLOWED_STORAGE_MIME_TYPES,
  PDI_STORAGE_BUCKET,
  resolveServerUploadRuntimeConfig,
  ServerDatabaseUnavailableError,
  startPeriodicStorageDeletionReconciliationWorker,
  StorageAuthorizationError,
  StorageConcurrencyError,
  StorageDeletionPendingError,
  StoragePayloadTooLargeError,
  StorageUploadAbortedError,
  StorageUploadTimeoutError,
  UploadRuntimeConfigError,
  type DeleteProjectFileResult,
} from "./src/server/supabaseRepositories.js";
import {
  createSupabaseSuperAdminSa02Service,
  SupabaseAdminSa02Error,
  type SupabaseSuperAdminSa02Service,
} from "./src/server/supabaseSuperAdminSa02Service.js";
import {
  createSupabaseSuperAdminSa03Service,
  isRawLicenseHashInput,
  SupabaseAdminSa03Error,
  type SupabaseSuperAdminSa03Service,
} from "./src/server/supabaseSuperAdminSa03Service.js";
import {
  createSupabaseSuperAdminSa04Service,
  evaluateCountryEligibility,
  SupabaseAdminSa04Error,
  type SupabaseSuperAdminSa04Service,
} from "./src/server/supabaseSuperAdminSa04Service.js";
import {
  createSupabaseSuperAdminFeedbackService,
  SupabaseAdminFeedbackError,
  type SupabaseSuperAdminFeedbackService,
} from "./src/server/supabaseSuperAdminFeedbackService.js";
import {
  createSupabaseSuperAdminClarityService,
  SupabaseAdminClarityError,
  type SupabaseSuperAdminClarityService,
} from "./src/server/supabaseSuperAdminClarityService.js";
import {
  isValidSa04FeedbackCategory,
  isValidSa04FeedbackRating,
  SA04_FEEDBACK_MAX_MESSAGE_LENGTH,
  SA04_FEEDBACK_MAX_TITLE_LENGTH,
} from "./src/pdi/superadmin/sa04FeedbackFoundation.js";
import { PDI_DEFAULT_COUNTRIES } from "./src/pdi/data/pdiGeoData.js";
import { createSanityGateway, type SanityGateway } from "./src/server/sanityClient.js";
import { createSanityAnnouncementService, type SanityAnnouncementService } from "./src/server/sanityAnnouncementService.js";
import { createSanityAnnouncementAdminRouter } from "./src/server/sanityAnnouncementAdminRoutes.js";
import { createSanityAnnouncementPublicRouter } from "./src/server/sanityAnnouncementPublicRoutes.js";
import { createClientAnnouncementRouter } from "./src/server/clientAnnouncementRoutes.js";

export interface PdiServerDependencies {
  requireAuthMiddleware?: express.RequestHandler;
  supabaseAdminClient?: SupabaseClient;
  supabaseAuthGateway?: SupabaseServerAuthGateway;
  supabaseAdminSa02Service?: SupabaseSuperAdminSa02Service;
  supabaseAdminSa03Service?: SupabaseSuperAdminSa03Service;
  supabaseAdminSa04Service?: SupabaseSuperAdminSa04Service;
  supabaseAdminFeedbackService?: SupabaseSuperAdminFeedbackService;
  supabaseAdminClarityService?: SupabaseSuperAdminClarityService;
  sanityGateway?: SanityGateway;
  sanityAnnouncementService?: SanityAnnouncementService;
  pendingOrderRepository?: PendingOrderRepository;
  webhookIdempotencyRepository?: WebhookIdempotencyRepository;
  webhookAdminAuth?: WebhookAdminAuth;
  getUserProjects?: (userId: string) => Promise<unknown[]>;
  createOrUpdateProject?: (userId: string, payload: Record<string, any>) => Promise<unknown>;
  deleteUserProject?: (userId: string, projectId: string) => Promise<unknown>;
  getOrCreateUser?: (
    userId: string,
    email: string,
    displayName?: string,
    photoUrl?: string
  ) => Promise<unknown>;
  createViteServer?: typeof CreateViteServerFn;
}

export interface CreatePdiExpressAppOptions {
  env?: NodeJS.ProcessEnv;
  mountErrorHandler?: boolean;
  mountApiNotFoundHandler?: boolean;
  dependencies?: PdiServerDependencies;
}

export interface StartServerOptions {
  host?: string;
  port?: number;
  attachFrontend?: boolean;
  distPath?: string;
  env?: NodeJS.ProcessEnv;
  dependencies?: PdiServerDependencies;
}

export interface StartedPdiServer {
  app: express.Express;
  server: Server;
  host: string;
  port: number;
  close: () => Promise<void>;
}

/**
 * VERCEL-API-01 :
 * Garantit qu'une route `/api/*` inconnue retourne toujours un JSON 404 strict
 * (jamais de HTML frontend ni de chemin réfléchi).
 */
export function createApiNotFoundHandler(): express.RequestHandler {
  return (_req, res) => {
    res.status(404).json({
      error: "Not Found: Unknown API endpoint",
      code: "api/not-found",
    });
  };
}

function sendClassifiedServerError(
  res: express.Response,
  err: unknown,
  fallbackMessage: string,
  fallbackCode: string
) {
  if (err instanceof StorageAuthorizationError) {
    return res.status(err.statusCode).json({
      error: err.message,
      code: err.code,
    });
  }
  if (err instanceof StorageDeletionPendingError) {
    return res.status(err.statusCode).json({
      ok: false,
      deleted: false,
      state: err.deletionState,
      error: err.message,
      code: err.code,
      fileId: err.fileId,
      deletionState: err.deletionState,
      retryable: err.retryable,
    });
  }
  if (err instanceof UploadRuntimeConfigError) {
    return res.status(err.statusCode).json({
      error: err.message,
      code: err.code,
    });
  }
  if (err instanceof SupabaseAdminAuditError) {
    return res.status(err.httpStatus).json({
      ok: false,
      error: err.message,
      code: err.code,
    });
  }
  if (err instanceof SupabaseAdminSa02Error) {
    return res.status(err.statusCode).json({
      error: err.message,
      code: err.code,
    });
  }
  if (err instanceof SupabaseAdminSa03Error) {
    return res.status(err.statusCode).json({
      error: err.message,
      code: err.code,
    });
  }
  if (err instanceof SupabaseAdminSa04Error) {
    return res.status(err.statusCode).json({
      error: err.message,
      code: err.code,
    });
  }
  if (err instanceof SupabaseAdminFeedbackError) {
    return res.status(err.statusCode).json({
      error: err.message,
      code: err.code,
    });
  }
  if (err instanceof SupabaseAdminClarityError) {
    return res.status(err.statusCode).json({
      error: err.message,
      code: err.code,
    });
  }
  const classified = classifyServerDatabaseError(err);
  if (classified) {
    return res.status(classified.httpStatus).json({
      error: classified.message,
      code: classified.code,
    });
  }
  return res.status(500).json({
    error: fallbackMessage,
    code: fallbackCode,
  });
}

function detectStorageAdminForbiddenClientOverride(req: express.Request): string | null {
  const baseOverride = detectForbiddenClientAdminOverride(req);
  if (baseOverride) {
    return baseOverride;
  }

  const headers = req.headers ?? {};
  for (const h of ["x-actor-id", "x-actor-user-id"] as const) {
    const val = headers[h];
    if (val !== undefined && String(val).trim().length > 0) {
      return `header:${h}`;
    }
  }

  const query =
    req.query && typeof req.query === "object" ? (req.query as Record<string, unknown>) : {};
  for (const qk of ["actor_id", "actorId"] as const) {
    if (query[qk] !== undefined && String(query[qk]).trim().length > 0) {
      return `query:${qk}`;
    }
  }

  const body =
    req.body && typeof req.body === "object" && !Array.isArray(req.body)
      ? (req.body as Record<string, unknown>)
      : {};
  for (const bk of ["actor_id", "actorId"] as const) {
    if (body[bk] !== undefined && body[bk] !== null && String(body[bk]).trim().length > 0) {
      return `body:${bk}`;
    }
  }

  return null;
}

/**
 * Construit l'application Express 100 % Supabase avec tous les middlewares de sécurité,
 * les routes santé, les routes protégées, les paiements/webhooks et le coupe-circuit Sandbox/Fail-Closed.
 */
export function createPdiExpressApp(options: CreatePdiExpressAppOptions = {}): express.Express {
  const runtimeEnv = options.env ?? process.env;
  const deps = options.dependencies ?? {};

  // Validation sûre de la configuration au démarrage (Section D2, Protection C5 & FIX-ENV-02)
  const deliveryMode = resolveServerDeliveryMode(runtimeEnv);
  const configValidation = verifyProductionConfig(runtimeEnv);
  if (!configValidation.isSafe) {
    if (
      deliveryMode.strictSecurityMode ||
      configValidation.hasFatalSandboxConfigError ||
      !deliveryMode.isValid
    ) {
      throw new Error(configValidation.errorMessage || "Fatal server configuration error");
    } else {
      console.warn("[SECURITY WARN] Development configuration note:", configValidation.errorMessage);
    }
  }

  const app = express();

  // Hardening & Security Middleware ORTHOGONAL - ENG
  app.disable("x-powered-by");

  // Protection Globale contre Path Traversal, Dotfiles et sondes de fichiers sensibles (SEC-01-FIX-02)
  const allowViteDevDeps =
    !deliveryMode.serveStaticDist &&
    !deliveryMode.strictSecurityMode &&
    runtimeEnv.VERCEL !== "1" &&
    runtimeEnv.VERCEL !== "true";
  app.use((req, res, next) => {
    if (isSuspiciousRequestPath(req.originalUrl || req.url, { allowViteDevDeps })) {
      return res
        .status(403)
        .type("text/plain")
        .send("Forbidden: Invalid request path or file probe");
    }
    next();
  });

  // Configuration explicite et validée Trust Proxy (Cloud Run / Vercel / Reverse Proxy)
  const trustProxyResolution = resolveTrustProxyConfig(runtimeEnv.TRUST_PROXY, {
    strictSecurityMode: deliveryMode.strictSecurityMode,
  });
  app.set("trust proxy", trustProxyResolution.value);

  // Whitelist CORS dynamique contrôlée et validée via environnement
  const allowedOriginsValidation = validateAllowedOrigins(runtimeEnv.ALLOWED_ORIGINS, {
    isProduction: deliveryMode.strictSecurityMode,
    appUrl: runtimeEnv.APP_URL,
  });
  const ALLOWED_ORIGINS = allowedOriginsValidation.origins;

  // In-Memory Rate Limiter BORNÉ pour protéger l'API sans fuite mémoire
  const apiRateLimiter = createBoundedRateLimiter({
    windowMs: 60000,
    maxRequests: 100,
    maxEntries: 5000,
  });

  // Middleware Global de Sécurité (Headers, CORS, CSP, HSTS)
  app.use((req, res, next) => {
    const origin = req.headers.origin;
    if (origin && ALLOWED_ORIGINS.includes(origin)) {
      res.setHeader("Access-Control-Allow-Origin", origin);
      res.setHeader("Access-Control-Allow-Credentials", "true");
    }
    res.setHeader("Access-Control-Allow-Methods", "GET,POST,PUT,DELETE,OPTIONS");
    res.setHeader(
      "Access-Control-Allow-Headers",
      "Content-Type,Authorization,Paddle-Signature,X-SlickPay-Signature,X-Signature"
    );

    if (req.method === "OPTIONS") {
      return res.sendStatus(200);
    }

    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
    res.setHeader("Strict-Transport-Security", "max-age=63072000; includeSubDomains; preload");

    const cspPolicy = buildContentSecurityPolicy(runtimeEnv);
    res.setHeader("Content-Security-Policy", cspPolicy.headerValue);
    res.setHeader("X-Engine-Vendor", "ORTHOGONAL - ENG");
    res.setHeader("X-Engine-Product", "Piping Design & Isometrics");
    next();
  });

  // Rate limiter borné sur toutes les requêtes API
  app.use("/api", apiRateLimiter.middleware());

  // Limites strictes des corps HTTP (256kb max, sans capture rawBody globale)
  app.use(createStandardJsonParser());
  app.use(createStandardUrlencodedParser());

  // Endpoints santé minimaux
  const handleHealthCheck = (_req: express.Request, res: express.Response) => {
    res.json({
      status: "ok",
      service: "pdi-industrial-cad",
      vendor: "ORTHOGONAL - ENG",
      backend: "supabase",
      engineVersion: "4.8d",
      timestamp: new Date().toISOString(),
    });
  };
  app.get("/api/health", handleHealthCheck);
  app.get("/healthz", handleHealthCheck);

  const sandboxGuard = createRejectInStagingSandboxMode(runtimeEnv);

  // Résolution paresseuse (lazy) du client Supabase Admin serveur (aucun appel réseau au boot)
  let cachedAdminClient: SupabaseClient | null = deps.supabaseAdminClient ?? null;
  const getSupabaseAdminClient = (): SupabaseClient => {
    if (cachedAdminClient) {
      return cachedAdminClient;
    }
    try {
      cachedAdminClient = createSupabaseAdminClient(runtimeEnv).client;
      return cachedAdminClient;
    } catch (err) {
      const classified = classifyServerDatabaseError(err);
      if (classified) {
        throw new ServerDatabaseUnavailableError(classified.code, classified.message);
      }
      throw new ServerDatabaseUnavailableError(
        "server/supabase-unconfigured",
        "Service Unavailable: Supabase server configuration (SUPABASE_URL / SUPABASE_SECRET_KEY) is missing or invalid."
      );
    }
  };

  let cachedSupabaseGateway: ReturnType<typeof resolveSupabaseServerAuthGateway> = null;
  const getSupabaseGateway = () => {
    if (!cachedSupabaseGateway) {
      cachedSupabaseGateway = resolveSupabaseServerAuthGateway(
        runtimeEnv,
        deps.supabaseAuthGateway
      );
    }
    return cachedSupabaseGateway;
  };

  const supabaseAuthMiddleware = createRequireSupabaseAuth(runtimeEnv, {
    gateway: deps.supabaseAuthGateway,
  });

  // SA-02 — CMS Sanity : passerelle lazy, mutations protégées Supabase + audit fail-closed.
  let cachedSanityGateway: SanityGateway | null = deps.sanityGateway ?? null;
  const getSanityGateway = (): SanityGateway => {
    if (!cachedSanityGateway) {
      cachedSanityGateway = createSanityGateway({ env: runtimeEnv });
    }
    return cachedSanityGateway;
  };
  const sanityAnnouncementService =
    deps.sanityAnnouncementService ?? createSanityAnnouncementService(getSanityGateway());
  app.use(
    "/api/public/announcements",
    createSanityAnnouncementPublicRouter({ service: sanityAnnouncementService })
  );
  app.use(
    "/api/client/notifications",
    sandboxGuard,
    createClientAnnouncementRouter({
      service: sanityAnnouncementService,
      getAdminClient: getSupabaseAdminClient,
      authMiddleware: supabaseAuthMiddleware,
    })
  );
  app.use(
    "/api/admin/sanity/announcements",
    sandboxGuard,
    createSanityAnnouncementAdminRouter({
      service: sanityAnnouncementService,
      getAdminClient: getSupabaseAdminClient,
      authMiddleware: supabaseAuthMiddleware,
      superAdminMiddleware: requireSupabaseSuperAdmin,
      capabilityMiddleware: requireSupabaseAdminCapability(
        "admin.content_communications.manage"
      ),
    })
  );

  // LOT P0-02 : Middleware dédié EXCLUSIVEMENT à `POST /api/licenses/activate`
  // Autorise un compte `pending_activation` UNIQUEMENT si son email est confirmé (`email_confirmed_at IS NOT NULL`).
  const supabasePendingActivationAuthMiddleware = createRequireSupabaseAuth(runtimeEnv, {
    gateway: deps.supabaseAuthGateway,
    allowPendingActivation: true,
  });

  const verifySupabaseTokenForRoutes = async (token: string) => {
    const resolved = getSupabaseGateway();
    if (!resolved) {
      return null;
    }
    return verifySupabaseSessionFromBearerToken(token, {
      gateway: resolved.gateway,
      expectedSupabaseUrl: resolved.expectedSupabaseUrl,
    });
  };

  // Authentification 100 % Supabase stricte (ZÉRO fallback Firebase)
  const strictSupabaseApiAuthMiddleware =
    deps.requireAuthMiddleware ??
    createRequireAuth(runtimeEnv, {
      expectedSupabaseUrl: runtimeEnv.SUPABASE_URL || runtimeEnv.VITE_SUPABASE_URL,
      verifySupabaseToken: verifySupabaseTokenForRoutes,
    });

  // =========================================================================
  // 1. ROUTES AUTHENTIFICATION SUPABASE & CONSOLE SUPER ADMIN (PROTÉGÉES)
  // =========================================================================
  app.get(
    "/api/auth/supabase/session",
    sandboxGuard,
    supabaseAuthMiddleware,
    (req: SupabaseAuthRequest, res) => {
      res.setHeader("Cache-Control", "no-store");
      return res.json({
        ok: true,
        session: req.supabaseSession,
      });
    }
  );

  app.get(
    "/api/admin/supabase/overview",
    sandboxGuard,
    supabaseAuthMiddleware,
    requireSupabaseSuperAdmin,
    requireSupabaseAdminCapability("admin.dashboard.read"),
    async (req: SupabaseAuthRequest, res) => {
      res.setHeader("Cache-Control", "no-store");
      try {
        const session = req.supabaseSession;
        const resolved = getSupabaseGateway();
        if (!session || !resolved || !resolved.gateway.getSuperAdminOverview) {
          return res.status(503).json({
            error:
              "Service Unavailable: Supabase Super Admin overview gateway is not configured.",
            code: "server/supabase-auth-unconfigured",
          });
        }
        const overview = await resolved.gateway.getSuperAdminOverview(session);
        return res.json({
          ok: true,
          overview,
        });
      } catch (err: any) {
        console.error(
          "Error loading Supabase Super Admin overview:",
          err?.message || "unknown"
        );
        return res.status(500).json({
          error: "Internal server error while loading Supabase Super Admin overview.",
          code: "server/supabase-admin-overview-failed",
        });
      }
    }
  );

  // =========================================================================
  // 1-BIS. ROUTES SUPER ADMIN SA-02 (USERS & ACCOUNTS, LOGIN JOURNAL, USAGE)
  // =========================================================================
  const getSa02Service = (): SupabaseSuperAdminSa02Service =>
    deps.supabaseAdminSa02Service ??
    createSupabaseSuperAdminSa02Service(getSupabaseAdminClient());

  app.get(
    "/api/admin/supabase/users",
    sandboxGuard,
    supabaseAuthMiddleware,
    requireSupabaseSuperAdmin,
    requireSupabaseAdminCapability("admin.profiles.read"),
    async (req: SupabaseAuthRequest, res) => {
      res.setHeader("Cache-Control", "no-store");
      try {
        const q = req.query ?? {};
        const payload = await getSa02Service().listUsers({
          search: typeof q.search === "string" ? q.search : undefined,
          role: typeof q.role === "string" ? q.role : undefined,
          status: typeof q.status === "string" ? q.status : undefined,
          sortBy: typeof q.sortBy === "string" ? q.sortBy : undefined,
          sortDir: typeof q.sortDir === "string" ? q.sortDir : undefined,
          page: typeof q.page === "string" ? Number(q.page) : undefined,
          pageSize: typeof q.pageSize === "string" ? Number(q.pageSize) : undefined,
        });
        return res.json({ ok: true, ...payload });
      } catch (err) {
        return sendClassifiedServerError(
          res,
          err,
          "Failed to load Super Admin users list.",
          "admin/users-list-failed"
        );
      }
    }
  );

  app.get(
    "/api/admin/supabase/users/:userId",
    sandboxGuard,
    supabaseAuthMiddleware,
    requireSupabaseSuperAdmin,
    requireSupabaseAdminCapability("admin.profiles.read"),
    async (req: SupabaseAuthRequest, res) => {
      res.setHeader("Cache-Control", "no-store");
      try {
        const userId = String(req.params.userId ?? "").trim();
        const detail = await getSa02Service().getUserDetail(userId);
        return res.json({ ok: true, ...detail });
      } catch (err) {
        return sendClassifiedServerError(
          res,
          err,
          "Failed to load Super Admin user details.",
          "admin/user-detail-failed"
        );
      }
    }
  );

  app.post(
    "/api/admin/supabase/users/:userId/status",
    sandboxGuard,
    supabaseAuthMiddleware,
    requireSupabaseSuperAdmin,
    requireSupabaseAdminCapability("admin.accounts.manage"),
    async (req: SupabaseAuthRequest, res) => {
      res.setHeader("Cache-Control", "no-store");
      try {
        const session = req.supabaseSession;
        if (!session) {
          return res.status(401).json({ error: "Unauthorized", code: "auth/missing-session" });
        }
        const userId = String(req.params.userId ?? "").trim();
        const result = await getSa02Service().updateUserStatus({
          actorSession: session,
          targetUserId: userId,
          nextStatus: req.body?.status,
          reason: req.body?.reason,
          forbiddenClientActorOverride:
            req.body?.actorUserId ?? req.body?.actor_user_id ?? req.headers["x-pdi-actor-id"],
        });
        return res.json({ ok: true, ...result });
      } catch (err) {
        return sendClassifiedServerError(
          res,
          err,
          "Failed to update user account status.",
          "admin/user-status-update-failed"
        );
      }
    }
  );

  app.post(
    "/api/admin/supabase/users/:userId/role",
    sandboxGuard,
    supabaseAuthMiddleware,
    requireSupabaseSuperAdmin,
    requireSupabaseAdminCapability("admin.accounts.manage"),
    async (req: SupabaseAuthRequest, res) => {
      res.setHeader("Cache-Control", "no-store");
      try {
        const session = req.supabaseSession;
        if (!session) {
          return res.status(401).json({ error: "Unauthorized", code: "auth/missing-session" });
        }
        const userId = String(req.params.userId ?? "").trim();
        const result = await getSa02Service().updateUserRole({
          actorSession: session,
          targetUserId: userId,
          nextRole: req.body?.role,
          reason: req.body?.reason,
          forbiddenClientActorOverride:
            req.body?.actorUserId ?? req.body?.actor_user_id ?? req.headers["x-pdi-actor-id"],
        });
        return res.json({ ok: true, ...result });
      } catch (err) {
        return sendClassifiedServerError(
          res,
          err,
          "Failed to update user account role.",
          "admin/user-role-update-failed"
        );
      }
    }
  );

  app.get(
    "/api/admin/supabase/connection-logs",
    sandboxGuard,
    supabaseAuthMiddleware,
    requireSupabaseSuperAdmin,
    requireSupabaseAdminCapability("admin.profiles.read"),
    async (req: SupabaseAuthRequest, res) => {
      res.setHeader("Cache-Control", "no-store");
      try {
        const q = req.query ?? {};
        const payload = await getSa02Service().listConnectionLogs({
          search: typeof q.search === "string" ? q.search : undefined,
          status: typeof q.status === "string" ? q.status : undefined,
          role: typeof q.role === "string" ? q.role : undefined,
          userId: typeof q.userId === "string" ? q.userId : undefined,
          from: typeof q.from === "string" ? q.from : undefined,
          to: typeof q.to === "string" ? q.to : undefined,
          sortDir: typeof q.sortDir === "string" ? q.sortDir : undefined,
          page: typeof q.page === "string" ? Number(q.page) : undefined,
          pageSize: typeof q.pageSize === "string" ? Number(q.pageSize) : undefined,
        });
        return res.json({ ok: true, ...payload });
      } catch (err) {
        return sendClassifiedServerError(
          res,
          err,
          "Failed to load connection logs.",
          "admin/connection-logs-failed"
        );
      }
    }
  );

  app.get(
    "/api/admin/supabase/subscriber-usage",
    sandboxGuard,
    supabaseAuthMiddleware,
    requireSupabaseSuperAdmin,
    requireSupabaseAdminCapability("admin.profiles.read"),
    async (req: SupabaseAuthRequest, res) => {
      res.setHeader("Cache-Control", "no-store");
      try {
        const q = req.query ?? {};
        const payload = await getSa02Service().listSubscriberUsage({
          search: typeof q.search === "string" ? q.search : undefined,
          module: typeof q.module === "string" ? q.module : undefined,
          userId: typeof q.userId === "string" ? q.userId : undefined,
          from: typeof q.from === "string" ? q.from : undefined,
          to: typeof q.to === "string" ? q.to : undefined,
          sortDir: typeof q.sortDir === "string" ? q.sortDir : undefined,
          page: typeof q.page === "string" ? Number(q.page) : undefined,
          pageSize: typeof q.pageSize === "string" ? Number(q.pageSize) : undefined,
        });
        return res.json({ ok: true, ...payload });
      } catch (err) {
        return sendClassifiedServerError(
          res,
          err,
          "Failed to load subscriber usage.",
          "admin/subscriber-usage-failed"
        );
      }
    }
  );

  // =========================================================================
  // 1-TER. ROUTES SUPER ADMIN SA-03 (PAYMENTS, SUBSCRIPTIONS, LICENSES, VISITS)
  // =========================================================================
  const getSa03Service = (): SupabaseSuperAdminSa03Service =>
    deps.supabaseAdminSa03Service ??
    createSupabaseSuperAdminSa03Service(getSupabaseAdminClient());

  app.get(
    "/api/admin/supabase/commercial/payments",
    sandboxGuard,
    supabaseAuthMiddleware,
    requireSupabaseSuperAdmin,
    requireSupabaseAdminCapability("admin.commercial.manage"),
    async (req: SupabaseAuthRequest, res) => {
      res.setHeader("Cache-Control", "no-store");
      try {
        const q = req.query ?? {};
        const payload = await getSa03Service().listPayments({
          search: typeof q.search === "string" ? q.search : undefined,
          status: typeof q.status === "string" ? q.status : undefined,
          provider: typeof q.provider === "string" ? q.provider : undefined,
          currency: typeof q.currency === "string" ? q.currency : undefined,
          associationStatus:
            typeof q.associationStatus === "string" ? q.associationStatus : undefined,
          from: typeof q.from === "string" ? q.from : undefined,
          to: typeof q.to === "string" ? q.to : undefined,
          sortDir: typeof q.sortDir === "string" ? q.sortDir : undefined,
          page: typeof q.page === "string" ? Number(q.page) : undefined,
          pageSize: typeof q.pageSize === "string" ? Number(q.pageSize) : undefined,
        });
        return res.json({ ok: true, ...payload });
      } catch (err) {
        return sendClassifiedServerError(
          res,
          err,
          "Failed to load commercial payments.",
          "commercial/payments-list-failed"
        );
      }
    }
  );

  app.get(
    "/api/admin/supabase/commercial/payments/:paymentId",
    sandboxGuard,
    supabaseAuthMiddleware,
    requireSupabaseSuperAdmin,
    requireSupabaseAdminCapability("admin.commercial.manage"),
    async (req: SupabaseAuthRequest, res) => {
      res.setHeader("Cache-Control", "no-store");
      try {
        const paymentId = String(req.params.paymentId ?? "").trim();
        const detail = await getSa03Service().getPaymentDetail(paymentId);
        return res.json({ ok: true, ...detail });
      } catch (err) {
        return sendClassifiedServerError(
          res,
          err,
          "Failed to load payment details.",
          "commercial/payment-detail-failed"
        );
      }
    }
  );

  app.get(
    "/api/admin/supabase/commercial/subscriptions",
    sandboxGuard,
    supabaseAuthMiddleware,
    requireSupabaseSuperAdmin,
    requireSupabaseAdminCapability("admin.commercial.manage"),
    async (req: SupabaseAuthRequest, res) => {
      res.setHeader("Cache-Control", "no-store");
      try {
        const q = req.query ?? {};
        const payload = await getSa03Service().listSubscriptions({
          search: typeof q.search === "string" ? q.search : undefined,
          status: typeof q.status === "string" ? q.status : undefined,
          plan: typeof q.plan === "string" ? q.plan : undefined,
          billingCycle:
            typeof q.billingCycle === "string" ? q.billingCycle : undefined,
          provider: typeof q.provider === "string" ? q.provider : undefined,
          sortDir: typeof q.sortDir === "string" ? q.sortDir : undefined,
          page: typeof q.page === "string" ? Number(q.page) : undefined,
          pageSize: typeof q.pageSize === "string" ? Number(q.pageSize) : undefined,
        });
        return res.json({ ok: true, ...payload });
      } catch (err) {
        return sendClassifiedServerError(
          res,
          err,
          "Failed to load subscriptions.",
          "commercial/subscriptions-list-failed"
        );
      }
    }
  );

  app.get(
    "/api/admin/supabase/commercial/subscriptions/:subscriptionId",
    sandboxGuard,
    supabaseAuthMiddleware,
    requireSupabaseSuperAdmin,
    requireSupabaseAdminCapability("admin.commercial.manage"),
    async (req: SupabaseAuthRequest, res) => {
      res.setHeader("Cache-Control", "no-store");
      try {
        const subscriptionId = String(req.params.subscriptionId ?? "").trim();
        const detail = await getSa03Service().getSubscriptionDetail(
          subscriptionId
        );
        return res.json({ ok: true, ...detail });
      } catch (err) {
        return sendClassifiedServerError(
          res,
          err,
          "Failed to load subscription details.",
          "commercial/subscription-detail-failed"
        );
      }
    }
  );

  app.post(
    "/api/admin/supabase/commercial/subscriptions/:subscriptionId/action",
    sandboxGuard,
    supabaseAuthMiddleware,
    requireSupabaseSuperAdmin,
    requireSupabaseAdminCapability("admin.commercial.manage"),
    async (req: SupabaseAuthRequest, res) => {
      res.setHeader("Cache-Control", "no-store");
      try {
        const session = req.supabaseSession;
        if (!session) {
          return res.status(401).json({
            error: "Unauthorized",
            code: "auth/missing-session",
          });
        }
        const subscriptionId = String(req.params.subscriptionId ?? "").trim();
        const actorOverrideRaw =
          req.body?.actorUserId ??
          req.body?.actor_user_id ??
          req.body?.actorEmail ??
          req.body?.actor_email ??
          req.body?.actorId ??
          req.body?.actor_id ??
          req.headers["x-pdi-actor-id"] ??
          req.headers["x-actor-id"];
        const result = await getSa03Service().mutateSubscription({
          actorSession: session,
          subscriptionId,
          action: req.body?.action,
          plan: req.body?.plan,
          idempotencyKey: req.body?.idempotencyKey,
          reason: req.body?.reason,
          forbiddenClientActorOverride:
            actorOverrideRaw !== undefined && actorOverrideRaw !== null
              ? String(actorOverrideRaw).trim() || "forbidden"
              : undefined,
        });
        return res.json({ ok: true, ...result });
      } catch (err) {
        return sendClassifiedServerError(
          res,
          err,
          "Failed to mutate subscription.",
          "commercial/subscription-mutation-failed"
        );
      }
    }
  );

  app.get(
    "/api/admin/supabase/commercial/license-keys",
    sandboxGuard,
    supabaseAuthMiddleware,
    requireSupabaseSuperAdmin,
    requireSupabaseAdminCapability("admin.commercial.manage"),
    async (req: SupabaseAuthRequest, res) => {
      res.setHeader("Cache-Control", "no-store");
      try {
        const q = req.query ?? {};
        const payload = await getSa03Service().listLicenseKeys({
          search: typeof q.search === "string" ? q.search : undefined,
          status: typeof q.status === "string" ? q.status : undefined,
          plan: typeof q.plan === "string" ? q.plan : undefined,
          sortDir: typeof q.sortDir === "string" ? q.sortDir : undefined,
          page: typeof q.page === "string" ? Number(q.page) : undefined,
          pageSize: typeof q.pageSize === "string" ? Number(q.pageSize) : undefined,
        });
        return res.json({ ok: true, ...payload });
      } catch (err) {
        return sendClassifiedServerError(
          res,
          err,
          "Failed to load license keys.",
          "commercial/license-keys-list-failed"
        );
      }
    }
  );

  app.post(
    "/api/admin/supabase/commercial/license-keys",
    sandboxGuard,
    supabaseAuthMiddleware,
    requireSupabaseSuperAdmin,
    requireSupabaseAdminCapability("admin.commercial.manage"),
    async (req: SupabaseAuthRequest, res) => {
      res.setHeader("Cache-Control", "no-store");
      try {
        const session = req.supabaseSession;
        if (!session) {
          return res.status(401).json({
            error: "Unauthorized",
            code: "auth/missing-session",
          });
        }
        const actorOverrideRaw =
          req.body?.actorUserId ??
          req.body?.actor_user_id ??
          req.body?.actorEmail ??
          req.body?.actor_email ??
          req.body?.actorId ??
          req.body?.actor_id ??
          req.headers["x-pdi-actor-id"] ??
          req.headers["x-actor-id"];
        const result = await getSa03Service().createLicenseKey({
          actorSession: session,
          plan: req.body?.plan,
          type: req.body?.type,
          expiresAt: req.body?.expiresAt,
          maxUsers: req.body?.maxUsers,
          assignedToEmail: req.body?.assignedToEmail,
          reason: req.body?.reason,
          forbiddenClientActorOverride:
            actorOverrideRaw !== undefined && actorOverrideRaw !== null
              ? String(actorOverrideRaw).trim() || "forbidden"
              : undefined,
        });
        return res.status(201).json({ ok: true, ...result });
      } catch (err) {
        return sendClassifiedServerError(
          res,
          err,
          "Failed to create license key.",
          "commercial/license-key-create-failed"
        );
      }
    }
  );

  app.post(
    "/api/admin/supabase/commercial/license-keys/:licenseId/action",
    sandboxGuard,
    supabaseAuthMiddleware,
    requireSupabaseSuperAdmin,
    requireSupabaseAdminCapability("admin.commercial.manage"),
    async (req: SupabaseAuthRequest, res) => {
      res.setHeader("Cache-Control", "no-store");
      try {
        const session = req.supabaseSession;
        if (!session) {
          return res.status(401).json({
            error: "Unauthorized",
            code: "auth/missing-session",
          });
        }
        const licenseId = String(req.params.licenseId ?? "").trim();
        const actorOverrideRaw =
          req.body?.actorUserId ??
          req.body?.actor_user_id ??
          req.body?.actorEmail ??
          req.body?.actor_email ??
          req.body?.actorId ??
          req.body?.actor_id ??
          req.headers["x-pdi-actor-id"] ??
          req.headers["x-actor-id"];
        const result = await getSa03Service().mutateLicenseKey({
          actorSession: session,
          licenseId,
          action: req.body?.action,
          assignedToEmail: req.body?.assignedToEmail,
          reason: req.body?.reason,
          forbiddenClientActorOverride:
            actorOverrideRaw !== undefined && actorOverrideRaw !== null
              ? String(actorOverrideRaw).trim() || "forbidden"
              : undefined,
        });
        return res.json({ ok: true, ...result });
      } catch (err) {
        return sendClassifiedServerError(
          res,
          err,
          "Failed to update license key.",
          "commercial/license-key-mutation-failed"
        );
      }
    }
  );

  app.get(
    "/api/admin/supabase/commercial/visits",
    sandboxGuard,
    supabaseAuthMiddleware,
    requireSupabaseSuperAdmin,
    requireSupabaseAdminCapability("admin.commercial.manage"),
    async (req: SupabaseAuthRequest, res) => {
      res.setHeader("Cache-Control", "no-store");
      try {
        const q = req.query ?? {};
        const payload = await getSa03Service().listCommercialVisits({
          search: typeof q.search === "string" ? q.search : undefined,
          countryCode:
            typeof q.countryCode === "string" ? q.countryCode : undefined,
          source: typeof q.source === "string" ? q.source : undefined,
          from: typeof q.from === "string" ? q.from : undefined,
          to: typeof q.to === "string" ? q.to : undefined,
          sortDir: typeof q.sortDir === "string" ? q.sortDir : undefined,
          page: typeof q.page === "string" ? Number(q.page) : undefined,
          pageSize: typeof q.pageSize === "string" ? Number(q.pageSize) : undefined,
        });
        return res.json({ ok: true, ...payload });
      } catch (err) {
        return sendClassifiedServerError(
          res,
          err,
          "Failed to load commercial visits.",
          "commercial/visits-list-failed"
        );
      }
    }
  );

  // =========================================================================
  // 1-QUATER. ROUTES SUPER ADMIN SA-04 LOT 02 & LOT 05 (SETTINGS + STORAGE READ-ONLY)
  // =========================================================================
  const getSa04Service = (): SupabaseSuperAdminSa04Service =>
    deps.supabaseAdminSa04Service ??
    createSupabaseSuperAdminSa04Service(getSupabaseAdminClient(), {
      storageRuntime: {
        bucketName: PDI_STORAGE_BUCKET,
        allowedMimeTypesCount: PDI_ALLOWED_STORAGE_MIME_TYPES.size,
        allowedExtensionsCount: PDI_ALLOWED_STORAGE_EXTENSIONS.size,
        resolveRuntimeConfig: () => resolveServerUploadRuntimeConfig(runtimeEnv),
      },
    });

  app.get(
    "/api/admin/supabase/settings",
    sandboxGuard,
    supabaseAuthMiddleware,
    requireSupabaseSuperAdmin,
    requireSupabaseAdminCapability("admin.settings.manage"),
    async (_req: SupabaseAuthRequest, res) => {
      res.setHeader("Cache-Control", "no-store");
      try {
        const payload = await getSa04Service().listSettings();
        return res.json({ ok: true, ...payload });
      } catch (err) {
        return sendClassifiedServerError(
          res,
          err,
          "Failed to load administrative settings.",
          "settings/list-failed"
        );
      }
    }
  );

  app.put(
    "/api/admin/supabase/settings/:key",
    sandboxGuard,
    supabaseAuthMiddleware,
    requireSupabaseSuperAdmin,
    requireSupabaseAdminCapability("admin.settings.manage"),
    async (req: SupabaseAuthRequest, res) => {
      res.setHeader("Cache-Control", "no-store");
      try {
        const session = req.supabaseSession;
        if (!session) {
          return res.status(401).json({
            error: "Unauthorized",
            code: "auth/missing-session",
          });
        }
        const key = String(req.params.key ?? "").trim();
        const actorOverrideRaw =
          req.body?.actorUserId ??
          req.body?.actor_user_id ??
          req.body?.actorEmail ??
          req.body?.actor_email ??
          req.body?.actorId ??
          req.body?.actor_id ??
          req.headers["x-pdi-actor-id"] ??
          req.headers["x-actor-id"];

        const result = await getSa04Service().updateSetting({
          actorSession: session,
          key,
          body: req.body,
          forbiddenClientActorOverride:
            actorOverrideRaw !== undefined && actorOverrideRaw !== null
              ? String(actorOverrideRaw).trim() || "forbidden"
              : undefined,
        });
        return res.json({ ok: true, ...result });
      } catch (err) {
        return sendClassifiedServerError(
          res,
          err,
          "Failed to update administrative setting.",
          "settings/update-failed"
        );
      }
    }
  );

  const getSafeAuditAdminClient = (): SupabaseClient | null => {
    try {
      return getSupabaseAdminClient();
    } catch {
      return null;
    }
  };

  /**
   * SA-04 LOT 05 FIX-02.4 : Garde d'autorisation + journalisation des refus (`outcome: "denied"`)
   * dédiée aux opérations administrateur Storage. L'identité de l'acteur provient EXCLUSIVEMENT
   * de `req.supabaseSession` (vérifiée côté serveur).
   */
  const createAuditedStorageAdminGuard = (options: {
    eventType: string;
    resourceType: string;
    resourceId: string;
    capability: SupabaseAdminCapability;
  }): express.RequestHandler => {
    return async (req: SupabaseAuthRequest, res, next) => {
      const session = req.supabaseSession;
      if (!session) {
        return res.status(401).json({
          error: "Unauthorized: Verified Supabase session required.",
          code: "auth/missing-token",
        });
      }

      const overrideSource = detectStorageAdminForbiddenClientOverride(req);
      if (overrideSource) {
        await recordSupabaseAdminDeniedAccessBestEffort(getSafeAuditAdminClient(), {
          actorSession: session,
          eventType: options.eventType,
          resourceType: options.resourceType,
          resourceId: options.resourceId,
          capability: options.capability,
          reason: `forbidden_client_override:${overrideSource}`,
          context: {
            overrideSource,
            method: req.method,
            routePath: req.path,
          },
        });
        return res.status(403).json({
          ok: false,
          error: `Forbidden: Client-supplied administrative authority or actor override (${overrideSource}) is strictly prohibited.`,
          code: "admin/forbidden-permission-bypass",
        });
      }

      if (
        session.isSuperAdmin !== true ||
        session.role !== "super_admin" ||
        session.status !== "active" ||
        session.emailConfirmed !== true
      ) {
        await recordSupabaseAdminDeniedAccessBestEffort(getSafeAuditAdminClient(), {
          actorSession: session,
          eventType: options.eventType,
          resourceType: options.resourceType,
          resourceId: options.resourceId,
          capability: options.capability,
          reason: "forbidden_super_admin_required",
          context: {
            method: req.method,
            routePath: req.path,
          },
        });
        return res.status(403).json({
          ok: false,
          error:
            "Forbidden: Verified active super_admin role with confirmed email required.",
          code: "auth/forbidden-super-admin",
        });
      }

      if (
        !isValidSupabaseAdminCapability(options.capability) ||
        !hasSupabaseAdminCapability(session, options.capability)
      ) {
        await recordSupabaseAdminDeniedAccessBestEffort(getSafeAuditAdminClient(), {
          actorSession: session,
          eventType: options.eventType,
          resourceType: options.resourceType,
          resourceId: options.resourceId,
          capability: options.capability,
          reason: `capability_denied:${options.capability}`,
          context: {
            method: req.method,
            routePath: req.path,
          },
        });
        return res.status(403).json({
          ok: false,
          error: `Forbidden: Administrative capability '${options.capability}' is not granted for this session.`,
          code: "admin/capability-denied",
          requiredCapability: options.capability,
        });
      }

      next();
    };
  };

  // SA-04 LOT 05 FIX-01 + FIX-02.3 + FIX-02.4 : Consultation strictement READ-ONLY du Storage Supabase (auditée fail-closed)
  app.get(
    "/api/admin/supabase/storage",
    sandboxGuard,
    supabaseAuthMiddleware,
    createAuditedStorageAdminGuard({
      eventType: "storage_readonly_overview_inspected",
      resourceType: "project_files",
      resourceId: PDI_STORAGE_BUCKET,
      capability: "admin.storage.read",
    }),
    async (req: SupabaseAuthRequest, res) => {
      res.setHeader("Cache-Control", "no-store");
      const session = req.supabaseSession!;
      try {
        const q = req.query ?? {};
        const rawQueryKeys = Object.keys(q);
        const readSingleQueryValue = (key: string): unknown => {
          const val = q[key];
          if (Array.isArray(val)) {
            throw new SupabaseAdminSa04Error(
              "storage/invalid-query",
              400,
              `Duplicate query parameter '${key}' is not allowed.`
            );
          }
          return val;
        };

        const payload = await getSa04Service().listStorageReadOnly({
          rawQueryKeys,
          page: readSingleQueryValue("page"),
          pageSize: readSingleQueryValue("pageSize"),
          search: readSingleQueryValue("search"),
          deletionState: readSingleQueryValue("deletionState"),
          fileKind: readSingleQueryValue("fileKind"),
          hasError: readSingleQueryValue("hasError"),
          projectId: readSingleQueryValue("projectId"),
          ownerId: readSingleQueryValue("ownerId"),
          sortBy: readSingleQueryValue("sortBy"),
          sortDir: readSingleQueryValue("sortDir"),
        });

        try {
          await recordSupabaseAdminAuditEvent(getSupabaseAdminClient(), {
            actorSession: session,
            eventType: "storage_readonly_overview_inspected",
            resourceType: "project_files",
            resourceId: PDI_STORAGE_BUCKET,
            severity:
              payload.physicalBucketAudit?.verdict === "FAIL" ||
              payload.quotaParityAudit?.verdict === "FAIL"
                ? "warning"
                : "info",
            outcome: "success",
            capability: "admin.storage.read",
            context: {
              page: payload.pagination.page,
              pageSize: payload.pagination.pageSize,
              totalMetadataRecords: payload.summary.totalMetadataRecords,
              physicalBucketVerdict:
                payload.physicalBucketAudit?.verdict ??
                payload.summary.physicalBucketVerificationStatus,
              physicalObjectsInspected:
                payload.physicalBucketAudit?.physicalObjectsInspected ?? null,
              confirmedOrphanObjectsCount:
                payload.physicalBucketAudit?.confirmedOrphanObjectsCount ?? null,
              missingPhysicalObjectsCount:
                payload.physicalBucketAudit?.missingPhysicalObjectsCount ?? null,
              truncated: payload.physicalBucketAudit?.truncated ?? false,
              quotaParityVerdict: payload.quotaParityAudit?.verdict ?? null,
              metadataVsProfileVerdict:
                payload.quotaParityAudit?.metadataVsProfileVerdict ?? null,
              inconsistentProfilesCount:
                payload.quotaParityAudit?.inconsistentProfilesCount ?? null,
            },
          });
        } catch (auditErr) {
          const auditCode =
            auditErr instanceof SupabaseAdminAuditError
              ? auditErr.code
              : "admin/audit-write-failed";
          const auditStatus =
            auditErr instanceof SupabaseAdminAuditError ? auditErr.httpStatus : 503;
          return res.status(auditStatus).json({
            ok: false,
            auditRecorded: false,
            code: auditCode,
            error:
              "La lecture Storage a abouti, mais l'écriture obligatoire dans le journal d'audit (audit_logs) a échoué.",
          });
        }

        return res.json({ ok: true, auditRecorded: true, ...payload });
      } catch (err) {
        // Journalisation best-effort de l'échec opérationnel sans jamais masquer l'erreur métier initiale
        const errorCode =
          err instanceof SupabaseAdminSa04Error
            ? err.code
            : err instanceof ServerDatabaseUnavailableError
              ? err.code
              : "storage/read-failed";
        const auditClient = getSafeAuditAdminClient();
        if (auditClient) {
          try {
            await recordSupabaseAdminAuditEvent(auditClient, {
              actorSession: session,
              eventType: "storage_readonly_overview_inspected",
              resourceType: "project_files",
              resourceId: PDI_STORAGE_BUCKET,
              severity: "warning",
              outcome: "failure",
              capability: "admin.storage.read",
              context: {
                errorCode,
              },
            });
          } catch {
            // Ne jamais masquer l'erreur métier originale
          }
        }
        return sendClassifiedServerError(
          res,
          err,
          "Failed to load read-only storage overview.",
          "storage/read-failed"
        );
      }
    }
  );

  // =========================================================================
  // 1-QUINQUIES. ROUTES SUPER ADMIN SA-04 LOT 03 (FEEDBACK MANAGEMENT)
  // =========================================================================
  const getFeedbackAdminService = (): SupabaseSuperAdminFeedbackService =>
    deps.supabaseAdminFeedbackService ??
    createSupabaseSuperAdminFeedbackService(getSupabaseAdminClient());

  app.get(
    "/api/admin/supabase/feedback",
    sandboxGuard,
    supabaseAuthMiddleware,
    requireSupabaseSuperAdmin,
    requireSupabaseAdminCapability("admin.content_communications.manage"),
    async (req: SupabaseAuthRequest, res) => {
      res.setHeader("Cache-Control", "no-store");
      try {
        const pageVal =
          req.query.page !== undefined ? Number(req.query.page) : undefined;
        const pageSizeVal =
          req.query.pageSize !== undefined
            ? Number(req.query.pageSize)
            : undefined;
        if (
          (pageVal !== undefined && (!Number.isInteger(pageVal) || pageVal < 1)) ||
          (pageSizeVal !== undefined &&
            (!Number.isInteger(pageSizeVal) || pageSizeVal < 1 || pageSizeVal > 100))
        ) {
          return res.status(400).json({
            error: "Invalid pagination parameters.",
            code: "feedback/invalid-query",
          });
        }
        const payload = await getFeedbackAdminService().listFeedback({
          search:
            typeof req.query.search === "string" ? req.query.search : undefined,
          category:
            typeof req.query.category === "string"
              ? req.query.category
              : undefined,
          status:
            typeof req.query.status === "string" ? req.query.status : undefined,
          rating:
            typeof req.query.rating === "string" ? req.query.rating : undefined,
          sortDir:
            typeof req.query.sortDir === "string" ? req.query.sortDir : undefined,
          page: pageVal,
          pageSize: pageSizeVal,
        });
        return res.json({ ok: true, ...payload });
      } catch (err) {
        return sendClassifiedServerError(
          res,
          err,
          "Failed to load user feedback list.",
          "feedback/list-failed"
        );
      }
    }
  );

  app.get(
    "/api/admin/supabase/feedback/:feedbackId",
    sandboxGuard,
    supabaseAuthMiddleware,
    requireSupabaseSuperAdmin,
    requireSupabaseAdminCapability("admin.content_communications.manage"),
    async (req: SupabaseAuthRequest, res) => {
      res.setHeader("Cache-Control", "no-store");
      try {
        const feedbackId = String(req.params.feedbackId ?? "").trim();
        const payload = await getFeedbackAdminService().getFeedbackDetail(
          feedbackId
        );
        return res.json({ ok: true, ...payload });
      } catch (err) {
        return sendClassifiedServerError(
          res,
          err,
          "Failed to load feedback detail.",
          "feedback/detail-failed"
        );
      }
    }
  );

  app.patch(
    "/api/admin/supabase/feedback/:feedbackId",
    sandboxGuard,
    supabaseAuthMiddleware,
    requireSupabaseSuperAdmin,
    requireSupabaseAdminCapability("admin.content_communications.manage"),
    async (req: SupabaseAuthRequest, res) => {
      res.setHeader("Cache-Control", "no-store");
      try {
        const session = req.supabaseSession;
        if (!session) {
          return res.status(401).json({
            error: "Unauthorized",
            code: "auth/missing-session",
          });
        }
        const feedbackId = String(req.params.feedbackId ?? "").trim();
        const actorOverrideRaw =
          req.body?.actorUserId ??
          req.body?.actor_user_id ??
          req.body?.actorEmail ??
          req.body?.actor_email ??
          req.body?.actorId ??
          req.body?.actor_id ??
          req.body?.updatedBy ??
          req.body?.updated_by ??
          req.headers["x-pdi-actor-id"] ??
          req.headers["x-actor-id"];

        const result = await getFeedbackAdminService().updateFeedback({
          actorSession: session,
          feedbackId,
          body: req.body,
          forbiddenClientActorOverride:
            actorOverrideRaw !== undefined && actorOverrideRaw !== null
              ? String(actorOverrideRaw).trim() || "forbidden"
              : undefined,
        });
        return res.json({ ok: true, ...result });
      } catch (err) {
        return sendClassifiedServerError(
          res,
          err,
          "Failed to update user feedback.",
          "feedback/update-failed"
        );
      }
    }
  );

  // =========================================================================
  // 1-SEXIES. ROUTES SUPER ADMIN SA-04 CLARITY 04-C.2 (ANALYTICS & GOVERNANCE)
  // =========================================================================
  let cachedClarityAdminService: SupabaseSuperAdminClarityService | null = null;
  const getClarityAdminService = (): SupabaseSuperAdminClarityService => {
    if (deps.supabaseAdminClarityService) {
      return deps.supabaseAdminClarityService;
    }
    if (!cachedClarityAdminService) {
      cachedClarityAdminService = createSupabaseSuperAdminClarityService({
        adminClient: getSupabaseAdminClient(),
        env: runtimeEnv,
      });
    }
    return cachedClarityAdminService;
  };

  app.get(
    "/api/admin/supabase/clarity",
    sandboxGuard,
    supabaseAuthMiddleware,
    requireSupabaseSuperAdmin,
    requireSupabaseAdminCapability("admin.content_communications.manage"),
    async (_req: SupabaseAuthRequest, res) => {
      res.setHeader("Cache-Control", "no-store");
      try {
        const status = await getClarityAdminService().getStatus();
        return res.json(status);
      } catch (err) {
        return sendClassifiedServerError(
          res,
          err,
          "Failed to inspect Microsoft Clarity configuration.",
          "clarity/status-failed"
        );
      }
    }
  );

  app.post(
    "/api/admin/supabase/clarity/verify",
    sandboxGuard,
    supabaseAuthMiddleware,
    requireSupabaseSuperAdmin,
    requireSupabaseAdminCapability("admin.content_communications.manage"),
    async (req: SupabaseAuthRequest, res) => {
      res.setHeader("Cache-Control", "no-store");
      try {
        const session = req.supabaseSession;
        if (!session) {
          return res.status(401).json({
            error: "Unauthorized",
            code: "auth/missing-session",
          });
        }
        const actorOverrideRaw =
          req.body?.actorUserId ??
          req.body?.actor_user_id ??
          req.body?.actorEmail ??
          req.body?.actor_email ??
          req.body?.actorId ??
          req.body?.actor_id ??
          req.body?.updatedBy ??
          req.body?.updated_by ??
          req.headers["x-pdi-actor-id"] ??
          req.headers["x-actor-id"];

        const result = await getClarityAdminService().verifyConfiguration({
          actorSession: session,
          body: req.body,
          forbiddenClientActorOverride:
            actorOverrideRaw !== undefined && actorOverrideRaw !== null
              ? String(actorOverrideRaw).trim() || "forbidden"
              : undefined,
        });
        return res.json({ ok: true, ...result });
      } catch (err) {
        return sendClassifiedServerError(
          res,
          err,
          "Failed to verify Microsoft Clarity configuration.",
          "clarity/verify-failed"
        );
      }
    }
  );

  app.post(
    "/api/admin/supabase/clarity/sync",
    sandboxGuard,
    supabaseAuthMiddleware,
    requireSupabaseSuperAdmin,
    requireSupabaseAdminCapability("admin.content_communications.manage"),
    async (req: SupabaseAuthRequest, res) => {
      res.setHeader("Cache-Control", "no-store");
      try {
        const session = req.supabaseSession;
        if (!session) {
          return res.status(401).json({
            error: "Unauthorized",
            code: "auth/missing-session",
          });
        }
        const actorOverrideRaw =
          req.body?.actorUserId ??
          req.body?.actor_user_id ??
          req.body?.actorEmail ??
          req.body?.actor_email ??
          req.body?.actorId ??
          req.body?.actor_id ??
          req.body?.updatedBy ??
          req.body?.updated_by ??
          req.headers["x-pdi-actor-id"] ??
          req.headers["x-actor-id"];

        const result = await getClarityAdminService().syncInsights({
          actorSession: session,
          body: req.body,
          forbiddenClientActorOverride:
            actorOverrideRaw !== undefined && actorOverrideRaw !== null
              ? String(actorOverrideRaw).trim() || "forbidden"
              : undefined,
        });
        return res.json({ ok: true, ...result });
      } catch (err) {
        return sendClassifiedServerError(
          res,
          err,
          "Failed to synchronize Microsoft Clarity analytics.",
          "clarity/sync-failed"
        );
      }
    }
  );

  // =========================================================================
  // 2. ROUTES PUBLIQUES & INSCRIPTION / LICENCES / FEEDBACK (100 % SUPABASE)
  // =========================================================================
  app.get("/api/public/countries", async (_req, res) => {
    res.setHeader("Cache-Control", "no-store");
    let adminClient: SupabaseClient;
    try {
      adminClient = getSupabaseAdminClient();
    } catch (err) {
      if (
        err instanceof ServerDatabaseUnavailableError ||
        err instanceof SupabaseAdminConfigError
      ) {
        // Fallback déterministe uniquement si l'instance serveur n'a pas de config Supabase active
        return res.json({
          ok: true,
          countries: PDI_DEFAULT_COUNTRIES,
          sourceStatus: "default_fallback",
        });
      }
      return sendClassifiedServerError(
        res,
        err,
        "Failed to resolve public countries configuration.",
        "settings/country-restrictions-unavailable"
      );
    }

    try {
      const business = createSupabaseBusinessActionsService(adminClient);
      const result = await business.getPublicCountryRestrictions();
      return res.json({
        ok: true,
        countries: result.countries,
        sourceStatus: result.sourceStatus,
      });
    } catch (err) {
      // Fail-closed strict : toute erreur DB ou config corrompue en base renvoie 503
      return sendClassifiedServerError(
        res,
        err,
        "Country restrictions configuration is unavailable.",
        "settings/country-restrictions-unavailable"
      );
    }
  });

  app.post("/api/auth/supabase/register", sandboxGuard, async (req, res) => {
    try {
      const { email, password, name, company, country, countryCode, city, requestedPlan, activationKey } =
        req.body ?? {};
      if (typeof email !== "string" || !email.includes("@") || email.length > 200) {
        return res.status(400).json({
          error: "Adresse email valide requise.",
          code: "auth/invalid-email",
        });
      }
      if (typeof password !== "string" || password.length < 8 || password.length > 128) {
        return res.status(400).json({
          error: "Le mot de passe doit contenir au moins 8 caractères.",
          code: "auth/weak-password",
        });
      }
      if (typeof name !== "string" || name.trim().length < 2) {
        return res.status(400).json({
          error: "Nom complet requis.",
          code: "auth/invalid-name",
        });
      }

      const business = createSupabaseBusinessActionsService(getSupabaseAdminClient());
      const result = await business.registerUserAccount({
        email,
        password,
        name,
        company,
        country,
        countryCode,
        city,
        requestedPlan,
        activationKey,
      });

      if (!result.ok) {
        return res.status(result.statusCode).json({
          error: result.error,
          code: result.code,
        });
      }

      return res.status(result.statusCode).json({
        ok: true,
        profile: result.profile,
        emailConfirmationRequired: result.emailConfirmationRequired ?? true,
        confirmationEmailDispatched: result.confirmationEmailDispatched ?? false,
        licenseActivationDeferred: Boolean(result.licenseActivationDeferred),
      });
    } catch (err) {
      return sendClassifiedServerError(
        res,
        err,
        "Erreur serveur lors de l'inscription Supabase.",
        "auth/registration-error"
      );
    }
  });

  app.post(
    "/api/licenses/activate",
    sandboxGuard,
    supabasePendingActivationAuthMiddleware,
    async (req: SupabaseAuthRequest, res) => {
      try {
        const session = req.supabaseSession;
        const licenseCode =
          typeof req.body?.licenseCode === "string" ? req.body.licenseCode.trim() : "";
        if (!session) {
          return res.status(401).json({ error: "Unauthorized", code: "auth/missing-session" });
        }
        // LOT P0-02 : La confirmation d'email est obligatoire avant toute activation de licence
        if (!session.emailConfirmed) {
          return res.status(403).json({
            error: "Forbidden: Email confirmation is mandatory before license activation.",
            code: "auth/unverified-email",
          });
        }
        // MIG-06-REMOTE-ALIGNMENT-05 (Section 4) : Rejet strict de toute tentative d'usurpation d'email ou d'UUID dans le payload client
        const bodyEmailCandidate =
          typeof req.body?.email === "string"
            ? req.body.email
            : typeof req.body?.userEmail === "string"
              ? req.body.userEmail
              : typeof req.body?.user_email === "string"
                ? req.body.user_email
                : null;
        if (
          bodyEmailCandidate !== null &&
          bodyEmailCandidate.trim().toLowerCase() !== session.email.trim().toLowerCase()
        ) {
          return res.status(403).json({
            error: "Forbidden: Client-supplied email does not match the verified Supabase Auth identity.",
            code: "auth/email-identity-mismatch",
          });
        }
        const bodyUserIdCandidate =
          typeof req.body?.userId === "string"
            ? req.body.userId
            : typeof req.body?.user_id === "string"
              ? req.body.user_id
              : null;
        if (
          bodyUserIdCandidate !== null &&
          bodyUserIdCandidate.trim() !== session.userId
        ) {
          return res.status(403).json({
            error: "Forbidden: Client-supplied userId does not match the verified Supabase Auth identity.",
            code: "auth/email-identity-mismatch",
          });
        }
        if (
          !licenseCode ||
          licenseCode.length < 6 ||
          licenseCode.length > 64 ||
          isRawLicenseHashInput(licenseCode)
        ) {
          return res.status(400).json({
            error: "Code de licence invalide.",
            code: "license/invalid-code",
          });
        }

        const business = createSupabaseBusinessActionsService(getSupabaseAdminClient());
        const result = await business.activateLicenseKey({
          userId: session.userId,
          userEmail: session.email,
          licenseCode,
        });

        if (!result.ok) {
          return res.status(result.statusCode || 400).json({
            error: result.error || "Activation de licence refusée.",
            code: result.code || "license/activation-rejected",
          });
        }

        return res.json({
          ok: true,
          profile: result.profile,
          licenseKey: result.licenseKey,
        });
      } catch (err) {
        return sendClassifiedServerError(
          res,
          err,
          "Erreur serveur lors de l'activation de la licence.",
          "license/activation-failed"
        );
      }
    }
  );

  app.post(
    "/api/feedback",
    sandboxGuard,
    supabaseAuthMiddleware,
    async (req: SupabaseAuthRequest, res) => {
      try {
        const session = req.supabaseSession;
        if (!session) {
          return res.status(401).json({ error: "Unauthorized", code: "auth/missing-session" });
        }
        const title = typeof req.body?.title === "string" ? req.body.title.trim() : "";
        const message = typeof req.body?.message === "string" ? req.body.message.trim() : "";
        if (
          !title ||
          !message ||
          title.length > SA04_FEEDBACK_MAX_TITLE_LENGTH ||
          message.length > SA04_FEEDBACK_MAX_MESSAGE_LENGTH
        ) {
          return res.status(400).json({
            error: `Titre (1..${SA04_FEEDBACK_MAX_TITLE_LENGTH} car.) et message (1..${SA04_FEEDBACK_MAX_MESSAGE_LENGTH} car.) requis pour envoyer un retour.`,
            code: "feedback/invalid-payload",
          });
        }

        const rawCategory =
          req.body?.category === undefined
            ? "general_feedback"
            : typeof req.body.category === "string"
              ? req.body.category.trim()
              : "";
        if (!isValidSa04FeedbackCategory(rawCategory)) {
          return res.status(400).json({
            error: "Catégorie de retour invalide.",
            code: "feedback/invalid-payload",
          });
        }

        const rawRating = req.body?.rating === undefined ? 5 : Number(req.body.rating);
        if (!isValidSa04FeedbackRating(rawRating)) {
          return res.status(400).json({
            error: "Note globale invalide (entier de 1 à 5 requis).",
            code: "feedback/invalid-payload",
          });
        }

        const business = createSupabaseBusinessActionsService(getSupabaseAdminClient());
        const saved = await business.submitFeedback({
          userId: session.userId,
          userEmail: session.email,
          userName: session.profile.name,
          category: rawCategory,
          rating: rawRating,
          title,
          message,
        });

        return res.status(201).json({ ok: true, feedback: saved });
      } catch (err) {
        return sendClassifiedServerError(
          res,
          err,
          "Erreur serveur lors de l'enregistrement du retour.",
          "feedback/save-failed"
        );
      }
    }
  );

  // =========================================================================
  // 3. GESTION DES RÔLES UTILISATEURS (100 % SUPABASE, SUPER ADMIN UNIQUEMENT)
  // =========================================================================
  app.post(
    "/api/admin/set-user-role",
    sandboxGuard,
    supabaseAuthMiddleware,
    requireSupabaseSuperAdmin,
    requireSupabaseAdminCapability("admin.accounts.manage"),
    async (req: SupabaseAuthRequest, res) => {
      try {
        const session = req.supabaseSession;
        if (!session) {
          return res.status(401).json({ error: "Unauthorized", code: "auth/missing-session" });
        }

        const targetUid =
          typeof req.body?.targetUid === "string" ? req.body.targetUid.trim() : "";
        const role = typeof req.body?.role === "string" ? req.body.role.trim() : "";
        if (!targetUid || targetUid.length > 128) {
          return res.status(400).json({ error: "Paramètre targetUid valide requis." });
        }

        const validRoles = ["super_admin", "admin", "client", "guest", "demo"] as const;
        if (!validRoles.includes(role as (typeof validRoles)[number])) {
          return res
            .status(400)
            .json({ error: `Rôle invalide. Rôles autorisés: ${validRoles.join(", ")}` });
        }

        const business = createSupabaseBusinessActionsService(getSupabaseAdminClient());
        const result = await business.setUserRole({
          actorUserId: session.userId,
          targetUserId: targetUid,
          role: role as (typeof validRoles)[number],
        });

        if (!result.ok) {
          return res.status(result.statusCode).json({
            error: result.error,
            code: result.code,
          });
        }

        return res.json({
          success: true,
          targetUid,
          role,
          profile: result.profile,
          message: "Rôle mis à jour de façon autoritative dans Supabase (`public.profiles`).",
        });
      } catch (err) {
        if (err instanceof ServerDatabaseUnavailableError || err instanceof SupabaseAdminConfigError) {
          return sendClassifiedServerError(
            res,
            err,
            "Internal server error",
            "ADMIN_ROLE_UPDATE_FAILED"
          );
        }
        return res.status(500).json({
          error: "Internal server error",
          code: "ADMIN_ROLE_UPDATE_FAILED",
        });
      }
    }
  );

  // =========================================================================
  // 4. COMMANDES DE PAIEMENT & WEBHOOKS PADDLE / SLICK-PAY (100 % SUPABASE)
  // =========================================================================
  let cachedPendingOrderRepo: PendingOrderRepository | null = deps.pendingOrderRepository ?? null;
  const resolvePendingOrderRepository = (): PendingOrderRepository => {
    if (cachedPendingOrderRepo) return cachedPendingOrderRepo;
    cachedPendingOrderRepo = createSupabasePendingOrderRepository(getSupabaseAdminClient());
    return cachedPendingOrderRepo;
  };

  let cachedWebhookIdempotencyRepo: WebhookIdempotencyRepository | null =
    deps.webhookIdempotencyRepository ?? null;
  const resolveWebhookIdempotencyRepository = (): WebhookIdempotencyRepository => {
    if (cachedWebhookIdempotencyRepo) return cachedWebhookIdempotencyRepo;
    cachedWebhookIdempotencyRepo = createSupabaseWebhookIdempotencyRepository(
      getSupabaseAdminClient()
    );
    return cachedWebhookIdempotencyRepo;
  };

  const resolveWebhookAdminAuth = (): WebhookAdminAuth => {
    if (deps.webhookAdminAuth) return deps.webhookAdminAuth;
    const resolvedGateway = getSupabaseGateway();
    if (!resolvedGateway) {
      throw new ServerDatabaseUnavailableError(
        "server/supabase-unconfigured",
        "Service Unavailable: Supabase Auth gateway is not configured for webhook verification."
      );
    }
    return createSupabaseWebhookAuthAdapter(resolvedGateway.gateway);
  };

  const lazyPendingOrderRepository: PendingOrderRepository = {
    createPendingOrder: (input) => resolvePendingOrderRepository().createPendingOrder(input),
    getOrderById: (orderId) => resolvePendingOrderRepository().getOrderById(orderId),
    findOrderByProviderTransactionId: (provider, txId) =>
      resolvePendingOrderRepository().findOrderByProviderTransactionId(provider, txId),
    associateOrderWithLeaseFencing: (input) =>
      resolvePendingOrderRepository().associateOrderWithLeaseFencing(input),
    recordOrderTransactionAssociation: (input) =>
      resolvePendingOrderRepository().recordOrderTransactionAssociation(input),
  };

  const lazyWebhookIdempotencyRepository: WebhookIdempotencyRepository = {
    deriveDocumentId: (provider, eventId) =>
      resolveWebhookIdempotencyRepository().deriveDocumentId(provider, eventId),
    getNowMs: () => resolveWebhookIdempotencyRepository().getNowMs(),
    acquireEventLease: (input) => resolveWebhookIdempotencyRepository().acquireEventLease(input),
    completeEventLease: (input) => resolveWebhookIdempotencyRepository().completeEventLease(input),
    failEventLease: (input) => resolveWebhookIdempotencyRepository().failEventLease(input),
    getEventRecord: (provider, eventId) =>
      resolveWebhookIdempotencyRepository().getEventRecord(provider, eventId),
  };

  const lazyWebhookAdminAuth: WebhookAdminAuth = {
    getUser: (uid) => resolveWebhookAdminAuth().getUser(uid),
  };

  const assertSupabasePersistenceReady = () => {
    if (!deps.pendingOrderRepository) {
      getSupabaseAdminClient();
    }
  };

  const paymentWebhookProcessor = createPaymentWebhookProcessor({
    adminAuth: lazyWebhookAdminAuth,
    idempotencyRepository: lazyWebhookIdempotencyRepository,
    pendingOrderRepository: lazyPendingOrderRepository,
  });

  // Création autoritative de commande de paiement (100 % JWT Supabase, zéro fallback Firebase)
  app.post(
    "/api/payments/orders",
    sandboxGuard,
    ...createPendingOrderRoute({
      pendingOrderRepository: lazyPendingOrderRepository,
      verifySupabaseToken: verifySupabaseTokenForRoutes,
      expectedSupabaseUrl: runtimeEnv.SUPABASE_URL || runtimeEnv.VITE_SUPABASE_URL,
      assertDatabaseReady: assertSupabasePersistenceReady,
      resolveCountryEligibility: (countryCode) =>
        evaluateCountryEligibility(getSupabaseAdminClient(), countryCode),
    })
  );

  // Slick-Pay Webhook (Algeria - BaridiMob / Edahabia) — Strict Fail-Closed
  app.post(
    "/api/webhooks/slickpay",
    sandboxGuard,
    createSlickPayWebhookHandler({
      getSlickPaySecret: () =>
        Object.prototype.hasOwnProperty.call(runtimeEnv, "SLICKPAY_WEBHOOK_SECRET")
          ? runtimeEnv.SLICKPAY_WEBHOOK_SECRET
          : process.env.SLICKPAY_WEBHOOK_SECRET,
    })
  );

  // Paddle Webhook (International EUR/USD) — Strict Isolated RawBody Parser (256kb) & Supabase Atomic Lease Fencing
  app.post(
    "/api/webhooks/paddle",
    sandboxGuard,
    createPaddleWebhookBodyParser(),
    createPaddleWebhookHandler({
      processor: paymentWebhookProcessor,
      assertDatabaseReady: () => {
        if (!deps.pendingOrderRepository && !deps.webhookIdempotencyRepository) {
          getSupabaseAdminClient();
        }
      },
      getPaddleSecret: () =>
        Object.prototype.hasOwnProperty.call(runtimeEnv, "PADDLE_WEBHOOK_SECRET_KEY") ||
        Object.prototype.hasOwnProperty.call(runtimeEnv, "PADDLE_WEBHOOK_SECRET")
          ? runtimeEnv.PADDLE_WEBHOOK_SECRET_KEY || runtimeEnv.PADDLE_WEBHOOK_SECRET
          : process.env.PADDLE_WEBHOOK_SECRET_KEY || process.env.PADDLE_WEBHOOK_SECRET,
    })
  );

  // =========================================================================
  // 5. SYNCHRONISATION PROFIL & PROJETS SUPABASE (`public.profiles` / `public.projects`)
  // =========================================================================
  app.post(
    "/api/auth/sync-user",
    sandboxGuard,
    strictSupabaseApiAuthMiddleware,
    async (req: AuthRequest, res) => {
      try {
        const uid = req.user?.uid;
        const email = req.user?.email || "unknown@domain.com";
        if (!uid) return res.status(401).json({ error: "Missing user uid" });

        const user = deps.getOrCreateUser
          ? await deps.getOrCreateUser(
              uid,
              email,
              req.body?.displayName || req.user?.name,
              req.body?.photoUrl || req.user?.picture
            )
          : await createSupabaseProjectsService(getSupabaseAdminClient()).syncUserProfile(
              uid,
              email,
              req.body?.displayName || req.user?.name,
              req.body?.photoUrl || req.user?.picture
            );
        return res.json({ user });
      } catch (err) {
        return sendClassifiedServerError(
          res,
          err,
          "Failed to sync user profile.",
          "server/sync-user-failed"
        );
      }
    }
  );

  app.get(
    "/api/projects",
    sandboxGuard,
    strictSupabaseApiAuthMiddleware,
    async (req: AuthRequest, res) => {
      try {
        const uid = req.user?.uid;
        if (!uid) return res.status(401).json({ error: "Unauthorized" });
        const userProjects = deps.getUserProjects
          ? await deps.getUserProjects(uid)
          : await createSupabaseProjectsService(getSupabaseAdminClient()).getUserProjects(uid);
        return res.json({ projects: userProjects });
      } catch (err) {
        return sendClassifiedServerError(
          res,
          err,
          "Failed to fetch projects.",
          "server/projects-fetch-failed"
        );
      }
    }
  );

  app.post(
    "/api/projects",
    sandboxGuard,
    strictSupabaseApiAuthMiddleware,
    async (req: AuthRequest, res) => {
      try {
        const uid = req.user?.uid;
        if (!uid) return res.status(401).json({ error: "Unauthorized" });
        const saved = deps.createOrUpdateProject
          ? await deps.createOrUpdateProject(uid, req.body)
          : await createSupabaseProjectsService(getSupabaseAdminClient()).createOrUpdateProject(
              uid,
              req.body
            );
        return res.json({ project: saved });
      } catch (err) {
        return sendClassifiedServerError(
          res,
          err,
          "Failed to save project.",
          "server/projects-save-failed"
        );
      }
    }
  );

  app.delete(
    "/api/projects/:id",
    sandboxGuard,
    strictSupabaseApiAuthMiddleware,
    async (req: AuthRequest, res) => {
      try {
        const uid = req.user?.uid;
        const projectId = String(req.params.id ?? "").trim();
        if (!uid || !projectId || projectId.length > 128) {
          return res.status(400).json({ error: "Invalid request" });
        }
        if (deps.deleteUserProject) {
          await deps.deleteUserProject(uid, projectId);
        } else {
          await createSupabaseProjectsService(getSupabaseAdminClient()).deleteUserProject(
            uid,
            projectId
          );
        }
        return res.json({ success: true });
      } catch (err) {
        return sendClassifiedServerError(
          res,
          err,
          "Failed to delete project.",
          "server/projects-delete-failed"
        );
      }
    }
  );

  // MIG-06 Phase 2 FIX-01 (Section 3) :
  // Endpoint serveur contrôlé pour les notifications métier d'activité projet / archivage.
  // Aucun client ne peut choisir librement recipient_user_id, actor_user_id ou severity.
  app.post(
    "/api/notifications/events",
    sandboxGuard,
    strictSupabaseApiAuthMiddleware,
    async (req: AuthRequest, res) => {
      try {
        const uid = req.user?.uid;
        if (!uid) {
          return res.status(401).json({ error: "Unauthorized" });
        }

        const body =
          req.body && typeof req.body === "object" && !Array.isArray(req.body)
            ? (req.body as Record<string, unknown>)
            : {};

        // Rejet explicite de toute tentative cliente de forcer recipient_user_id, actor_user_id ou severity
        if (
          body.recipient_user_id !== undefined ||
          body.recipientUserId !== undefined ||
          body.actor_user_id !== undefined ||
          body.actorUserId !== undefined ||
          body.severity !== undefined
        ) {
          return res.status(403).json({
            error: "Forbidden: recipient, actor, and severity are strictly bound by server authority.",
            code: "notifications/forbidden-client-override",
          });
        }

        const rawTitle = typeof body.title === "string" ? body.title.trim() : "";
        const rawMessage = typeof body.message === "string" ? body.message.trim() : "";
        if (!rawTitle || !rawMessage) {
          return res.status(400).json({
            error: "Invalid notification payload: title and message are required.",
            code: "notifications/invalid-payload",
          });
        }

        const rawProjectId =
          typeof body.projectId === "string" && body.projectId.trim().length > 0
            ? body.projectId.trim()
            : null;

        const adminClient = getSupabaseAdminClient();
        if (rawProjectId) {
          if (
            !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
              rawProjectId
            )
          ) {
            return res.status(400).json({
              error: "Invalid projectId UUID.",
              code: "notifications/invalid-project-id",
            });
          }

          const isSuperAdmin = req.user?.role === "super_admin";
          const { data: proj } = await adminClient
            .from("projects")
            .select("id, owner_id")
            .eq("id", rawProjectId)
            .maybeSingle();
          if (!proj) {
            return res.status(404).json({
              error: "Project not found.",
              code: "notifications/project-not-found",
            });
          }
          if (!isSuperAdmin && String(proj.owner_id) !== uid) {
            const { data: member } = await adminClient
              .from("project_members")
              .select("member_role")
              .eq("project_id", rawProjectId)
              .eq("user_id", uid)
              .maybeSingle();
            if (!member || (member.member_role !== "owner" && member.member_role !== "editor")) {
              return res.status(403).json({
                error: "Forbidden: project write access required.",
                code: "notifications/forbidden-project-access",
              });
            }
          }
        }

        const rawMeta =
          body.metadata && typeof body.metadata === "object" && !Array.isArray(body.metadata)
            ? (body.metadata as Record<string, unknown>)
            : {};
        const safeMetadata: Record<string, string> = {};
        for (const allowedKey of ["pole", "region", "backupPeriod"] as const) {
          if (typeof rawMeta[allowedKey] === "string") {
            safeMetadata[allowedKey] = String(rawMeta[allowedKey]).slice(0, 120);
          }
        }
        if (typeof body.projectName === "string" && body.projectName.trim()) {
          safeMetadata.projectName = body.projectName.trim().slice(0, 160);
        }
        if (typeof body.author === "string" && body.author.trim()) {
          safeMetadata.author = body.author.trim().slice(0, 120);
        }

        const { error: insErr } = await adminClient.from("notifications").insert({
          recipient_user_id: uid,
          actor_user_id: uid,
          project_id: rawProjectId,
          title: rawTitle.slice(0, 160),
          message: rawMessage.slice(0, 1000),
          severity: "info",
          metadata: safeMetadata,
        });

        if (insErr) {
          return res.status(503).json({
            error: "Failed to record notification.",
            code: "notifications/insert-failed",
          });
        }

        return res.status(201).json({ success: true });
      } catch (err) {
        return sendClassifiedServerError(
          res,
          err,
          "Failed to record notification.",
          "notifications/insert-failed"
        );
      }
    }
  );

  // =========================================================================
  // 6. SUPABASE STORAGE PRIVÉ (`pdi-project-files` + `public.project_files`)
  //    LOT P0-03 : Protection anti-IDOR stricte & vérification `project_members`
  // =========================================================================
  const uploadRuntimeConfig = resolveServerUploadRuntimeConfig(runtimeEnv);
  const uploadConcurrencyLimiter = createUploadConcurrencyLimiter(
    uploadRuntimeConfig.maxConcurrentUploads
  );
  const inFlightFileDeletions = new Map<string, Promise<DeleteProjectFileResult>>();
  const getStorageService = () =>
    createSupabaseStorageService(getSupabaseAdminClient(), runtimeEnv, {
      concurrencyLimiter: uploadConcurrencyLimiter,
      inFlightDeletions: inFlightFileDeletions,
    });

  const filesUploadJsonParser = express.json({
    limit: uploadRuntimeConfig.httpBodyLimit,
  });

  app.get(
    "/api/files",
    sandboxGuard,
    supabaseAuthMiddleware,
    async (req: SupabaseAuthRequest, res) => {
      try {
        const session = req.supabaseSession;
        if (!session) return res.status(401).json({ error: "Unauthorized" });

        // Rejet explicite de toute tentative d'injection d'ownerId dans la query
        const requestedOwnerId =
          typeof req.query?.ownerId === "string"
            ? req.query.ownerId.trim()
            : typeof req.query?.owner_id === "string"
              ? req.query.owner_id.trim()
              : "";
        if (requestedOwnerId && requestedOwnerId !== session.userId) {
          return res.status(403).json({
            error: "Forbidden: Client ownerId override is strictly prohibited.",
            code: "storage/forbidden-owner-override",
          });
        }

        const projectId =
          typeof req.query?.projectId === "string" && req.query.projectId.trim().length > 0
            ? req.query.projectId.trim()
            : undefined;
        const storage = getStorageService();
        const files = await storage.listUserFiles(
          session.userId,
          projectId,
          session.isSuperAdmin
        );
        return res.json({
          ok: true,
          files,
          uploadLimits: {
            deploymentTarget: uploadRuntimeConfig.deploymentTarget,
            maxUploadBytes: uploadRuntimeConfig.maxUploadBytes,
            maxUploadLabel: uploadRuntimeConfig.maxUploadLabel,
            preferredTransport: uploadRuntimeConfig.preferredTransport,
            maxConcurrentUploads: uploadRuntimeConfig.maxConcurrentUploads,
            uploadTimeoutMs: uploadRuntimeConfig.uploadTimeoutMs,
          },
        });
      } catch (err) {
        return sendClassifiedServerError(
          res,
          err,
          "Impossible de lister les fichiers projet.",
          "storage/list-failed"
        );
      }
    }
  );

  app.post(
    "/api/files",
    sandboxGuard,
    supabaseAuthMiddleware,
    (req, res, next) => {
      const contentType = String(req.headers["content-type"] ?? "")
        .split(";")[0]
        .trim()
        .toLowerCase();
      // Phase B (Hostinger KVM 2) : si le client transmet directement le flux binaire (ex: application/pdf, application/dxf, application/octet-stream)
      // avec les métadonnées dans les en-têtes X-PDI-Project-Id / X-PDI-File-Name, on ne parse pas le corps en JSON/Base64.
      if (contentType && contentType !== "application/json") {
        return next();
      }
      return filesUploadJsonParser(req, res, (err) => {
        if (err) {
          const status = Number((err as any)?.status || (err as any)?.statusCode || 500);
          const errorType = typeof (err as any)?.type === "string" ? (err as any).type : "";
          if (errorType === "entity.too.large" || status === 413) {
            return res.status(413).json({
              error: `Le fichier dépasse la taille maximale autorisée sur cet environnement (${uploadRuntimeConfig.maxUploadLabel} max, corps HTTP plafonné à ${uploadRuntimeConfig.httpBodyLimit}).`,
              code: "storage/file-too-large",
              maxUploadBytes: uploadRuntimeConfig.maxUploadBytes,
              deploymentTarget: uploadRuntimeConfig.deploymentTarget,
            });
          }
          return next(err);
        }
        return next();
      });
    },
    async (req: SupabaseAuthRequest, res) => {
      try {
        const session = req.supabaseSession;
        if (!session) return res.status(401).json({ error: "Unauthorized" });

        const rawContentType = String(req.headers["content-type"] ?? "")
          .split(";")[0]
          .trim()
          .toLowerCase();
        const isBinaryStreamTransport =
          Boolean(rawContentType) && rawContentType !== "application/json";

        // Rejet explicite de toute tentative d'injection d'ownerId / userId dans le corps ou les en-têtes
        const headerOwnerId =
          typeof req.headers["x-pdi-owner-id"] === "string"
            ? req.headers["x-pdi-owner-id"].trim()
            : "";
        const bodyOwnerId =
          headerOwnerId ||
          (typeof req.body?.ownerId === "string"
            ? req.body.ownerId.trim()
            : typeof req.body?.owner_id === "string"
              ? req.body.owner_id.trim()
              : typeof req.body?.userId === "string"
                ? req.body.userId.trim()
                : "");
        if (bodyOwnerId && bodyOwnerId !== session.userId) {
          return res.status(403).json({
            error: "Forbidden: Client ownerId override is strictly prohibited.",
            code: "storage/forbidden-owner-override",
          });
        }

        // Rejet explicite de toute tentative d'imposer un chemin Storage, un bucket alternatif ou une URL signée d'upload
        const headerPathOverride =
          typeof req.headers["x-pdi-storage-path"] === "string"
            ? req.headers["x-pdi-storage-path"].trim()
            : typeof req.headers["x-pdi-storage-bucket"] === "string"
              ? req.headers["x-pdi-storage-bucket"].trim()
              : "";
        const forbiddenPathOverride =
          headerPathOverride ||
          (typeof req.body?.storagePath === "string"
            ? req.body.storagePath.trim()
            : typeof req.body?.storage_path === "string"
              ? req.body.storage_path.trim()
              : typeof req.body?.storageBucket === "string"
                ? req.body.storageBucket.trim()
                : typeof req.body?.storage_bucket === "string"
                  ? req.body.storage_bucket.trim()
                  : typeof req.body?.signedUploadUrl === "string"
                    ? req.body.signedUploadUrl.trim()
                    : typeof req.body?.signedUrl === "string"
                      ? req.body.signedUrl.trim()
                      : typeof req.body?.uploadUrl === "string"
                        ? req.body.uploadUrl.trim()
                        : "");
        if (forbiddenPathOverride) {
          return res.status(403).json({
            error: "Forbidden: Client-supplied storage paths or signed upload URLs are strictly prohibited.",
            code: "storage/forbidden-path-override",
          });
        }

        // Rejet explicite de toute tentative client de modifier la limite de taille ou la cible serveur
        const forbiddenLimitOverride =
          typeof req.headers["x-pdi-max-upload-bytes"] === "string" ||
          typeof req.headers["x-pdi-upload-target"] === "string" ||
          req.body?.maxAllowedBytes !== undefined ||
          req.body?.max_allowed_bytes !== undefined ||
          req.body?.maxUploadBytes !== undefined ||
          req.body?.deploymentTarget !== undefined;
        if (forbiddenLimitOverride) {
          return res.status(403).json({
            error:
              "Forbidden: Client-supplied upload size limits or deployment targets are strictly prohibited.",
            code: "storage/forbidden-limit-override",
          });
        }

        const storage = getStorageService();

        if (isBinaryStreamTransport) {
          const projectId =
            typeof req.headers["x-pdi-project-id"] === "string"
              ? req.headers["x-pdi-project-id"].trim()
              : typeof req.query?.projectId === "string"
                ? req.query.projectId.trim()
                : "";
          const fileName =
            typeof req.headers["x-pdi-file-name"] === "string"
              ? req.headers["x-pdi-file-name"].trim()
              : typeof req.query?.fileName === "string"
                ? req.query.fileName.trim()
                : "";
          const mimeType =
            typeof req.headers["x-pdi-mime-type"] === "string"
              ? req.headers["x-pdi-mime-type"].trim()
              : rawContentType;

          if (!projectId || !fileName) {
            return res.status(400).json({
              error: "En-têtes X-PDI-Project-Id et X-PDI-File-Name requis pour l'upload binaire en flux.",
              code: "storage/invalid-upload",
            });
          }

          const abortController = new AbortController();
          const onClientAbort = () => abortController.abort();
          const onResponseClose = () => {
            if (!res.writableEnded) {
              abortController.abort();
            }
          };
          req.once("aborted", onClientAbort);
          res.once("close", onResponseClose);

          try {
            const file = await storage.uploadProjectFile({
              userId: session.userId,
              projectId,
              fileName,
              mimeType,
              contentStream: req,
              maxAllowedBytes: uploadRuntimeConfig.maxUploadBytes,
              isSuperAdmin: session.isSuperAdmin,
              requestedOwnerId: bodyOwnerId || undefined,
              forbiddenClientPathOverride: forbiddenPathOverride || undefined,
              abortSignal: abortController.signal,
            });
            return res.status(201).json({ ok: true, file });
          } finally {
            req.off("aborted", onClientAbort);
            res.off("close", onResponseClose);
          }
        }

        const { projectId, fileName, mimeType, contentBase64 } = req.body ?? {};
        if (
          typeof projectId !== "string" ||
          typeof fileName !== "string" ||
          typeof contentBase64 !== "string"
        ) {
          return res.status(400).json({
            error: "Paramètres projectId, fileName et contentBase64 requis.",
            code: "storage/invalid-upload",
          });
        }
        const file = await storage.uploadProjectFile({
          userId: session.userId,
          projectId,
          fileName,
          mimeType: typeof mimeType === "string" ? mimeType : "",
          contentBase64,
          maxAllowedBytes: uploadRuntimeConfig.maxUploadBytes,
          isSuperAdmin: session.isSuperAdmin,
          requestedOwnerId: bodyOwnerId || undefined,
          forbiddenClientPathOverride: forbiddenPathOverride || undefined,
        });
        return res.status(201).json({ ok: true, file });
      } catch (err: any) {
        if (err instanceof StorageAuthorizationError) {
          return res.status(err.statusCode).json({
            error: err.message,
            code: err.code,
          });
        }
        if (err instanceof StoragePayloadTooLargeError) {
          return res.status(err.statusCode).json({
            error: err.message,
            code: err.code,
            maxUploadBytes: err.maxUploadBytes,
            deploymentTarget: err.deploymentTarget,
          });
        }
        if (err instanceof StorageConcurrencyError) {
          return res.status(err.statusCode).json({
            error: err.message,
            code: err.code,
            maxConcurrentUploads: err.maxConcurrentUploads,
          });
        }
        if (err instanceof StorageUploadTimeoutError) {
          return res.status(err.statusCode).json({
            error: err.message,
            code: err.code,
          });
        }
        if (err instanceof StorageUploadAbortedError) {
          return res.status(err.statusCode).json({
            error: err.message,
            code: err.code,
          });
        }
        if (
          err instanceof Error &&
          /File size exceeds|File size must be between/i.test(err.message)
        ) {
          return res.status(413).json({
            error: err.message,
            code: "storage/file-too-large",
            maxUploadBytes: uploadRuntimeConfig.maxUploadBytes,
            deploymentTarget: uploadRuntimeConfig.deploymentTarget,
          });
        }
        if (
          err instanceof Error &&
          /Invalid file name|Unsupported MIME type|Invalid owner UUID|Invalid file upload payload/i.test(
            err.message
          )
        ) {
          return res.status(400).json({
            error: err.message,
            code: "storage/validation-error",
          });
        }
        return sendClassifiedServerError(
          res,
          err,
          "Impossible de téléverser le fichier dans Supabase Storage.",
          "storage/upload-failed"
        );
      }
    }
  );

  app.get(
    "/api/files/:id/signed-url",
    sandboxGuard,
    supabaseAuthMiddleware,
    async (req: SupabaseAuthRequest, res) => {
      try {
        const session = req.supabaseSession;
        if (!session) return res.status(401).json({ error: "Unauthorized" });
        const fileId = String(req.params.id ?? "").trim();
        if (!fileId || fileId.length > 128) {
          return res.status(400).json({ error: "Identifiant de fichier invalide." });
        }
        const expectedProjectId =
          typeof req.query?.projectId === "string" && req.query.projectId.trim().length > 0
            ? req.query.projectId.trim()
            : undefined;
        const storage = getStorageService();
        const signed = await storage.createSignedDownloadUrl(
          session.userId,
          fileId,
          session.isSuperAdmin,
          expectedProjectId
        );
        if (!signed) {
          return res.status(404).json({
            error: "Fichier introuvable ou accès refusé.",
            code: "storage/not-found",
          });
        }
        return res.json({ ok: true, ...signed });
      } catch (err) {
        return sendClassifiedServerError(
          res,
          err,
          "Impossible de générer une URL signée Supabase Storage.",
          "storage/signed-url-failed"
        );
      }
    }
  );

  app.delete(
    "/api/files/:id",
    sandboxGuard,
    supabaseAuthMiddleware,
    async (req: SupabaseAuthRequest, res) => {
      try {
        const session = req.supabaseSession;
        if (!session) return res.status(401).json({ error: "Unauthorized" });
        const fileId = String(req.params.id ?? "").trim();
        if (!fileId || fileId.length > 128) {
          return res.status(400).json({ error: "Identifiant de fichier invalide." });
        }
        const expectedProjectId =
          typeof req.query?.projectId === "string" && req.query.projectId.trim().length > 0
            ? req.query.projectId.trim()
            : undefined;
        const storage = getStorageService();
        const deletion: DeleteProjectFileResult = await storage.deleteProjectFile(
          session.userId,
          fileId,
          session.isSuperAdmin,
          expectedProjectId
        );
        if (!deletion.found) {
          return res.status(404).json({
            ok: false,
            found: false,
            deleted: false,
            state: "not_found",
            alreadyDeleted: false,
            error: "Fichier introuvable ou accès refusé.",
            code: "storage/not-found",
          });
        }
        const verifiedState: string = deletion.state;
        const verifiedDeleted: boolean = deletion.deleted;
        if (verifiedState !== "deleted" || verifiedDeleted !== true) {
          return res.status(503).json({
            ok: false,
            found: true,
            deleted: false,
            state: "deletion_pending",
            deletionState: "deletion_pending",
            retryable: true,
            fileId,
            code: "storage/deletion-pending-reconciliation",
            error:
              "La suppression Storage n'est pas finalisée et reste en attente de réconciliation.",
          });
        }
        return res.json({
          ok: true,
          found: true,
          deleted: true,
          state: deletion.state,
          alreadyDeleted: deletion.alreadyDeleted,
          physicalDeletionPerformed:
            !deletion.alreadyDeleted && deletion.storageOutcome === "deleted",
          storageOutcome: deletion.storageOutcome,
          attempts: deletion.attempts,
        });
      } catch (err) {
        return sendClassifiedServerError(
          res,
          err,
          "Impossible de supprimer le fichier.",
          "storage/delete-failed"
        );
      }
    }
  );

  // =========================================================================
  // 6-TER. RÉCONCILIATION OPÉRATIONNELLE DES SUPPRESSIONS STORAGE EN ATTENTE
  //        (MIG-06-REMOTE-ALIGNMENT-10 Section 7 + SA-04 LOT 05 FIX-02.4)
  //        Portable entre Vercel MVP (déclenchement Super Admin) et Hostinger KVM 2
  //        (timer systemd / cron / worker Node périodique).
  // =========================================================================
  app.post(
    "/api/admin/storage/reconcile-deletions",
    sandboxGuard,
    supabaseAuthMiddleware,
    createAuditedStorageAdminGuard({
      eventType: "storage_deletions_reconciled",
      resourceType: "project_files",
      resourceId: "batch_reconciliation",
      capability: "admin.settings.manage",
    }),
    async (req: SupabaseAuthRequest, res) => {
      res.setHeader("Cache-Control", "no-store");
      const session = req.supabaseSession!;
      try {
        const rawBatchSize = req.body?.batchSize;
        if (
          rawBatchSize !== undefined &&
          (typeof rawBatchSize !== "number" ||
            !Number.isInteger(rawBatchSize) ||
            rawBatchSize < 1 ||
            rawBatchSize > 200)
        ) {
          return res.status(400).json({
            error: "Le paramètre batchSize doit être un entier compris entre 1 et 200.",
            code: "storage/invalid-reconciliation-params",
          });
        }

        const rawMinAge = req.body?.minPendingAgeMs;
        if (
          rawMinAge !== undefined &&
          (typeof rawMinAge !== "number" ||
            !Number.isInteger(rawMinAge) ||
            rawMinAge < 0 ||
            rawMinAge > 86_400_000)
        ) {
          return res.status(400).json({
            error: "Le paramètre minPendingAgeMs doit être un entier compris entre 0 et 86400000.",
            code: "storage/invalid-reconciliation-params",
          });
        }

        const rawLeaseMs = req.body?.leaseDurationMs;
        if (
          rawLeaseMs !== undefined &&
          (typeof rawLeaseMs !== "number" ||
            !Number.isInteger(rawLeaseMs) ||
            rawLeaseMs < 1_000 ||
            rawLeaseMs > 600_000)
        ) {
          return res.status(400).json({
            error: "Le paramètre leaseDurationMs doit être un entier compris entre 1000 et 600000.",
            code: "storage/invalid-reconciliation-params",
          });
        }

        const batchSize = typeof rawBatchSize === "number" ? rawBatchSize : 25;
        const minPendingAgeMs = typeof rawMinAge === "number" ? rawMinAge : 0;
        const leaseDurationMs = typeof rawLeaseMs === "number" ? rawLeaseMs : 60_000;

        const storage = getStorageService();
        const report = await storage.reconcilePendingDeletions({
          batchSize,
          minPendingAgeMs,
          leaseDurationMs,
          workerId: `admin_${session.userId.slice(0, 8)}`,
        });

        // SA-04 LOT 05 FIX-02.4 : Journalisation d'audit centralisée & fail-closed via recordSupabaseAdminAuditEvent()
        try {
          await recordSupabaseAdminAuditEvent(getSupabaseAdminClient(), {
            actorSession: session,
            eventType: "storage_deletions_reconciled",
            resourceType: "project_files",
            resourceId: "batch_reconciliation",
            targetUserId: session.userId,
            severity: report.errors.length > 0 ? "warning" : "info",
            outcome: "success",
            capability: "admin.settings.manage",
            context: {
              scanned: report.scanned,
              finalized: report.finalized,
              alreadyAbsent: report.alreadyAbsent,
              stillPending: report.stillPending,
              errorCount: report.errors.length,
              batchSize,
              minPendingAgeMs,
              leaseDurationMs,
            },
          });
        } catch {
          return res.status(503).json({
            ok: false,
            auditRecorded: false,
            code: "storage/reconciliation-audit-failed",
            error:
              "La réconciliation Storage a été exécutée, mais l'écriture obligatoire dans le journal d'audit (audit_logs) a échoué.",
            reconciliation: report,
          });
        }

        return res.json({
          ok: true,
          auditRecorded: true,
          reconciliation: report,
        });
      } catch (err) {
        // Journalisation best-effort de l'échec opérationnel sans jamais masquer l'erreur métier initiale
        const errorCode =
          err instanceof ServerDatabaseUnavailableError
            ? err.code
            : err instanceof StorageDeletionPendingError
              ? err.code
              : "storage/reconciliation-failed";
        const auditClient = getSafeAuditAdminClient();
        if (auditClient) {
          try {
            await recordSupabaseAdminAuditEvent(auditClient, {
              actorSession: session,
              eventType: "storage_deletions_reconciled",
              resourceType: "project_files",
              resourceId: "batch_reconciliation",
              targetUserId: session.userId,
              severity: "warning",
              outcome: "failure",
              capability: "admin.settings.manage",
              context: {
                errorCode,
              },
            });
          } catch {
            // Ne jamais masquer l'erreur métier initiale
          }
        }
        return sendClassifiedServerError(
          res,
          err,
          "Impossible d'exécuter la réconciliation des suppressions Storage.",
          "storage/reconciliation-failed"
        );
      }
    }
  );

  // =========================================================================
  // 6-BIS. PARTAGE CONTRÔLÉ DES DIAGRAMMES INTERACTIFS (LOT P0-04)
  // =========================================================================
  app.post(
    "/api/diagrams/:id/share",
    sandboxGuard,
    supabaseAuthMiddleware,
    async (req: SupabaseAuthRequest, res) => {
      try {
        const session = req.supabaseSession;
        if (!session) return res.status(401).json({ error: "Unauthorized" });
        const diagramId = String(req.params.id ?? "").trim();
        if (!diagramId || diagramId.length > 128) {
          return res.status(400).json({
            error: "Identifiant de diagramme invalide.",
            code: "diagram/invalid-id",
          });
        }
        if (typeof req.body?.isShared !== "boolean") {
          return res.status(400).json({
            error: "Le paramètre booléen 'isShared' est requis.",
            code: "diagram/invalid-share-payload",
          });
        }

        const business = createSupabaseBusinessActionsService(getSupabaseAdminClient());
        const result = await business.setInteractiveDiagramSharing({
          actorUserId: session.userId,
          isSuperAdmin: session.isSuperAdmin,
          diagramId,
          isShared: req.body.isShared,
          projectId:
            req.body?.projectId !== undefined
              ? typeof req.body.projectId === "string"
                ? req.body.projectId
                : null
              : undefined,
        });

        if (!result.ok) {
          return res.status(result.statusCode).json({
            error: result.error,
            code: result.code,
          });
        }

        return res.json({
          ok: true,
          diagram: result.diagram,
        });
      } catch (err) {
        return sendClassifiedServerError(
          res,
          err,
          "Impossible de mettre à jour l'état de partage du diagramme.",
          "diagram/share-failed"
        );
      }
    }
  );

  // =========================================================================
  // 7. PIPELINE OCR & DÉTECTION TOPOLOGIQUE ISOMÉTRIE (0 API EXTERNE / LOCAL)
  // =========================================================================
  app.post("/api/sketch/detect-iso", async (_req, res) => {
    return res.json({
      success: true,
      data: null,
    });
  });

  const shouldMountApiNotFound =
    options.mountApiNotFoundHandler ?? options.mountErrorHandler !== false;
  if (shouldMountApiNotFound) {
    app.use("/api", createApiNotFoundHandler());
  }

  if (options.mountErrorHandler !== false) {
    app.use(createGlobalExpressErrorHandler());
  }

  return app;
}

// Configure Express to serve built frontend static assets or mount Vite dev server
export async function startServer(options: StartServerOptions = {}): Promise<StartedPdiServer> {
  const runtimeEnv = options.env ?? process.env;
  const host = options.host ?? "0.0.0.0";
  const port = options.port !== undefined ? options.port : Number(runtimeEnv.PORT) || 3000;
  const attachFrontend = options.attachFrontend !== false;

  const app = createPdiExpressApp({
    env: runtimeEnv,
    mountErrorHandler: false,
    mountApiNotFoundHandler: false,
    dependencies: options.dependencies,
  });

  const deliveryMode = resolveServerDeliveryMode(runtimeEnv);

  if (attachFrontend) {
    if (!deliveryMode.serveStaticDist) {
      app.use("/api", createApiNotFoundHandler());
      const viteModuleName = "vite";
      const viteServerFactory =
        options.dependencies?.createViteServer ?? (await import(viteModuleName)).createServer;
      const vite = await viteServerFactory({
        server: { middlewareMode: true },
        appType: "spa",
      });
      app.use(vite.middlewares);
    } else {
      const distPath = options.distPath ?? path.join(process.cwd(), "dist");

      app.use((req, res, next) => {
        if (req.path.includes("..") || req.path.includes("/.") || req.path.startsWith("/.")) {
          return res.status(403).type("text/plain").send("Forbidden: Invalid path syntax");
        }
        next();
      });

      const sendRuntimeConfiguredIndexHtml = (_req: express.Request, res: express.Response) => {
        try {
          const indexPath = path.join(distPath, "index.html");
          if (!fs.existsSync(indexPath)) {
            res.status(404).type("text/plain").send("Asset not found");
            return;
          }
          const rawHtml = fs.readFileSync(indexPath, "utf-8");
          const publicRuntimeConfig = buildPublicBrowserRuntimeConfig(runtimeEnv);
          const renderedHtml = injectPublicRuntimeConfigIntoHtml(rawHtml, publicRuntimeConfig);
          res.setHeader("Content-Type", "text/html; charset=utf-8");
          res.setHeader("Cache-Control", "no-store");
          res.send(renderedHtml);
        } catch (err: any) {
          console.error("Error serving runtime-configured index.html:", err?.message || err);
          res.status(500).type("text/plain").send("Internal Server Error");
        }
      };

      app.get(["/", "/index.html"], sendRuntimeConfiguredIndexHtml);

      app.use(
        express.static(distPath, {
          index: false,
          dotfiles: "ignore",
          setHeaders: (res, filePath) => {
            if (filePath.endsWith("index.html")) res.setHeader("Cache-Control", "no-store");
          },
        })
      );

      app.get("/api/health/assets", (_req, res) => {
        if (deliveryMode.strictSecurityMode && !runtimeEnv.ENABLE_ASSET_DIAGNOSTICS) {
          return res.json({
            status: "ok",
            ready: fs.existsSync(distPath) && fs.existsSync(path.join(distPath, "index.html")),
          });
        }
        try {
          const assetsDir = path.join(distPath, "assets");
          const files = fs.existsSync(assetsDir) ? fs.readdirSync(assetsDir) : [];
          res.json({
            distExists: fs.existsSync(distPath),
            indexHtml: fs.existsSync(path.join(distPath, "index.html")),
            css: files.filter((f) => f.endsWith(".css")),
            jsCount: files.filter((f) => f.endsWith(".js")).length,
          });
        } catch (err: any) {
          console.error("Asset health check error:", err?.message || err);
          res.status(500).json({ error: "Internal asset health check error" });
        }
      });

      app.get("/api/style/main.css", (_req, res) => {
        try {
          const assetsDir = path.join(distPath, "assets");
          const files = fs.existsSync(assetsDir)
            ? fs.readdirSync(assetsDir).filter((f) => f.endsWith(".css"))
            : [];
          if (files.length === 0) {
            res.status(404).type("text/plain").send("Aucun bundle CSS dans dist/assets");
            return;
          }
          const css = files
            .map((f) => fs.readFileSync(path.join(assetsDir, f), "utf-8"))
            .join("\n");
          res.setHeader("Content-Type", "text/css; charset=utf-8");
          res.setHeader("Cache-Control", "no-store");
          res.send(css);
        } catch (err: any) {
          console.error("Error reading CSS bundle:", err?.message || err);
          res.status(500).type("text/plain").send("Internal Server Error");
        }
      });

      app.use("/api", createApiNotFoundHandler());

      app.get("*", (req, res) => {
        if (path.extname(req.path)) {
          res.status(404).type("text/plain").send("Asset not found");
          return;
        }
        return sendRuntimeConfiguredIndexHtml(req, res);
      });
    }
  } else {
    app.use("/api", createApiNotFoundHandler());
  }

  app.use(createGlobalExpressErrorHandler());

  const server = await new Promise<Server>((resolve, reject) => {
    const httpServer = app.listen(port, host, () => {
      resolve(httpServer);
    });
    httpServer.on("error", reject);
  });

  const address = server.address() as AddressInfo | null;
  const boundPort = address && typeof address === "object" ? address.port : port;
  console.log(`Server running on http://${host}:${boundPort}`);

  let periodicReconciliationWorker: ReturnType<
    typeof startPeriodicStorageDeletionReconciliationWorker
  > | null = null;

  if (
    runtimeEnv.PDI_ENABLE_STORAGE_RECONCILIATION_TIMER === "true" ||
    runtimeEnv.PDI_ENABLE_STORAGE_RECONCILIATION_TIMER === "1"
  ) {
    const intervalMs = Math.max(
      10_000,
      Number(runtimeEnv.PDI_STORAGE_RECONCILIATION_INTERVAL_MS) || 60_000
    );
    const batchSize = Math.max(
      1,
      Math.min(200, Number(runtimeEnv.PDI_STORAGE_RECONCILIATION_BATCH_SIZE) || 25)
    );
    periodicReconciliationWorker = startPeriodicStorageDeletionReconciliationWorker(
      () => createSupabaseAdminClient(runtimeEnv).client,
      {
        intervalMs,
        batchSize,
        onError: (err) => {
          console.error(
            "[StorageReconciliationWorker] Periodic tick error:",
            err instanceof Error ? err.message : "unknown"
          );
        },
      }
    );
  }

  const close = () =>
    new Promise<void>((resolve, reject) => {
      if (periodicReconciliationWorker) {
        periodicReconciliationWorker.stop();
      }
      server.close((err) => (err ? reject(err) : resolve()));
    });

  return {
    app,
    server,
    host,
    port: boundPort,
    close,
  };
}

function isDirectServerExecution(): boolean {
  if (
    process.env.PDI_SERVER_NO_AUTOSTART === "1" ||
    process.env.VERCEL === "1" ||
    process.env.VERCEL === "true"
  ) {
    return false;
  }
  if (typeof require !== "undefined" && typeof module !== "undefined" && require.main === module) {
    return true;
  }
  const entryArg = process.argv[1] ? path.resolve(process.argv[1]) : "";
  return (
    entryArg.endsWith(`${path.sep}server.ts`) ||
    entryArg.endsWith(`${path.sep}server.cjs`) ||
    entryArg.endsWith(`${path.sep}server.js`)
  );
}

if (isDirectServerExecution()) {
  startServer().catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
