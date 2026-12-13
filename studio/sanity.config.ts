import { defineConfig } from "sanity";
import { structureTool } from "sanity/structure";
import { schemaTypes } from "./schemaTypes";

export default defineConfig({
  name: "orthogonal-pdi-studio-editorial",
  title: "Orthogonal PDI Studio Editorial",
  projectId: process.env.SANITY_STUDIO_PROJECT_ID ?? "4zzas5ls",
  dataset: process.env.SANITY_STUDIO_DATASET ?? "production",
  apiVersion: "2026-12-13",
  plugins: [structureTool()],
  schema: {
    types: schemaTypes,
  },
});
