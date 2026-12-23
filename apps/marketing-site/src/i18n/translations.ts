import type {
  AsmeStandardCard,
  BoqRow,
  ComparisonPoint,
  FaqItem,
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
  productTag: "Cloud Piping CAD",
  cadWindowUrl: "Orthogonal PD&I Workspace — ISO-LINE-042",
  boqExtractTitle: "LIVE MTO / BOQ EXTRACT — LINE GDE-03 [35]",
  boqStandardBadge: "ASME B31.3",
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
  { id: "faq", label: { en: "FAQ & Technical Answers", fr: "FAQ & Questions Techniques" } },
];

export const RAIL_SECTIONS: readonly { target: SectionId; label: LocalizedText }[] = [
  { target: "studio-live", label: { en: "Key Advantages", fr: "Avantages clés" } },
  { target: "suite-overview", label: { en: "PD&I Suite", fr: "Offre groupée PD&I" } },
  { target: "comparison", label: { en: "Deterministic CAD", fr: "CAO Déterministe" } },
  { target: "compliance", label: { en: "ASME Standards", fr: "Normes ASME" } },
  { target: "rd-roadmap", label: { en: "Vision PDI R&D", fr: "Vision PDI (R&D)" } },
  { target: "pricing", label: { en: "Pricing & Plans", fr: "Tarifs & Licences" } },
  { target: "faq", label: { en: "FAQ", fr: "Questions fréquentes" } },
];

export const HEADER_COPY = {
  languageSwitchAria: { en: "Language switch", fr: "Sélecteur de langue" },
  topNavAria: { en: "Primary navigation", fr: "Navigation principale" },
  requestDemo: { en: "Plans & Pricing", fr: "Offres & Tarifs" },
  sectionsPrefix: { en: "Sections :", fr: "Sections :" },
  mobileMenuToggle: { en: "Menu", fr: "Menu" },
  railTitle: { en: "Orthogonal P&DI Studio", fr: "Orthogonal P&DI Studio" },
  railToggleTitle: { en: "Collapse / Expand", fr: "Réduire / Étendre" },
  systemRequirements: { en: "System Requirements", fr: "Configuration requise" },
  compareProducts: { en: "Compare Products", fr: "Comparer les produits" },
  brandLogoAlt: {
    en: "OrthogonAI Engineering logo — publisher of Orthogonal PD&I Studio",
    fr: "Logo OrthogonAI Engineering — éditeur d'Orthogonal PD&I Studio",
  },
  productBadgeAlt: {
    en: "Orthogonal PD&I Studio ASME B31.3 isometric piping and P&ID CAD badge",
    fr: "Badge logiciel Orthogonal PD&I Studio tuyauterie isométrique et P&ID ASME B31.3",
  },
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
    en: "ASME B31.3 Isometric Piping & P&ID",
    fr: "la tuyauterie isométrique & P&ID ASME B31.3",
  },
  subtitle: {
    en: "Orthogonal PD&I Studio is a browser-based isometric piping and P&ID CAD software by OrthogonAI Engineering. Convert field sketches into ASME B31.3, B31.8, and B31.12 compliant isometric drawings, 3D piping models, and automated Bills of Quantities (BOQ)—with zero desktop installation and zero AI hallucinations.",
    fr: "Orthogonal PD&I Studio est un logiciel SaaS de tuyauterie isométrique et de schémas P&ID dans le navigateur, édité par OrthogonAI Engineering. Convertissez vos croquis terrain en plans isométriques conformes ASME B31.3, B31.8 et B31.12, modèles 3D et métrés automatisés (BOQ)—sans installation desktop et sans hallucination IA.",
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
    en: "Orthogonal PD&I Studio browser isometric piping and P&ID CAD editor showing ASME B31.3 DN80 and DN100 spools, weld numbers W27 to W60, and 45-degree dimensioning",
    fr: "Éditeur CAO de tuyauterie isométrique et P&ID Orthogonal PD&I Studio dans le navigateur montrant des tronçons DN80 et DN100 ASME B31.3, les repères de soudure W27 à W60 et la cotation à 45 degrés",
  },
  editorCaption: {
    en: "Isometric Editor with DN80/DN100 piping, weld tags (W27–W60), 45° angle calculation & equipment tag GDE-03 [35]",
    fr: "Éditeur isométrique avec tuyauteries DN80/DN100, repères soudures (W27–W60), cotation Δ45° et repère équipement GDE-03 [35]",
  },
  editorMeta: "Snap 0,25 • ASME B31.3",
  view3dAlt: {
    en: "Orthogonal PD&I Studio 3D spatial piping model with color-coded isometric spools, elevation axes, and concrete support pedestals",
    fr: "Modèle 3D spatial de tuyauterie Orthogonal PD&I Studio avec tronçons isométriques codés par couleur, axes d'élévation et massifs béton de supportage",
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
      en: "Orthogonal PD&I Studio ASME B31.3 isometric piping drafting workspace with DN80 and DN100 line tags, weld indexing W27 to W60, and P&ID equipment callout GDE-03",
      fr: "Espace de dessin isométrique tuyauterie ASME B31.3 dans Orthogonal PD&I Studio avec étiquettes DN80 et DN100, indexation soudures W27 à W60 et repère équipement P&ID GDE-03",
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
      en: "Orthogonal PD&I Studio WebGL 3D piping model showing elevation (+Z) and east (+X) spatial routing, pipe stanchions, and concrete foundation supports",
      fr: "Modèle 3D WebGL de tuyauterie Orthogonal PD&I Studio affichant le routage spatial Élévation (+Z) et Est (+X), les poteaux de supportage et les massifs béton",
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
  iconAlt: {
    en: "Orthogonal PD&I Studio isometric piping and P&ID engineering suite emblem",
    fr: "Emblème de la suite CAO tuyauterie isométrique et P&ID Orthogonal PD&I Studio",
  },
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
    en: "3D piping manifold, multi-line pipe rack, and structural support assembly rendered in Orthogonal PD&I Studio WebGL CAD engine",
    fr: "Collecteur de tuyauterie 3D, rack multi-lignes et ensemble de supportage rendus dans le moteur CAO WebGL d'Orthogonal PD&I Studio",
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
    en: "All plans open the SaaS authentication portal without automatic billing or checkout on this site.",
    fr: "Toutes les offres redirigent vers le portail d'authentification SaaS, sans paiement ni souscription automatique sur cette vitrine.",
  },
} as const;

