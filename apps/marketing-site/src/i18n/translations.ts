import type {
  AsmeStandardCard,
  BoqRow,
  ComparisonPoint,
  Language,
  LocalizedText,
  NavItem,
  NoticeTopic,
  PricingTier,
  RoadmapCardItem,
  SectionId,
} from "./types";

export const DEFAULT_LANGUAGE: Language = "en";

export const SITE_META = {
  brandName: "OrthogonAI Engineering",
  productName: "Orthogonal PD&I Studio",
  productTag: "v4.8 Cloud CAD",
  cadWindowUrl: "app.orthogonalpdi.com / workspace / ISO-LINE-042",
  boqExtractTitle: "LIVE MTO / BOQ EXTRACT — LINE GDE-03 [35]",
  boqStandardBadge: "ASME B31.3",
  footerEngineVersion: "PD&I Engine v48.0",
} as const;

export const TOP_NAV_ITEMS: readonly NavItem[] = [
  { id: "studio-live", label: { en: "Studio in Action", fr: "Studio en Action" } },
  { id: "suite-overview", label: { en: "PD&I Suite", fr: "Suite PD&I" } },
  { id: "comparison", label: { en: "Why Deterministic", fr: "Pourquoi Déterministe" } },
  { id: "compliance", label: { en: "ASME Codes", fr: "Normes ASME" } },
  { id: "pricing", label: { en: "Pricing", fr: "Tarifs" } },
];

export const DROPDOWN_SECTIONS: readonly NavItem[] = [
  { id: "top", label: { en: "Overview & Viewport", fr: "Vue d'ensemble & Éditeur" } },
  {
    id: "studio-live",
    label: { en: "Studio in Action (Real UI)", fr: "Studio en Action (Captures Réelles)" },
  },
  {
    id: "suite-overview",
    label: { en: "Discover PD&I Suite", fr: "Découvrir la Suite PD&I" },
  },
  {
    id: "comparison",
    label: { en: "Deterministic Advantage", fr: "Avantage Déterministe" },
  },
  {
    id: "compliance",
    label: {
      en: "ASME B31.3 / B31.8 / B31.12",
      fr: "Conformité ASME B31.3 / B31.8 / B31.12",
    },
  },
  {
    id: "rd-roadmap",
    label: { en: "Vision PDI & Sketch Pro R&D", fr: "Vision PDI & Sketch Pro (R&D)" },
  },
  { id: "pricing", label: { en: "SaaS Plans & Pricing", fr: "Offres & Tarifs SaaS" } },
];

export const RAIL_SECTIONS: readonly { target: SectionId; label: LocalizedText }[] = [
  { target: "studio-live", label: { en: "Key Advantages", fr: "Avantages clés" } },
  { target: "suite-overview", label: { en: "PD&I Suite", fr: "Offre groupée PD&I" } },
  { target: "comparison", label: { en: "Deterministic CAD", fr: "CAO Déterministe" } },
  { target: "compliance", label: { en: "ASME Standards", fr: "Normes ASME" } },
  { target: "rd-roadmap", label: { en: "Vision PDI R&D", fr: "Vision PDI (R&D)" } },
  { target: "pricing", label: { en: "Pricing & Plans", fr: "Tarifs & Licences" } },
];

export const HEADER_COPY = {
  languageSwitchAria: { en: "Language switch", fr: "Sélecteur de langue" },
  topNavAria: { en: "Primary navigation", fr: "Navigation principale" },
  requestDemo: { en: "Request Demo", fr: "Demander une Démo" },
  sectionsPrefix: { en: "Sections :", fr: "Sections :" },
  mobileMenuToggle: { en: "Menu", fr: "Menu" },
  railTitle: { en: "Orthogonal P&DI Studio", fr: "Orthogonal P&DI Studio" },
  railToggleTitle: { en: "Collapse / Expand", fr: "Réduire / Étendre" },
  systemRequirements: { en: "System Requirements", fr: "Configuration requise" },
  compareProducts: { en: "Compare Products", fr: "Comparer les produits" },
} as const;

