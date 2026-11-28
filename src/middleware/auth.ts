import type { Request, Response, NextFunction } from 'express';
import {
  isStagingSandboxMode,
  isSyntheticSandboxToken,
  isSyntheticSandboxUid,
} from '../lib/stagingSandbox.js';
import {
  isLikelySupabaseAccessToken,
  type SupabaseSessionVerificationResult,
  type SupabaseVerifiedSession,
} from '../server/supabaseAuth.js';

export interface VerifiedAuthUser {
  uid: string;
  sub?: string;
  email?: string;
  email_verified?: boolean;
  role?: string;
  name?: string;
  picture?: string;
  auth_provider?: 'supabase';
  [key: string]: unknown;
}

export interface AuthRequest extends Request {
  user?: VerifiedAuthUser;
  supabaseSession?: SupabaseVerifiedSession;
}

/**
 * Protection C2 (STAGING-00-B3 / STAGING-00-B3-R1 / STAGING-00-B4-D):
 * 1. Immediately rejects any synthetic Sandbox identity header or Bearer token with HTTP 401
 *    (`auth/synthetic-identity-forbidden`) before any Supabase or PostgreSQL access.
 * 2. Refuses administrative, payment, webhook, and server database routes with HTTP 403
 *    (`sandbox/server-mutation-forbidden`) when Sandbox mode is active.
 */
export function createRejectInStagingSandboxMode(
  env?: Record<string, unknown>
) {
  return (req: Request, res: Response, next: NextFunction) => {
    const effectiveEnv = env ?? process.env;
    const headers = req?.headers ?? {};
    if (headers['x-pdi-sandbox-identity']) {
      return res.status(401).json({
        error: 'Unauthorized: Synthetic Sandbox identity is strictly forbidden on server',
        code: 'auth/synthetic-identity-forbidden',
      });
    }

    const authHeader = typeof headers.authorization === 'string' ? headers.authorization : '';
    if (authHeader.startsWith('Bearer ')) {
      const token = authHeader.split('Bearer ')[1]?.trim();
      if (token && isSyntheticSandboxToken(token)) {
        return res.status(401).json({
          error: 'Unauthorized: Synthetic Sandbox identity is strictly forbidden on server',
          code: 'auth/synthetic-identity-forbidden',
        });
      }
    }

    if (isStagingSandboxMode(effectiveEnv)) {
      return res.status(403).json({
        error:
          'Forbidden: Server-side administrative, payment, webhook, and database persistence routes are disabled in Sandbox mode.',
        code: 'sandbox/server-mutation-forbidden',
      });
    }
    next();
  };
}

export const rejectInStagingSandboxMode = createRejectInStagingSandboxMode();

export interface CreateRequireAuthOptions {
  verifySupabaseToken?: (token: string) => Promise<SupabaseSessionVerificationResult | null>;
  expectedSupabaseUrl?: string;
}

/**
 * MIG-06 : Authentification serveur 100 % Supabase JWT (zéro fallback Firebase Auth).
 * Vérifie la session auprès de Supabase Auth + `public.profiles` et rejette tout jeton
 * synthétique Sandbox ou non-Supabase.
 */