export const PRICING_TIERS: readonly PricingTier[] = [
  {
    id: "student",
    name: { en: "Student", fr: "Student" },
    price: "$10",
    unit: "/ month",
    features: [
      {
        en: "Built for process & mechanical engineering students",
        fr: "Conçu pour les étudiants en génie des procédés & mécanique",
      },
      {
        en: "Browser 2D & ASME isometric piping drafting",
        fr: "Dessin 2D & isométrique ASME sur navigateur",
      },
      {
        en: "P&ID schematics & standard pipe catalogs",
        fr: "Schémas P&ID & catalogues standards de tubes",
      },
    ],
    ctaLabel: { en: "Get Started", fr: "Démarrer" },
  },
  {
    id: "starter",
    name: { en: "Starter", fr: "Starter" },
    price: "$20",
    unit: "/ month",
    features: [
      {
        en: "For independent engineers and piping drafters",
        fr: "Pour ingénieurs indépendants et projeteurs tuyauterie",
      },
      {
        en: "Browser isometric piping & P&ID drafting",
        fr: "Dessin isométrique tuyauterie & P&ID sur navigateur",
      },
      {
        en: "Automated BOQ / MTO CSV & PDF exports",
        fr: "Exports BOQ / MTO automatisés (CSV & PDF)",
      },
    ],
    ctaLabel: { en: "Get Started", fr: "Démarrer" },
  },
  {
    id: "pro",
    name: { en: "Pro • Recommended", fr: "Pro • Recommandé" },
    price: "$65",
    unit: "/ month",
    featured: true,
    features: [
      {
        en: "Full Sketch-to-ISO conversion",
        fr: "Conversion complète Sketch-to-ISO",
      },
      {
        en: "3D spatial piping & support modeling",
        fr: "Modélisation 3D spatiale tuyauterie & supports",
      },
      {
        en: "ASME B31.3, B31.8 & B31.12 validation",
        fr: "Validation ASME B31.3, B31.8 & B31.12",
      },
    ],
    ctaLabel: { en: "Choose Plan", fr: "Choisir l'offre" },
  },
  {
    id: "team",
    name: { en: "Team", fr: "Team" },
    price: "$149",
    unit: "/ month",
    features: [
      {
        en: "Multi-user project workspaces for engineering offices",
        fr: "Espaces projets multi-utilisateurs pour bureaux d'études",
      },
      {
        en: "Shared corporate BPU / Price Books & catalogs",
        fr: "Bordereaux de prix (BPU) et catalogues partagés",
      },
      {
        en: "Integrated tender BOQ & cost estimation",
        fr: "Chiffrage intégré des appels d'offres et métrés",
      },
    ],
    ctaLabel: { en: "Subscribe", fr: "Accéder au Studio" },
  },
  {
    id: "enterprise",
    name: { en: "EPC / Enterprise", fr: "EPC / Entreprise" },
    price: "Custom",
    features: [
      {
        en: "Dedicated multi-tenant isolation & security",
        fr: "Isolation multi-tenant dédiée & sécurité avancée",
      },
      {
        en: "Custom company normative libraries & ERP integration",
        fr: "Bibliothèques normatives sur mesure & intégration ERP",
      },
      {
        en: "Full audit trail & priority enterprise SLA",
        fr: "Journal d'audit complet & support SLA prioritaire",
      },
    ],
    ctaLabel: { en: "Access SaaS Portal", fr: "Accéder au Portail" },
  },
];

