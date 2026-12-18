import { type LibraryJSONSchema, split, tokenize } from "@openuidev/lang-core";
import type { ProgramParser } from "../application/ports";
import {
  createParser,
  isElementNode,
  mergeProgram,
  validateProgram,
} from "./openui.ts";

export function createProgramParser(
  schema: LibraryJSONSchema,
  root?: string,
): ProgramParser {
  const parser = createParser(schema, root);

  const validate: ProgramParser["validate"] = (program) => {
    try {
      return validateProgram(parser.parse(program), program);
    } catch {
      return { kind: "invalid", approved: [], violations: ["parse"] };
    }
  };
  const isStop = (source: string) => validate(source).kind === "stop";
  const merge = (program: string, patch: string) =>
    mergeProgram(program, patch, isStop);

  return {
    validate,
    merge,
    patchStop(program, patch, piece) {
      if (!program.includes("StopScreen") && !patch.includes("StopScreen"))
        return null;
      const previous = patch.length - piece.length;
      // A single chunk may contain several statements and a truncated tail.
      for (const { end } of split(tokenize(patch))) {
        if (end === undefined || end <= previous) continue;
        const prefix = patch.slice(0, end);
        // A standalone hazard response must not inherit rejected state.
        if (isStop(prefix)) return prefix;
        try {
          const merged = merge(program, prefix);
          if (isStop(merged)) return merged;
        } catch {
          // A later statement may supply missing references or finish the patch.
        }
      }
      return null;
    },
    preview(program, piece) {
      // Avoid reparsing the same preview for every token inside a statement.
      // Stops are terminal. Always check their entire source, including
      // trailing comments or a final referenced reason string.
      const mayStop = program.includes("StopScreen");
      if (!mayStop && !/[)\]\n]/.test(piece)) return null;
      // OpenUI marks all children partial while the next statement is open.
      // Keep the last complete line visible until that statement closes.
      const source = program.trimEnd();
      const prefix =
        mayStop || /[)\]]$/.test(source)
          ? source
          : source.slice(0, Math.max(0, source.lastIndexOf("\n")));
      if (!prefix) return null;
      try {
        const result = parser.parse(prefix);
        const children = result.root?.props.children;
        if (
          result.meta.errors.length ||
          result.meta.incomplete ||
          !Array.isArray(children) ||
          !children.some(isElementNode)
        )
          return null;
        const { kind, violations } = validateProgram(result, prefix);
        if (kind !== "invalid")
          return { program: prefix, stop: kind === "stop" };
        // A prefix can refer to children and query results still to arrive.
        const pending = [
          "missingReference",
          "componentReferences",
          "unusedQuery",
          "videoSource",
          "partsSource",
          "prosSource",
          "sameSteps",
          "sameParts",
        ];
        return result.meta.unresolved.length &&
          violations.every((rule) => pending.includes(rule))
          ? { program: prefix, stop: false }
          : null;
      } catch {
        return null;
      }
    },
  };
}