export function createRequireAuth(
  env?: Record<string, unknown>,
  options: CreateRequireAuthOptions = {}
) {
  return async (req: AuthRequest, res: Response, next: NextFunction) => {
    const effectiveEnv = env ?? process.env;
    if (req.headers['x-pdi-sandbox-identity']) {
      return res.status(401).json({
        error: 'Unauthorized: Synthetic Sandbox identity is strictly forbidden on server',
        code: 'auth/synthetic-identity-forbidden',
      });
    }

    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return res.status(401).json({
        error: 'Unauthorized: Missing or invalid authorization header',
        code: 'auth/missing-token',
      });
    }

    const token = authHeader.split('Bearer ')[1]?.trim();
    if (!token) {
      return res.status(401).json({
        error: 'Unauthorized: Empty bearer token',
        code: 'auth/empty-token',
      });
    }

    // Protection C2 (STAGING-00-B3): Never accept a synthetic local Sandbox token on the server
    if (isSyntheticSandboxToken(token)) {
      return res.status(401).json({
        error: 'Unauthorized: Synthetic Sandbox identity is strictly forbidden on server',
        code: 'auth/synthetic-identity-forbidden',
      });
    }

    // STAGING-00-B3-R1 (Partie B): In Sandbox mode, server authentication is disabled
    if (isStagingSandboxMode(effectiveEnv)) {
      return res.status(403).json({
        error: 'Forbidden: Server authentication is disabled in Sandbox mode.',
        code: 'sandbox/server-auth-disabled',
      });
    }

    if (!options.verifySupabaseToken) {
      return res.status(503).json({
        error: 'Service Unavailable: Supabase server authentication is not configured.',
        code: 'server/supabase-auth-unconfigured',
      });
    }

    const isSupabaseCandidate =
      isLikelySupabaseAccessToken(token, options.expectedSupabaseUrl) ||
      isLikelySupabaseAccessToken(token);
    if (!isSupabaseCandidate) {
      return res.status(401).json({
        error: 'Unauthorized: Valid Supabase Bearer token required',
        code: 'auth/supabase-token-required',
      });
    }

    const supabaseResult = await options.verifySupabaseToken(token);
    if (!supabaseResult) {
      return res.status(503).json({
        error: 'Service Unavailable: Supabase server authentication is not configured.',
        code: 'server/supabase-auth-unconfigured',
      });
    }

    if ('code' in supabaseResult) {
      return res.status(supabaseResult.httpStatus).json({
        error: supabaseResult.error,
        code: supabaseResult.code,
        ...(supabaseResult.profileStatus ? { profileStatus: supabaseResult.profileStatus } : {}),
      });
    }

    const session = supabaseResult.session;
    if (isSyntheticSandboxUid(session.userId)) {
      return res.status(401).json({
        error: 'Unauthorized: Synthetic Sandbox identity is strictly forbidden on server',
        code: 'auth/synthetic-identity-forbidden',
      });
    }

    req.supabaseSession = session;
    req.user = {
      uid: session.userId,
      sub: session.userId,
      email: session.email,
      email_verified: session.emailConfirmed,
      role: session.role,
      name: session.profile.name,
      auth_provider: 'supabase',
    };
    return next();
  };
}

export const requireAuth = createRequireAuth();

/**
 * Verifies if user has a verified email address on their verified Supabase session.
 */
export const isEmailVerified = (user?: VerifiedAuthUser): boolean => {
  return user?.email_verified === true;
};

/**
 * Middleware: Requires the authenticated user to have a verified email address (email_verified === true).
 */
export const requireEmailVerified = (
  req: AuthRequest,
  res: Response,
  next: NextFunction
) => {
  const user = req.user;
  if (!user) {
    return res.status(401).json({
      error: 'Unauthorized: User authentication required',
      code: 'auth/unauthorized',
    });
  }

  if (!isEmailVerified(user)) {
    return res.status(403).json({
      error: 'Forbidden: Email verification required for this operation',
      code: 'auth/unverified-email',
    });
  }

  next();
};

/**
 * Ensures the authenticated user has one of the allowed roles from verified `public.profiles`.
 * Hardcoded email address authorization is strictly forbidden.
 */
export const requireRole = (allowedRoles: string[]) => {
  return (req: AuthRequest, res: Response, next: NextFunction) => {
    const user = req.user;
    if (!user) {
      return res.status(401).json({
        error: 'Unauthorized: User authentication required',
        code: 'auth/unauthorized',
      });
    }

    const effectiveRole = typeof user.role === 'string' ? user.role : 'client';

    if (allowedRoles.includes(effectiveRole)) {
      return next();
    }

    return res.status(403).json({
      error: 'Forbidden: Insufficient privileges for this operation',
      code: 'auth/forbidden-role',
    });
  };
};

export const requireSuperAdmin = requireRole(['super_admin']);