export const HERO_COPY = {
  eyebrow: {
    en: "ORTHOGONAL PD&I STUDIO — BROWSER CLOUD CAD",
    fr: "ORTHOGONAL PD&I STUDIO — CAO CLOUD SUR NAVIGATEUR",
  },
  titlePrefix: {
    en: "The Deterministic Cloud CAD for ",
    fr: "La CAO Cloud déterministe pour ",
  },
  titleHighlight: {
    en: "Piping Engineering",
    fr: "l'ingénierie de tuyauterie",
  },
  subtitle: {
    en: "Convert field sketches into ASME-compliant isometric drawings, 3D piping models, and automated BOQs directly in your browser. Zero installation. Zero AI hallucinations.",
    fr: "Convertissez vos croquis terrain en plans isométriques conformes ASME, modèles 3D de tuyauterie et métrés (BOQ) directement dans votre navigateur. Zéro installation. Zéro hallucination IA.",
  },
  primaryCta: {
    en: "Explore Real Interface",
    fr: "Explorer l'interface réelle",
  },
  secondaryCta: {
    en: "View SaaS Plans",
    fr: "Voir les offres SaaS",
  },
  tabEditor: {
    en: "2D/Iso Editor",
    fr: "Éditeur Iso",
  },
  tabView3d: {
    en: "3D Spatial View",
    fr: "Vue 3D & Supports",
  },
  liveCaptureLabel: {
    en: "Live Capture:",
    fr: "Capture réelle :",
  },
  editorAlt: {
    en: "Orthogonal PD&I Studio — Isometric Editor and Dimensioning",
    fr: "Orthogonal PD&I Studio — Éditeur Isométrique et Cotation",
  },
  editorCaption: {
    en: "Isometric Editor with DN80/DN100 piping, weld tags (W27–W60), 45° angle calculation & equipment tag GDE-03 [35]",
    fr: "Éditeur isométrique avec tuyauteries DN80/DN100, repères soudures (W27–W60), cotation Δ45° et repère équipement GDE-03 [35]",
  },
  editorMeta: "Snap 0,25 • ASME B31.3",
  view3dAlt: {
    en: "Orthogonal PD&I Studio — 3D View and Pipe Supports",
    fr: "Orthogonal PD&I Studio — Vue 3D et Supportage",
  },
  view3dCaption: {
    en: "3D Spatial Routing with Elevation (+Z), East (+X) axes, color-coded spool segments and concrete support pedestals",
    fr: "Routage 3D spatial avec axes Élévation (+Z), Est (+X), tronçons codés par couleur et massifs béton de supportage",
  },
  view3dMeta: "3D Orbit • Clearance Engine",
} as const;

