import type { ApprovedQuery, ToolName } from "../domain/screen";
import type { Receipt, RepairInput, Screen } from "../domain/session";
import type { Violation } from "../domain/violations";

export type ScreenEvent =
  | { type: "text"; value: string }
  | { type: "done" }
  | { type: "error"; code: string; message: string };

export type FixRequest = {
  text: string;
  cause?: string;
  program: string;
  problems: string[];
  photo?: never;
};

export type ScreenGateway = (
  input: RepairInput | FixRequest,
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
) => Promise<ToolResult & { receipts: Receipt[] }>;

export interface AreaStorage {
  read(): string;
  write(area: string): void;
}

export interface ProgramParser {
  merge(program: string, patch: string): string;
  patchStop(program: string, patch: string, piece: string): string | null;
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
