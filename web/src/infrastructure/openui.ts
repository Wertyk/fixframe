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

function hasWarning(raw: string) {
  if (!raw.includes("StopScreen")) return false;
  let found = false;
  const inspect = (node: ASTNode) => {
    if (node.k === "Comp" && node.name === "StopScreen") found = true;
  };
  const tokens = tokenize(raw);
  const spans = split(tokens);
  for (const statement of spans)
    walkAST(parseExpression(statement.tokens), inspect);
  // split skips bare calls in a malformed program. Inspect those as expressions too.
  if (!found && !coversSource(raw, spans)) {
    for (const [i, token] of tokens.entries()) {
      if (token.v === "StopScreen") inspect(parseExpression(tokens.slice(i)));
    }
  }
  return found;
}

export function mergeProgram(
  program: string,
  patch: string,
  isStop: (source: string) => boolean,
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
  const merged = mergeStatements(program, patch);
  if ((hasWarning(program) || hasWarning(patch)) && !isStop(merged))
    throw new Error("A repair cannot discard a stop warning.");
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