export const STUDIO_LIVE_COPY = {
  eyebrow: {
    en: "PRODUCT WALKTHROUGH",
    fr: "APERÇU DU LOGICIEL EN ACTION",
  },
  heading: {
    en: "Built for Real Piping Engineering Workflows",
    fr: "Conçu pour les vrais flux d'ingénierie de tuyauterie",
  },
  subtitle: {
    en: "Every module in Orthogonal PD&I Studio connects field reality to shop deliverables—from topological isometric drafting to 3D support verification and automated Material Take-Offs.",
    fr: "Chaque module d'Orthogonal PD&I Studio relie la réalité du terrain aux livrables d'atelier : du tracé isométrique topologique à la vérification 3D des supports et au métré automatisé.",
  },
  row1: {
    stepNumber: "01",
    badge: {
      en: "Isometric Editor & Welding Traceability",
      fr: "Éditeur Isométrique & Traçabilité",
    },
    title: {
      en: "Draft, orient, and dimension piping lines with millimeter precision",
      fr: "Tracez, orientez et cotez vos lignes de tuyauterie au millimètre près",
    },
    description: {
      en: "Work directly in your browser with dedicated piping primitives (Node, Pipe, Elbow, Tee, Support, Dimensions) and intelligent grid snapping (Snap 0.25).",
      fr: "Travaillez directement dans votre navigateur avec des outils métiers dédiés (Nœud, Tube, Coude, Té, Support, Cotes) et un accrochage grille précis (Snap 0,25).",
    },
    bullets: [
      {
        en: "Automatic nominal diameter tagging (DN80, DN100) and segment lengths (e.g., 2862 mm, 1995 mm).",
        fr: "Étiquetage automatique des diamètres nominaux (DN80, DN100) et des longueurs de tronçons (ex. 2 862 mm, 1 995 mm).",
      },
      {
        en: "Full weld-point indexing (W27 to W60) and equipment/nozzle callouts (GDE-03 [35]).",
        fr: "Numérotation complète des points de soudure (W27 à W60) et repérage des équipements (GDE-03 [35]).",
      },
      {
        en: "Instant 15° incremental rotation, trihedron alignment, and one-click ISO sheet generation.",
        fr: "Rotation incrémentale à 15°, alignement trièdre et bascule en un clic vers la Planche ISO.",
      },
    ],
    imgAlt: {
      en: "Orthogonal PD&I Studio — Isometric Editor",
      fr: "Orthogonal PD&I Studio — Éditeur Isométrique",
    },
    caption: {
      en: "Orthogonal PD&I Studio — Isometric Drafting Workspace",
      fr: "Orthogonal PD&I Studio — Espace Éditeur Isométrique",
    },
    pill: "DN80 / DN100 • W27–W60",
  },
  row2: {
    stepNumber: "02",
    badge: {
      en: "3D Spatial Routing & Structural Supports",
      fr: "Modélisation 3D & Supportage",
    },
    title: {
      en: "Inspect 3D elevations, concrete pedestals, and pipe-rack clearances",
      fr: "Visualisez vos réseaux en 3D, vos massifs béton et vos dégagements",
    },
    description: {
      en: "Switch seamlessly from isometric drafting to interactive 3D orbit (ISO, TOP, FRONT, SIDE) to validate spatial routing, spool segmentation, and structural supports.",
      fr: "Passez instantanément de l'éditeur isométrique à l'orbite 3D interactive (ISO, TOP, FACE, CÔTÉ) pour valider les élévations (+Z), le découpage en spools et les supports.",
    },
    bullets: [
      {
        en: "Color-coded piping spools and directional reference axes (Elevation +Z, East +X).",
        fr: "Tronçons de tuyauterie différenciés par couleur avec repères d'orientation (Élévation +Z, Est +X).",
      },
      {
        en: "Integrated stanchion supports and concrete foundation pedestals for immediate clash review.",
        fr: "Intégration des poteaux de supportage et massifs béton pour contrôler les dégagements avant chantier.",
      },
      {
        en: "Smooth browser WebGL viewport with directional navigation pad—no dedicated GPU workstation required.",
        fr: "Navigation fluide sur navigateur web sans station graphique lourde ni installation locale.",
      },
    ],
    imgAlt: {
      en: "Orthogonal PD&I Studio — 3D Modeling and Pipe Supports",
      fr: "Orthogonal PD&I Studio — Modélisation 3D et Supports",
    },
    caption: {
      en: "Orthogonal PD&I Studio — 3D Spatial & Support View",
      fr: "Orthogonal PD&I Studio — Vue 3D Spatiale & Supportage",
    },
    pill: "ELEVATION (+Z) • EST (+X)",
  },
  row3: {
    stepNumber: "03",
    badge: {
      en: "Automated BOQ / MTO & Costing",
      fr: "Métré Automatisé (BOQ / MTO)",
    },
    title: {
      en: "Turn every drawn pipe, elbow, and weld into an instant tender BOQ",
      fr: "Transformez chaque tube, coude et soudure en un métré (BOQ) instantané",
    },
    description: {
      en: "Eliminate manual spreadsheet take-offs. Every component placed in the editor updates your Bill of Quantities, weld log, and ASME compliance status in real time.",
      fr: "Supprimez les relevés manuels sur Excel. Chaque élément tracé dans l'éditeur met à jour automatiquement votre nomenclature (MTO/BOQ), votre cahier de soudage et votre contrôle ASME.",
    },
    bullets: [
      {
        en: "Real-time linear meter aggregation by Nominal Diameter (DN80, DN100) and schedule.",
        fr: "Cumul automatique des longueurs linéaires par diamètre nominal (DN80, DN100) et série (Schedule).",
      },
      {
        en: "Direct link to BPU / Price Books for rapid EPC subcontractor quotation.",
        fr: "Liaison directe avec vos bordereaux de prix (BPU / Price Book) pour chiffrer vos appels d'offres en quelques minutes.",
      },
    ],
    tableHeaders: {
      component: { en: "Component / Item", fr: "Élément / Désignation" },
      spec: { en: "Spec / DN", fr: "Spéc. / DN" },
      qty: { en: "Qty / Length", fr: "Qté / Longueur" },
      ruleCheck: { en: "Rule Check", fr: "Contrôle" },
    },
    weldSummaryLabel: {
      en: "Butt Weld Log (W27 → W60)",
      fr: "Cahier de soudage (W27 → W60)",
    },
    weldSummaryQty: "12 Weld Joints",
    weldSummaryStatus: "READY",
    caption: {
      en: "Synchronized directly with Isometric Editor & 3D Model",
      fr: "Synchronisé en temps réel avec l'Éditeur Iso et le Modèle 3D",
    },
    pill: "Export CSV / PDF",
  },
} as const;

export const BOQ_ROWS: readonly BoqRow[] = [
  {
    component: "Seamless Pipe Carbon Steel",
    spec: "DN100 • SCH40",
    qty: "4 017 mm (2 spools)",
    status: "VERIFIED",
  },
  {
    component: "Seamless Pipe Carbon Steel",
    spec: "DN80 • SCH40",
    qty: "5 700 mm (3 spools)",
    status: "VERIFIED",
  },
  {
    component: "45° & 90° Long-Radius Elbows",
    spec: "DN80 / DN100",
    qty: "4 pcs (Δ45° = 3 110 mm)",
    status: "VERIFIED",
  },
  {
    component: "Gate Valve & Stanchion Supports",
    spec: "DN80 Class 300",
    qty: "1 Valve • 6 Pedestals",
    status: "VERIFIED",
  },
];