export const FAQ_COPY = {
  eyebrow: {
    en: "FREQUENTLY ASKED QUESTIONS",
    fr: "QUESTIONS FRÉQUENTES",
  },
  heading: {
    en: "Technical & Licensing FAQ — Orthogonal PD&I Studio",
    fr: "FAQ Technique & Licences — Orthogonal PD&I Studio",
  },
  subtitle: {
    en: "Factual answers on ASME piping compliance, browser-based execution, automated BOQ generation, Sketch-to-ISO workflows, and SaaS pricing.",
    fr: "Réponses factuelles sur la conformité ASME, le fonctionnement sur navigateur, la génération automatique de BOQ, le flux Sketch-to-ISO et les tarifs SaaS.",
  },
} as const;

// Note: English Q&As mirror index.html FAQPage JSON-LD verbatim for rich results & GEO consistency.
export const FAQ_ITEMS: readonly FaqItem[] = [
  {
    id: "what-is-orthogonal",
    question: {
      en: "What is Orthogonal PD&I Studio?",
      fr: "Qu'est-ce qu'Orthogonal PD&I Studio ?",
    },
    answer: {
      en: "Orthogonal PD&I Studio is a browser-based isometric piping and P&ID CAD software developed by OrthogonAI Engineering. It enables piping engineers, drafters, EPC consultancies, energy companies, and engineering students to create ASME-compliant isometric drawings, 3D piping models, and automated Bills of Quantities (BOQ) without installing desktop CAD software.",
      fr: "Orthogonal PD&I Studio est un logiciel SaaS de tuyauterie isométrique et de schémas P&ID fonctionnant directement dans le navigateur, édité par OrthogonAI Engineering. Il permet aux ingénieurs tuyauterie, projeteurs, bureaux d'études EPC, entreprises oil & gas / énergie et étudiants de produire des plans isométriques conformes ASME, des modèles 3D et des nomenclatures matériel (BOQ) sans installer de logiciel CAO desktop.",
    },
  },
  {
    id: "asme-standards",
    question: {
      en: "Which ASME piping standards does Orthogonal PD&I Studio support?",
      fr: "Quelles normes ASME de tuyauterie sont supportées ?",
    },
    answer: {
      en: "Orthogonal PD&I Studio enforces deterministic engineering validation for ASME B31.3 (Process Piping), ASME B31.8 (Gas Transmission and Distribution Piping Systems), and ASME B31.12 (Hydrogen Piping and Pipelines). Every engineering parameter carries audit-grade source traceability and flags unverified values instead of relying on probabilistic AI guesswork.",
      fr: "Orthogonal PD&I Studio intègre une validation déterministe conforme aux normes ASME B31.3 (tuyauterie de process), ASME B31.8 (transport et distribution de gaz) et ASME B31.12 (tuyauterie et pipelines hydrogène). Chaque paramètre bénéficie d'une traçabilité auditable et signale toute valeur non vérifiée sans recourir à l'approximation d'une IA probabiliste.",
    },
  },
  {
    id: "no-desktop-install",
    question: {
      en: "Do I need to install desktop CAD software or a dedicated GPU workstation?",
      fr: "Faut-il installer un logiciel CAO desktop ou disposer d'une station graphique GPU ?",
    },
    answer: {
      en: "No. Orthogonal PD&I Studio runs 100% directly inside modern web browsers—including Chrome, Edge, Firefox, and Safari—on Windows, macOS, Linux, and tablets. No local CAD installation, license server, or heavy workstation GPU is required.",
      fr: "Non. Orthogonal PD&I Studio fonctionne à 100 % directement dans les navigateurs web modernes (Chrome, Edge, Firefox, Safari) sur Windows, macOS, Linux et tablettes. Aucune installation locale, aucun serveur de licences et aucune station graphique dédiée ne sont nécessaires.",
    },
  },
  {
    id: "automated-boq",
    question: {
      en: "How does automatic BOQ and MTO generation work?",
      fr: "Comment fonctionne la génération automatique de nomenclature matériel (BOQ / MTO) ?",
    },
    answer: {
      en: "Every pipe spool, nominal diameter (such as DN80 or DN100), elbow, tee, valve, support pedestal, and butt weld joint placed in the isometric editor automatically updates your Bill of Quantities (BOQ / Material Take-Off) and weld log in real time. You can export verified material lists to CSV or PDF for rapid tender costing.",
      fr: "Chaque tronçon de tube, diamètre nominal (ex. DN80 ou DN100), coude, té, vanne, massif de supportage et point de soudure tracé dans l'éditeur isométrique met à jour automatiquement votre nomenclature matériel (BOQ / MTO) et votre cahier de soudage en temps réel, avec export CSV et PDF pour vos chiffrages d'appels d'offres.",
    },
  },
  {
    id: "sketch-to-iso",
    question: {
      en: "How does the Sketch-to-ISO workflow accelerate piping engineering?",
      fr: "Comment le workflow Sketch-to-ISO accélère-t-il les études de tuyauterie ?",
    },
    answer: {
      en: "The Sketch-to-ISO workflow converts field sketches and site measurements directly into oriented, topologically structured isometric drawings with intelligent grid snapping (Snap 0.25), automatic weld indexing, angle calculation, and one-click 3D spatial routing and support clearance review—cutting shop-drawing cycles from days to hours.",
      fr: "Le workflow Sketch-to-ISO convertit vos croquis terrain et relevés de cotes directement en plans isométriques orientés et topologiquement structurés, avec accrochage grille (Snap 0,25), numérotation automatique des soudures, calcul d'angles et vérification 3D des supports en un clic—réduisant vos délais d'atelier de plusieurs jours à quelques heures.",
    },
  },
  {
    id: "saas-pricing",
    question: {
      en: "What are the SaaS pricing plans for Orthogonal PD&I Studio?",
      fr: "Quels sont les tarifs des abonnements SaaS d'Orthogonal PD&I Studio ?",
    },
    answer: {
      en: "Orthogonal PD&I Studio offers five transparent SaaS plans: Student ($10/month) for process and mechanical engineering students, Starter ($20/month) for independent engineers and drafters needing browser isometric drafting and BOQ exports, Pro ($65/month) adding full Sketch-to-ISO conversion, 3D spatial modeling, and ASME B31.3, B31.8, and B31.12 validation, Team ($149/month) for collaborative engineering offices, and EPC / Enterprise (custom quote) for large industrial deployments.",
      fr: "Orthogonal PD&I Studio propose cinq formules SaaS transparentes : Student (10 $/mois) pour les étudiants en génie des procédés et mécanique, Starter (20 $/mois) pour les ingénieurs indépendants et projeteurs (tracé isométrique navigateur et exports BOQ), Pro (65 $/mois) incluant la conversion Sketch-to-ISO complète, la modélisation 3D spatiale et la validation ASME B31.3, B31.8 et B31.12, Team (149 $/mois) pour les bureaux d'études collaboratifs, et EPC / Entreprise (sur devis) pour les grands déploiements industriels.",
    },
  },
];

