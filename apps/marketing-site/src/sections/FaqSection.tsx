import React, { useState } from "react";
import { FAQ_COPY, FAQ_ITEMS, pickText } from "../i18n/translations";
import type { Language } from "../i18n/types";

export interface FaqSectionProps {
  language: Language;
}

export function FaqSection({ language }: FaqSectionProps): React.ReactElement {
  const [openId, setOpenId] = useState<string | null>(FAQ_ITEMS[0]?.id ?? null);

  const toggleItem = (id: string) => {
    setOpenId((current) => (current === id ? null : id));
  };

  return (
    <section
      id="faq"
      className="oe-faq-section"
      aria-labelledby="oe-faq-heading"
    >
      <div className="oe-container">
        <div className="oe-section-heading-centered">
          <span className="oe-eyebrow-dark">
            {pickText(FAQ_COPY.eyebrow, language)}
          </span>
          <h2 id="oe-faq-heading">{pickText(FAQ_COPY.heading, language)}</h2>
          <p>{pickText(FAQ_COPY.subtitle, language)}</p>
        </div>

        <div className="oe-faq-list" data-testid="oe-faq-accordion">
          {FAQ_ITEMS.map((item) => {
            const isOpen = openId === item.id;
            const buttonId = `faq-trigger-${item.id}`;
            const panelId = `faq-panel-${item.id}`;

            return (
              <div
                key={item.id}
                className={`oe-faq-item${isOpen ? " oe-faq-open" : ""}`}
              >
                <h3 className="oe-faq-question-heading">
                  <button
                    type="button"
                    id={buttonId}
                    className="oe-faq-trigger"
                    aria-expanded={isOpen}
                    aria-controls={panelId}
                    onClick={() => toggleItem(item.id)}
                  >
                    <span>{pickText(item.question, language)}</span>
                    <span className="oe-faq-icon" aria-hidden="true">
                      {isOpen ? "−" : "+"}
                    </span>
                  </button>
                </h3>
                <div
                  id={panelId}
                  role="region"
                  aria-labelledby={buttonId}
                  hidden={!isOpen}
                  className="oe-faq-panel"
                >
                  <p>{pickText(item.answer, language)}</p>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
}