export const EDITORIAL_SUITE_COPY = {
  brandLabel: "Orthogonal Piping Design & Isometrics Suite",
  iconAlt: { en: "PD&I Icon", fr: "Icône PD&I" },
  heading: {
    en: "Discover Orthogonal PD&I Suite",
    fr: "Découvrir la Suite Orthogonal PD&I",
  },
  leadBold: {
    en: "Save up to 75% compared to fragmented legacy desktop CAD licenses.",
    fr: "Économisez jusqu'à 75 % par rapport aux licences CAO desktop traditionnelles fragmentées.",
  },
  description: {
    en: "Access an integrated suite of browser-based tools engineered to design piping lines, validate ASME compliance, model 3D skids, and generate accurate BOQs from any terminal.",
    fr: "Accédez à un jeu d'outils intégrés sur navigateur conçus pour tracer vos lignes de tuyauterie, valider la conformité ASME, modéliser vos skids 3D et générer vos métrés depuis n'importe quel terminal.",
  },
  includedTitle: {
    en: "Included Modules",
    fr: "Modules inclus",
  },
  modules: [
    { code: "SKT", colorClass: "oe-mod-skt" },
    { code: "ISO", colorClass: "oe-mod-iso" },
    { code: "3D", colorClass: "oe-mod-3d" },
    { code: "B31", colorClass: "oe-mod-b31" },
    { code: "BOQ", colorClass: "oe-mod-boq" },
  ],
  extraModule: {
    en: "+ Vision PDI (R&D)",
    fr: "+ Vision PDI (R&D)",
  },
  ctaLabel: {
    en: "Explore Plans & Capabilities",
    fr: "En savoir plus",
  },
  visualAlt: {
    en: "3D Piping Manifold & Support Assembly",
    fr: "Collecteur 3D et ensemble de supportage tuyauterie",
  },
  visualCredit: {
    en: "Rendered directly in Orthogonal PD&I Studio WebGL 3D Engine — Multi-line rack & foundation layout.",
    fr: "Rendu directement dans le moteur 3D WebGL d'Orthogonal PD&I Studio — Réseau multi-lignes et massifs de supportage.",
  },
} as const;

export const COMPARISON_COPY = {
  eyebrow: {
    en: "DETERMINISTIC ARCHITECTURE",
    fr: "ARCHITECTURE DÉTERMINISTE",
  },
  heading: {
    en: "Why Industrial Engineering Demands Determinism",
    fr: "Pourquoi l'ingénierie industrielle exige le déterminisme",
  },
  subtitle: {
    en: "Legacy desktop suites create cost and training bottlenecks. Generative AI tools guess safety-critical parameters. Orthogonal delivers auditable precision.",
    fr: "Les logiciels CAO classiques créent des goulets d'étranglement. L'IA générative improvise sur des paramètres critiques. Orthogonal garantit une précision traçable.",
  },
  oldTitle: {
    en: "The Legacy & Generic AI Way",
    fr: "L'approche classique & IA générative",
  },
  newTitle: {
    en: "The Orthogonal Engineering Way",
    fr: "La méthode Orthogonal Engineering",
  },
} as const;

export const COMPARISON_OLD_POINTS: readonly ComparisonPoint[] = [
  {
    title: {
      en: "Days of Manual Redrawing",
      fr: "Des jours de ressaisie manuelle",
    },
    description: {
      en: "Field sketches sit on desks before engineers manually recreate them in heavy desktop CAD.",
      fr: "Les croquis terrain s'accumulent avant d'être redessinés manuellement sur des stations CAO lourdes.",
    },
  },
  {
    title: {
      en: "Fragmented Spreadsheet Checks",
      fr: "Vérifications normatives sur Excel",
    },
    description: {
      en: "ASME thickness, material groups, and bend radii are checked manually across disconnected spreadsheets.",
      fr: "Les épaisseurs ASME, nuances matériaux et rayons de cintrage sont vérifiés manuellement sur des fichiers dispersés.",
    },
  },
  {
    title: {
      en: "Unacceptable AI Hallucinations",
      fr: "Hallucinations IA incompatibles avec la sécurité",
    },
    description: {
      en: "Probabilistic models invent pipe schedules and pressure ratings—creating severe safety liabilities.",
      fr: "Les modèles probabilistes inventent des séries de tubes ou limites de pression—un risque majeur sur lignes sous pression.",
    },
  },
];

export const COMPARISON_NEW_POINTS: readonly ComparisonPoint[] = [
  {
    title: {
      en: "Zero-Install Browser Studio",
      fr: "Studio 100 % navigateur sans installation",
    },
    description: {
      en: "Accessible from any laptop, workstation, or field tablet with instant cloud project synchronization.",
      fr: "Accessible depuis tout PC, ordinateur portable ou tablette terrain avec synchronisation cloud immédiate.",
    },
  },
  {
    title: {
      en: "Hardcoded ASME Normative Engine",
      fr: "Moteur normatif ASME déterministe intégré",
    },
    description: {
      en: "Deterministic rules for ASME B31.3, B31.8, and B31.12 flag any unverified value instead of guessing.",
      fr: "Règles déterministes pour ASME B31.3, B31.8 et B31.12 signalant toute valeur non vérifiée sans jamais deviner.",
    },
  },
  {
    title: {
      en: "Direct Site-to-BOQ Pipeline",
      fr: "Chaîne directe Croquis → Iso → 3D → BOQ",
    },
    description: {
      en: "Cuts quotation and shop-drawing cycles from days to hours for industrial SMEs and EPC subcontractors.",
      fr: "Réduit les cycles de chiffrage et de plans d'atelier de plusieurs jours à quelques heures.",
    },
  },
];

