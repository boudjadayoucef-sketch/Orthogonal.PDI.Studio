import React, { useEffect } from "react";
import { SYS_REQ_MODAL_COPY, pickText } from "../i18n/translations";
import type { Language } from "../i18n/types";

export interface SystemRequirementsModalProps {
  open: boolean;
  language: Language;
  onClose: () => void;
}

export function SystemRequirementsModal({
  open,
  language,
  onClose,
}: SystemRequirementsModalProps): React.ReactElement | null {
  useEffect(() => {
    if (!open || typeof document === "undefined") {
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
  }, [open, onClose]);

  if (!open) {
    return null;
  }

  return (
    <div
      id="sysReqModal"
      className="oe-modal-backdrop oe-open"
      role="dialog"
      aria-modal="true"
      aria-labelledby="sysReqModalTitle"
      onClick={(event) => {
        if (event.target === event.currentTarget) {
          onClose();
        }
      }}
    >
      <div className="oe-modal-box">
        <div className="oe-modal-header">
          <h3 id="sysReqModalTitle">
            {pickText(SYS_REQ_MODAL_COPY.title, language)}
          </h3>
          <button
            type="button"
            className="oe-modal-close"
            aria-label={pickText(SYS_REQ_MODAL_COPY.closeLabel, language)}
            onClick={onClose}
          >
            ✕
          </button>
        </div>

        <p className="oe-modal-desc">
          {pickText(SYS_REQ_MODAL_COPY.description, language)}
        </p>

        <ul className="oe-modal-list">
          {SYS_REQ_MODAL_COPY.items.map((item) => (
            <li key={item.label.en}>
              <strong>• {pickText(item.label, language)}</strong>{" "}
              {pickText(item.value, language)}
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
