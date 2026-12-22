/**
 * ORTHOGONAL - ENG · PIPING DESIGN & ISOMETRICS (PD&I)
 * UNIFIED AUTHORIZED CLIENT API HELPER (MIG-05-FIX-01)
 * Ensures all requests to /api/* carry verified Supabase Auth Bearer tokens.
 */

import { getSupabaseAccessToken } from './supabaseAuth.ts';

export interface ApiErrorDetails {
  readonly fileId?: string;
  readonly deletionState?: string;
  readonly state?: string;
  readonly retryable?: boolean;
}

export class ApiError extends Error {
  status: number;
  code?: string;
  fileId?: string;
  deletionState?: string;
  state?: string;
  retryable?: boolean;

  constructor(
    message: string,
    status: number,
    code?: string,
    details?: ApiErrorDetails
  ) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    if (details?.fileId !== undefined) this.fileId = details.fileId;
    if (details?.deletionState !== undefined) this.deletionState = details.deletionState;
    if (details?.state !== undefined) this.state = details.state;
    if (details?.retryable !== undefined) this.retryable = details.retryable;
  }
}

/**
 * Retrieves the current user's active Supabase Bearer JWT (zero Firebase Auth fallback).
 * Forces token refresh if requested or expired.
 */
export async function getAuthToken(forceRefresh = false): Promise<string | null> {
  return await getSupabaseAccessToken(forceRefresh);
}

/**
 * Standard fetch wrapper that automatically appends Bearer Authorization token
 * and handles automatic token refresh on 401 (token expired).
 */
export async function pdiApiFetch<T = any>(
  endpoint: string,
  options: RequestInit = {}
): Promise<T> {
  const token = await getAuthToken();

  const headers = new Headers(options.headers || {});
  if (!headers.has('Content-Type') && !(options.body instanceof FormData)) {
    headers.set('Content-Type', 'application/json');
  }

  if (token) {
    headers.set('Authorization', `Bearer ${token}`);
  }

  let res = await fetch(endpoint, {
    ...options,
    headers,
  });

  // If unauthorized due to token expiration, retry once with forceRefresh
  if (res.status === 401 && token) {
    const refreshedToken = await getAuthToken(true);
    if (refreshedToken) {
      headers.set('Authorization', `Bearer ${refreshedToken}`);
      res = await fetch(endpoint, {
        ...options,
        headers,
      });
    }
  }

  if (!res.ok) {
    let errorData: any = {};
    try {
      errorData = await res.json();
    } catch {
      errorData = { error: res.statusText };
    }
    throw new ApiError(
      errorData.error || `Erreur serveur (${res.status})`,
      res.status,
      typeof errorData.code === 'string' ? errorData.code : undefined,
      {
        fileId: typeof errorData.fileId === 'string' ? errorData.fileId : undefined,
        deletionState:
          typeof errorData.deletionState === 'string'
            ? errorData.deletionState
            : undefined,
        state: typeof errorData.state === 'string' ? errorData.state : undefined,
        retryable:
          typeof errorData.retryable === 'boolean' ? errorData.retryable : undefined,
      }
    );
  }

  return res.json();
}

/**
 * Projects API endpoints
 */
export const projectsApi = {
  syncUser: async (displayName?: string, photoUrl?: string) => {
    return pdiApiFetch('/api/auth/sync-user', {
      method: 'POST',
      body: JSON.stringify({ displayName, photoUrl }),
    });
  },

  getProjects: async () => {
    const res = await pdiApiFetch<{ projects: any[] }>('/api/projects');
    return res.projects || [];
  },

  saveProject: async (projectData: any) => {
    const res = await pdiApiFetch<{ project: any }>('/api/projects', {
      method: 'POST',
      body: JSON.stringify(projectData),
    });
    return res.project;
  },

  deleteProject: async (projectId: number) => {
    return pdiApiFetch(`/api/projects/${projectId}`, {
      method: 'DELETE',
    });
  },

  setUserRole: async (targetUid: string, role: string) => {
    return pdiApiFetch<{ success: boolean; targetUid: string; role: string }>('/api/admin/set-user-role', {
      method: 'POST',
      body: JSON.stringify({ targetUid, role }),
    });
  },
};
