import { defineArrayMember, defineField, defineType } from "sanity";

export const helpArticle = defineType({
  name: "helpArticle",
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
      name: "category",
      type: "string",
      options: {
        list: [
          { title: "Démarrage", value: "getting-started" },
          { title: "Projets", value: "projects" },
          { title: "Dessin 2D", value: "drawing-2d" },
          { title: "Isométrie", value: "isometric" },
          { title: "Routing", value: "routing" },
          { title: "Normes", value: "standards" },
          { title: "Documents", value: "documents" },
          { title: "Compte et facturation", value: "account-billing" },
          { title: "Dépannage", value: "troubleshooting" },
        ],
      },
      validation: (rule) => rule.required(),
    }),
    defineField({
      name: "excerpt",
      type: "text",
      rows: 3,
      validation: (rule) => rule.required().min(10).max(400),
    }),
    defineField({
      name: "body",
      type: "array",
      description:
        "Corps Portable Text : paragraphes, titres H2/H3, citations, listes, décorateurs gras/italique/code et liens HTTP(S)/mailto.",
      of: [
        defineArrayMember({
          type: "block",
          styles: [
            { title: "Normal", value: "normal" },
            { title: "Titre 2", value: "h2" },
            { title: "Titre 3", value: "h3" },
            { title: "Citation", value: "blockquote" },
          ],
          lists: [
            { title: "Puces", value: "bullet" },
            { title: "Numérotée", value: "number" },
          ],
          marks: {
            decorators: [
              { title: "Gras", value: "strong" },
              { title: "Italique", value: "em" },
              { title: "Code", value: "code" },
            ],
            annotations: [
              {
                name: "link",
                type: "object",
                fields: [
                  defineField({
                    name: "href",
                    type: "url",
                    validation: (rule) =>
                      rule.required().uri({ scheme: ["http", "https", "mailto"] }),
                  }),
                ],
              },
            ],
          },
        }),
      ],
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
    defineField({
      name: "updatedAt",
      type: "datetime",
      description:
        "Date éditoriale facultative. La date technique de modification reste disponible via _updatedAt dans Sanity.",
    }),
  ],
  preview: {
    select: {
      title: "title",
      subtitle: "category",
    },
  },
});
