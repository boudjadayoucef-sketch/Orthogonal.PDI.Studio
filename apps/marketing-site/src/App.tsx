import React from "react";
import orthogonaiLogo from "./assets/orthogonai-logo.png";
import pdiBadge from "./assets/pdi-badge.jpg";
import isoEditorReal from "./assets/iso-editor-real.png";
import view3dSupports from "./assets/view3d-supports.jpg";

export const MARKETING_MODULE_META = {
  lot: "LP-02",
  status: "initialized",
  studioLiveBackground: "#FFFFFF",
  rootBackground: "#0A0D10",
} as const;

export function App(): React.ReactElement {
  return (
    <div className="oe-marketing-root" data-testid="oe-marketing-root">
      <div className="oe-lp02-shell">
        <header className="oe-lp02-header">
          <div className="oe-lp02-brand">
            <img
              src={orthogonaiLogo}
              alt="OrthogonAI Engineering"
              className="oe-lp02-logo"
            />
            <img
              src={pdiBadge}
              alt="Orthogonal PD&I Studio"
              className="oe-lp02-badge"
            />
          </div>
          <span className="oe-lp02-tag">
            Module autonome • Socle {MARKETING_MODULE_META.lot}
          </span>
        </header>

        <main>
          <section className="oe-lp02-card">
            <h1>Module marketing autonome initialisé</h1>
            <p>
              Socle technique indépendant préparé pour les lots LP-03+ sans
              couplage au cœur SaaS, à l&apos;authentification ou aux moteurs métier.
            </p>
          </section>

          <section
            id="studio-live"
            className="oe-lp02-card oe-studio-live-surface"
            aria-label="Vérification des captures extraites"
          >
            <p>
              Surface <code>#studio-live</code> initialisée sur fond blanc{" "}
              <code>{MARKETING_MODULE_META.studioLiveBackground}</code> avec assets
              extraits localement.
            </p>
            <div className="oe-lp02-preview-grid">
              <figure className="oe-lp02-preview-frame">
                <img
                  src={isoEditorReal}
                  alt="Capture Éditeur Isométrique"
                />
                <figcaption className="oe-lp02-caption">
                  iso-editor-real.png
                </figcaption>
              </figure>
              <figure className="oe-lp02-preview-frame">
                <img
                  src={view3dSupports}
                  alt="Capture Vue 3D et Supportage"
                />
                <figcaption className="oe-lp02-caption">
                  view3d-supports.jpg
                </figcaption>
              </figure>
            </div>
          </section>
        </main>
      </div>
    </div>
  );
}

export default App;