export const COMPLIANCE_COPY = {
  eyebrow: {
    en: "SAFETY & NORMATIVE TRACEABILITY",
    fr: "SÉCURITÉ & TRAÇABILITÉ NORMATIVE",
  },
  heading: {
    en: "Engineered for Safety-Critical Piping Standards",
    fr: "Conçu pour les environnements industriels critiques",
  },
  subtitle: {
    en: "Our deterministic validation engine enforces strict compliance across process, gas transmission, and hydrogen piping networks.",
    fr: "Notre moteur de validation déterministe applique une conformité stricte sur les réseaux process, gaz et hydrogène.",
  },
  evidenceTitle: {
    en: "AUDIT-GRADE EVIDENCE MODEL",
    fr: "MODÈLE DE PREUVE AUDITABLE",
  },
  evidenceText: {
    en: "Every engineering value is explicitly tagged: LICENSED_STANDARD, VERIFIED_INTERNAL_REFERENCE (with engineer sign-off), or MANUFACTURER_DATA. Unverified parameters remain flagged UNVERIFIED.",
    fr: "Chaque valeur d'ingénierie est étiquetée selon sa source : LICENSED_STANDARD, VERIFIED_INTERNAL_REFERENCE (validé par un ingénieur) ou MANUFACTURER_DATA. Toute donnée non vérifiée reste marquée UNVERIFIED.",
  },
  evidenceBadge: "ZERO GUESSWORK",
} as const;

export const ASME_CARDS: readonly AsmeStandardCard[] = [
  {
    code: "ASME B31.3",
    highlighted: true,
    title: {
      en: "Process Piping",
      fr: "Tuyauterie de Process",
    },
    description: {
      en: "Material grouping (Carbon Steel, Low Alloy, Stainless, Duplex, Nickel Alloy), wall thickness verification, and strict rejection of ambiguous legacy codes.",
      fr: "Groupes matériaux (Acier carbone, Faiblement allié, Inox, Duplex, Alliages Nickel), calcul d'épaisseur et blocage des codes ambigus.",
    },
  },
  {
    code: "ASME B31.8",
    highlighted: false,
    title: {
      en: "Gas Transmission & Distribution",
      fr: "Transport & Distribution de Gaz",
    },
    description: {
      en: "Location class factors, hoop stress limits, and design factor verification tailored for midstream gas gathering and distribution networks.",
      fr: "Facteurs de classe d'emplacement, limites de contrainte circonférentielle et vérification pour réseaux gaziers et stations de compression.",
    },
  },
  {
    code: "ASME B31.12",
    highlighted: true,
    title: {
      en: "Hydrogen Piping & Pipelines",
      fr: "Tuyauterie & Pipelines Hydrogène",
    },
    description: {
      en: "Material performance factors and hydrogen embrittlement safeguards preparing engineering teams for clean hydrogen infrastructure.",
      fr: "Facteurs de performance matériaux et garde-fous contre la fragilisation par l'hydrogène pour les infrastructures énergétiques propres.",
    },
  },
];

export const ROADMAP_COPY = {
  eyebrow: {
    en: "NEXT-GENERATION R&D PIPELINE",
    fr: "FEUILLE DE ROUTE R&D",
  },
  heading: {
    en: "Advancing Field-to-CAD Automation",
    fr: "Accélérer l'automatisation du terrain vers la CAO",
  },
  subtitle: {
    en: "Building upon our deterministic browser CAD foundation with computer vision and advanced field sketching.",
    fr: "En s'appuyant sur notre socle CAO déterministe avec la vision par ordinateur et le croquis terrain avancé.",
  },
} as const;

export const ROADMAP_CARDS: readonly RoadmapCardItem[] = [
  {
    pill: "R&D • Vision PDI",
    title: {
      en: "Vision PDI — Picture & Photo-to-Iso",
      fr: "Vision PDI — Conversion Photo vers Isométrique",
    },
    description: {
      en: "Computer-vision extraction translating site photographs of existing piping spools and annotated field sketches into structured topological graphs—validated deterministically by our ASME engine.",
      fr: "Extraction par vision par ordinateur convertissant les photos chantier de lignes existantes et croquis annotés en graphes topologiques structurés—validés ensuite de façon déterministe par notre moteur ASME.",
    },
  },
  {
    pill: "R&D • Sketch PDI Studio Pro",
    title: {
      en: "Sketch PDI Studio Pro & Automated 3D Routing",
      fr: "Sketch PDI Studio Pro & Routage 3D Automatique",
    },
    description: {
      en: "Touch-first field tablet sketching with intelligent OSNAP, automatic 3D elbow routing (P1 → P2), bending radius calculation (1.5D/3D/5D), and obstacle clearance checking.",
      fr: "Croquis tactile sur tablette chantier avec OSNAP intelligent, routage automatique 3D (P1 → P2), calcul des rayons de cintrage (1.5D/3D/5D) et contrôle des distances d'obstacles.",
    },
  },
];

