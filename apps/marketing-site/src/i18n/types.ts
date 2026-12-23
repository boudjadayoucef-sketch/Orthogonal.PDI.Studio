export type Language = "en" | "fr";

export type SectionId =
  | "top"
  | "studio-live"
  | "suite-overview"
  | "comparison"
  | "compliance"
  | "rd-roadmap"
  | "pricing"
  | "faq";

export type CadTabKey = "editor" | "view3d";

export type NoticeTopic =
  | "student"
  | "starter"
  | "pro"
  | "team"
  | "enterprise"
  | "saas-unconfigured";

export interface LocalizedText {
  en: string;
  fr: string;
}

export interface NavItem {
  id: SectionId;
  label: LocalizedText;
}

export interface FeatureBulletListItem {
  en: string;
  fr: string;
}

export interface BoqRow {
  component: string;
  spec: string;
  qty: string;
  status: string;
}

export interface ComparisonPoint {
  title: LocalizedText;
  description: LocalizedText;
}

export interface AsmeStandardCard {
  code: string;
  highlighted: boolean;
  title: LocalizedText;
  description: LocalizedText;
}

export interface RoadmapCardItem {
  pill: string;
  title: LocalizedText;
  description: LocalizedText;
}

export interface PricingTier {
  id: "student" | "starter" | "pro" | "team" | "enterprise";
  name: LocalizedText;
  price: string;
  unit?: string;
  featured?: boolean;
  features: LocalizedText[];
  ctaLabel: LocalizedText;
}

export interface FaqItem {
  id: string;
  question: LocalizedText;
  answer: LocalizedText;
}
