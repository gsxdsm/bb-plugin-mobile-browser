import { claimPinches } from "@/lib/pinch-guard";
import { controlDrag, StagePointers } from "@/lib/stage-pointers";
import { LiveInput, removeLast } from "@/lib/live-input";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type PointerEvent as ReactPointerEvent,
  type WheelEvent as ReactWheelEvent,
} from "react";
import {
  experimental_usePluginId,
  experimental_useTabVisible,
  useComposer,
  useRealtime,
  useRpc,
  type ComposerDraftSnapshot,
} from "@get-bb/plugin-sdk/app";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import {
  ANNOTATION_MENTION_PROVIDER_ID,
  annotationMentionLabel,
  type AnnotationRecord,
  type InspectResult,
} from "../annotations";
import type {
  BrowserSession,
  HostInfo,
  PreviewFrame,
  rpcContract,
} from "../contracts";

type InteractionMode = "control" | "annotate" | "draw";
type StrokePoint = { x: number; y: number };
type Stroke = StrokePoint[];

const POLL_INTERVAL_MS = 450;

function withoutAnnotationMention(
  draft: ComposerDraftSnapshot,
  pluginId: string,
  annotationId: string,
): ComposerDraftSnapshot {
  const removed = draft.mentions
    .filter(
      (mention) =>
        mention.kind === "plugin" &&
        mention.pluginId === pluginId &&
        mention.provider === ANNOTATION_MENTION_PROVIDER_ID &&
        mention.id === annotationId,
    )
    .sort((a, b) => b.from - a.from);

  let next = draft;
  for (const match of removed) {
    const length = match.to - match.from;
    next = {
      ...next,
      text: next.text.slice(0, match.from) + next.text.slice(match.to),
      mentions: next.mentions
        .filter((m) => m !== match)
        .map((m) =>
          m.from >= match.to
            ? { ...m, from: m.from - length, to: m.to - length }
            : m,
        ),
    };
  }
  return next;
}

