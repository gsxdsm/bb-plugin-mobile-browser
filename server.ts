import { randomUUID } from "node:crypto";
import { mkdir, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  cliCommand,
  defineCli,
  experimental_PluginRpcRefusal,
  type BbPluginApi,
  type JsonValue,
} from "@get-bb/plugin-sdk";
import { z } from "zod";
import {
  ANNOTATION_MENTION_PROVIDER_ID,
  annotationRecordSchema,
  formatAnnotationContext,
  inspectResultSchema,
  type AnnotationRecord,
} from "./annotations";
import {
  previewFrameSchema,
  rpcContract,
  sessionSchema,
  type BrowserSession,
} from "./contracts";
import {
  buildClickScript,
  buildEditScript,
  buildInspectPointScript,
  buildKeyScript,
  buildNavigateScript,
  buildScrollScript,
  buildTypeScript,
  buildViewportScript,
} from "./page-scripts";

export { rpcContract } from "./contracts";

const BROWSER_AUTOMATION_PLUGIN_ID = "browser-automation";
const ANNOTATION_KEY_PREFIX = "annotation:";
const THREAD_ANNOTATIONS_PREFIX = "thread-annotations:";
const MAX_ANNOTATIONS_PER_THREAD = 50;

const browserRunOutputSchema = z
  .object({
    text: z.string(),
    images: z.array(z.unknown()),
    exitCode: z.number().int(),
  })
  .strict();

const browserPreviewOutputSchema = z
  .object({
    session: sessionSchema,
    frame: previewFrameSchema.nullable(),
  })
  .strict();

const browserSessionsSchema = z.array(sessionSchema);

