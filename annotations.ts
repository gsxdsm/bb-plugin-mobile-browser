import { z } from "zod";

export const ANNOTATION_MENTION_PROVIDER_ID = "mobile-annotation";
export const MOBILE_BROWSER_DIRECTIVE_ID = "mobile-browser";

export const rectSchema = z
  .object({
    x: z.number(),
    y: z.number(),
    width: z.number(),
    height: z.number(),
  })
  .strict();

export const viewportSchema = z
  .object({
    width: z.number().positive(),
    height: z.number().positive(),
  })
  .strict();

export const inspectedElementSchema = z
  .object({
    tagName: z.string().max(64),
    name: z.string().max(200),
    selector: z.string().max(2000),
    text: z.string().max(400),
    attributes: z.record(z.string(), z.string().max(400)),
    rect: rectSchema,
    styles: z.record(z.string(), z.string().max(400)),
  })
  .strict();
export type InspectedElement = z.infer<typeof inspectedElementSchema>;

export const inspectResultSchema = z
  .object({
    url: z.string().max(4096),
    title: z.string().max(1024),
    viewport: viewportSchema,
    point: z.object({ xRatio: z.number().min(0).max(1), yRatio: z.number().min(0).max(1) }).strict(),
    element: inspectedElementSchema.nullable(),
  })
  .strict();
export type InspectResult = z.infer<typeof inspectResultSchema>;

export const annotationRecordSchema = z
  .object({
    id: z.string().min(1).max(64),
    threadId: z.string().min(1).max(160),
    sessionId: z.string().min(1).max(160),
    number: z.number().int().positive(),
    comment: z.string().trim().min(1).max(4000),
    url: z.string().max(4096),
    title: z.string().max(1024),
    viewport: viewportSchema,
    point: z.object({ xRatio: z.number().min(0).max(1), yRatio: z.number().min(0).max(1) }).strict(),
    element: inspectedElementSchema.nullable(),
    hasDrawing: z.boolean().default(false),
    imagePath: z.string().max(1024).nullable().default(null),
    createdAt: z.number().int(),
  })
  .strict();
export type AnnotationRecord = z.infer<typeof annotationRecordSchema>;

export function annotationMentionLabel(annotation: {
  number: number;
  element: InspectedElement | null;
  hasDrawing?: boolean;
}): string {
  if (annotation.element) {
    return `${annotation.number}. ${annotation.element.name}`;
  }
  return annotation.hasDrawing
    ? `${annotation.number}. Sketch annotation`
    : `${annotation.number}. Page annotation`;
}

export function formatAnnotationContext(record: AnnotationRecord): string {
  const page =
    record.title.length > 0 ? `"${record.title}" (${record.url})` : record.url;
  const lines = [
    `# Mobile browser annotation ${record.number}`,
    "",
    `The user annotated ${page} from the Mobile Browser panel (session \`${record.sessionId}\`).`,
    "",
    "## Comment",
    "",
    record.comment,
    "",
  ];

  if (record.element) {
    lines.push(
      "## Selected element",
      "",
      `- Element: \`${record.element.name}\``,
      `- Selector: \`${record.element.selector}\``,
    );
    if (record.element.text.length > 0) {
      lines.push(`- Text: ${JSON.stringify(record.element.text)}`);
    }
    const attrs = Object.entries(record.element.attributes);
    if (attrs.length > 0) {
      lines.push(
        `- Attributes: ${attrs.map(([k, v]) => `${k}=${JSON.stringify(v)}`).join(", ")}`,
      );
    }
    const { rect, styles } = record.element;
    lines.push(
      `- Box: x=${Math.round(rect.x)}, y=${Math.round(rect.y)}, ${Math.round(rect.width)}×${Math.round(rect.height)}px in a ${Math.round(record.viewport.width)}×${Math.round(record.viewport.height)}px viewport`,
    );
    const styleEntries = Object.entries(styles);
    if (styleEntries.length > 0) {
      lines.push(
        "",
        "## Computed styles",
        "",
        ...styleEntries.map(([k, v]) => `- ${k}: ${v}`),
      );
    }
  } else {
    const px = Math.round(record.point.xRatio * record.viewport.width);
    const py = Math.round(record.point.yRatio * record.viewport.height);
    lines.push(
      "## Location",
      "",
      `- Point: (${px}, ${py}) in a ${Math.round(record.viewport.width)}×${Math.round(record.viewport.height)}px viewport`,
    );
  }

  if (record.hasDrawing) {
    lines.push(
      "",
      "## Visual markup",
      "",
      "An annotated screenshot showing the user's pin and/or freehand drawing on the page is attached with this mention.",
    );
  }

  return lines.join("\n");
}