export const PRICING_COPY = {
  eyebrow: {
    en: "TRANSPARENT B2B SAAS PRICING",
    fr: "TARIFICATION SAAS B2B TRANSPARENTE",
  },
  heading: {
    en: "Flexible Plans from Independent Engineers to EPC Teams",
    fr: "Des offres adaptées aux bureaux d'études et sous-traitants EPC",
  },
  subtitle: {
    en: "Start directly in your browser with predictable per-seat or team subscriptions.",
    fr: "Démarrez directement sur votre navigateur avec des abonnements mensuels ou annuels prévisibles.",
  },
  commercialNotice: {
    en: "Reference pricing preview — subject to final commercial validation prior to public launch.",
    fr: "Grille tarifaire de référence — validation commerciale requise avant publication publique.",
  },
} as const;

export const PRICING_TIERS: readonly PricingTier[] = [
  {
    id: "starter",
    name: { en: "Starter", fr: "Starter" },
    price: "€19–29",
    unit: "/ user / mo",
    features: [
      {
        en: "Browser 2D & Isometric drafting",
        fr: "Dessin 2D & Isométrique sur navigateur",
      },
      {
        en: "Standard pipe & valve catalogs",
        fr: "Catalogues standards tubes & vannes",
      },
      {
        en: "Basic MTO / BOQ CSV & PDF export",
        fr: "Export MTO / BOQ de base (CSV & PDF)",
      },
    ],
    ctaLabel: { en: "Get Started", fr: "Démarrer" },
  },
  {
    id: "pro",
    name: { en: "Pro • Recommended", fr: "Pro • Recommended" },
    price: "€49–79",
    unit: "/ user / mo",
    featured: true,
    features: [
      {
        en: "Full Sketch-to-Iso conversion",
        fr: "Conversion complète Croquis → Iso",
      },
      {
        en: "3D Piping & Skid spatial modeling",
        fr: "Modélisation 3D tuyauterie & skids",
      },
      {
        en: "ASME B31.3 / B31.8 / B31.12 validation",
        fr: "Validation ASME B31.3 / B31.8 / B31.12",
      },
    ],
    ctaLabel: { en: "Request Pro Access", fr: "Demander l'accès Pro" },
  },
  {
    id: "team",
    name: { en: "Team", fr: "Team" },
    price: "€129–249",
    unit: "/ team / mo",
    features: [
      {
        en: "Multi-user project workspaces",
        fr: "Espaces projets multi-utilisateurs",
      },
      {
        en: "Shared corporate BPU / Price Books",
        fr: "Bordereaux de prix (BPU) partagés",
      },
      {
        en: "Integrated tender cost estimation",
        fr: "Chiffrage intégré des appels d'offres",
      },
    ],
    ctaLabel: { en: "Contact Sales", fr: "Contacter l'équipe" },
  },
  {
    id: "enterprise",
    name: { en: "Enterprise", fr: "Enterprise" },
    price: "Custom",
    features: [
      {
        en: "Dedicated multi-tenant isolation",
        fr: "Isolation multi-tenant dédiée",
      },
      {
        en: "Custom company normative libraries",
        fr: "Bibliothèques normatives sur mesure",
      },
      {
        en: "Full audit trail & priority SLA",
        fr: "Journal d'audit complet & support SLA",
      },
    ],
    ctaLabel: { en: "Book Architecture Call", fr: "Planifier un échange" },
  },
];

