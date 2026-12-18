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
} from "../domain/session";
import { describeProblems, type Violation } from "../domain/violations";
import type {
  AreaStorage,
  ProgramParser,
  ScreenGateway,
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
    if (name !== "find_pros") return gateway(name, args, signal);
    if (!area) return Promise.resolve({ items: [], receipts: [] });
    return gateway(name, { ...args, location: area }, signal);
  };

  function publish(next: RepairState) {
    state = next;
    for (const listener of listeners) listener();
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
    let patch = "";
    try {
      for await (const event of screens(request, signal)) {
        if (signal.aborted || state.status !== "streaming") return;
        if (event.type === "error") break;
        if (event.type === "done") {
          const merged = parser.merge(program, patch);
          const { kind, approved } = parser.validate(merged);
          publish(finish(state, kind, approved, merged));
          return;
        }
        patch += event.value;
        const stop = parser.patchStop(program, patch, event.value);
        if (stop) {
          publish(finish(state, "stop", [], stop));
          return;
        }
      }
    } catch {
      // Transport, decoding and merge errors have the same rollback.
    }
    if (!signal.aborted && state.status === "streaming")
      publish(finish(state, "invalid"));
  }

  async function startRepair(input: RepairInput) {
    controller?.abort();
    controller = new AbortController();
    const { signal } = controller;
    publish(begin(state, input));
    try {
      for await (const event of screens(input, signal)) {
        if (signal.aborted || state.status !== "streaming") return;
        switch (event.type) {
          case "text": {
            const program = state.program + event.value;
            const preview = parser.preview(program, event.value);
            // A complete, validated stop is terminal even without a done event.
            if (preview?.stop) {
              publish(finish(state, "stop", [], preview.program));
              return;
            }
            publish(progress(state, program, preview?.program ?? null));
            break;
          }
          case "error":
            publish(fail(state, event.message));
            return;
          case "done": {
            const { kind, approved, violations } = parser.validate(
              state.program,
            );
            if (kind === "invalid") return fixMarkup(violations, signal);
            publish(finish(state, kind, approved));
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
    if (state.screen) return startRepair({ ...state.screen.input, cause });
  }

  function retry() {
    if (state.status === "failed") return startRepair(state.input);
  }

  async function callTool(
    session: number,
    name: ToolName,
    args: Record<string, unknown>,
  ): Promise<ToolResult> {
    const signal = controller?.signal;
    const refused = {
      items: [],
      error: {
        code: "not_approved",
        message: "Query not approved for this screen.",
      },
    };
    if (
      !signal ||
      signal.aborted ||
      state.status === "streaming" ||
      state.screen?.kind !== "repair" ||
      state.screen.session !== session
    )
      return refused;
    const approved = state.screen.approved.find(
      (query) => query.tool === name && sameArguments(query.args, args),
    );
    if (!approved) return refused;
    try {
      const { receipts, ...result } = await tools(name, approved.args, signal);
      if (signal.aborted) return refused;
      if (receipts.length) publish(addReceipts(state, session, receipts));
      return result;
    } catch (error) {
      return {
        items: [],
        error: {
          code: "unavailable",
          message: error instanceof Error ? error.message : "Tool unavailable.",
        },
      };
    }
  }

  return {
    startRepair,
    getArea: () => area,
    setArea,
    chooseCause,
    retry,
    removePhoto: (file: File) => publish(removePhoto(state, file)),
    callTool,
    cancel: () => controller?.abort(),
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