function compositeAnnotatedSnapshot(args: {
  img: HTMLImageElement | null;
  pin?: { xRatio: number; yRatio: number; number: number };
  highlightRect?: {
    x: number;
    y: number;
    width: number;
    height: number;
    viewportW: number;
    viewportH: number;
  } | null;
  strokes?: Stroke[];
}): string | undefined {
  const { img, pin, highlightRect, strokes } = args;
  if (!img || img.naturalWidth === 0 || img.naturalHeight === 0) {
    return undefined;
  }
  const maxW = 960;
  const scale = Math.min(1, maxW / img.naturalWidth);
  const w = Math.max(1, Math.round(img.naturalWidth * scale));
  const h = Math.max(1, Math.round(img.naturalHeight * scale));

  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  if (!ctx) return undefined;

  ctx.drawImage(img, 0, 0, w, h);

  if (highlightRect && highlightRect.viewportW > 0 && highlightRect.viewportH > 0) {
    const rx = (highlightRect.x / highlightRect.viewportW) * w;
    const ry = (highlightRect.y / highlightRect.viewportH) * h;
    const rw = (highlightRect.width / highlightRect.viewportW) * w;
    const rh = (highlightRect.height / highlightRect.viewportH) * h;
    ctx.save();
    ctx.fillStyle = "rgba(59, 130, 246, 0.18)";
    ctx.strokeStyle = "#3b82f6";
    ctx.lineWidth = 2.5;
    ctx.fillRect(rx, ry, rw, rh);
    ctx.strokeRect(rx, ry, rw, rh);
    ctx.restore();
  }

  if (strokes && strokes.length > 0) {
    ctx.save();
    ctx.strokeStyle = "#ef4444";
    ctx.lineWidth = Math.max(3, Math.round(w * 0.005));
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    for (const stroke of strokes) {
      if (stroke.length < 2) continue;
      ctx.beginPath();
      ctx.moveTo(stroke[0].x * w, stroke[0].y * h);
      for (let i = 1; i < stroke.length; i++) {
        ctx.lineTo(stroke[i].x * w, stroke[i].y * h);
      }
      ctx.stroke();
    }
    ctx.restore();
  }

  if (pin) {
    const px = pin.xRatio * w;
    const py = pin.yRatio * h;
    const r = Math.max(12, Math.round(w * 0.018));
    ctx.save();
    ctx.beginPath();
    ctx.arc(px, py, r, 0, Math.PI * 2);
    ctx.fillStyle = "#ef4444";
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = "#ffffff";
    ctx.stroke();
    ctx.fillStyle = "#ffffff";
    ctx.font = `bold ${Math.round(r * 1.1)}px sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(String(pin.number), px, py + 0.5);
    ctx.restore();
  }

  try {
    return canvas.toDataURL("image/jpeg", 0.78);
  } catch {
    return undefined;
  }
}

export function MobileBrowserPanel({
  threadId,
  params,
}: {
  threadId: string;
  params?: unknown;
}) {
  const requestedSessionId =
    typeof params === "object" &&
    params !== null &&
    "sessionId" in params &&
    typeof (params as { sessionId?: unknown }).sessionId === "string" &&
    (params as { sessionId: string }).sessionId.trim().length > 0
      ? (params as { sessionId: string }).sessionId.trim()
      : null;

  const rpc = useRpc<typeof rpcContract>();
  const composer = useComposer();
  const pluginId = experimental_usePluginId();
  const tabVisible = experimental_useTabVisible();

  const [hosts, setHosts] = useState<HostInfo[]>([]);
  const [selectedHostId, setSelectedHostId] = useState<string>("");
  const [session, setSession] = useState<BrowserSession | null>(null);
  const [loadingStatus, setLoadingStatus] = useState(true);
  const [opening, setOpening] = useState(false);

  const [frame, setFrame] = useState<PreviewFrame | null>(null);
  const [streamStatus, setStreamStatus] = useState<
    "idle" | "connecting" | "live" | "ended"
  >("idle");
  const [urlInput, setUrlInput] = useState("https://www.google.com");
  const [viewportPreset, setViewportPreset] = useState<"mobile" | "desktop">(
    "mobile",
  );
  const [mode, setMode] = useState<InteractionMode>("control");
  const [busyAction, setBusyAction] = useState(false);
  const [typeInput, setTypeInput] = useState("");
  const composing = useRef(false);
  const typingRef = useRef<HTMLInputElement>(null);
  const [live] = useState(
    () =>
      new LiveInput((error) => {
        setTypeInput("");
        toast.error(error instanceof Error ? error.message : "Typing failed");
      }),
  );

  useEffect(() => {
    setTypeInput("");
    composing.current = false;
    return () => live.reset();
  }, [live, threadId, session?.id]);

  const [ripple, setRipple] = useState<{
    x: number;
    y: number;
    key: number;
  } | null>(null);

  // Annotations state
  const [annotations, setAnnotations] = useState<AnnotationRecord[]>([]);
  const [pendingInspect, setPendingInspect] = useState<InspectResult | null>(
    null,
  );
  const [commentInput, setCommentInput] = useState("");
  const [savingPin, setSavingPin] = useState(false);
  const [editingPin, setEditingPin] = useState<AnnotationRecord | null>(null);
  const [editComment, setEditComment] = useState("");

  // Freehand drawing & gesture state (normalized 0..1 coordinates)
  const [strokes, setStrokes] = useState<Stroke[]>([]);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const isDrawingRef = useRef(false);
  const dragStartRef = useRef<{
    x: number;
    y: number;
    xRatio: number;
    yRatio: number;
    action: ReturnType<typeof controlDrag>;
    startPanX: number;
    startPanY: number;
  } | null>(null);
  const [pointers] = useState(() => new StagePointers());
  const pinchStartRef = useRef<{
    dist: number;
    midX: number;
    midY: number;
    zoom: number;
    panX: number;
    panY: number;
  } | null>(null);

  const resetGesture = useCallback(() => {
    pointers.reset();
    pinchStartRef.current = null;
    isDrawingRef.current = false;
    dragStartRef.current = null;
  }, [pointers]);

  useEffect(() => {
    window.addEventListener("blur", resetGesture);
    document.addEventListener("visibilitychange", resetGesture);
    return () => {
      resetGesture();
      window.removeEventListener("blur", resetGesture);
      document.removeEventListener("visibilitychange", resetGesture);
    };
  }, [resetGesture, session?.id, mode, tabVisible, Boolean(frame)]);

  const wheelTimerRef = useRef<number | null>(null);
  const wheelDeltaRef = useRef<{ dx: number; dy: number; xRatio: number; yRatio: number }>({
    dx: 0,
    dy: 0,
    xRatio: 0.5,
    yRatio: 0.5,
  });
  const rippleTimerRef = useRef<number | null>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const viewportBoxRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    claimPinches(
      window,
      () => (stageRef.current ? viewportBoxRef.current : null),
      controller.signal,
    );
    return () => controller.abort();
  }, []);
  const pollBumpRef = useRef(0);

  const clampPan = useCallback(
    (nextX: number, nextY: number, targetZoom: number) => {
      if (targetZoom <= 1.01) return { x: 0, y: 0 };
      const box = viewportBoxRef.current?.getBoundingClientRect();
      const width = stageRef.current?.offsetWidth;
      const maxX = box && width ? Math.max(0, (width * targetZoom - box.width) / 2) : 400;
      const maxY = box ? (box.height * (targetZoom - 1)) / 2 + 40 : 400;
      return {
        x: Math.max(-maxX, Math.min(maxX, nextX)),
        y: Math.max(-maxY, Math.min(maxY, nextY)),
      };
    },
    [],
  );

  const resetZoom = useCallback(() => {
    resetGesture();
    setZoom(1);
    setPan({ x: 0, y: 0 });
  }, [resetGesture]);

  const stepZoom = useCallback(
    (delta: number) => {
      setZoom((prev) => {
        const next = Math.max(1, Math.min(4, Math.round((prev + delta) * 10) / 10));
        if (next <= 1.01) {
          setPan({ x: 0, y: 0 });
          return 1;
        }
        setPan((curr) => clampPan(curr.x, curr.y, next));
        return next;
      });
    },
    [clampPan],
  );

  useEffect(() => {
    return () => {
      if (wheelTimerRef.current !== null) {
        window.clearTimeout(wheelTimerRef.current);
      }
      if (rippleTimerRef.current !== null) {
        window.clearTimeout(rippleTimerRef.current);
      }
    };
  }, []);

  const refreshStatus = useCallback(async () => {
    try {
      const res = await rpc.call("status", { threadId });
      setHosts(res.hosts);
      setSelectedHostId((prev) => prev || res.defaultHostId || "");
      const matched =
        (requestedSessionId
          ? res.sessions.find(
              (s) =>
                s.id === requestedSessionId &&
                s.state === "ready" &&
                s.backend === "local",
            )
          : null) ?? res.activeSession;
      setSession(matched);
      if (matched) {
        setStreamStatus((s) => (s === "idle" ? "connecting" : s));
      } else {
        setStreamStatus("idle");
        setFrame(null);
      }
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : "Failed to load browser status",
      );
    } finally {
      setLoadingStatus(false);
    }
  }, [requestedSessionId, rpc, threadId]);

  const refreshAnnotations = useCallback(async () => {
    try {
      const res = await rpc.call("listAnnotations", { threadId });
      setAnnotations(res.annotations);
    } catch {
      // ignore transient errors
    }
  }, [rpc, threadId]);

  useEffect(() => {
    void refreshStatus();
    void refreshAnnotations();
  }, [refreshStatus, refreshAnnotations]);

  useRealtime("session-changed", (payload: unknown) => {
    const p = payload as { threadId?: string } | null;
    if (p?.threadId === threadId) {
      void refreshStatus();
    }
  });

  useRealtime("annotations-changed", (payload: unknown) => {
    const p = payload as { threadId?: string } | null;
    if (p?.threadId === threadId) {
      void refreshAnnotations();
    }
  });

  // Live preview polling loop
  useEffect(() => {
    if (!session || session.state !== "ready" || !tabVisible) return;
    let cancelled = false;
    let timer: number | null = null;
    let afterSequence = 0;

    const poll = async () => {
      const started = Date.now();
      try {
        const res = await rpc.call("preview", {
          threadId,
          sessionId: session.id,
          afterSequence,
          size: "full",
        });
        if (cancelled) return;
        if (res.session.state !== "ready") {
          setStreamStatus("ended");
          setSession(null);
          return;
        }
        if (res.frame) {
          afterSequence = res.frame.sequence;
          setFrame(res.frame);
          setStreamStatus("live");
          if (res.frame.url && res.frame.url !== "about:blank") {
            setUrlInput((curr) =>
              document.activeElement?.getAttribute("data-mb-url") === "true"
                ? curr
                : res.frame!.url,
            );
          }
        }
      } catch {
        if (cancelled) return;
      }
      const elapsed = Date.now() - started;
      const delay = Math.max(80, POLL_INTERVAL_MS - elapsed);
      timer = window.setTimeout(() => void poll(), delay);
    };

    void poll();
    return () => {
      cancelled = true;
      if (timer !== null) window.clearTimeout(timer);
    };
  }, [rpc, session, tabVisible, threadId, pollBumpRef.current]);

  const handleOpenSession = async () => {
    setOpening(true);
    try {
      const trimmedUrl = urlInput.trim();
      const opened = await rpc.call("open", {
        threadId,
        ...(selectedHostId ? { hostId: selectedHostId } : {}),
        ...(trimmedUrl ? { url: trimmedUrl } : {}),
        viewport: viewportPreset,
      });
      setSession(opened);
      setStreamStatus("connecting");
      toast.success("Browser session started");
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : "Could not start browser",
      );
    } finally {
      setOpening(false);
    }
  };

  const handleCloseSession = async () => {
    if (!session) return;
    try {
      await rpc.call("close", { threadId, sessionId: session.id });
      setSession(null);
      setFrame(null);
      setStreamStatus("idle");
      setPendingInspect(null);
      setStrokes([]);
      toast.success("Browser session closed");
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : "Failed to close session",
      );
    }
  };

  const handleNavigate = async (
    action: "goto" | "back" | "forward" | "reload",
    url?: string,
  ) => {
    if (!session) return;
    setBusyAction(true);
    setPendingInspect(null);
    setStrokes([]);
    try {
      setTypeInput("");
      await live.enqueue(async () => {
        const res = await rpc.call("navigate", {
          threadId,
          sessionId: session.id,
          action,
          ...(url !== undefined ? { url } : {}),
        });
        if (res.url) setUrlInput(res.url);
      });
    } finally {
      setBusyAction(false);
    }
  };

  const handleUrlSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (!session) {
      void handleOpenSession();
      return;
    }
    void handleNavigate("goto", urlInput);
  };

  const handleToggleViewport = async () => {
    const next = viewportPreset === "mobile" ? "desktop" : "mobile";
    setViewportPreset(next);
    if (!session) return;
    setBusyAction(true);
    try {
      await rpc.call("interact", {
        kind: "viewport",
        threadId,
        sessionId: session.id,
        preset: next,
      });
      setPendingInspect(null);
      setStrokes([]);
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : "Viewport switch failed",
      );
    } finally {
      setBusyAction(false);
    }
  };

  const getNormalizedCoords = (
    e: ReactPointerEvent<HTMLDivElement>,
  ): { xRatio: number; yRatio: number } | null => {
    const el = stageRef.current;
    if (!el) return null;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    const xRatio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const yRatio = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));
    return { xRatio, yRatio };
  };

  const handleStagePointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!session || !frame) return;
    const coords = getNormalizedCoords(e);
    if (!coords) return;

    if (e.isPrimary) resetGesture();
    if (!pointers.down(e)) return;

    if (typeof e.currentTarget.setPointerCapture === "function") {
      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {
        // Ignore if pointer cannot be captured
      }
    }

    // Two-finger pinch-to-zoom takes priority over single-finger control/draw/pin
    const pts = pointers.pair;
    if (pts) {
      const dist = Math.max(1, Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y));
      const midX = (pts[0].x + pts[1].x) / 2;
      const midY = (pts[0].y + pts[1].y) / 2;
      pinchStartRef.current = {
        dist,
        midX,
        midY,
        zoom,
        panX: pan.x,
        panY: pan.y,
      };
      if (isDrawingRef.current) {
        isDrawingRef.current = false;
        setStrokes((prev) =>
          prev.length > 0 && prev[prev.length - 1].length <= 2
            ? prev.slice(0, -1)
            : prev,
        );
      }
      dragStartRef.current = null;
      return;
    }

    if (mode === "draw") {
      isDrawingRef.current = true;
      setStrokes((prev) => [...prev, [{ x: coords.xRatio, y: coords.yRatio }]]);
      return;
    }

    dragStartRef.current = {
      x: e.clientX,
      y: e.clientY,
      xRatio: coords.xRatio,
      yRatio: coords.yRatio,
      action: null,
      startPanX: pan.x,
      startPanY: pan.y,
    };
  };

  const handleStagePointerCancel = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (pointers.end(e.pointerId) !== "ignored") resetGesture();
  };

  const handleStagePointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!pointers.move(e)) return;
    const pts = pointers.pair;
    if (pts && pinchStartRef.current) {
      const dist = Math.max(1, Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y));
      const midX = (pts[0].x + pts[1].x) / 2;
      const midY = (pts[0].y + pts[1].y) / 2;
      const start = pinchStartRef.current;
      const rawZoom = start.zoom * (dist / start.dist);
      const nextZoom = Math.max(1, Math.min(4, rawZoom));
      if (nextZoom <= 1.02) {
        setZoom(1);
        setPan({ x: 0, y: 0 });
      } else {
        const nextPan = clampPan(
          start.panX + (midX - start.midX),
          start.panY + (midY - start.midY),
          nextZoom,
        );
        setZoom(nextZoom);
        setPan(nextPan);
      }
      return;
    }

    if (mode === "draw" && isDrawingRef.current) {
      const coords = getNormalizedCoords(e);
      if (!coords) return;
      setStrokes((prev) => {
        if (prev.length === 0) return prev;
        const copy = [...prev];
        const last = copy[copy.length - 1];
        copy[copy.length - 1] = [...last, { x: coords.xRatio, y: coords.yRatio }];
        return copy;
      });
      return;
    }

    const start = dragStartRef.current;
    if (mode === "control" && start) {
      const dx = e.clientX - start.x;
      const dy = e.clientY - start.y;
      start.action = controlDrag(start.action, zoom, dx, dy);
      if (start.action === "pan") {
        setPan(clampPan(start.startPanX + dx, start.startPanY, zoom));
      }
      return;
    }

    // When zoomed in during Pin mode, allow 1-finger drag to pan the zoomed view
    if (mode === "annotate" && zoom > 1.02 && dragStartRef.current) {
      const dx = e.clientX - dragStartRef.current.x;
      const dy = e.clientY - dragStartRef.current.y;
      if (Math.hypot(dx, dy) > 8) {
        setPan(
          clampPan(
            dragStartRef.current.startPanX + dx,
            dragStartRef.current.startPanY + dy,
            zoom,
          ),
        );
      }
    }
  };

  const handleStagePointerUp = async (e: ReactPointerEvent<HTMLDivElement>) => {
    const ended = pointers.end(e.pointerId);
    if (ended === "ignored") return;
    if (ended === "pinch") {
      resetGesture();
      return;
    }

    if (!session || !frame) return;

    if (mode === "draw") {
      isDrawingRef.current = false;
      return;
    }

    const start = dragStartRef.current;
    dragStartRef.current = null;
    if (!start) return;

    const dx = e.clientX - start.x;
    const dy = e.clientY - start.y;
    const dist = Math.hypot(dx, dy);

    // A short flick may deliver its first meaningful displacement on release.
    const action = mode === "control" ? controlDrag(start.action, zoom, dx, dy) : null;
    if (action === "pan") {
      setPan(clampPan(start.startPanX + dx, start.startPanY, zoom));
      return;
    }
    if (action === "scroll") {
      if (dist <= 14) return;
      setBusyAction(true);
      try {
        const scaleFactor = Math.max(1, zoom);
        await rpc.call("interact", {
          kind: "scroll",
          threadId,
          sessionId: session.id,
          deltaX: zoom > 1 ? 0 : Math.round((-dx * 1.8) / scaleFactor),
          deltaY: Math.round((-dy * 2.2) / scaleFactor),
          xRatio: start.xRatio,
          yRatio: start.yRatio,
        });
      } catch (error) {
        toast.error(error instanceof Error ? error.message : "Scroll failed");
      } finally {
        setBusyAction(false);
      }
      return;
    }

    // If user panned while zoomed in annotate mode, don't trigger element pin
    if (mode === "annotate" && zoom > 1.02 && dist > 10) {
      return;
    }

    const coords = getNormalizedCoords(e);
    if (!coords) return;

    if (mode === "control") {
      if (rippleTimerRef.current !== null) {
        window.clearTimeout(rippleTimerRef.current);
      }
      setRipple({
        x: coords.xRatio * 100,
        y: coords.yRatio * 100,
        key: Date.now(),
      });
      rippleTimerRef.current = window.setTimeout(() => {
        rippleTimerRef.current = null;
        setRipple(null);
      }, 360);
      setBusyAction(true);
      try {
        setTypeInput("");
        await live.enqueue(async () => {
          await rpc.call("interact", {
            kind: "click",
            threadId,
            sessionId: session.id,
            xRatio: coords.xRatio,
            yRatio: coords.yRatio,
          });
        });
      } finally {
        setBusyAction(false);
      }
      return;
    }

    if (mode === "annotate") {
      setBusyAction(true);
      try {
        const result = await rpc.call("inspectPoint", {
          threadId,
          sessionId: session.id,
          xRatio: coords.xRatio,
          yRatio: coords.yRatio,
        });
        setPendingInspect(result);
        setCommentInput("");
      } catch (error) {
        toast.error(
          error instanceof Error ? error.message : "Element inspection failed",
        );
      } finally {
        setBusyAction(false);
      }
    }
  };

  const handleStageWheel = (e: ReactWheelEvent<HTMLDivElement>) => {
    if (!session || !frame) return;
    // Trackpad pinch-to-zoom (ctrlKey + wheel)
    if (e.ctrlKey || e.metaKey) {
      e.preventDefault();
      stepZoom(e.deltaY < 0 ? 0.25 : -0.25);
      return;
    }
    if (mode !== "control") return;
    e.preventDefault();
    const el = stageRef.current;
    const rect = el?.getBoundingClientRect();
    const xRatio =
      rect && rect.width > 0
        ? Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width))
        : 0.5;
    const yRatio =
      rect && rect.height > 0
        ? Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height))
        : 0.5;
    wheelDeltaRef.current.dx += e.deltaX;
    wheelDeltaRef.current.dy += e.deltaY;
    wheelDeltaRef.current.xRatio = xRatio;
    wheelDeltaRef.current.yRatio = yRatio;
    if (wheelTimerRef.current === null) {
      wheelTimerRef.current = window.setTimeout(() => {
        wheelTimerRef.current = null;
        const { dx, dy, xRatio: rx, yRatio: ry } = wheelDeltaRef.current;
        wheelDeltaRef.current = { dx: 0, dy: 0, xRatio: 0.5, yRatio: 0.5 };
        if (Math.abs(dx) < 1 && Math.abs(dy) < 1) return;
        void rpc
          .call("interact", {
            kind: "scroll",
            threadId,
            sessionId: session.id,
            deltaX: Math.max(-4000, Math.min(4000, Math.round(dx))),
            deltaY: Math.max(-4000, Math.min(4000, Math.round(dy))),
            xRatio: rx,
            yRatio: ry,
          })
          .catch(() => undefined);
      }, 90);
    }
  };

  const changeText = (value: string) => {
    setTypeInput(value);
    if (!session || composing.current) return;
    live.change(value, (edit) =>
      rpc.call("interact", {
        kind: "edit",
        threadId,
        sessionId: session.id,
        ...edit,
      }),
    );
  };

  const sendKey = (key: "Enter" | "Backspace") => {
    if (!session || composing.current) return;
    setTypeInput("");
    void live.enqueue(() =>
      rpc.call("interact", {
        kind: "key",
        threadId,
        sessionId: session.id,
        key,
      }),
    );
  };

  // Some software keyboards emit beforeinput without a Backspace keydown.
  useEffect(() => {
    const input = typingRef.current;
    if (!input || !session) return;
    const onDelete = (event: InputEvent) => {
      if (
        !input.value &&
        event.inputType === "deleteContentBackward" &&
        !event.isComposing
      ) {
        event.preventDefault();
        sendKey("Backspace");
      }
    };
    input.addEventListener("beforeinput", onDelete);
    return () => input.removeEventListener("beforeinput", onDelete);
  }, [mode, session, threadId, rpc, live, loadingStatus]);

  const handleScrollButton = async (deltaY: number) => {
    if (!session) return;
    setBusyAction(true);
    try {
      await rpc.call("interact", {
        kind: "scroll",
        threadId,
        sessionId: session.id,
        deltaX: 0,
        deltaY,
        xRatio: 0.5,
        yRatio: 0.5,
      });
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Scroll failed");
    } finally {
      setBusyAction(false);
    }
  };

  const handleSavePin = async (e: FormEvent) => {
    e.preventDefault();
    if (!session || !frame || !commentInput.trim()) return;

    const isDraw = mode === "draw" && strokes.length > 0;
    const point = pendingInspect
      ? pendingInspect.point
      : isDraw && strokes[0]?.[0]
        ? { xRatio: strokes[0][0].x, yRatio: strokes[0][0].y }
        : { xRatio: 0.5, yRatio: 0.5 };

    const nextNumber =
      annotations.reduce((max, item) => Math.max(max, item.number), 0) + 1;

    const snapshotDataUrl = compositeAnnotatedSnapshot({
      img: imgRef.current,
      pin: { xRatio: point.xRatio, yRatio: point.yRatio, number: nextNumber },
      highlightRect: pendingInspect?.element
        ? {
            x: pendingInspect.element.rect.x,
            y: pendingInspect.element.rect.y,
            width: pendingInspect.element.rect.width,
            height: pendingInspect.element.rect.height,
            viewportW: pendingInspect.viewport.width,
            viewportH: pendingInspect.viewport.height,
          }
        : null,
      strokes: isDraw ? strokes : undefined,
    });

    setSavingPin(true);
    try {
      const saved = await rpc.call("saveAnnotation", {
        threadId,
        sessionId: session.id,
        comment: commentInput.trim(),
        url: pendingInspect?.url ?? frame.url,
        title: pendingInspect?.title ?? frame.title,
        viewport: pendingInspect?.viewport ?? {
          width: frame.width,
          height: frame.height,
        },
        point,
        element: pendingInspect?.element ?? null,
        hasDrawing: isDraw,
        ...(snapshotDataUrl !== undefined ? { snapshotDataUrl } : {}),
      });

      composer.insert(
        [
          composer.text.length === 0 || /\s$/.test(composer.text) ? "" : " ",
          {
            provider: ANNOTATION_MENTION_PROVIDER_ID,
            id: saved.id,
            label: annotationMentionLabel(saved),
          },
          " ",
        ],
        { at: "end" },
      );

      setAnnotations((prev) => [...prev, saved]);
      setPendingInspect(null);
      setStrokes([]);
      setCommentInput("");
      toast.success(`Added pin #${saved.number} to composer`);
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : "Failed to save annotation",
      );
    } finally {
      setSavingPin(false);
    }
  };

  const handleUpdatePin = async (e: FormEvent) => {
    e.preventDefault();
    if (!editingPin || !editComment.trim()) return;
    try {
      const updated = await rpc.call("updateAnnotation", {
        id: editingPin.id,
        comment: editComment.trim(),
      });
      setAnnotations((prev) =>
        prev.map((item) => (item.id === updated.id ? updated : item)),
      );
      setEditingPin(null);
      toast.success(`Updated pin #${updated.number}`);
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : "Failed to update pin",
      );
    }
  };

  const handleDeletePin = async (pin: AnnotationRecord) => {
    try {
      await rpc.call("deleteAnnotation", { threadId, id: pin.id });
      composer.replace((draft) =>
        withoutAnnotationMention(draft, pluginId, pin.id),
      );
      setAnnotations((prev) => prev.filter((item) => item.id !== pin.id));
      if (editingPin?.id === pin.id) setEditingPin(null);
      toast.success(`Removed pin #${pin.number}`);
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : "Failed to delete pin",
      );
    }
  };

  const handleClearPins = async () => {
    try {
      for (const pin of annotations) {
        composer.replace((draft) =>
          withoutAnnotationMention(draft, pluginId, pin.id),
        );
      }
      await rpc.call("clearAnnotations", { threadId });
      setAnnotations([]);
      setEditingPin(null);
      toast.success("Cleared browser pins");
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : "Failed to clear pins",
      );
    }
  };

  const handleSendToAgent = async () => {
    try {
      await composer.submit();
      toast.success("Sent annotations to agent");
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : "Could not send message",
      );
    }
  };

  if (loadingStatus) {
    return (
      <div className="flex h-full items-center justify-center p-6 text-sm text-muted-foreground">
        Loading mobile browser…
      </div>
    );
  }

  if (!session) {
    return (
      <div className="flex h-full flex-col justify-center gap-4 p-4">
        <div className="mx-auto flex w-full max-w-sm flex-col gap-4 rounded-xl border border-border bg-card p-5">
          <div className="flex items-center gap-2.5">
            <div className="flex size-9 items-center justify-center rounded-lg bg-primary/10 text-primary">
              <Icon name="Globe" className="size-5" />
            </div>
            <div>
              <h2 className="text-sm font-semibold text-foreground">
                Mobile Browser
              </h2>
              <p className="text-xs text-muted-foreground">
                Co-browse live with your agent, tap/type/scroll, and drop
                element or sketch pins into chat.
              </p>
            </div>
          </div>

          <form onSubmit={handleUrlSubmit} className="flex flex-col gap-3">
            <div className="flex flex-col gap-1.5">
              <label className="text-xs font-medium text-muted-foreground">
                Starting URL
              </label>
              <Input
                value={urlInput}
                onFocus={(e) => e.currentTarget.select()}
                onClick={(e) => e.currentTarget.select()}
                onChange={(e) => setUrlInput(e.target.value)}
                placeholder="https://example.com"
                inputMode="url"
                autoCapitalize="none"
                autoCorrect="off"
              />
            </div>

            {hosts.length > 0 ? (
              <div className="flex flex-col gap-1.5">
                <label className="text-xs font-medium text-muted-foreground">
                  Machine
                </label>
                <select
                  value={selectedHostId}
                  onChange={(e) => setSelectedHostId(e.target.value)}
                  className="h-9 rounded-md border border-input bg-background px-3 text-sm text-foreground"
                >
                  {hosts.map((host) => (
                    <option key={host.id} value={host.id}>
                      {host.name}
                    </option>
                  ))}
                </select>
              </div>
            ) : (
              <div className="rounded-md border border-destructive/40 bg-destructive/10 p-2.5 text-xs text-destructive">
                No connected machine found. Connect a Mac or host to launch a
                browser session.
              </div>
            )}

            <div className="flex items-center gap-2">
              <Button
                type="button"
                variant={viewportPreset === "mobile" ? "default" : "outline"}
                size="sm"
                className="flex-1"
                onClick={() => setViewportPreset("mobile")}
              >
                <Icon name="Smartphone" className="mr-1.5 size-3.5" />
                Mobile
              </Button>
              <Button
                type="button"
                variant={viewportPreset === "desktop" ? "default" : "outline"}
                size="sm"
                className="flex-1"
                onClick={() => setViewportPreset("desktop")}
              >
                <Icon name="Laptop" className="mr-1.5 size-3.5" />
                Desktop
              </Button>
            </div>

            <Button
              type="submit"
              disabled={opening || hosts.length === 0}
              className="w-full"
            >
              {opening ? "Starting browser…" : "Start live browser"}
            </Button>
          </form>
        </div>
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col bg-background">
      {/* Top browser navigation bar */}
      <div className="flex items-center gap-1 border-b border-border bg-card px-2 py-1.5">
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="size-8 shrink-0"
          aria-label="Back"
          disabled={busyAction}
          onClick={() => void handleNavigate("back")}
        >
          <Icon name="ChevronLeft" className="size-4" />
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="size-8 shrink-0"
          aria-label="Forward"
          disabled={busyAction}
          onClick={() => void handleNavigate("forward")}
        >
          <Icon name="ChevronRight" className="size-4" />
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="size-8 shrink-0"
          aria-label="Reload"
          disabled={busyAction}
          onClick={() => void handleNavigate("reload")}
        >
          <Icon name="RotateCcw" className="size-3.5" />
        </Button>

        <form onSubmit={handleUrlSubmit} className="flex min-w-0 flex-1 gap-1">
          <Input
            data-mb-url="true"
            value={urlInput}
            onFocus={(e) => e.currentTarget.select()}
            onClick={(e) => e.currentTarget.select()}
            onChange={(e) => setUrlInput(e.target.value)}
            placeholder="Enter URL…"
            inputMode="url"
            autoCapitalize="none"
            autoCorrect="off"
            className="h-8 min-w-0 flex-1 text-xs"
          />
        </form>

        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="size-8 shrink-0"
          aria-label={`Switch to ${viewportPreset === "mobile" ? "desktop" : "mobile"} viewport`}
          disabled={busyAction}
          onClick={() => void handleToggleViewport()}
        >
          <Icon
            name={viewportPreset === "mobile" ? "Smartphone" : "Laptop"}
            className="size-4"
          />
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="size-8 shrink-0 text-muted-foreground hover:text-destructive"
          aria-label="Close browser session"
          onClick={() => void handleCloseSession()}
        >
          <Icon name="X" className="size-4" />
        </Button>
      </div>

      {/* Mode switcher bar */}
      <div className="flex items-center justify-between gap-2 border-b border-border bg-muted/30 px-2 py-1.5">
        <div className="flex items-center gap-1">
          <Button
            type="button"
            size="sm"
            variant={mode === "control" ? "default" : "ghost"}
            className="h-7 px-2.5 text-xs"
            onClick={() => {
              setMode("control");
              setPendingInspect(null);
            }}
          >
            <Icon name="Globe" className="mr-1 size-3.5" />
            Control
          </Button>
          <Button
            type="button"
            size="sm"
            variant={mode === "annotate" ? "default" : "ghost"}
            className="h-7 px-2.5 text-xs"
            onClick={() => setMode("annotate")}
          >
            <Icon name="MessageSquarePlus" className="mr-1 size-3.5" />
            Pin
          </Button>
          <Button
            type="button"
            size="sm"
            variant={mode === "draw" ? "default" : "ghost"}
            className="h-7 px-2.5 text-xs"
            onClick={() => {
              setMode("draw");
              setPendingInspect(null);
            }}
          >
            <Icon name="Edit" className="mr-1 size-3.5" />
            Draw
          </Button>
        </div>

        <div className="flex items-center gap-1 text-xs text-muted-foreground">
          {zoom > 1.01 ? (
            <button
              type="button"
              onClick={resetZoom}
              className="rounded-full border border-border bg-background px-2 py-0.5 text-[11px] font-medium text-foreground hover:bg-accent"
              aria-label="Reset zoom"
            >
              {zoom.toFixed(1)}× ✕
            </button>
          ) : null}
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="size-6"
            aria-label="Zoom out"
            disabled={zoom <= 1}
            onClick={() => stepZoom(-0.4)}
          >
            <Icon name="ZoomOut" className="size-3.5" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="size-6"
            aria-label="Zoom in"
            disabled={zoom >= 4}
            onClick={() => stepZoom(0.4)}
          >
            <Icon name="ZoomIn" className="size-3.5" />
          </Button>
          <span
            className={cn(
              "ml-1 inline-block size-2 rounded-full",
              streamStatus === "live" ? "bg-emerald-500" : "bg-amber-500",
            )}
          />
          <span className="hidden sm:inline">
            {streamStatus === "live" ? "Live" : "Connecting…"}
          </span>
        </div>
      </div>

      {/* Interactive viewport canvas */}
      <div
        ref={viewportBoxRef}
        className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden bg-muted/20 p-2"
      >
        {frame ? (
          <div
            ref={stageRef}
            onPointerDown={handleStagePointerDown}
            onPointerMove={handleStagePointerMove}
            onPointerUp={(e) => void handleStagePointerUp(e)}
            onPointerCancel={handleStagePointerCancel}
            onLostPointerCapture={handleStagePointerCancel}
            onWheel={handleStageWheel}
            className={cn(
              "relative select-none touch-none overflow-hidden rounded-lg border border-border bg-background shadow-sm transition-transform duration-75 will-change-transform",
              mode === "control" && "cursor-pointer",
              mode === "annotate" && "cursor-crosshair",
              mode === "draw" && "cursor-crosshair",
            )}
            style={{
              aspectRatio: `${frame.width} / ${frame.height}`,
              maxHeight: "100%",
              maxWidth: "100%",
              width:
                frame.height > frame.width
                  ? `min(100%, calc(62dvh * ${frame.width / frame.height}))`
                  : "100%",
              transform: `translate3d(${pan.x}px, ${pan.y}px, 0) scale(${zoom})`,
              transformOrigin: "center center",
            }}
          >
            <img
              ref={imgRef}
              src={`data:${frame.mimeType};base64,${frame.data}`}
              alt={frame.title || "Live mobile browser"}
              draggable={false}
              className="pointer-events-none block size-full object-contain"
            />

            {/* Tap ripple feedback (one-shot, auto-cleared after 360ms) */}
            {ripple ? (
              <span
                key={ripple.key}
                className="pointer-events-none absolute -translate-x-1/2 -translate-y-1/2 size-6 rounded-full border-2 border-primary bg-primary/25 animate-ping [animation-iteration-count:1] [animation-duration:360ms]"
                style={{ left: `${ripple.x}%`, top: `${ripple.y}%` }}
              />
            ) : null}

            {/* Pending inspected element bounding box */}
            {pendingInspect?.element ? (
              <div
                className="pointer-events-none absolute border-2 border-primary bg-primary/15"
                style={{
                  left: `${(pendingInspect.element.rect.x / pendingInspect.viewport.width) * 100}%`,
                  top: `${(pendingInspect.element.rect.y / pendingInspect.viewport.height) * 100}%`,
                  width: `${(pendingInspect.element.rect.width / pendingInspect.viewport.width) * 100}%`,
                  height: `${(pendingInspect.element.rect.height / pendingInspect.viewport.height) * 100}%`,
                }}
              />
            ) : null}

            {/* Freehand drawing SVG overlay */}
            {strokes.length > 0 ? (
              <svg
                viewBox="0 0 1000 1000"
                preserveAspectRatio="none"
                className="pointer-events-none absolute inset-0 size-full"
              >
                {strokes.map((stroke, idx) => (
                  <polyline
                    key={idx}
                    fill="none"
                    stroke="#ef4444"
                    strokeWidth="6"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    points={stroke
                      .map((pt) => `${Math.round(pt.x * 1000)},${Math.round(pt.y * 1000)}`)
                      .join(" ")}
                  />
                ))}
              </svg>
            ) : null}

            {/* Saved annotation pins */}
            {annotations.map((pin) => (
              <button
                key={pin.id}
                type="button"
                aria-label={`Pin ${pin.number}: ${pin.comment}`}
                onPointerDown={(e) => e.stopPropagation()}
                onPointerUp={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation();
                  setEditingPin(pin);
                  setEditComment(pin.comment);
                }}
                className="absolute flex size-6 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border-2 border-background bg-destructive text-[11px] font-bold text-destructive-foreground shadow"
                style={{
                  left: `${pin.point.xRatio * 100}%`,
                  top: `${pin.point.yRatio * 100}%`,
                }}
              >
                {pin.number}
              </button>
            ))}
          </div>
        ) : (
          <div className="text-xs text-muted-foreground">
            Connecting to live browser…
          </div>
        )}
      </div>

      {/* Pending annotation / drawing comment composer */}
      {(pendingInspect !== null || (mode === "draw" && strokes.length > 0)) ? (
        <form
          onSubmit={(e) => void handleSavePin(e)}
          className="flex flex-col gap-2 border-t border-border bg-card p-2.5"
        >
          <div className="flex items-center justify-between gap-2 text-xs">
            <span className="truncate font-medium text-foreground">
              {pendingInspect?.element
                ? pendingInspect.element.name
                : "Freehand sketch annotation"}
            </span>
            <div className="flex items-center gap-1">
              {mode === "draw" && strokes.length > 0 ? (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="h-6 px-2 text-xs"
                  onClick={() => setStrokes((prev) => prev.slice(0, -1))}
                >
                  Undo
                </Button>
              ) : null}
              <Button
                type="button"
                size="sm"
                variant="ghost"
                className="h-6 px-2 text-xs"
                onClick={() => {
                  setPendingInspect(null);
                  setStrokes([]);
                  setCommentInput("");
                }}
              >
                Cancel
              </Button>
            </div>
          </div>
          <div className="flex items-center gap-1.5">
            <Input
              value={commentInput}
              onChange={(e) => setCommentInput(e.target.value)}
              placeholder="Tell the agent what to change or check here…"
              className="h-8 flex-1 text-xs"
              autoFocus
            />
            <Button
              type="submit"
              size="sm"
              className="h-8 shrink-0 text-xs"
              disabled={savingPin || !commentInput.trim()}
            >
              {savingPin ? "Saving…" : "Add pin"}
            </Button>
          </div>
        </form>
      ) : null}

      {/* Edit existing pin panel */}
      {editingPin ? (
        <form
          onSubmit={(e) => void handleUpdatePin(e)}
          className="flex flex-col gap-2 border-t border-border bg-card p-2.5"
        >
          <div className="flex items-center justify-between gap-2 text-xs">
            <span className="truncate font-medium text-foreground">
              Pin #{editingPin.number}
              {editingPin.element ? ` · ${editingPin.element.name}` : ""}
            </span>
            <div className="flex items-center gap-1">
              <Button
                type="button"
                size="sm"
                variant="ghost"
                className="h-6 px-2 text-xs text-destructive"
                onClick={() => void handleDeletePin(editingPin)}
              >
                Delete
              </Button>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                className="h-6 px-2 text-xs"
                onClick={() => setEditingPin(null)}
              >
                Close
              </Button>
            </div>
          </div>
          <div className="flex items-center gap-1.5">
            <Input
              value={editComment}
              onChange={(e) => setEditComment(e.target.value)}
              className="h-8 flex-1 text-xs"
            />
            <Button type="submit" size="sm" className="h-8 shrink-0 text-xs">
              Save
            </Button>
          </div>
        </form>
      ) : null}

      {/* Saved pins tray */}
      {annotations.length > 0 ? (
        <div className="flex items-center gap-1.5 overflow-x-auto border-t border-border bg-muted/30 px-2 py-1.5">
          {annotations.map((pin) => (
            <button
              key={pin.id}
              type="button"
              onClick={() => {
                setEditingPin(pin);
                setEditComment(pin.comment);
              }}
              className="flex shrink-0 items-center gap-1 rounded-full border border-border bg-background px-2 py-0.5 text-xs text-foreground hover:bg-accent"
            >
              <span className="font-semibold text-destructive">
                #{pin.number}
              </span>
              <span className="max-w-28 truncate">{pin.comment}</span>
            </button>
          ))}
          <div className="ml-auto flex shrink-0 items-center gap-1">
            {!composer.isEmpty && !composer.isSubmittingBlocked ? (
              <Button
                type="button"
                size="sm"
                className="h-6 px-2 text-xs"
                onClick={() => void handleSendToAgent()}
              >
                Send to agent
              </Button>
            ) : null}
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="h-6 px-2 text-xs text-muted-foreground"
              onClick={() => void handleClearPins()}
            >
              Clear
            </Button>
          </div>
        </div>
      ) : null}

      {/* Bottom mobile control bar (Control mode) */}
      {mode === "control" ? (
        <div className="flex items-center gap-1 border-t border-border bg-card px-2 py-1.5">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              sendKey("Enter");
            }}
            className="flex min-w-0 flex-1 items-center gap-1"
          >
            <Input
              ref={typingRef}
              value={typeInput}
              maxLength={2000}
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              onCompositionStart={() => {
                composing.current = true;
              }}
              onCompositionEnd={(e) => {
                composing.current = false;
                changeText(e.currentTarget.value);
              }}
              onChange={(e) => changeText(e.target.value)}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing || composing.current) return;
                if (e.key === "Backspace" && !e.currentTarget.value) {
                  e.preventDefault();
                  sendKey("Backspace");
                }
              }}
              placeholder="Type directly into the page…"
              className="h-8 min-w-0 flex-1 text-xs"
            />
            <Button
              type="submit"
              size="sm"
              variant="secondary"
              className="h-8 shrink-0 px-2.5 text-xs"
              disabled={busyAction}
            >
              Enter
            </Button>
          </form>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="size-8 shrink-0"
            aria-label="Backspace"
            disabled={busyAction}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() =>
              typeInput
                ? changeText(removeLast(typeInput))
                : sendKey("Backspace")
            }
          >
            <Icon name="ArrowTurnBackward" className="size-3.5" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="size-8 shrink-0"
            aria-label="Scroll up"
            disabled={busyAction}
            onClick={() => void handleScrollButton(-450)}
          >
            <Icon name="ArrowUp" className="size-3.5" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="size-8 shrink-0"
            aria-label="Scroll down"
            disabled={busyAction}
            onClick={() => void handleScrollButton(450)}
          >
            <Icon name="ArrowDown" className="size-3.5" />
          </Button>
        </div>
      ) : null}
    </div>
  );
}
