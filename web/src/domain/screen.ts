import { allowedPart } from "./electrical.ts";
import { isHazard } from "./hazards.ts";
import { validChecks } from "./repair.ts";
import { allowedAction } from "./safety.ts";
import type { Violation } from "./violations.ts";

// Only facts from the finished program. No evaluation of model expressions.
export type Component = {
  id?: string;
  name: string;
  props?: Record<string, unknown>;
  bindings: Record<string, string>;
  itemsOf?: string;
  stepsId?: string;
};

export type Query = {
  id?: string;
  tool: unknown;
  args: Record<string, unknown>;
  argumentCount: number;
  stepsId?: string;
  emptyDefault: boolean;
  arity: number;
};

export type ToolName = "find_parts" | "video_moments" | "find_pros";
export type ApprovedQuery = { tool: ToolName; args: Record<string, unknown> };

// Validated arguments are strings and ordered lists of strings. Object key
// order is immaterial, but added keys or a reordered step list change a call.
export function sameArguments(
  expected: Record<string, unknown>,
  actual: Record<string, unknown>,
) {
  return (
    Object.keys(expected).length === Object.keys(actual).length &&
    Object.entries(expected).every(([key, value]) => {
      if (!Object.hasOwn(actual, key)) return false;
      const supplied = actual[key];
      return Array.isArray(value)
        ? Array.isArray(supplied) &&
            supplied.length === value.length &&
            value.every((step, index) => step === supplied[index])
        : value === supplied;
    })
  );
}

export type Program = {
  parseViolations: Violation[];
  children: (string | undefined)[];
  components: Component[];
  queries: Query[];
  mutation: boolean;
  state: Map<string, unknown>;
  stateRefs: Set<string>;
};

const currency =
  /\p{Sc}\s*[.,]?\d|\d\s*\p{Sc}|\b(?:USD|EUR|GBP|CAD|AUD|JPY|INR|CNY|RUB|CHF)\s*[.,]?\d|\d\s*(?:USD|EUR|GBP|CAD|AUD|JPY|INR|CNY|RUB|CHF)\b/iu;
const numberWord =
  /\b(?:zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand|million|billion)\b/gi;
const writtenAmount =
  /\d[\s-]*(?:(?:u\.?s\.?|american|canadian|australian|british)[\s-]+)?(?:dollars?|bucks?|cents?|euros?|pounds?|quid|yen|rupees?|pesos?|rubles?|francs?)\b/i;
const rating =
  /\d[\s-]*(?:stars?\b|[★⭐]|(?:customer\s+)?(?:reviews?|ratings?)\b)|\b(?:rated|ratings?|reviews?)\s*(?:of|at|:)?\s*\d|\d\.\d+\s*\/\s*(?:5|10)\b/i;
const duration =
  /\d[\s-]*(?:s|secs?|seconds?|mins?|minutes?|h|hrs?|hours?|days?|weeks?|months?|years?)\b|\b\d+:\d{2}(?:am|pm)?\b/i;

function literalText(value: unknown) {
  if (typeof value !== "string") return false;
  const normalized = value.replace(numberWord, "0");
  return (
    !currency.test(normalized) &&
    !duration.test(value) &&
    !writtenAmount.test(normalized) &&
    !rating.test(normalized) &&
    !/\b(?:\d|one|two|three|four|five)\s+out of\s+(?:five|5|10)\b/i.test(value)
  );
}

function textList(value: unknown) {
  return Array.isArray(value) && value.every(literalText);
}

type Check = (name: Violation, ok: unknown) => boolean;

function validQuery(
  query: Query,
  check: Check,
): query is Query & ApprovedQuery {
  const { args, argumentCount, tool } = query;
  for (const value of Object.values(args))
    if (typeof value === "string" || Array.isArray(value))
      check("electricalScope", allowedAction(value));
  const named = check("queryStatement", query.id && query.arity === 3);
  const empty = check("queryDefault", query.emptyDefault);
  switch (tool) {
    case "video_moments":
      return (
        check(
          "videoArguments",
          argumentCount === 2 &&
            typeof args.task === "string" &&
            args.task.trim().length > 0 &&
            Array.isArray(args.steps) &&
            args.steps.length >= 1 &&
            args.steps.length <= 6 &&
            args.steps.every(
              (step) =>
                typeof step === "string" &&
                step.trim().length > 0 &&
                Array.from(step.trim()).length <= 160,
            ),
        ) &&
        named &&
        empty
      );
    case "find_parts":
      if (typeof args.query === "string")
        check("electricalScope", allowedPart(args.query));
      return (
        check(
          "partsArguments",
          argumentCount === 1 && typeof args.query === "string",
        ) &&
        named &&
        empty
      );
    case "find_pros":
      return (
        check(
          "prosArguments",
          argumentCount === 1 &&
            typeof args.trade === "string" &&
            args.trade.trim().length > 0 &&
            Array.from(args.trade.trim()).length <= 60,
        ) &&
        named &&
        empty
      );
    default:
      return check("queryTool", false);
  }
}

