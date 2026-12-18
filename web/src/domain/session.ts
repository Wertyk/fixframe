import type { ApprovedQuery } from "./screen";

export type RepairInput = {
  text: string;
  photo?: File;
  cause?: string;
};

export type Receipt = {
  provider: string;
  endpoint: string;
  micro_dollars: number;
  ms: number;
  cached: boolean;
  shared: boolean;
  ok: boolean;
  estimated: boolean;
  earlier?: boolean;
};

export function receiptTotal(receipts: Receipt[]) {
  return receipts.reduce((sum, receipt) => sum + receipt.micro_dollars, 0);
}

export type BuildTiming = {
  startedAt: number;
  recordedMs?: number;
  doneMs?: number;
  blocks: { name: string; ms: number }[];
};

type Request = { session: number; input: RepairInput };
export type Screen = Request & {
  timing: BuildTiming;
  program: string;
  beforeFix?: string;
  kind: "repair" | "stop";
  approved: ApprovedQuery[];
  receipts: Receipt[];
};

export type Streaming = Request & {
  timing: BuildTiming;
  status: "streaming";
  screen?: Screen;
  program: string;
  preview: string | null;
  fixing?: boolean;
};

export type StepChange = {
  plan: string;
  step: number;
  status: "pending" | "updated" | "failed";
};

type Settled = Request & { stepChange?: StepChange };

export type RepairState =
  | { status: "idle"; session: 0; screen?: undefined }
  | Streaming
  | (Settled & { status: "shown"; screen: Screen })
  | (Settled & {
      status: "failed";
      screen?: Screen;
      message: string;
      fixFailed?: boolean;
    });

export function removePhoto(state: RepairState, file: File): RepairState {
  if (state.status === "idle") return state;
  function detach(input: RepairInput) {
    if (input.photo !== file) return input;
    const { photo, ...rest } = input;
    return rest;
  }
  const input = detach(state.input);
  const { screen } = state;
  if (screen)
    return {
      ...state,
      input,
      screen: { ...screen, input: detach(screen.input) },
    };
  return { ...state, input };
}

export function begin(
  state: RepairState,
  input: RepairInput,
  startedAt = 0,
): Streaming {
  return {
    status: "streaming",
    session: state.session + 1,
    input,
    screen: state.screen,
    timing: { startedAt, blocks: [] },
    program: "",
    preview: null,
  };
}

export function progress(
  state: Streaming,
  program: string,
  preview: string | null,
): Streaming {
  return { ...state, program, preview: preview ?? state.preview };
}

export function fail(
  { session, input, screen, fixing }: Streaming,
  message: string,
): RepairState {
  return {
    status: "failed",
    session,
    input,
    screen,
    message,
    fixFailed: fixing,
  };
}

export function finish(
  state: Streaming,
  kind: Screen["kind"] | "invalid",
  approved: ApprovedQuery[] = [],
  program = state.program,
  beforeFix?: string,
): RepairState {
  if (kind === "invalid")
    return fail(state, "This repair screen did not come out right. Try again.");
  const { session, input } = state;
  return {
    status: "shown",
    session,
    input,
    screen: {
      timing: state.timing,
      session,
      input,
      program,
      kind,
      approved,
      // Keep live purchases across committed screens, including a stop. A
      // recording has its own historical bill, even when replayed twice.
      receipts:
        state.timing.recordedMs === undefined
          ? (state.screen?.receipts ?? []).map(earlierReceipt)
          : [],
      beforeFix: kind === "repair" ? beforeFix : undefined,
    },
  };
}

function earlierReceipt(receipt: Receipt): Receipt {
  return receipt.earlier ? receipt : { ...receipt, earlier: true };
}

export function addReceipts(
  state: RepairState,
  session: number,
  receipts: Receipt[],
): RepairState {
  if (
    state.status === "idle" ||
    !state.screen ||
    session > state.screen.session ||
    (state.screen.kind === "stop" && session === state.screen.session)
  )
    return state;
  const screen = state.screen;
  const incoming =
    screen.session === session ? receipts : receipts.map(earlierReceipt);
  return {
    ...state,
    screen: { ...screen, receipts: [...screen.receipts, ...incoming] },
  };
}
