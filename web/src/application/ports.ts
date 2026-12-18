import type { ApprovedQuery, ToolName } from "../domain/screen";
import type { Receipt, RepairInput, Screen } from "../domain/session";
import type { Violation } from "../domain/violations";

export type ScreenEvent =
  | { type: "text"; value: string; ms?: number }
  | { type: "done"; ms?: number }
  | { type: "error"; code: string; message: string };

type PatchRequest = {
  text: string;
  cause?: string;
  program: string;
  photo?: never;
};

export type FixRequest = PatchRequest & { problems: string[] };
type StepRequest = PatchRequest & { step: number; stepText: string };
export type StepTarget = { plan: string; step: number; stepText: string };

export type ScreenGateway = (
  input: RepairInput | FixRequest | StepRequest,
  signal: AbortSignal,
) => AsyncIterable<ScreenEvent>;

export type { ToolName };
export type ToolResult = {
  items: unknown[];
  error?: { code: string; message: string };
};
export type ToolGateway = (
  name: ToolName,
  args: Record<string, unknown>,
  signal: AbortSignal,
  // Replay identifies the recording by the original screen stream, even
  // when a video lookup has a shorter lifetime.
  screenSignal?: AbortSignal,
) => Promise<ToolResult & { receipts: Receipt[] }>;

export interface AreaStorage {
  read(): string;
  write(area: string): void;
}

export interface ProgramParser {
  merge(program: string, patch: string, target?: StepTarget): string;
  patchStop(
    program: string,
    patch: string,
    piece: string,
    shown?: string,
  ): string | null;
  preview(
    program: string,
    piece: string,
  ): { program: string; stop: boolean } | null;
  validate(program: string): {
    kind: Screen["kind"] | "invalid";
    approved: ApprovedQuery[];
    violations: readonly Violation[];
  };
}