const defaults = new Map<string, false | null>([
  ["$safe", false],
  ["$part", null],
  ["$quote", null],
  ["$hour", null],
]);

export function validateScreen(program: Program) {
  const { children, components, queries, state, stateRefs } = program;
  const violations = new Set(program.parseViolations);
  const check: Check = (name, ok) => {
    if (!ok) violations.add(name);
    return Boolean(ok);
  };
  const screens = components.filter((node) => node.name === "RepairScreen");
  check("root", screens.length === 1 && screens[0]?.id === "root");
  const content = components.filter((node) => node.name !== "RepairScreen");
  const listed = new Set(children);
  check(
    "componentReferences",
    children.length > 0 &&
      children.length === content.length &&
      listed.size === children.length &&
      content.every(({ id }) => id && listed.has(id)),
  );

  const stops = content.filter((node) => node.name === "StopScreen");
  if (stops.length) {
    check(
      "stopOnly",
      stops.length === 1 &&
        content.length === 1 &&
        !queries.length &&
        !program.mutation &&
        !state.size &&
        !stateRefs.size,
    );
  }
  check("noMutation", !program.mutation);
  for (const name of stateRefs) check("state", defaults.has(name));
  for (const [name, value] of state) {
    const valid = defaults.has(name) && defaults.get(name) === value;
    check("state", valid);
    if (name === "$safe") check("sharedSafe", valid);
  }

  const sources = new Map(queries.map((query) => [query.id, query]));
  const used = new Set<string>();
  function source(node: Component, tool: ToolName, violation: Violation) {
    const query = node.itemsOf ? sources.get(node.itemsOf) : undefined;
    if (node.itemsOf) used.add(node.itemsOf);
    check(violation, query?.tool === tool);
    return query;
  }
  const approved = queries
    .filter((query) => validQuery(query, check))
    .map(({ tool, args }) => ({ tool, args }));
  const gates = content.filter((node) => node.name === "SafetyGate");
  function visible(...fields: unknown[]) {
    if (!stops.length) check("electricalScope", allowedAction(fields));
  }
  const gateIndex = children.indexOf(gates[0]?.id);
  check("singleGate", gates.length <= 1);
  const parts = content.find((node) => node.name === "PartsList");
  for (const node of components) {
    const { props, bindings } = node;
    if (!props) {
      violations.add("unresolvedComponent");
      continue;
    }
    switch (node.name) {
      case "RepairScreen":
        visible(props.title);
        check("literalText", literalText(props.title));
        break;
      case "StopScreen":
        check(
          "stopReason",
          typeof props.reason === "string" && props.reason.trim(),
        );
        check("stopHazard", isHazard(props.hazard));
        check("literalText", literalText(props.reason));
        break;
      case "Diagnosis":
        visible(props.issue, props.evidence, props.options ?? []);
        if (Array.isArray(props.options))
          check(
            "diagnosisOptions",
            props.options.every(
              (option) =>
                typeof option === "string" && Array.from(option).length <= 200,
            ),
          );
        check(
          "literalText",
          literalText(props.issue) &&
            literalText(props.evidence) &&
            (!("options" in props) || textList(props.options)),
        );
        break;
      case "SafetyGate":
        visible(props.checks);
        check(
          "gateHazard",
          typeof props.hazard === "string" &&
            ["water", "electricity", "general"].includes(props.hazard),
        );
        check("checks", validChecks(props.checks));
        check("literalText", textList(props.checks));
        check("sharedSafe", bindings.safe === "$safe");
        break;
      case "RepairSteps": {
        visible(props.steps);
        check(
          "gateBeforeSteps",
          gates.length === 1 &&
            gateIndex >= 0 &&
            gateIndex < children.indexOf(node.id),
        );
        check("sharedSafe", gates.length === 1 && bindings.safe === "$safe");
        check("literalText", textList(props.steps));
        const clips = source(node, "video_moments", "videoSource");
        check("sameSteps", node.stepsId && node.stepsId === clips?.stepsId);
        break;
      }
      case "DiyOrPro":
      case "PartsList":
        source(node, "find_parts", "partsSource");
        check("sameParts", parts && parts.itemsOf === node.itemsOf);
        check("partBinding", bindings.part === "$part");
        if (node.name === "DiyOrPro")
          check(
            "moneyBindings",
            bindings.quote === "$quote" && bindings.hour === "$hour",
          );
        break;
      case "ProList":
        source(node, "find_pros", "prosSource");
        break;
      default:
        violations.add("unknownComponent");
    }
  }
  check(
    "unusedQuery",
    queries.every(({ id }) => id && used.has(id)),
  );
  const kind = violations.size ? "invalid" : stops.length ? "stop" : "repair";
  return {
    kind,
    approved: kind === "repair" ? approved : [],
    violations: [...violations],
  } as const;
}
