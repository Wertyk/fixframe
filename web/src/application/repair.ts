import { sameArguments } from "../domain/screen";
import {
  addReceipts,
  begin,
  fail,
  finish,
  progress,
  type RepairInput,
  type RepairState,
  removePhoto,
  type Streaming,
} from "../domain/session";
import { describeProblems, type Violation } from "../domain/violations";
import type {
  AreaStorage,
  ProgramParser,
  ScreenGateway,
  StepTarget,
  ToolGateway,
  ToolName,
  ToolResult,
} from "./ports";

export function createRepair(
  screens: ScreenGateway,
  gateway: ToolGateway,
  parser: ProgramParser,
  storage?: AreaStorage,
) {
  const saved = storage?.read().trim() ?? "";
  let area = validArea(saved) ? saved : "";
  let state: RepairState = { status: "idle", session: 0 };
  let controller: AbortController | undefined;
  let committed: AbortController | undefined;
  const videos = new Map<AbortController, Record<string, unknown>>();
  const settledVideos = new Map<string, ToolResult>();
  const listeners = new Set<() => void>();

  function setArea(value: string) {
    const next = value.trim();
    if (next === area || (next && !validArea(next))) return;
    area = next;
    storage?.write(area);
    for (const listener of listeners) listener();
  }

  // Only enrich approved tool calls. The screen input and program stay trade-only.
  const tools: ToolGateway = (name, args, signal) => {
    if (name === "video_moments")
      return gateway(name, args, signal, committed?.signal);
    if (name !== "find_pros") return gateway(name, args, signal);
    if (!area) return Promise.resolve({ items: [], receipts: [] });
    return gateway(name, { ...args, location: area }, signal);
  };

  function publish(next: RepairState) {
    // A generation owns its stream until commit. The previous renderer and
    // its purchases remain live throughout previews, fixes and rollback.
    if (next.screen?.session !== state.screen?.session) {
      committed?.abort();
      settledVideos.clear();
      committed = controller;
      controller = undefined;
    }
    if (next.screen?.approved !== state.screen?.approved) {
      for (const [lookup, args] of videos) {
        if (
          !next.screen?.approved.some(
            (q) => q.tool === "video_moments" && sameArguments(q.args, args),
          )
        )
          lookup.abort();
      }
    }
    state = next;
    for (const listener of listeners) listener();
  }

  // Count committed children, not partial statements or query declarations.
  // A replay carries its own clock, independent of browser timer throttling.
  function blocksRendered(session: number, names: string[]) {
    const current = state.status === "streaming" ? state : state.screen;
    if (!current || current.session !== session) return;
    const { timing } = current;
    const seen = timing.blocks.map((block) => block.name);
    const ms = timing.recordedMs ?? performance.now() - timing.startedAt;
    const added = names.flatMap((name) => {
      const index = seen.indexOf(name);
      if (index < 0) return [{ name, ms }];
      seen.splice(index, 1);
      return [];
    });
    if (!added.length) return;
    const next = { ...timing, blocks: [...timing.blocks, ...added] };
    if (state.status === "streaming") publish({ ...state, timing: next });
    else if (state.screen)
      publish({ ...state, screen: { ...state.screen, timing: next } });
  }

  function timed(state: Streaming, recordedMs?: number) {
    const doneMs = recordedMs ?? performance.now() - state.timing.startedAt;
    return {
      ...state,
      timing: {
        ...state.timing,
        doneMs,
        recordedMs: state.timing.recordedMs ?? recordedMs,
      },
    };
  }

  // Committing a stop transfers the stream's controller to the shown screen.
  // Keep the original text for split calls and references, but never send
  // subsequent events to preview, merge, or rollback.
  async function* repairEvents(
    request: Parameters<ScreenGateway>[0],
    signal: AbortSignal,
  ) {
    const base = "program" in request ? request.program : "";
    let source = "";
    for await (const event of screens(request, signal)) {
      if (signal.aborted) return;
      if (event.type === "text") source += event.value;
      if (committed?.signal !== signal) {
        yield { event, source };
        continue;
      }
      if (
        event.type !== "text" ||
        state.status !== "shown" ||
        state.screen.kind !== "stop"
      )
        return;
      const { screen } = state;
      const program = parser.patchStop(
        base,
        source,
        event.value,
        screen.program,
      );
      if (program && program !== screen.program)
        publish({ ...state, screen: { ...screen, program } });
    }
  }

  async function fixMarkup(
    violations: readonly Violation[],
    signal: AbortSignal,
  ) {
    if (state.status !== "streaming") return;
    const {
      program,
      input: { text, cause },
    } = state;
    const request = {
      text,
      cause,
      program,
      problems: describeProblems(violations),
    };
    publish({ ...state, fixing: true, preview: null });
    try {
      for await (const { event, source: patch } of repairEvents(
        request,
        signal,
      )) {
        if (signal.aborted || state.status !== "streaming") return;
        if (event.type === "error") break;
        if (event.type === "done") {
          const completed = timed(state, event.ms);
          const merged = parser.merge(program, patch);
          const { kind, approved } = parser.validate(merged);
          publish(finish(completed, kind, approved, merged, program));
          return;
        }
        const stop = parser.patchStop(program, patch, event.value);
        if (stop) publish(finish(timed(state, event.ms), "stop", [], stop));
      }
    } catch {
      // Transport, decoding and merge errors have the same rollback.
    }
    if (!signal.aborted && state.status === "streaming")
      publish(finish(state, "invalid"));
  }

  async function startRepair(input: RepairInput) {
    controller?.abort();
    if (state.screen?.kind === "stop") committed?.abort();
    controller = new AbortController();
    const { signal } = controller;
    publish(begin(state, input, performance.now()));
    try {
      for await (const { event, source: program } of repairEvents(
        input,
        signal,
      )) {
        if (signal.aborted || state.status !== "streaming") return;
        switch (event.type) {
          case "text": {
            const preview = parser.preview(program, event.value);
            if (preview?.stop) {
              publish(
                finish(timed(state, event.ms), "stop", [], preview.program),
              );
              break;
            }
            const next = progress(state, program, preview?.program ?? null);
            if (preview && event.ms !== undefined)
              next.timing = { ...state.timing, recordedMs: event.ms };
            publish(next);
            break;
          }
          case "error":
            publish(fail(state, event.message));
            return;
          case "done": {
            const completed = timed(state, event.ms);
            const { kind, approved, violations } = parser.validate(
              state.program,
            );
            if (kind === "invalid") return fixMarkup(violations, signal);
            publish(finish(completed, kind, approved));
            return;
          }
        }
      }
      if (!signal.aborted && state.status === "streaming")
        publish(fail(state, "The repair stream ended early."));
    } catch (error) {
      if (!signal.aborted && state.status === "streaming") {
        publish(
          fail(
            state,
            error instanceof Error
              ? error.message
              : "Could not load the repair.",
          ),
        );
      }
    }
  }

  function chooseCause(cause: string) {
    if (state.screen?.kind === "repair")
      return startRepair({ ...state.screen.input, cause });
  }

  async function reportStepFailed(target: StepTarget) {
    if (
      !committed ||
      committed.signal.aborted ||
      (state.status !== "shown" && state.status !== "failed") ||
      state.screen?.kind !== "repair" ||
      state.stepChange?.status === "pending"
    )
      return;
    controller?.abort();
    controller = new AbortController();
    const { signal } = controller;
    const { program, input } = state.screen;
    const { plan, step, stepText } = target;
    const request = {
      text: input.text,
      cause: input.cause,
      program,
      step,
      stepText,
    };
    const startedAt = performance.now();
    publish({ ...state, stepChange: { plan, step, status: "pending" } });
    try {
      for await (const { event, source: patch } of repairEvents(
        request,
        signal,
      )) {
        if (signal.aborted) return;
        if (event.type === "error") break;
        if (event.type === "done") {
          const merged = parser.merge(program, patch, target);
          const { kind, approved } = parser.validate(merged);
          if (kind !== "repair") break;
          // Keep the mounted session and any receipts collected during the patch.
          publish({
            ...state,
            screen: {
              ...state.screen,
              program: merged,
              approved,
              beforeFix: program,
            },
            stepChange: { plan, step, status: "updated" },
          });
          return;
        }
        const stop = parser.patchStop(program, patch, event.value);
        if (stop) {
          // A stop gets a fresh renderer without the unlocked gate or step actions.
          const stopped = begin(state, state.screen.input, startedAt);
          publish(finish(timed(stopped, event.ms), "stop", [], stop));
        }
      }
    } catch {
      // An incomplete, invalid or out-of-scope patch leaves the screen intact.
    }
    if (!signal.aborted && state.screen?.kind === "repair")
      publish({ ...state, stepChange: { plan, step, status: "failed" } });
  }

  function retry() {
    if (state.status === "failed") return startRepair(state.input);
  }

  function waitForRollback(signal: AbortSignal) {
    return new Promise<void>((resolve) => {
      function settled() {
        if (state.status === "streaming" && !signal.aborted) return;
        listeners.delete(settled);
        signal.removeEventListener("abort", settled);
        resolve();
      }
      listeners.add(settled);
      signal.addEventListener("abort", settled);
      settled();
    });
  }

  async function callTool(
    session: number,
    name: ToolName,
    args: Record<string, unknown>,
  ): Promise<ToolResult & { lookupArea?: string }> {
    const screenSignal = committed?.signal;
    const refused = {
      items: [],
      error: {
        code: "not_approved",
        message: "Query not approved for this screen.",
      },
    };
    function approvedQuery() {
      if (
        screenSignal?.aborted ||
        state.screen?.kind !== "repair" ||
        state.screen.session !== session
      )
        return;
      return state.screen.approved.find(
        (query) => query.tool === name && sameArguments(query.args, args),
      );
    }
    const approved = approvedQuery();
    if (!screenSignal || !approved) return refused;
    if (state.status === "streaming") {
      await waitForRollback(screenSignal);
      if (!approvedQuery()) return refused;
    }
    const key =
      name === "video_moments"
        ? JSON.stringify([args.task, args.steps])
        : undefined;
    if (key) {
      const cached = settledVideos.get(key);
      if (cached) return cached;
    }
    const video = key ? new AbortController() : undefined;
    if (video) videos.set(video, approved.args);
    const signal = video
      ? AbortSignal.any([screenSignal, video.signal])
      : screenSignal;
    const started = state.session;
    const location = name === "find_pros" ? { lookupArea: area } : {};
    try {
      const { receipts, ...answer } = await tools(name, approved.args, signal);
      // A replacement invalidates the answer, but the submitted call can still be billed.
      if (receipts.length) publish(addReceipts(state, session, receipts));
      if (signal.aborted || !approvedQuery()) return refused;
      if (key) settledVideos.set(key, answer);
      return { ...answer, ...location };
    } catch (error) {
      if (signal.aborted || !approvedQuery()) return refused;
      // Only retry a dropped call across a replacement, never a provider
      // failure (which may already have incurred a charge).
      if (
        (error instanceof DOMException || error instanceof Error) &&
        error.name === "AbortError" &&
        started !== state.session
      ) {
        await waitForRollback(screenSignal);
        if (approvedQuery()) return callTool(session, name, args);
        return refused;
      }
      return {
        ...location,
        items: [],
        error: {
          code: "unavailable",
          message: error instanceof Error ? error.message : "Tool unavailable.",
        },
      };
    } finally {
      if (video) videos.delete(video);
    }
  }

  return {
    startRepair,
    blocksRendered,
    getArea: () => area,
    setArea,
    chooseCause,
    reportStepFailed,
    retry,
    removePhoto: (file: File) => publish(removePhoto(state, file)),
    callTool,
    cancel() {
      controller?.abort();
      committed?.abort();
    },
    getSnapshot: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

export type Repair = ReturnType<typeof createRepair>;

export function validArea(value: string) {
  const length = Array.from(value.trim()).length;
  return length >= 2 && length <= 80;
}
