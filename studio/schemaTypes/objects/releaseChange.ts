import { TagIcon } from "@sanity/icons/Tag";
import { defineField, defineType } from "sanity";

export const releaseChange = defineType({
  name: "releaseChange",
  type: "object",
  icon: TagIcon,
  fields: [
    defineField({
      name: "category",
      type: "string",
      options: {
        list: [
          { title: "Nouvelle fonctionnalité", value: "feature" },
          { title: "Amélioration", value: "improvement" },
          { title: "Correction", value: "fix" },
          { title: "Sécurité", value: "security" },
        ],
        layout: "radio",
      },
      validation: (rule) => rule.required(),
    }),
    defineField({
      name: "title",
      type: "string",
      validation: (rule) => rule.required().min(3).max(120),
    }),
    defineField({
      name: "description",
      type: "text",
      rows: 3,
      validation: (rule) => rule.required().min(5).max(1000),
    }),
  ],
  preview: {
    select: {
      title: "title",
      subtitle: "category",
    },
  },
});
