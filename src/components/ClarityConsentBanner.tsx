import React, { useState } from "react";
import { ShieldCheck, SlidersHorizontal, X } from "lucide-react";
import {
  CLARITY_CONSENT_POLICY_VERSION,
  type ClarityConsentState,
} from "../lib/clarityConsentStorage";

export interface ClarityConsentBannerProps {
  readonly consentState: ClarityConsentState;
  readonly sessionRevoked?: boolean;
  readonly onAccept: () => void;
  readonly onReject: () => void;
  readonly onRevoke: () => void;
}

function getStatusBadgeInfo(
  consentState: ClarityConsentState,
  sessionRevoked: boolean
): {
  readonly label: string;
  readonly detail: string;
  readonly toneClass: string;
} {
  if (!consentState.mechanismAvailable) {
    return {
      label: "Storage unavailable — Disabled",
      detail:
        "Local privacy storage is unavailable in this browser. Analytics remain strictly disabled.",
      toneClass: "bg-amber-500/15 text-amber-300 border-amber-500/30",
    };
  }

  if (sessionRevoked || consentState.status === "revoked") {
    return {
      label: "Consent revoked — Disabled",
      detail:
        "Analytics consent was withdrawn. Tracking is neutralized and remains disabled.",
      toneClass: "bg-rose-500/15 text-rose-300 border-rose-500/30",
    };
  }

  if (consentState.status === "granted" && consentState.explicitOptIn) {
    return {
      label: "Analytics accepted",
      detail:
        "Explicit opt-in recorded for the public landing page only (never active in authenticated or engineering sessions).",
      toneClass: "bg-emerald-500/15 text-emerald-300 border-emerald-500/30",
    };
  }

  if (consentState.status === "denied") {
    return {
      label: "Analytics rejected",
      detail:
        "You rejected analytics. All application features remain fully usable without tracking.",
      toneClass: "bg-zinc-700/40 text-zinc-200 border-zinc-600/50",
    };
  }

  return {
    label: "No decision yet — Disabled by default",
    detail:
      "Analytics are disabled by default until you make an explicit choice.",
    toneClass: "bg-zinc-800/80 text-zinc-300 border-white/15",
  };
}

