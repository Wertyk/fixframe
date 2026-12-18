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
};

export function receiptTotal(receipts: Receipt[]) {
  return receipts.reduce((sum, receipt) => sum + receipt.micro_dollars, 0);
}

type Request = { session: number; input: RepairInput };
export type Screen = Request & {
  program: string;
  beforeFix?: string;
  kind: "repair" | "stop";
  approved: ApprovedQuery[];
  receipts: Receipt[];
};

type Streaming = Request & {
  status: "streaming";
  screen?: Screen;
  program: string;
  preview: string | null;
  fixing?: boolean;
};

export type RepairState =
  | { status: "idle"; session: 0; screen?: undefined }
  | Streaming
  | (Request & { status: "shown"; screen: Screen })
  | (Request & {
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

export function begin(state: RepairState, input: RepairInput): Streaming {
  return {
    status: "streaming",
    session: state.session + 1,
    input,
    screen: state.screen,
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
): RepairState {
  if (kind === "invalid")
    return fail(state, "This repair screen did not come out right. Try again.");
  const { session, input } = state;
  return {
    status: "shown",
    session,
    input,
    screen: {
      session,
      input,
      program,
      kind,
      approved,
      receipts: [],
      beforeFix: state.fixing ? state.program : undefined,
    },
  };
}

export function addReceipts(
  state: RepairState,
  session: number,
  receipts: Receipt[],
): RepairState {
  if (
    (state.status !== "shown" && state.status !== "failed") ||
    state.screen?.kind !== "repair" ||
    state.screen.session !== session
  )
    return state;
  const screen = state.screen;
  return {
    ...state,
    screen: { ...screen, receipts: [...screen.receipts, ...receipts] },
  };
}
