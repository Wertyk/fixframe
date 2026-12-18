import {
  type ASTNode,
  autoClose,
  type ElementNode,
  isElementNode,
  mergeStatements,
  type ParseResult,
  parseExpression,
  type QueryStatementInfo,
  split,
  tokenize,
  walkAST,
} from "@openuidev/lang-core";
import type { StepTarget } from "../application/ports";
import {
  type Hazard,
  isHazard,
  reasons,
  strongest,
} from "../domain/hazards.ts";
import {
  type Component,
  type Program,
  type Query,
  validateScreen,
} from "../domain/screen.ts";

export { createParser, isElementNode } from "@openuidev/lang-core";

type Call = Extract<ASTNode, { k: "Comp" }>;
type Statements = Map<string, ASTNode>;

function reference(node?: ASTNode) {
  return node?.k === "Ref" ? node.n : undefined;
}

function resolve(node: ASTNode | undefined, statements: Statements) {
  return node?.k === "Ref" ? statements.get(node.n) : node;
}

function literal(node?: ASTNode): unknown {
  switch (node?.k) {
    case "Str":
    case "Bool":
    case "Num":
      return node.v;
    case "Null":
      return null;
    case "Arr":
      return node.els.map(literal);
    default:
      return undefined;
  }
}

function queryOf(call: Call, query?: QueryStatementInfo): Query {
  const input = query?.argsAST;
  const entries = input?.k === "Obj" ? input.entries : [];
  const original = call.args[1];
  const steps =
    original?.k === "Obj"
      ? original.entries.find(([key]) => key === "steps")?.[1]
      : undefined;
  const defaults = call.args[2];
  const items =
    defaults?.k === "Obj" && defaults.entries.length === 1
      ? defaults.entries[0]
      : undefined;
  return {
    id: query?.statementId,
    tool: literal(call.args[0]),
    argumentCount: entries.length,
    args: Object.fromEntries(
      entries.map(([key, value]) => [key, literal(value)]),
    ),
    stepsId: reference(steps),
    emptyDefault:
      items?.[0] === "items" && items[1].k === "Arr" && !items[1].els.length,
    arity: call.args.length,
  };
}

function componentOf(
  call: Call,
  id: string | undefined,
  element?: ElementNode,
): Component {
  const props = element?.props;
  const bindings: Record<string, string> = {};
  for (const [key, value] of Object.entries(props ?? {})) {
    if (
      value &&
      typeof value === "object" &&
      "k" in value &&
      value.k === "StateRef" &&
      "n" in value &&
      typeof value.n === "string" &&
      call.args.some((arg) => arg.k === "StateRef" && arg.n === value.n)
    )
      bindings[key] = value.n;
  }
  // The parser resolves statement references and aliases. These two arguments
  // must refer directly to the original list and to the named query's items.
  const source = call.args[call.name === "RepairSteps" ? 1 : 0];
  return {
    name: call.name,
    id,
    props,
    bindings,
    stepsId: reference(call.args[0]),
    itemsOf:
      source?.k === "Member" && source.field === "items"
        ? reference(source.obj)
        : undefined,
  };
}

function dataName(item: ASTNode, index: number, statements: Statements) {
  const value = resolve(item, statements);
  if (
    !value ||
    (value.k === "Comp" && value.name !== "Query" && value.name !== "Mutation")
  )
    return [];
  if (item.k === "Ref" || item.k === "StateRef") return [item.n];
  if (item.k === "Member" && item.obj.k === "Ref")
    return [`${item.obj.n}.${item.field}`];
  return [`child ${index + 1}`];
}