export const ClarityConsentBanner: React.FC<ClarityConsentBannerProps> = ({
  consentState,
  sessionRevoked = false,
  onAccept,
  onReject,
  onRevoke,
}) => {
  const [preferencesOpen, setPreferencesOpen] = useState(false);

  const shouldShowInitialBanner =
    !preferencesOpen &&
    consentState.mechanismAvailable &&
    !consentState.hasStoredDecision &&
    consentState.status === "unavailable" &&
    !sessionRevoked;

  const statusInfo = getStatusBadgeInfo(consentState, sessionRevoked);
  const canRevoke =
    consentState.status === "granted" ||
    (consentState.hasStoredDecision && consentState.record?.decision === "granted");

  return (
    <div data-clarity-mask="true" data-testid="clarity-privacy-root">
      {/* Permanent discreet trigger on public landing page */}
      <div className="fixed bottom-4 left-4 z-[9990] flex items-center gap-2">
        <button
          type="button"
          data-testid="clarity-manage-preferences-button"
          onClick={() => setPreferencesOpen((prev) => !prev)}
          className="inline-flex items-center gap-2 rounded-lg border border-white/15 bg-[#09090c]/95 px-3 py-2 text-xs font-semibold text-neutral-200 shadow-lg backdrop-blur-md hover:border-orange-400/50 hover:text-white transition-colors"
        >
          <SlidersHorizontal className="h-3.5 w-3.5 text-orange-400" />
          <span>Manage privacy preferences</span>
        </button>
      </div>

      {/* Explicit opt-in / reject banner when no valid decision is stored */}
      {shouldShowInitialBanner && (
        <aside
          role="region"
          aria-label="Analytics privacy consent"
          data-testid="clarity-consent-banner"
          className="fixed bottom-16 left-4 right-4 sm:right-auto sm:max-w-lg z-[9991] rounded-2xl border border-white/15 bg-[#0b0d12]/95 p-4 text-neutral-100 shadow-2xl backdrop-blur-md"
        >
          <div className="flex items-start gap-3">
            <div className="mt-0.5 rounded-lg bg-orange-500/15 p-2 text-orange-400 border border-orange-500/30 shrink-0">
              <ShieldCheck className="h-4 w-4" />
            </div>
            <div className="space-y-2 text-xs">
              <p className="font-bold text-white text-sm">
                Public Landing Analytics Preferences
              </p>
              <p className="text-neutral-300 leading-relaxed">
                Analytics are disabled by default. With your explicit consent,
                Microsoft Clarity helps measure public landing usability. It is
                never active in authenticated sessions, engineering workspaces,
                payment screens, or Admin views.
              </p>
              <div className="flex flex-wrap items-center gap-2 pt-1">
                <button
                  type="button"
                  data-testid="clarity-accept-button"
                  onClick={onAccept}
                  className="rounded-lg bg-orange-500 hover:bg-orange-600 px-3.5 py-2 text-xs font-bold text-white transition-colors"
                >
                  Accept analytics
                </button>
                <button
                  type="button"
                  data-testid="clarity-reject-button"
                  onClick={onReject}
                  className="rounded-lg border border-white/15 bg-white/5 hover:bg-white/10 px-3.5 py-2 text-xs font-semibold text-neutral-200 transition-colors"
                >
                  Reject analytics
                </button>
                <button
                  type="button"
                  data-testid="clarity-banner-preferences-button"
                  onClick={() => setPreferencesOpen(true)}
                  className="rounded-lg px-2.5 py-2 text-xs font-medium text-neutral-400 hover:text-white underline underline-offset-2 transition-colors"
                >
                  Manage privacy preferences
                </button>
              </div>
            </div>
          </div>
        </aside>
      )}

      {/* Privacy preferences dialog (permanent access & consent withdrawal) */}
      {preferencesOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Privacy preferences"
          data-testid="clarity-preferences-dialog"
          className="fixed inset-0 z-[9995] flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm"
        >
          <div className="w-full max-w-md rounded-2xl border border-white/15 bg-[#0b0d12] p-5 text-neutral-100 shadow-2xl space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <ShieldCheck className="h-5 w-5 text-orange-400 shrink-0" />
                <div>
                  <h2 className="text-sm font-bold text-white">
                    Privacy Preferences — Public Analytics
                  </h2>
                  <p className="text-[11px] text-neutral-400 font-mono">
                    Policy {CLARITY_CONSENT_POLICY_VERSION}
                  </p>
                </div>
              </div>
              <button
                type="button"
                aria-label="Close privacy preferences"
                data-testid="clarity-close-preferences-button"
                onClick={() => setPreferencesOpen(false)}
                className="rounded-lg border border-white/10 bg-white/5 p-1.5 text-neutral-400 hover:text-white transition-colors"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="rounded-xl border border-white/10 bg-black/40 p-3 space-y-2 text-xs">
              <div className="flex items-center justify-between gap-2">
                <span className="text-neutral-400 font-medium">Current state</span>
                <span
                  data-testid="clarity-consent-status-badge"
                  className={`inline-flex items-center rounded-md border px-2 py-0.5 text-[11px] font-bold ${statusInfo.toneClass}`}
                >
                  {statusInfo.label}
                </span>
              </div>
              <p className="text-neutral-300 leading-relaxed">
                {statusInfo.detail}
              </p>
              {consentState.record?.timestamp && (
                <p className="text-[11px] text-neutral-500 font-mono">
                  Updated: {consentState.record.timestamp}
                </p>
              )}
              {sessionRevoked && consentState.status === "granted" && (
                <p className="text-[11px] text-amber-300">
                  Tracking remains blocked for the rest of this session after
                  revocation; reload the page to apply a new opt-in.
                </p>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2 pt-1">
              <button
                type="button"
                data-testid="clarity-dialog-accept-button"
                onClick={onAccept}
                disabled={!consentState.mechanismAvailable}
                className="rounded-lg bg-orange-500 hover:bg-orange-600 disabled:opacity-50 px-3.5 py-2 text-xs font-bold text-white transition-colors"
              >
                Accept analytics
              </button>
              <button
                type="button"
                data-testid="clarity-dialog-reject-button"
                onClick={onReject}
                disabled={!consentState.mechanismAvailable}
                className="rounded-lg border border-white/15 bg-white/5 hover:bg-white/10 disabled:opacity-50 px-3.5 py-2 text-xs font-semibold text-neutral-200 transition-colors"
              >
                Reject analytics
              </button>
              {canRevoke && (
                <button
                  type="button"
                  data-testid="clarity-revoke-button"
                  onClick={onRevoke}
                  className="rounded-lg border border-rose-500/40 bg-rose-500/15 hover:bg-rose-500/25 px-3.5 py-2 text-xs font-bold text-rose-200 transition-colors"
                >
                  Revoke consent
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default ClarityConsentBanner;
