import React from "react";
import {
  resolveMarketingNavigationContract,
  type MarketingNavigationEnvInput,
} from "../contracts/navigationContract";
import { PRICING_COPY, PRICING_TIERS, pickText } from "../i18n/translations";
import type { Language, NoticeTopic } from "../i18n/types";

export interface PricingSectionProps {
  language: Language;
  navigationEnv?: MarketingNavigationEnvInput;
  onOpenNotice: (topic: NoticeTopic) => void;
}

export function PricingSection({
  language,
  navigationEnv,
  onOpenNotice,
}: PricingSectionProps): React.ReactElement {
  const navContract = resolveMarketingNavigationContract(navigationEnv);
  const saasAuthHref = navContract.destinations.saasSignIn.href;

  return (
    <section id="pricing" className="oe-pricing-white-section">
      <div className="oe-container">
        <div className="oe-section-heading-centered">
          <span className="oe-eyebrow-dark">
            {pickText(PRICING_COPY.eyebrow, language)}
          </span>
          <h2>{pickText(PRICING_COPY.heading, language)}</h2>
          <p>{pickText(PRICING_COPY.subtitle, language)}</p>
        </div>

        <div className="oe-pricing-grid">
          {PRICING_TIERS.map((tier) => (
            <div
              key={tier.id}
              className={`oe-price-card${tier.featured ? " oe-featured" : ""}`}
            >
              <div>
                <h3 className="oe-tier-name">
                  {pickText(tier.name, language)}
                </h3>
                <div className="oe-tier-price">
                  {tier.price === "Custom" && language === "fr"
                    ? "Sur devis"
                    : tier.price}{" "}
                  {tier.unit ? (
                    <span className="oe-tier-unit">{tier.unit}</span>
                  ) : null}
                </div>
                <ul className="oe-tier-list">
                  {tier.features.map((feat) => (
                    <li key={feat.en}>{pickText(feat, language)}</li>
                  ))}
                </ul>
              </div>

              {saasAuthHref ? (
                <a
                  href={saasAuthHref}
                  className="oe-btn-tier"
                  data-pricing-cta={tier.id}
                >
                  {pickText(tier.ctaLabel, language)}
                </a>
              ) : (
                <button
                  type="button"
                  className="oe-btn-tier"
                  data-pricing-cta={tier.id}
                  onClick={() => onOpenNotice(tier.id)}
                >
                  {pickText(tier.ctaLabel, language)}
                </button>
              )}
            </div>
          ))}
        </div>

        <p className="oe-pricing-disclaimer">
          {pickText(PRICING_COPY.commercialNotice, language)}
        </p>
      </div>
    </section>
  );
}
