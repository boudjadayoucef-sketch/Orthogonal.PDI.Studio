/**
 * ORTHOGONAL PD&I STUDIO — MIG-06
 * Connecteur Google Drive autonome (Google Identity Services OAuth2 + identité Supabase)
 *
 * - Connecteur 100 % autonome basé sur Google Identity Services (OAuth2 client-side uniquement).
 * - Utilise `VITE_GOOGLE_CLIENT_ID` avec Google Identity Services (`accounts.oauth2.initTokenClient`)
 *   côté client uniquement (aucun client_secret dans le navigateur).
 * - Associe la session Google Drive à l'utilisateur Supabase actif.
 */

import { getSupabaseBrowserClient, isSupabaseBrowserConfigured } from "./supabase.ts";

export interface GoogleDriveUser {
  uid: string;
  email: string | null;
  displayName: string | null;
  photoURL?: string | null;
}

export const DRIVE_SCOPES = [
  "https://www.googleapis.com/auth/drive",
  "https://www.googleapis.com/auth/drive.file",
  "https://www.googleapis.com/auth/drive.readonly",
];

const SESSION_TOKEN_KEY = "pdi.drive.accessToken.v1";
const SESSION_USER_KEY = "pdi.drive.user.v1";
const GIS_SCRIPT_URL = "https://accounts.google.com/gsi/client";

let cachedAccessToken: string | null = (() => {
  try {
    return typeof window !== "undefined"
      ? window.sessionStorage.getItem(SESSION_TOKEN_KEY)
      : null;
  } catch {
    return null;
  }
})();

let cachedDriveUser: GoogleDriveUser | null = (() => {
  try {
    if (typeof window === "undefined") return null;
    const raw = window.sessionStorage.getItem(SESSION_USER_KEY);
    return raw ? (JSON.parse(raw) as GoogleDriveUser) : null;
  } catch {
    return null;
  }
})();

function getConfiguredGoogleClientId(): string {
  const metaEnv = (import.meta as unknown as { env?: Record<string, string | undefined> })?.env;
  const runtimeCfg =
    typeof window !== "undefined"
      ? ((window as unknown as Record<string, unknown>).__PDI_RUNTIME_CONFIG__ as
          | Record<string, string | undefined>
          | undefined)
      : undefined;
  return (
    metaEnv?.VITE_GOOGLE_CLIENT_ID ||
    runtimeCfg?.VITE_GOOGLE_CLIENT_ID ||
    ""
  ).trim();
}

function persistSession(token: string | null, user: GoogleDriveUser | null) {
  cachedAccessToken = token;
  cachedDriveUser = user;
  try {
    if (typeof window === "undefined") return;
    if (token) {
      window.sessionStorage.setItem(SESSION_TOKEN_KEY, token);
    } else {
      window.sessionStorage.removeItem(SESSION_TOKEN_KEY);
    }
    if (user) {
      window.sessionStorage.setItem(SESSION_USER_KEY, JSON.stringify(user));
    } else {
      window.sessionStorage.removeItem(SESSION_USER_KEY);
    }
  } catch {
    // Ignore storage quota errors
  }
}

async function resolveCurrentSupabaseIdentity(): Promise<GoogleDriveUser | null> {
  if (!isSupabaseBrowserConfigured()) return cachedDriveUser;
  try {
    const client = getSupabaseBrowserClient();
    const { data } = await client.auth.getSession();
    const sbUser = data?.session?.user;
    if (!sbUser) return cachedDriveUser;
    return {
      uid: sbUser.id,
      email: sbUser.email ?? null,
      displayName:
        (typeof sbUser.user_metadata?.name === "string"
          ? sbUser.user_metadata.name
          : null) ?? sbUser.email ?? "Utilisateur PD&I",
      photoURL:
        typeof sbUser.user_metadata?.avatar_url === "string"
          ? sbUser.user_metadata.avatar_url
          : null,
    };
  } catch {
    return cachedDriveUser;
  }
}