export const FOOTER_COPY = {
  brandTitle: "PD&I Studio",
  brandSubtitle: "Pipeline Design & Isometrics",
  brandDescription: {
    en: "Industrial piping engineering platform compliant with ASME B31.3 / EN 13480. 3D modeling, shop spools, and weld logs.",
    fr: "Plateforme d'ingénierie tuyauterie industrielle aux normes ASME B31.3 / EN 13480. Modélisation 3D, spools de préfabrication et carnets de soudure.",
  },
  copyright: {
    en: "© copyright PD&I Studio 2026. All rights reserved.",
    fr: "© copyright PD&I Studio 2026. Tous droits réservés.",
  },
  colPagesHeading: { en: "PAGES", fr: "PAGES" },
  colPagesLinks: [
    { target: "top" as SectionId, label: { en: "All Products", fr: "Tous les Produits" } },
    {
      target: "studio-live" as SectionId,
      label: { en: "3D Isometric Drafting", fr: "Dessin Isométrique 3D" },
    },
    {
      target: "studio-live" as SectionId,
      label: { en: "Sketching & Shop Spooling", fr: "Croquis & Spooling Atelier" },
    },
    {
      target: "suite-overview" as SectionId,
      label: { en: "CAD & DXF Suite", fr: "Import CAO & DXF" },
    },
    {
      target: "pricing" as SectionId,
      label: { en: "Pricing & Plans", fr: "Tarification & Offres" },
    },
  ],
  colLegalHeading: { en: "LEGAL & STANDARDS", fr: "LÉGAL & NORMES" },
  legalActionLabel: {
    en: "Legal Notice & Privacy",
    fr: "Mentions Légales & Confidentialité",
  },
  standardsAnchorLabel: {
    en: "Technical References & ASME Standards",
    fr: "Références Techniques & Normes ASME",
  },
  paymentActionLabel: {
    en: "Payment Terms & Security",
    fr: "Modalités de Paiement & Sécurité",
  },
  gdprActionLabel: {
    en: "Data Protection (GDPR)",
    fr: "Protection des Données (RGPD)",
  },
  colAccountHeading: { en: "MY ACCOUNT", fr: "MON COMPTE" },
  signupActionLabel: {
    en: "Sign Up (30-Day Trial)",
    fr: "S'inscrire (Essai 30 Jours)",
  },
  signinActionLabel: {
    en: "User Sign In",
    fr: "Connexion Utilisateur",
  },
  resetPasswordActionLabel: {
    en: "Forgot Password",
    fr: "Mot de Passe Oublié",
  },
  gdprBadge: {
    en: "GDPR Compliant & SSL/TLS Encryption",
    fr: "Conforme RGPD & Chiffrement SSL/TLS",
  },
  bottomCompliance: {
    en: "GDPR & Law 18-07 Compliant",
    fr: "Conforme RGPD & Loi 18-07",
  },
  bottomEncryption: {
    en: "TLS 1.3 / AES-256 Encryption",
    fr: "Chiffrement TLS 1.3 / AES-256",
  },
  bottomStandards: {
    en: "ASME B31.3 / EN 13480 Standards",
    fr: "Normes ASME B31.3 / EN 13480",
  },
  bottomInfra: "Cloud SQL & Storage Sovereign",
} as const;

export const SYS_REQ_MODAL_COPY = {
  title: {
    en: "System Requirements — Zero Installation",
    fr: "Configuration Requise — Zéro Installation",
  },
  description: {
    en: "Orthogonal PD&I Studio runs 100% in modern web browsers with no local CAD installation or dedicated workstation GPU.",
    fr: "Orthogonal PD&I Studio fonctionne à 100 % dans les navigateurs web modernes sans installation locale ni station graphique dédiée.",
  },
  closeLabel: { en: "Close system requirements dialog", fr: "Fermer la fenêtre de configuration" },
  items: [
    {
      label: { en: "Browsers:", fr: "Navigateurs :" },
      value: {
        en: "Chrome 110+, Edge 110+, Firefox 115+, Safari 16+",
        fr: "Chrome 110+, Edge 110+, Firefox 115+, Safari 16+",
      },
    },
    {
      label: { en: "Devices:", fr: "Terminaux :" },
      value: {
        en: "Windows, macOS, Linux, iPadOS & Android Tablets",
        fr: "Windows, macOS, Linux, iPadOS & Tablettes Android",
      },
    },
    {
      label: { en: "Memory / RAM:", fr: "Mémoire / RAM :" },
      value: {
        en: "4 GB minimum (8 GB recommended for large 3D networks)",
        fr: "4 Go minimum (8 Go recommandés pour grands réseaux 3D)",
      },
    },
    {
      label: { en: "Network:", fr: "Réseau :" },
      value: {
        en: "Standard HTTPS connection with automatic local save",
        fr: "Connexion HTTPS standard avec sauvegarde locale automatique",
      },
    },
  ],
} as const;

export const NOTICE_MODAL_COPY: Record<
  NoticeTopic,
  { title: LocalizedText; body: LocalizedText; targetSection?: SectionId; targetLabel?: LocalizedText }
