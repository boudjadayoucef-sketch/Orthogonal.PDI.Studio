import { DocumentTextIcon } from "@sanity/icons/DocumentText";
import { defineField, defineType } from "sanity";

export const announcement = defineType({
  name: "announcement",
  type: "document",
  icon: DocumentTextIcon,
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
      validation: (rule) => rule.required(),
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
      description: "État éditorial applicatif. La publication Sanity reste contrôlée séparément par le workflow de documents.",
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
    }),
  ],
  preview: {
    select: {
      title: "title",
      subtitle: "tag",
    },
  },
});
