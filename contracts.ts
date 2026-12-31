import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";
import {
  annotationRecordSchema,
  inspectedElementSchema,
  inspectResultSchema,
  viewportSchema,
} from "./annotations";

export const idSchema = z.string().min(1).max(160);
export const sessionIdSchema = z.string().uuid();

export const sessionSchema = z
  .object({
    id: sessionIdSchema,
    threadId: idSchema,
    hostId: idSchema,
    backend: z.enum(["desktop", "local"]),
    state: z.enum(["ready", "stopped", "closed"]),
    createdAt: z.number().int(),
    expiresAt: z.number().int(),
    tabId: idSchema.optional(),
  })
  .strict();
export type BrowserSession = z.infer<typeof sessionSchema>;

export const previewFrameSchema = z
  .object({
    sequence: z.number().int().positive(),
    mimeType: z.literal("image/jpeg"),
    data: z.string().min(1).max(700_000),
    width: z.number().positive(),
    height: z.number().positive(),
    url: z.string().max(2_000),
    title: z.string().max(300),
  })
  .strict();
export type PreviewFrame = z.infer<typeof previewFrameSchema>;

export const hostInfoSchema = z
  .object({
    id: idSchema,
    name: z.string(),
    status: z.string(),
  })
  .strict();
export type HostInfo = z.infer<typeof hostInfoSchema>;

export const rpcContract = defineRpcContract({
  status: {
    input: z.object({ threadId: idSchema }).strict(),
    output: z
      .object({
        hosts: z.array(hostInfoSchema),
        defaultHostId: idSchema.nullable(),
        sessions: z.array(sessionSchema),
        activeSession: sessionSchema.nullable(),
      })
      .strict(),
  },
  open: {
    input: z
      .object({
        threadId: idSchema,
        hostId: idSchema.optional(),
        url: z.string().max(2_000).optional(),
        viewport: z.enum(["mobile", "desktop"]).optional(),
      })
      .strict(),
    output: sessionSchema,
  },
  close: {
    input: z
      .object({
        threadId: idSchema,
        sessionId: sessionIdSchema,
      })
      .strict(),
    output: sessionSchema,
  },
  preview: {
    input: z
      .object({
        threadId: idSchema,
        sessionId: sessionIdSchema,
        afterSequence: z.number().int().nonnegative().default(0),
        size: z.enum(["thumbnail", "full"]).default("full"),
      })
      .strict(),
    output: z
      .object({
        session: sessionSchema,
        frame: previewFrameSchema.nullable(),
      })
      .strict(),
  },
  navigate: {
    input: z
      .object({
        threadId: idSchema,
        sessionId: sessionIdSchema,
        action: z.enum(["goto", "back", "forward", "reload"]),
        url: z.string().max(2_000).optional(),
      })
      .strict(),
    output: z
      .object({
        url: z.string(),
        title: z.string(),
      })
      .strict(),
  },
  interact: {
    input: z.discriminatedUnion("kind", [
      z
        .object({
          kind: z.literal("click"),
          threadId: idSchema,
          sessionId: sessionIdSchema,
          xRatio: z.number().min(0).max(1),
          yRatio: z.number().min(0).max(1),
        })
        .strict(),
      z
        .object({
          kind: z.literal("scroll"),
          threadId: idSchema,
          sessionId: sessionIdSchema,
          deltaY: z.number().min(-4000).max(4000),
          deltaX: z.number().min(-4000).max(4000).default(0),
          xRatio: z.number().min(0).max(1).default(0.5),
          yRatio: z.number().min(0).max(1).default(0.5),
        })
        .strict(),
      z
        .object({
          kind: z.literal("edit"),
          threadId: idSchema,
          sessionId: sessionIdSchema,
          text: z.string().max(2000),
          backspaces: z.number().int().min(0).max(2000),
        })
        .strict(),
      z
        .object({
          kind: z.literal("type"),
          threadId: idSchema,
          sessionId: sessionIdSchema,
          text: z.string().min(1).max(2_000),
          submit: z.boolean().default(false),
        })
        .strict(),
      z
        .object({
          kind: z.literal("key"),
          threadId: idSchema,
          sessionId: sessionIdSchema,
          key: z.enum([
            "Enter",
            "Backspace",
            "Escape",
            "Tab",
            "ArrowDown",
            "ArrowUp",
            "Space",
          ]),
        })
        .strict(),
      z
        .object({
          kind: z.literal("viewport"),
          threadId: idSchema,
          sessionId: sessionIdSchema,
          preset: z.enum(["mobile", "desktop"]),
        })
        .strict(),
    ]),
    output: z
      .object({
        ok: z.boolean(),
        url: z.string(),
        title: z.string(),
      })
      .strict(),
  },
  inspectPoint: {
    input: z
      .object({
        threadId: idSchema,
        sessionId: sessionIdSchema,
        xRatio: z.number().min(0).max(1),
        yRatio: z.number().min(0).max(1),
      })
      .strict(),
    output: inspectResultSchema,
  },
  listAnnotations: {
    input: z.object({ threadId: idSchema }).strict(),
    output: z
      .object({
        annotations: z.array(annotationRecordSchema),
      })
      .strict(),
  },
  saveAnnotation: {
    input: z
      .object({
        threadId: idSchema,
        sessionId: sessionIdSchema,
        comment: z.string().trim().min(1).max(4000),
        url: z.string().max(4096),
        title: z.string().max(1024),
        viewport: viewportSchema,
        point: z
          .object({
            xRatio: z.number().min(0).max(1),
            yRatio: z.number().min(0).max(1),
          })
          .strict(),
        element: inspectedElementSchema.nullable(),
        hasDrawing: z.boolean().default(false),
        snapshotDataUrl: z.string().max(1_500_000).optional(),
      })
      .strict(),
    output: annotationRecordSchema,
  },
  updateAnnotation: {
    input: z
      .object({
        id: z.string().min(1).max(64),
        comment: z.string().trim().min(1).max(4000),
      })
      .strict(),
    output: annotationRecordSchema,
  },
  deleteAnnotation: {
    input: z
      .object({
        threadId: idSchema,
        id: z.string().min(1).max(64),
      })
      .strict(),
    output: z.object({ deleted: z.boolean() }).strict(),
  },
  clearAnnotations: {
    input: z.object({ threadId: idSchema }).strict(),
    output: z.object({ cleared: z.number().int().nonnegative() }).strict(),
  },
});