export const FOOTER_COPY = {
  brandTitle: "PD&I Studio",
  brandSubtitle: "Pipeline Design & Isometrics",
  brandDescription: {
    en: "Deterministic browser CAD platform for industrial piping engineering, isometric drafting, 3D modeling, and automated MTO/BOQ generation.",
    fr: "Plateforme CAO déterministe sur navigateur pour l'ingénierie de tuyauterie industrielle, le tracé isométrique, la modélisation 3D et la génération de métrés (MTO/BOQ).",
  },
  openStudioLabel: "Open Studio",
  copyright: {
    en: "© 2026 Orthogonal PD&I Studio. All rights reserved.",
    fr: "© 2026 Orthogonal PD&I Studio. Tous droits réservés.",
  },
  colProductHeading: { en: "PRODUCT", fr: "PRODUIT" },
  colProductLinks: [
    { target: "top" as SectionId, label: { en: "All Products", fr: "Tous les Produits" } },
    {
      target: "studio-live" as SectionId,
      label: { en: "3D Isometric Drafting", fr: "Dessin Isométrique 3D" },
    },
    {
      target: "rd-roadmap" as SectionId,
      label: { en: "Sketching & Shop Spooling", fr: "Croquis & Spooling Atelier" },
    },
    {
      target: "suite-overview" as SectionId,
      label: { en: "CAD & DXF Suite", fr: "Suite CAO & DXF" },
    },
    {
      target: "pricing" as SectionId,
      label: { en: "Pricing & Plans", fr: "Tarification & Offres" },
    },
  ],
  colContactLegalHeading: { en: "CONTACT & LEGAL", fr: "CONTACT & LÉGAL" },
  standardsAnchorLabel: {
    en: "Technical References & Standards",
    fr: "Références Techniques & Normes",
  },
  legalScopeNotice: {
    en: "Dedicated legal, contact, and billing pages are not hosted on this static marketing site. Account onboarding and subscription management take place inside the SaaS application.",
    fr: "Aucune page légale, de contact ou de paiement dédiée n'est hébergée sur ce site marketing statique. La gestion de compte et des abonnements s'effectue dans l'application SaaS.",
  },
  bottomScopeNote: {
    en: "Static Web Marketing Showcase — SaaS Application Hosted Independently",
    fr: "Vitrine Web Statique — Application SaaS hébergée séparément",
  },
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
  student: {
    title: {
      en: "Student Plan ($10 / month)",
      fr: "Offre Student (10 $ / mois)",
    },
    body: {
      en: "SaaS authentication handoff is currently disabled by environment configuration (VITE_SAAS_HANDOFF_ENABLED or VITE_SAAS_APP_URL). Enable a validated SaaS URL to connect this action.",
      fr: "Le raccordement vers l'authentification SaaS est actuellement désactivé par configuration (VITE_SAAS_HANDOFF_ENABLED ou VITE_SAAS_APP_URL). Activez une URL SaaS validée pour activer cet accès.",
    },
    targetSection: "studio-live",
    targetLabel: { en: "Review Studio Capabilities", fr: "Revoir les capacités du Studio" },
  },
  starter: {
    title: {
      en: "Starter Plan ($20 / month)",
      fr: "Offre Starter (20 $ / mois)",
    },
    body: {
      en: "SaaS authentication handoff is currently disabled by environment configuration (VITE_SAAS_HANDOFF_ENABLED or VITE_SAAS_APP_URL). Enable a validated SaaS URL to connect this action.",
      fr: "Le raccordement vers l'authentification SaaS est actuellement désactivé par configuration (VITE_SAAS_HANDOFF_ENABLED ou VITE_SAAS_APP_URL). Activez une URL SaaS validée pour activer cet accès.",
    },
    targetSection: "studio-live",
    targetLabel: { en: "Review Studio Capabilities", fr: "Revoir les capacités du Studio" },
  },
  pro: {
    title: {
      en: "Pro Plan ($65 / month)",
      fr: "Offre Pro (65 $ / mois)",
    },
    body: {
      en: "SaaS authentication handoff is currently disabled by environment configuration (VITE_SAAS_HANDOFF_ENABLED or VITE_SAAS_APP_URL). Explore the ASME deterministic specifications below in the meantime.",
      fr: "Le raccordement vers l'authentification SaaS est actuellement désactivé par configuration (VITE_SAAS_HANDOFF_ENABLED ou VITE_SAAS_APP_URL). Consultez les spécifications ASME ci-dessous.",
    },
    targetSection: "compliance",
    targetLabel: { en: "Inspect ASME Compliance", fr: "Consulter la conformité ASME" },
  },
  team: {
    title: {
      en: "Team Plan ($149 / month)",
      fr: "Offre Team (149 $ / mois)",
    },
    body: {
      en: "SaaS authentication handoff is currently disabled by environment configuration (VITE_SAAS_HANDOFF_ENABLED or VITE_SAAS_APP_URL). No payment or form submission runs on this static site.",
      fr: "Le raccordement vers l'authentification SaaS est actuellement désactivé par configuration (VITE_SAAS_HANDOFF_ENABLED ou VITE_SAAS_APP_URL). Aucun paiement ni formulaire n'est actif sur ce site statique.",
    },
    targetSection: "suite-overview",
    targetLabel: { en: "Review PD&I Suite", fr: "Découvrir la Suite PD&I" },
  },
  enterprise: {
    title: {
      en: "EPC / Enterprise (Custom Quote)",
      fr: "EPC / Entreprise (Sur devis)",
    },
    body: {
      en: "SaaS authentication handoff is currently disabled by environment configuration (VITE_SAAS_HANDOFF_ENABLED or VITE_SAAS_APP_URL).",
      fr: "Le raccordement vers l'authentification SaaS est actuellement désactivé par configuration (VITE_SAAS_HANDOFF_ENABLED ou VITE_SAAS_APP_URL).",
    },
    targetSection: "compliance",
    targetLabel: { en: "View Audit Evidence Model", fr: "Voir le modèle de preuve" },
  },
  "saas-unconfigured": {
    title: {
      en: "SaaS Portal Unavailable — Configuration Required",
      fr: "Portail SaaS indisponible — Configuration requise",
    },
    body: {
      en: "The SaaS entry link is disabled because VITE_SAAS_APP_URL or VITE_SAAS_HANDOFF_ENABLED is missing, placeholder, or invalid.",
      fr: "L'accès vers le Studio SaaS est désactivé car VITE_SAAS_APP_URL ou VITE_SAAS_HANDOFF_ENABLED est manquant, invalide ou en mode placeholder.",
    },
    targetSection: "pricing",
    targetLabel: { en: "View SaaS Plans", fr: "Voir les offres SaaS" },
  },
};

export function pickText(text: LocalizedText, lang: Language): string {
  return text[lang];
}

export function getDropdownLabel(sectionId: SectionId, lang: Language): string {
  const match = DROPDOWN_SECTIONS.find((item) => item.id === sectionId);
  return match ? match.label[lang] : DROPDOWN_SECTIONS[0].label[lang];
}
