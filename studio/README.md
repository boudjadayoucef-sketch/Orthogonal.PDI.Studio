# Orthogonal PDI Studio — Editorial Studio

Standalone Sanity Studio. It is intentionally isolated under `studio/` and does
not participate in the root Vite/Express build or dependency graph.

## Configuration

- Sanity project: `4zzas5ls`
- Dataset: `production`
- Optional local overrides: `SANITY_STUDIO_PROJECT_ID` and
  `SANITY_STUDIO_DATASET`
- No API token or other secret belongs in this directory or in browser-exposed
  Studio configuration.

## Local commands

Run from this directory:

```sh
npm install
npm run dev
npm run check
npm run build
```

Schema deployment is a separate, explicit operation:

```sh
npm run schema:deploy
```

Do not run schema deployment as part of build, CI, or local validation.

## Registered editorial types

- `announcement`: application announcements aligned with the existing
  SA-04 public announcement contract.
- `releaseNote`: product release notes and categorized changes.
- `helpArticle`: help-center articles with Portable Text body content.
- `faq`: categorized frequently asked questions.
