import { defineField, defineType } from "sanity";

export const announcement = defineType({
  name: "announcement",
  type: "document",
  fields: [
    defineField({
      name: "title",
      type: "string",
      validation: (rule) => rule.required().min(3).max(180),
    }),
    defineField({
      name: "slug",
      type: "slug",
      options: { source: "title", maxLength: 120 },
      validation: (rule) =>
        rule.required().custom((value) => {
          const current = (value as { current?: unknown } | undefined)?.current;
          if (typeof current !== "string" || current.length < 2) {
            return "Le slug doit contenir au moins 2 caractères.";
          }
          return /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(current)
            ? true
            : "Le slug doit être en minuscules, au format kebab-case.";
        }),
    }),
    defineField({
      name: "tag",
      type: "string",
      options: {
        list: [
          { title: "Feature", value: "feature" },
          { title: "Maintenance", value: "maintenance" },
          { title: "Information", value: "info" },
        ],
        layout: "radio",
      },
      initialValue: "info",
      validation: (rule) => rule.required(),
    }),
    defineField({
      name: "status",
      type: "string",
      description:
        "État éditorial applicatif (draft/published). La publication Sanity reste contrôlée séparément par le workflow de documents.",
      options: {
        list: [
          { title: "Brouillon", value: "draft" },
          { title: "Publié", value: "published" },
        ],
        layout: "radio",
      },
      initialValue: "draft",
      validation: (rule) => rule.required(),
    }),
    defineField({
      name: "content",
      type: "text",
      rows: 5,
      validation: (rule) => rule.required().min(10).max(10000),
    }),
    defineField({
      name: "author",
      type: "string",
      validation: (rule) => rule.max(100),
    }),
    defineField({
      name: "publishedAt",
      type: "datetime",
      description:
        "Date éditoriale facultative ; la publication effective reste déterminée par l'état de publication Sanity.",
    }),
  ],
  preview: {
    select: {
      title: "title",
      subtitle: "tag",
    },
  },
});