async function ensureGisScriptLoaded(): Promise<void> {
  if (typeof window === "undefined" || typeof document === "undefined") {
    throw new Error("Google Identity Services nécessite un environnement navigateur.");
  }
  if ((window as any).google?.accounts?.oauth2) {
    return;
  }
  await new Promise<void>((resolve, reject) => {
    const existing = document.querySelector<HTMLScriptElement>(
      `script[src="${GIS_SCRIPT_URL}"]`
    );
    if (existing) {
      existing.addEventListener("load", () => resolve(), { once: true });
      existing.addEventListener(
        "error",
        () => reject(new Error("Impossible de charger Google Identity Services.")),
        { once: true }
      );
      return;
    }
    const script = document.createElement("script");
    script.src = GIS_SCRIPT_URL;
    script.async = true;
    script.defer = true;
    script.onload = () => resolve();
    script.onerror = () =>
      reject(new Error("Impossible de charger le SDK Google Identity Services."));
    document.head.appendChild(script);
  });
}

// Initialize Google Drive auth listener linked to Supabase Auth session
export const initAuth = (
  onAuthSuccess?: (user: GoogleDriveUser, token: string | null) => void,
  onAuthFailure?: () => void
) => {
  let active = true;

  void (async () => {
    const sbUser = await resolveCurrentSupabaseIdentity();
    if (!active) return;
    if (sbUser && cachedAccessToken) {
      onAuthSuccess?.(sbUser, cachedAccessToken);
    } else if (!sbUser) {
      persistSession(null, null);
      onAuthFailure?.();
    }
  })();

  if (!isSupabaseBrowserConfigured()) {
    return () => {
      active = false;
    };
  }

  const client = getSupabaseBrowserClient();
  const { data } = client.auth.onAuthStateChange((_event, session) => {
    if (!active) return;
    if (!session?.user) {
      persistSession(null, null);
      onAuthFailure?.();
    } else if (cachedAccessToken) {
      const driveUser: GoogleDriveUser = {
        uid: session.user.id,
        email: session.user.email ?? null,
        displayName: session.user.email ?? "Utilisateur PD&I",
      };
      onAuthSuccess?.(driveUser, cachedAccessToken);
    }
  });

  return () => {
    active = false;
    data.subscription.unsubscribe();
  };
};

// Request Google Drive OAuth2 access token via standalone Google Identity Services
export const googleSignIn = async (): Promise<{
  user: GoogleDriveUser;
  accessToken: string | null;
} | null> => {
  const clientId = getConfiguredGoogleClientId();
  if (!clientId) {
    throw new Error(
      "Google Drive non configuré sur cet environnement (variable publique VITE_GOOGLE_CLIENT_ID manquante)."
    );
  }

  await ensureGisScriptLoaded();

  const token = await new Promise<string>((resolve, reject) => {
    const oauth2 = (window as any).google?.accounts?.oauth2;
    if (!oauth2 || typeof oauth2.initTokenClient !== "function") {
      reject(new Error("Google Identity Services OAuth2 indisponible."));
      return;
    }

    const tokenClient = oauth2.initTokenClient({
      client_id: clientId,
      scope: DRIVE_SCOPES.join(" "),
      callback: (response: { access_token?: string; error?: string; error_description?: string }) => {
        if (response?.error) {
          reject(
            new Error(
              response.error_description ||
                `Autorisation Google Drive refusée (${response.error}).`
            )
          );
          return;
        }
        if (!response?.access_token) {
          reject(new Error("Aucun jeton d'accès Google Drive retourné par Google."));
          return;
        }
        resolve(response.access_token);
      },
      error_callback: () => {
        reject(new Error("Fenêtre d'autorisation Google Drive fermée ou bloquée."));
      },
    });

    tokenClient.requestAccessToken({ prompt: "consent" });
  });

  const sbIdentity = await resolveCurrentSupabaseIdentity();
  const user: GoogleDriveUser = sbIdentity ?? {
    uid: "google-drive-linked",
    email: "drive@orthogonal-pdi.app",
    displayName: "Utilisateur Google Drive",
  };

  persistSession(token, user);
  return { user, accessToken: token };
};

export const getAccessToken = async (): Promise<string | null> => {
  if (!cachedAccessToken) {
    try {
      cachedAccessToken =
        typeof window !== "undefined"
          ? window.sessionStorage.getItem(SESSION_TOKEN_KEY)
          : null;
    } catch {}
  }
  return cachedAccessToken;
};

export const setAccessToken = (token: string | null) => {
  persistSession(token, token ? cachedDriveUser : null);
};

export const logoutGoogle = async () => {
  const tokenToRevoke = cachedAccessToken;
  persistSession(null, null);
  try {
    if (tokenToRevoke && typeof window !== "undefined") {
      (window as any).google?.accounts?.oauth2?.revoke?.(tokenToRevoke, () => {});
    }
  } catch {
    // Best-effort token revocation
  }
};