> = {
  starter: {
    title: {
      en: "Starter Plan (€19–29 / user / mo)",
      fr: "Offre Starter (€19–29 / user / mo)",
    },
    body: {
      en: "Starter commercial onboarding is not connected yet on this standalone marketing preview. Final pricing and workspace activation will be enabled after commercial validation and SaaS integration.",
      fr: "La souscription Starter n'est pas encore connectée sur cette vitrine autonome. Les tarifs définitifs et l'activation d'espace seront raccordés après validation commerciale et intégration SaaS.",
    },
    targetSection: "studio-live",
    targetLabel: { en: "Review Studio Capabilities", fr: "Revoir les capacités du Studio" },
  },
  pro: {
    title: {
      en: "Pro Plan (€49–79 / user / mo)",
      fr: "Offre Pro (€49–79 / user / mo)",
    },
    body: {
      en: "Pro plan provisioning is pending commercial approval and SaaS authentication wiring. Explore the ASME B31.3 / B31.8 / B31.12 deterministic verification specifications below in the meantime.",
      fr: "L'ouverture de l'offre Pro est en attente de validation commerciale et du raccordement d'authentification SaaS. Consultez les spécifications normatives ASME ci-dessous.",
    },
    targetSection: "compliance",
    targetLabel: { en: "Inspect ASME Compliance", fr: "Consulter la conformité ASME" },
  },
  team: {
    title: {
      en: "Team Plan (€129–249 / team / mo)",
      fr: "Offre Team (€129–249 / team / mo)",
    },
    body: {
      en: "No sales contact form or backend submission is active in this standalone marketing build. Multi-user team workspaces and shared BPU workflows will connect to the SaaS platform in the next release lot.",
      fr: "Aucun formulaire commercial ni API backend n'est actif dans ce lot marketing. Les espaces multi-utilisateurs et bordereaux BPU partagés seront raccordés lors du prochain lot.",
    },
    targetSection: "suite-overview",
    targetLabel: { en: "Review PD&I Suite", fr: "Découvrir la Suite PD&I" },
  },
  enterprise: {
    title: {
      en: "Enterprise Architecture (Custom)",
      fr: "Architecture Enterprise (Custom)",
    },
    body: {
      en: "Scheduling and enterprise inquiry endpoints are intentionally disabled in this standalone marketing module. Dedicated multi-tenant isolation details are governed by our architecture evidence model.",
      fr: "La prise de rendez-vous et les demandes Enterprise sont volontairement désactivées dans ce module marketing autonome. Les garanties d'isolation sont décrites dans la section conformité.",
    },
    targetSection: "compliance",
    targetLabel: { en: "View Audit Evidence Model", fr: "Voir le modèle de preuve" },
  },
  legal: {
    title: {
      en: "Legal Notice & Privacy — Preview Status",
      fr: "Mentions Légales & Confidentialité — État préliminaire",
    },
    body: {
      en: "Dedicated legal and privacy pages will be published alongside the public domain rollout. No analytics SDK or third-party tracking script is active on this standalone site.",
      fr: "Les pages légales et de confidentialité dédiées seront publiées lors du basculement sur domaine public. Aucun SDK analytique ni traceur tiers n'est activé sur ce site autonome.",
    },
  },
  payment: {
    title: {
      en: "Payment Terms & Security — Preview Status",
      fr: "Modalités de Paiement & Sécurité — État préliminaire",
    },
    body: {
      en: "No checkout or payment processing is active in this standalone marketing module. All billing flows remain isolated inside the main SaaS platform.",
      fr: "Aucun tunnel de paiement n'est actif dans ce module marketing autonome. Les flux de facturation restent isolés au sein de la plateforme SaaS principale.",
    },
  },
  gdpr: {
    title: {
      en: "Data Protection (GDPR)",
      fr: "Protection des Données (RGPD)",
    },
    body: {
      en: "This marketing preview stores zero personal data, sets no tracking cookies, and runs without external telemetry or third-party analytics.",
      fr: "Cette vitrine marketing ne collecte aucune donnée personnelle, ne dépose aucun cookie traceur et fonctionne sans télémétrie ni outil analytique tiers.",
    },
  },
  signup: {
    title: {
      en: "30-Day Trial Sign Up — Pending SaaS Link",
      fr: "Inscription Essai 30 Jours — Raccordement SaaS à venir",
    },
    body: {
      en: "Account registration is not enabled directly on this standalone marketing preview. SaaS authentication handoff will be wired in the integration release.",
      fr: "La création de compte n'est pas activée directement sur cette vitrine autonome. Le raccordement vers l'authentification SaaS sera effectué dans le lot d'intégration.",
    },
  },
  signin: {
    title: {
      en: "User Sign In — Pending SaaS Link",
      fr: "Connexion Utilisateur — Raccordement SaaS à venir",
    },
    body: {
      en: "Authentication remains strictly isolated inside the main SaaS application and is not exposed in this standalone marketing module.",
      fr: "L'authentification reste strictement isolée dans l'application SaaS principale et n'est pas exposée dans ce module marketing autonome.",
    },
  },
  "reset-password": {
    title: {
      en: "Password Recovery — Pending SaaS Link",
      fr: "Mot de Passe Oublié — Raccordement SaaS à venir",
    },
    body: {
      en: "Credential recovery workflows are handled exclusively by the authenticated SaaS portal and are not active on this public marketing module.",
      fr: "La réinitialisation de mot de passe est gérée exclusivement par le portail SaaS authentifié et n'est pas active sur ce module marketing public.",
    },
  },
};

export function pickText(text: LocalizedText, lang: Language): string {
  return text[lang];
}

export function getDropdownLabel(sectionId: SectionId, lang: Language): string {
  const match = DROPDOWN_SECTIONS.find((item) => item.id === sectionId);
  return match ? match.label[lang] : DROPDOWN_SECTIONS[0].label[lang];
}
