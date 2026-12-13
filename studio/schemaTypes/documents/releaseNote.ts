import { defineArrayMember, defineField, defineType } from "sanity";

export const releaseNote = defineType({
  name: "releaseNote",
  type: "document",
  fields: [
    defineField({
      name: "title",
      type: "string",
      validation: (rule) => rule.required().min(3).max(180),
    }),
    defineField({
      name: "version",
      type: "string",
      validation: (rule) => rule.required().max(40),
    }),
    defineField({
      name: "slug",
      type: "slug",
      options: { source: "title", maxLength: 120 },
      validation: (rule) =>
        rule.required().custom((value) => {
          const current = (value as { current?: unknown } | undefined)?.current;
          if (
            typeof current !== "string" ||
            current.length < 2 ||
            !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(current)
          ) {
            return "Le slug doit être en kebab-case minuscule (2 à 120 caractères).";
          }
          return true;
        }),
    }),
    defineField({
      name: "releaseDate",
      type: "date",
      description: "Date éditoriale de la version, au format date (sans heure).",
      validation: (rule) => rule.required(),
    }),
    defineField({
      name: "summary",
      type: "text",
      rows: 3,
      validation: (rule) => rule.required().min(10).max(500),
    }),
    defineField({
      name: "changes",
      type: "array",
      of: [defineArrayMember({ type: "releaseChange" })],
      validation: (rule) => rule.required().min(1),
    }),
    defineField({
      name: "status",
      type: "string",
      description:
        "Statut éditorial draft/published. Il ne remplace pas le workflow de publication natif des documents Sanity.",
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
  ],
  preview: {
    select: {
      title: "title",
      subtitle: "version",
    },
  },
});