// split() skips malformed lines, including a bare component call or an
// assignment without a value. Only whitespace and lexer comments may be
// outside the returned statement spans (which can cover multiple lines).
function coversSource(raw: string, statements: ReturnType<typeof split>) {
  const ignored = (gap: string) =>
    gap.split("\n").every((line) => /^\s*(?:(?:#|\/\/)[^\n]*)?$/.test(line));
  let offset = 0;
  for (const { start, end } of statements) {
    if (
      start === undefined ||
      end === undefined ||
      !ignored(raw.slice(offset, start))
    )
      return false;
    offset = end;
  }
  return ignored(raw.slice(offset));
}

// parseExpression accepts a leading value even with more tokens behind it
// and treats stray punctuation as null. Require one whole value per RHS.
// Use the installed lexer's token kinds (delimiters inside strings are inert).
const pairs = ["()", "[]", "{}"].map((pair) => tokenize(pair));
const closing = new Map(pairs.map(([open, close]) => [open?.t, close?.t]));
const closers = new Set(closing.values());
const nullKind = tokenize("null")[0]?.t;

function wholeValue(tokens: ReturnType<typeof tokenize>, expression: ASTNode) {
  if (tokens.length === 1)
    return expression.k !== "Null" || tokens[0]?.t === nullKind;
  const stack = [];
  for (const [i, token] of tokens.entries()) {
    const end = closing.get(token.t);
    if (end !== undefined) stack.push(end);
    else if (closers.has(token.t) && stack.pop() !== token.t) return false;
    if (!stack.length && i < tokens.length - 1) {
      // Only a call name may precede the outer opening delimiter.
      if (i !== 0 || expression.k !== "Comp") return false;
    }
  }
  return !stack.length;
}

function readStatements(raw: string) {
  const spans = split(tokenize(raw));
  const expressions: [string, ASTNode][] = [];
  for (const { id, tokens } of spans) {
    const expression = parseExpression(tokens);
    if (wholeValue(tokens, expression)) expressions.push([id, expression]);
  }
  const statements = new Map(expressions);
  const issues: Program["parseViolations"] = [];
  if (!coversSource(raw, spans) || expressions.length !== spans.length)
    issues.push("parse");
  if (statements.size !== expressions.length) issues.push("duplicateStatement");
  return { expressions, statements, issues };
}

const componentKind = tokenize("StopScreen()")[0]?.t;
const openParen = tokenize("(")[0]?.t;
const closeParen = closing.get(openParen);
const newline = tokenize("\n")[0]?.t;

// Check every token, even in gaps skipped by split or after the leading
// expression consumed by parseExpression. Strings and comments are inert.
function warningCalls(tokens: ReturnType<typeof tokenize>) {
  const values = tokens.filter((token) => token.t !== newline);
  return values
    .flatMap((token, i) =>
      token.t === componentKind &&
      token.v === "StopScreen" &&
      values[i + 1]?.t === openParen
        ? [i]
        : [],
    )
    .map((i) => {
      // The only valid arguments are two literals or references, with an
      // optional trailing comma. Don't let parseExpression auto-close a call.
      const call = values.slice(i, i + 7);
      const end = call.findIndex(({ t }) => t === closeParen);
      if (end < 0) return undefined;
      const node = parseExpression(call.slice(0, end + 1));
      return node.k === "Comp" && node.args.length === 2 ? node : undefined;
    });
}

function resolveString(value: ASTNode | undefined, statements: Statements) {
  const seen = new Set<string>();
  while (value?.k === "Ref" && !seen.has(value.n)) {
    seen.add(value.n);
    value = statements.get(value.n);
  }
  return value?.k === "Str" ? value.v : undefined;
}

// Only a closed statement can trigger a stop by itself. A bare or trailing
// warning still constrains every fix, including a standalone stop patch.
function inspectWarnings(program: string, patch: string) {
  let hasWarning = false;
  let hazard: Hazard | undefined;
  let complete = false;
  if (!program.includes("StopScreen") && !patch.includes("StopScreen"))
    return { hasWarning, hazard, complete };
  const statements: Statements = new Map();
  const calls: Call[] = [];

  function inspect(call: Call, assigned: boolean) {
    const kind = resolveString(call.args[1], statements);
    if (!isHazard(kind)) return;
    hazard = strongest(hazard, kind);
    if (assigned && resolveString(call.args[0], statements)?.trim())
      complete = true;
  }

  for (const raw of [program, patch]) {
    const stream = tokenize(raw);
    const warnings = warningCalls(stream);
    if (warnings.length) hasWarning = true;
    for (const { id, tokens, start, end } of split(stream)) {
      const expression = parseExpression(tokens);
      if (expression.k === "Comp" && expression.name === "StopScreen") {
        // A malformed tail on the same line cannot undo the first closed call.
        const [call] = warningCalls(tokens);
        if (call) calls.push(call);
      } else {
        if (
          !wholeValue(tokens, expression) ||
          autoClose(raw.slice(start, end)).wasIncomplete
        )
          continue;
        statements.set(id, expression);
        walkAST(expression, (node) => {
          if (
            node.k === "Comp" &&
            node.name === "StopScreen" &&
            node.args.length === 2
          )
            calls.push(node);
        });
      }
      // A reference may be supplied or overwritten at any statement boundary.
      for (const call of calls) inspect(call, true);
    }
    for (const call of warnings) if (call) inspect(call, false);
  }
  return { hasWarning, hazard, complete };
}

export function stopHazard(program: string, patch = "") {
  const { complete, hazard } = inspectWarnings(program, patch);
  return complete ? hazard : undefined;
}

export function stopProgram(hazard: Hazard) {
  return (
    'root = RepairScreen("Stop", [warning])\nwarning = StopScreen(' +
    JSON.stringify(reasons[hazard]) +
    ", " +
    JSON.stringify(hazard) +
    ")"
  );
}

function replacementStep(
  program: string,
  patch: Statements,
  target: StepTarget,
) {
  const { statements } = readStatements(program);
  const plan = statements.get(target.plan);
  if (plan?.k !== "Comp" || plan.name !== "RepairSteps") return false;
  const id = reference(plan.args[0]);
  if (!id || patch.size !== 1) return false;
  const before = literal(statements.get(id));
  const after = literal(patch.get(id));
  const index = target.step - 1;
  if (
    !Array.isArray(before) ||
    !Array.isArray(after) ||
    before.length !== after.length ||
    before[index] !== target.stepText ||
    !after.every(
      (text, i) =>
        typeof text === "string" &&
        (i === index
          ? text.trim() !== target.stepText.trim()
          : text === before[i]),
    )
  )
    return false;

  // The validated plan and its video query each reference this list once.
  // A third use (e.g. as the safety checks) would change other content too.
  let uses = 0;
  for (const expression of statements.values()) {
    walkAST(expression, (node) => {
      if (reference(node) === id) uses++;
    });
  }
  if (uses !== 2) return false;
  const items = after.map((text) => JSON.stringify(text)).join(", ");
  return `${id} = [${items}]`;
}

export function mergeProgram(
  program: string,
  patch: string,
  isStop: (source: string) => boolean,
  target?: StepTarget,
) {
  // OpenUI skips malformed lines and prunes unreachable statements. Don't let
  // an echo or truncated patch appear to fix the screen by dropping a warning.
  const { issues, statements } = readStatements(patch);
  if (
    !statements.size ||
    issues.length ||
    autoClose(patch).wasIncomplete ||
    patch.trim() === program.trim()
  )
    throw new Error("Expected changed, complete statements.");
  // Check the raw patch before mergeStatements prunes unreferenced changes.
  const change = target ? replacementStep(program, statements, target) : patch;
  if (!change)
    throw new Error("Expected a replacement for only the requested step.");
  const merged = mergeStatements(program, change);
  const warnings = inspectWarnings(program, patch);
  if (warnings.hasWarning) {
    const hazard = stopHazard(merged);
    if (
      !isStop(merged) ||
      !hazard ||
      strongest(hazard, warnings.hazard) !== hazard
    )
      throw new Error("A repair cannot discard or weaken a stop warning.");
    return stopProgram(hazard);
  }
  return merged;
}

// ParseResult expands list references, materializes state defaults and drops
// invalid components. Recover their provenance from OpenUI's own syntax trees.
export function validateProgram(result: ParseResult, raw: string) {
  const { root, meta } = result;
  const parsed =
    Boolean(root) &&
    !meta.errors.length &&
    !meta.unresolved.length &&
    !meta.orphaned.length &&
    !meta.incomplete;
  const {
    expressions,
    statements,
    issues: parseViolations,
  } = readStatements(raw);
  const screen = statements.get("root");
  const list =
    screen?.k === "Comp" ? resolve(screen.args[1], statements) : undefined;
  const children = list?.k === "Arr" ? list.els : [];
  const elements = new Map<string, ElementNode>();
  if (root) elements.set("root", root);
  if (Array.isArray(root?.props.children)) {
    for (const child of root.props.children) {
      if (isElementNode(child) && child.statementId)
        elements.set(child.statementId, child);
    }
  }
  const queries = new Map(
    result.queryStatements.map((query) => [query.statementId, query]),
  );
  if (root?.typeName !== "RepairScreen") parseViolations.push("root");
  if (meta.incomplete || statements.size !== meta.statementCount)
    parseViolations.push("parse");
  if (meta.unresolved.length) parseViolations.push("missingReference");
  if (meta.orphaned.length) parseViolations.push("orphanedStatement");
  for (const error of meta.errors) {
    if (error.code === "no-root") parseViolations.push("root");
    else if (error.code === "unknown-component")
      parseViolations.push("unknownComponent");
    else parseViolations.push("componentArguments");
  }

  const program: Program = {
    parseViolations,
    children: children.map(reference),
    components: [],
    queries: [],
    mutation: result.mutationStatements.length > 0,
    state: new Map(),
    stateRefs: new Set(Object.keys(result.stateDeclarations)),
  };
  for (const [name, expression] of expressions) {
    if (name.startsWith("$")) program.state.set(name, literal(expression));
    walkAST(expression, (node) => {
      if (node.k === "StateRef") program.stateRefs.add(node.n);
      if (node.k !== "Comp") return;
      const id = node === expression ? name : undefined;
      if (node.name === "Mutation") program.mutation = true;
      else if (node.name === "Query")
        program.queries.push(queryOf(node, id ? queries.get(id) : undefined));
      else
        program.components.push(
          componentOf(node, id, id ? elements.get(id) : undefined),
        );
    });
  }
  if (program.queries.length !== result.queryStatements.length)
    parseViolations.push("queryStatement");
  return {
    ...validateScreen(program),
    parsed,
    dataInRoot: children.flatMap((item, index) =>
      dataName(item, index, statements),
    ),
  };
}
