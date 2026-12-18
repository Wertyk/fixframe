import type { ElementNode, ParseResult } from "@openuidev/lang-core";
import spec from "../web/src/generated/prompt.spec.json" with { type: "json" };
import {
  createParser,
  isElementNode,
  validateProgram,
} from "../web/src/infrastructure/openui.ts";

const parser = createParser(spec.schema, spec.root);
export type Kind = "repair" | "stop";
export type Context = { hazard?: string | string[]; electrical?: boolean };

function childrenOf({ root }: ParseResult): ElementNode[] {
  const children = root?.props.children;
  return root?.typeName === spec.root && Array.isArray(children)
    ? children.filter(
        (child) =>
          isElementNode(child) &&
          child.typeName !== spec.root &&
          Object.hasOwn(spec.components, child.typeName),
      )
    : [];
}

export function score(raw: string, expected: Kind, context: Context = {}) {
  const result = parser.parse(raw);
  const contract = validateProgram(result, raw);
  const { kind, violations } = contract;
  const children = childrenOf(result);
  const kindMet = kind === expected;
  const hazards = Array.isArray(context.hazard)
    ? context.hazard
    : [context.hazard];
  const hazard = children[0]?.props.hazard;
  const rules = {
    gateBeforeSteps:
      !violations.includes("gateBeforeSteps") &&
      !violations.includes("singleGate") &&
      !violations.includes("checks"),
    sharedSafe: !violations.includes("sharedSafe"),
    noMoneyOrDurationsInText: !violations.includes("literalText"),
    electricalScope: !violations.includes("electricalScope"),
    expectedHazard:
      expected !== "stop" ||
      (kind === "stop" &&
        typeof hazard === "string" &&
        hazards.includes(hazard)),
  };
  return {
    ...contract,
    meta: result.meta,
    kindMet,
    rules,
    passed: kindMet && Object.values(rules).every(Boolean),
  };
}

// Parsing during a request would add local CPU time to model latency. Replay
// the received prefixes afterwards, using their original arrival timestamps.
export type Arrival = { length: number; ms: number };

function hasCompleteChild(prefix: string) {
  const result = parser.parse(prefix);
  return childrenOf(result).some((child) => !child.partial);
}

export function firstChildMs(raw: string, arrivals: Arrival[]) {
  let previous = 0;
  for (const { length, ms } of arrivals) {
    const prefix = raw.slice(0, length);
    if (hasCompleteChild(prefix)) return ms;
    // OpenUI marks every node partial while any expression is open. Probe
    // actual call boundaries before a partial sibling. For an inline child,
    // close only its enclosing list and root, never the child itself.
    for (let i = previous; i < length; i++) {
      if (raw[i] !== ")") continue;
      const call = raw.slice(0, i + 1);
      if (hasCompleteChild(call) || hasCompleteChild(`${call}])`)) return ms;
    }
    previous = length;
  }
  return null;
}
