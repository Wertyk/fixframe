import type { LibraryJSONSchema } from "@openuidev/lang-core";
import type { ProgramParser } from "../application/ports";
import { strongest } from "../domain/hazards.ts";
import {
  createParser,
  isElementNode,
  mergeProgram,
  stopHazard,
  stopProgram,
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
  const merge: ProgramParser["merge"] = (program, patch, target) =>
    mergeProgram(program, patch, isStop, target);

  return {
    validate,
    merge,
    patchStop(program, patch, _piece, shown) {
      const hazard = strongest(
        stopHazard(program, patch),
        shown && stopHazard(shown),
      );
      return hazard ? stopProgram(hazard) : null;
    },
    preview(program, piece) {
      const hazard = stopHazard(program);
      if (hazard) return { program: stopProgram(hazard), stop: true };
      if (!/[)\]\n]/.test(piece)) return null;
      // OpenUI marks all children partial while the next statement is open.
      // Keep the last complete line visible until that statement closes.
      const source = program.trimEnd();
      const prefix = /[)\]]$/.test(source)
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