function parseJsonResult<T>(text: string, schema: z.ZodType<T>): T {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new Error(
      `Browser script returned invalid JSON: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  return schema.parse(parsed);
}

async function callBrowserAutomation<T>(
  bb: BbPluginApi,
  method: string,
  input: JsonValue,
  outputSchema: z.ZodType<T>,
): Promise<T> {
  return bb.sdk.plugins.callRpc({
    pluginId: BROWSER_AUTOMATION_PLUGIN_ID,
    method,
    input,
    outputSchema,
  });
}

async function runBrowserScript<T>(
  bb: BbPluginApi,
  threadId: string,
  sessionId: string,
  script: string,
  schema: z.ZodType<T>,
  timeoutMs = 25_000,
): Promise<T> {
  const output = await callBrowserAutomation(
    bb,
    "run",
    { threadId, sessionId, script, timeoutMs },
    browserRunOutputSchema,
  );
  if (output.exitCode !== 0) {
    throw new experimental_PluginRpcRefusal({
      code: "invalid",
      message: output.text.trim() || "Browser script failed",
    });
  }
  return parseJsonResult(output.text, schema);
}

async function readThreadAnnotationIds(
  bb: BbPluginApi,
  threadId: string,
): Promise<string[]> {
  const raw = await bb.storage.kv.get(`${THREAD_ANNOTATIONS_PREFIX}${threadId}`);
  const parsed = z.array(z.string()).safeParse(raw);
  return parsed.success ? parsed.data : [];
}

async function readThreadAnnotations(
  bb: BbPluginApi,
  threadId: string,
): Promise<AnnotationRecord[]> {
  const ids = await readThreadAnnotationIds(bb, threadId);
  const records: AnnotationRecord[] = [];
  for (const id of ids) {
    const raw = await bb.storage.kv.get(`${ANNOTATION_KEY_PREFIX}${id}`);
    const parsed = annotationRecordSchema.safeParse(raw);
    if (parsed.success) {
      records.push(parsed.data);
    }
  }
  return records.sort((a, b) => a.number - b.number);
}

async function saveSnapshotImage(
  bb: BbPluginApi,
  annotationId: string,
  dataUrl: string,
): Promise<string | null> {
  const match = /^data:image\/(jpeg|png);base64,([A-Za-z0-9+/=]+)$/.exec(
    dataUrl,
  );
  if (!match) return null;
  const ext = match[1] === "png" ? "png" : "jpg";
  const bytes = Buffer.from(match[2], "base64");
  if (bytes.byteLength === 0 || bytes.byteLength > 1_000_000) {
    return null;
  }
  const baseDir = await bb.storage.experimental_directory();
  const dir = path.join(baseDir, "annotations");
  await mkdir(dir, { recursive: true });
  const filePath = path.join(dir, `${annotationId}.${ext}`);
  await writeFile(filePath, bytes);
  return filePath;
}

async function removeSnapshotFile(filePath: string | null): Promise<void> {
  if (!filePath) return;
  try {
    await unlink(filePath);
  } catch {
    // Ignore missing files during cleanup
  }
}

async function resolveConnectedHosts(bb: BbPluginApi) {
  const hosts = await bb.sdk.hosts.list();
  const list = Array.isArray(hosts) ? hosts : [];
  return list
    .filter((h) => h.status === "connected")
    .map((h) => ({
      id: h.id,
      name: h.name,
      status: h.status,
    }));
}

async function resolveDefaultHostId(
  bb: BbPluginApi,
  threadId: string,
  connectedHosts: Array<{ id: string; name: string; status: string }>,
): Promise<string | null> {
  try {
    const thread = await bb.sdk.threads.get({ threadId });
    const envId = (thread as { environmentId?: string | null }).environmentId;
    if (envId) {
      const env = await bb.sdk.environments.get({ environmentId: envId });
      const envHostId = (env as { hostId?: string | null }).hostId;
      if (envHostId && connectedHosts.some((h) => h.id === envHostId)) {
        return envHostId;
      }
    }
  } catch {
    // Fall back to first connected host
  }
  return connectedHosts[0]?.id ?? null;
}

const navResultSchema = z
  .object({
    url: z.string(),
    title: z.string(),
  })
  .strict();

const interactResultSchema = z
  .object({
    ok: z.boolean(),
    url: z.string(),
    title: z.string(),
  })
  .strict();

export default function plugin(bb: BbPluginApi) {
  bb.ui.registerMentionProvider({
    id: ANNOTATION_MENTION_PROVIDER_ID,
    label: "Mobile browser annotations",
    search() {
      return [];
    },
    async resolve(itemId) {
      const raw = await bb.storage.kv.get(`${ANNOTATION_KEY_PREFIX}${itemId}`);
      const parsed = annotationRecordSchema.safeParse(raw);
      if (!parsed.success) {
        throw new Error("This mobile browser annotation is no longer available");
      }
      const record = parsed.data;
      return {
        context: formatAnnotationContext(record),
        ...(record.imagePath
          ? {
              experimental_images: [
                {
                  type: "localImage" as const,
                  path: record.imagePath,
                  context: `Annotated mobile browser screenshot for pin #${record.number}`,
                },
              ],
            }
          : {}),
      };
    },
  });

  bb.rpc.register(rpcContract, {
    async status({ threadId }) {
      const [hosts, sessions] = await Promise.all([
        resolveConnectedHosts(bb),
        callBrowserAutomation(bb, "list", { threadId }, browserSessionsSchema).catch(
          () => [] as BrowserSession[],
        ),
      ]);
      const defaultHostId = await resolveDefaultHostId(bb, threadId, hosts);
      const activeSession =
        sessions.find((s) => s.state === "ready" && s.backend === "local") ??
        null;
      return { hosts, defaultHostId, sessions, activeSession };
    },

    async open({ threadId, hostId, url, viewport }) {
      const hosts = await resolveConnectedHosts(bb);
      const targetHostId =
        hostId ?? (await resolveDefaultHostId(bb, threadId, hosts));
      if (!targetHostId) {
        throw new experimental_PluginRpcRefusal({
          code: "not_found",
          message: "No connected machine is available to run the browser.",
        });
      }
      const session = await callBrowserAutomation(
        bb,
        "open",
        {
          threadId,
          selection: { backend: "local", hostId: targetHostId },
        },
        sessionSchema,
      );
      if (viewport) {
        await runBrowserScript(
          bb,
          threadId,
          session.id,
          buildViewportScript(viewport),
          interactResultSchema,
        ).catch(() => undefined);
      }
      if (url && url.trim().length > 0) {
        await runBrowserScript(
          bb,
          threadId,
          session.id,
          buildNavigateScript("goto", url),
          navResultSchema,
        ).catch(() => undefined);
      }
      bb.realtime.publish("session-changed", { threadId, sessionId: session.id });
      return session;
    },

    async close({ threadId, sessionId }) {
      const closed = await callBrowserAutomation(
        bb,
        "close",
        { threadId, sessionId },
        sessionSchema,
      );
      bb.realtime.publish("session-changed", { threadId, sessionId: null });
      return closed;
    },

    async preview({ threadId, sessionId, afterSequence, size }) {
      return callBrowserAutomation(
        bb,
        "preview",
        { threadId, sessionId, afterSequence, size },
        browserPreviewOutputSchema,
      );
    },

    async navigate({ threadId, sessionId, action, url }) {
      return runBrowserScript(
        bb,
        threadId,
        sessionId,
        buildNavigateScript(action, url),
        navResultSchema,
      );
    },

    async interact(input) {
      let script: string;
      switch (input.kind) {
        case "click":
          script = buildClickScript(input.xRatio, input.yRatio);
          break;
        case "scroll":
          script = buildScrollScript(
            input.deltaX,
            input.deltaY,
            input.xRatio,
            input.yRatio,
          );
          break;
        case "edit":
          script = buildEditScript(input.text, input.backspaces);
          break;
        case "type":
          script = buildTypeScript(input.text, input.submit);
          break;
        case "key":
          script = buildKeyScript(input.key);
          break;
        case "viewport":
          script = buildViewportScript(input.preset);
          break;
      }
      return runBrowserScript(
        bb,
        input.threadId,
        input.sessionId,
        script,
        interactResultSchema,
      );
    },

    async inspectPoint({ threadId, sessionId, xRatio, yRatio }) {
      return runBrowserScript(
        bb,
        threadId,
        sessionId,
        buildInspectPointScript(xRatio, yRatio),
        inspectResultSchema,
      );
    },

    async listAnnotations({ threadId }) {
      const annotations = await readThreadAnnotations(bb, threadId);
      return { annotations };
    },

    async saveAnnotation(input) {
      const existing = await readThreadAnnotations(bb, input.threadId);
      if (existing.length >= MAX_ANNOTATIONS_PER_THREAD) {
        throw new experimental_PluginRpcRefusal({
          code: "invalid",
          message: `Maximum of ${MAX_ANNOTATIONS_PER_THREAD} annotations per thread reached. Clear old pins first.`,
        });
      }
      const nextNumber =
        existing.reduce((max, item) => Math.max(max, item.number), 0) + 1;
      const id = randomUUID().slice(0, 12);
      const imagePath = input.snapshotDataUrl
        ? await saveSnapshotImage(bb, id, input.snapshotDataUrl)
        : null;

      const record: AnnotationRecord = {
        id,
        threadId: input.threadId,
        sessionId: input.sessionId,
        number: nextNumber,
        comment: input.comment,
        url: input.url,
        title: input.title,
        viewport: input.viewport,
        point: input.point,
        element: input.element,
        hasDrawing: input.hasDrawing,
        imagePath,
        createdAt: Date.now(),
      };

      await bb.storage.kv.set(`${ANNOTATION_KEY_PREFIX}${id}`, record);
      const nextIds = [...existing.map((item) => item.id), id];
      await bb.storage.kv.set(
        `${THREAD_ANNOTATIONS_PREFIX}${input.threadId}`,
        nextIds,
      );
      bb.realtime.publish("annotations-changed", { threadId: input.threadId });
      return record;
    },

    async updateAnnotation({ id, comment }) {
      const raw = await bb.storage.kv.get(`${ANNOTATION_KEY_PREFIX}${id}`);
      const parsed = annotationRecordSchema.safeParse(raw);
      if (!parsed.success) {
        throw new experimental_PluginRpcRefusal({
          code: "not_found",
          message: "Annotation not found",
        });
      }
      const updated: AnnotationRecord = { ...parsed.data, comment };
      await bb.storage.kv.set(`${ANNOTATION_KEY_PREFIX}${id}`, updated);
      bb.realtime.publish("annotations-changed", {
        threadId: updated.threadId,
      });
      return updated;
    },

    async deleteAnnotation({ threadId, id }) {
      const raw = await bb.storage.kv.get(`${ANNOTATION_KEY_PREFIX}${id}`);
      const parsed = annotationRecordSchema.safeParse(raw);
      if (parsed.success) {
        await removeSnapshotFile(parsed.data.imagePath);
      }
      await bb.storage.kv.delete(`${ANNOTATION_KEY_PREFIX}${id}`);
      const ids = await readThreadAnnotationIds(bb, threadId);
      await bb.storage.kv.set(
        `${THREAD_ANNOTATIONS_PREFIX}${threadId}`,
        ids.filter((existingId) => existingId !== id),
      );
      bb.realtime.publish("annotations-changed", { threadId });
      return { deleted: true };
    },

    async clearAnnotations({ threadId }) {
      const existing = await readThreadAnnotations(bb, threadId);
      for (const item of existing) {
        await removeSnapshotFile(item.imagePath);
        await bb.storage.kv.delete(`${ANNOTATION_KEY_PREFIX}${item.id}`);
      }
      await bb.storage.kv.delete(`${THREAD_ANNOTATIONS_PREFIX}${threadId}`);
      bb.realtime.publish("annotations-changed", { threadId });
      return { cleared: existing.length };
    },
  });

  bb.cli.register(
    defineCli({
      name: "mobile-browser",
      summary: "Inspect and manage Mobile Browser sessions and annotations",
      commands: {
        status: cliCommand({
          summary: "Show active mobile browser sessions for a thread",
          options: {
            thread: {
              type: "string",
              description: "Thread ID (defaults to BB_THREAD_ID)",
            },
            json: {
              type: "boolean",
              description: "Print JSON output",
            },
          },
          async run({ options }) {
            const threadId = options.thread ?? process.env.BB_THREAD_ID ?? "";
            if (!threadId) {
              return {
                exitCode: 1,
                stderr: "Pass --thread <threadId> or run inside a bb thread.\n",
              };
            }
            const [hosts, sessions, annotations] = await Promise.all([
              resolveConnectedHosts(bb),
              callBrowserAutomation(
                bb,
                "list",
                { threadId },
                browserSessionsSchema,
              ).catch(() => [] as BrowserSession[]),
              readThreadAnnotations(bb, threadId),
            ]);
            const active =
              sessions.find(
                (s) => s.state === "ready" && s.backend === "local",
              ) ?? null;
            const payload = {
              threadId,
              activeSession: active,
              sessionCount: sessions.length,
              annotationCount: annotations.length,
              connectedHosts: hosts,
              directive: active
                ? `::mobile-browser{session="${active.id}"}`
                : null,
            };
            if (options.json) {
              return {
                exitCode: 0,
                stdout: `${JSON.stringify(payload, null, 2)}\n`,
              };
            }
            const lines = [
              `Thread: ${threadId}`,
              `Active session: ${active ? `${active.id} on ${active.hostId}` : "none"}`,
              `Annotations: ${annotations.length}`,
              ...(payload.directive ? [`Directive: ${payload.directive}`] : []),
            ];
            return { exitCode: 0, stdout: `${lines.join("\n")}\n` };
          },
        }),
      },
    }),
  );
}
