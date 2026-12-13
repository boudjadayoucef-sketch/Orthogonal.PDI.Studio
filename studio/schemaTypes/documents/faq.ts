import { defineField, defineType } from "sanity";

export const faq = defineType({
  name: "faq",
  type: "document",
  fields: [
    defineField({
      name: "question",
      type: "string",
      validation: (rule) => rule.required().min(5).max(240),
    }),
    defineField({
      name: "answer",
      type: "text",
      rows: 5,
      validation: (rule) => rule.required().min(5).max(5000),
    }),
    defineField({
      name: "category",
      type: "string",
      options: {
        list: [
          { title: "Compte et accès", value: "account-access" },
          { title: "Projets", value: "projects" },
          { title: "Dessin et isométrie", value: "drawing-isometric" },
          { title: "Normes et routing", value: "standards-routing" },
          { title: "Documents", value: "documents" },
          { title: "Abonnement", value: "subscription" },
        ],
      },
      validation: (rule) => rule.required(),
    }),
    defineField({
      name: "sortOrder",
      type: "number",
      description:
        "Ordre d'affichage croissant dans une même catégorie. Les valeurs égales sont autorisées.",
      initialValue: 0,
      validation: (rule) => rule.required().integer().min(0),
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
      title: "question",
      subtitle: "category",
    },
  },
});
