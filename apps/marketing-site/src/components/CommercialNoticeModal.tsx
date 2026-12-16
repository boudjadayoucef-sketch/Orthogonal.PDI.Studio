import React, { useEffect } from "react";
import {
  resolveMarketingNavigationContract,
  type MarketingNavigationEnvInput,
} from "../contracts/navigationContract";
import { NOTICE_MODAL_COPY, pickText } from "../i18n/translations";
import type { Language, NoticeTopic, SectionId } from "../i18n/types";

export interface CommercialNoticeModalProps {
  topic: NoticeTopic | null;
  language: Language;
  navigationEnv?: MarketingNavigationEnvInput;
  onClose: () => void;
  onNavigateSection: (sectionId: SectionId) => void;
}

export function CommercialNoticeModal({
  topic,
  language,
  navigationEnv,
  onClose,
  onNavigateSection,
}: CommercialNoticeModalProps): React.ReactElement | null {
  useEffect(() => {
    if (!topic || typeof document === "undefined") {
      return;
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        onClose();
      }
    };

    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [topic, onClose]);

  if (!topic) {
    return null;
  }

  const content = NOTICE_MODAL_COPY[topic];
  const closeText = language === "fr" ? "Fermer" : "Close";
  const navContract = resolveMarketingNavigationContract(navigationEnv);

  return (
    <div
      id="commercialNoticeModal"
      className="oe-modal-backdrop oe-open"
      role="dialog"
      aria-modal="true"
      aria-labelledby="commercialNoticeTitle"
      data-integration-phase={navContract.integrationPhase}
      data-integration-status={navContract.destinations.saasSignIn.status}
      onClick={(event) => {
        if (event.target === event.currentTarget) {
          onClose();
        }
      }}
    >
      <div className="oe-modal-box">
        <div className="oe-modal-header">
          <h3 id="commercialNoticeTitle">{pickText(content.title, language)}</h3>
          <button
            type="button"
            className="oe-modal-close"
            aria-label={closeText}
            onClick={onClose}
          >
            ✕
          </button>
        </div>

        <p className="oe-modal-desc">{pickText(content.body, language)}</p>

        <div className="oe-modal-actions">
          {content.targetSection && content.targetLabel ? (
            <a
              href={`#${content.targetSection}`}
              className="oe-modal-action-link"
              onClick={(event) => {
                event.preventDefault();
                const target = content.targetSection;
                onClose();
                if (target) {
                  onNavigateSection(target);
                }
              }}
            >
              {pickText(content.targetLabel, language)}
            </a>
          ) : null}
          <button
            type="button"
            className="oe-modal-action-secondary"
            onClick={onClose}
          >
            {closeText}
          </button>
        </div>
      </div>
    </div>
  );
}
