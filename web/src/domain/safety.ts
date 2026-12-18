import {
  checking,
  conductor,
  electricalRules,
  fixedEquipment,
  normalize,
} from "./electrical.ts";

const gasSupply =
  /\b(?:gaslines?|(?:gas|propane|butane|methane|lpg|liquefied petroleum) (?:(?:supply|shut ?off|main|valve|pipe|line) ){0,3}(?:lines?|pipes?|piping|valves?|fittings?|meters?|tanks?|hoses?|connections?))\b/;
const support =
  /\b(?:(?:load ?bearing|bearing|structural|support(?:ing)?) (?:(?:brick|concrete|masonry|interior|exterior) )?walls?|joists?|beams?|studs?(?! finders?\b)|truss(?:es)?|girders?|columns?|support posts?)\b/;
const mounting =
  /^ (?:(?:(?:a|the|small) )*(?:pilot|screw) holes? (?:in|into)|into) (?:a |the )?(?:(?:wall|ceiling|wood|wooden|floor|roof) )*(?:studs?|joists?|beams?)\b/;
const panel =
  /\b(?:(?:breaker|electric(?:al)?|service|fuse|main) (?:panels?|box(?:es)?)|sub ?panels?|fusebox(?:es)?)\b/;

const cut = "cut(?:s|ting)?|snip(?:s|ped|ping)?|saw(?:s|ed|ing)?";
const work =
  cut +
  "|(?:disconnect|reconnect|connect|repair|fix|tighten|loosen|detach|install|pull|unscrew)(?:s|ed|ing)?" +
  "|(?:remov|mov|replac|chang|relocat)(?:e[sd]?|ing)";

function actions(verbs: string) {
  return new RegExp(`\\b(?:${verbs})\\b`, "g");
}

const rules: [RegExp, (text: string) => boolean][] = [
  ...electricalRules,
  [
    actions(`${work}|(?:bypass|adjust)(?:s|ed|ing)?`),
    (text) => gasSupply.test(text),
  ],
  [
    actions(
      cut +
        "|remov(?:e[sd]?|ing)|(?:notch|knock|demolish)(?:es|s|ed|ing)?|tak(?:e[sn]?|ing) (?:down|out)|(?:tear(?:s|ing)?|tore)(?=.*\\bdown\\b)",
    ),
    (text) => support.test(text),
  ],
  [
    actions("drill(?:s|ed|ing)?"),
    (text) =>
      support.test(text) && (!mounting.test(text) || /\bthrough\b/.test(text)),
  ],
  [
    actions(`${work}|rewir(?:e[sd]?|ing)`),
    (text) => conductor.test(text) || panel.test(text) || fixedEquipment(text),
  ],
  [
    actions(
      "handl(?:e[sd]?|ing)|grip(?:s|ped|ping)?|(?:join|sever)(?:s|ed|ing)?|bend(?:s|ing)?",
    ),
    (text) => conductor.test(text),
  ],
];

const pro =
  "(?:(?:an?|the|your) )?(?:licensed )?(?:electrician|pro|professional|plumber|gas fitter|gas technician|contractor|structural engineer)";
const call = `(?:call|ask|contact|hire|get) ${pro}`;
const refusal = "(?:stop|leave it alone)";
const caution = `(?:${refusal}|${call})`;
const warning =
  /\b(?:not|never|don't|won't|rather than|instead of|avoid|without) (?:ever )?(?:(?:be|to|going to|plan to) )?(?:\w+ (?:.* )?or )?(?:(?:try|attempt)(?:ing)? to )?$|\bstop (?:trying|attempting) to $/;
const avoid =
  /\b(?:avoid|without|instead of|rather than|stop(?: short of)?) (?:\w+ing (?:.* )?(?:and|or) )?$/;
const delegate = new RegExp(
  String.raw`\b(?:${pro} (?:needs to|should|must|can)|${call} (?:in )?to|(?:you|we|i) need ${pro} to|(?:have|let) ${pro}) (?:\w+ (?:.* )?(?:and|or) )?(?:safely |ever )?$`,
);
const forHelp = new RegExp(String.raw`\b${call} for (?:help (?:with )?)?$`);
const needsPro = new RegExp(
  String.raw`\b(?:requires?|needs?|(?:should|must|can) be (?:left to|done by)) ${pro}\b`,
);
const leaveToPro = new RegExp(String.raw`\bleave .+ to ${pro}$`);
const referral = new RegExp(
  String.raw`\b(?:which|that) (?:needs?|requires?) ${pro}\b`,
);
// A gerund can name the work alone or in a list. "Try X and opening
// the outlet" is still an instruction, even with a referral attached.
const referralSubject =
  /(?:^|\b(?:means|involves) )(?:\w+ing .+ (?:and|or) )?$/;
const stopBefore = new RegExp(String.raw`\b${refusal}$`);
const advice = new RegExp(String.raw`\b${caution}$`);
const response = new RegExp(String.raw`^(?:you should )?${caution}\b`);
const clauseBoundary =
  /([.,;:!?]|\b(?:then|but|before|after|if|while|(?:and|or) (?=you\b|i\b|we\b))\b|(?=\b(?:without|never|avoid|do not|don't|will not|won't)\b))/;

function conditional(parts: string[], index: number, before: string) {
  // Keep separators so that "if you need to ..., stop" works in either order.
  const previous = parts[index - 2] ?? "";
  const separator = parts[index - 1];
  if (separator === "before" && stopBefore.test(previous))
    return ["", "you ", "i ", "we "].includes(before);
  const following =
    parts[index + 1] === "," && response.test(parts[index + 2] ?? "");
  if (separator === "if" && (following || advice.test(previous)))
    return (
      /^(?:you|i|we) (?:need|have) to $/.test(before) ||
      (!before && /^\w+ing .+ is (?:needed|required)$/.test(parts[index] ?? ""))
    );
  return following && (before === "to " || before === "for ");
}

function warningLists(parts: string[]) {
  // Carry "never X, Y, or Z" only from a negated action, not "if reset won't work, ...".
  const warned = new Set<number>();
  for (let end = 2; end < parts.length; end += 2) {
    if (parts[end - 1] !== "," || !parts[end]?.startsWith("or ")) continue;
    let start = end - 2;
    while (
      start >= 2 &&
      parts[start - 1] === "," &&
      rules.some(([action]) => parts[start]?.search(action) === 0)
    )
      start -= 2;
    const first = parts[start] ?? "";
    if (
      rules.some(([action]) =>
        Array.from(first.matchAll(action)).some((match) =>
          warning.test(first.slice(0, match.index)),
        ),
      )
    ) {
      for (let i = start + 2; i <= end; i += 2) warned.add(i);
    }
  }
  return warned;
}

const verb = new RegExp(
  `^(?:${rules.map(([action]) => action.source).join("|")})$`,
);
const listWarningStart =
  /(?:^not|\b(?:never|don't|(?:do|should|must) not|(?:you|i|we) (?:will not|won't))) (.+)$/;

// In "never cut, splice or strip the wires" only bare verbs share the object.
function negatedVerbList(parts: string[], index: number, before: string) {
  if (parts[index - 1] !== ",") return false;
  const prefix = before.split(" or ");
  if (prefix.pop() !== "" || !prefix.every((word) => verb.test(word)))
    return false;
  let start = index - 2;
  while (parts[start - 1] === "," && verb.test(parts[start] ?? "")) start -= 2;
  // The split before "won't" separates the subject. Keep "I won't open"
  // distinct from "the window won't open" and "if you won't open".
  let first = parts[start] ?? "";
  if (parts[start - 1] === "") {
    start -= 2;
    first = `${parts[start]} ${first}`.trimStart();
  }
  if (parts[start - 1] === "if") return false;
  const action = listWarningStart.exec(first)?.[1];
  return !!action && verb.test(action);
}

const nextAction =
  /^(?:reset|press|push|turn|flip|dry|inspect|look|try|use|call|ask|stop|leave|switch (?:on|off)|plug (?:in|the|a)|check|verify|confirm|make sure|drive)\b/;
const initialVerb = new RegExp(
  `^(?:${rules.map(([action]) => action.source).join("|")})`,
);

// Each object has its own qualifiers and location. A new action is checked
// by its own rule, without inheriting the verb of the previous action.
function hasTarget(
  parts: string[],
  index: number,
  after: string,
  target: (text: string) => boolean,
) {
  // Share "for" only for presence checks, never electrical measurements.
  const presence =
    target === checking &&
    after.startsWith(" for ") &&
    !/\b(?:voltage|current|continuity)\b/.test(after);
  let first = true;
  for (;;) {
    for (const item of after.split(/ (?:and|or) /)) {
      if (!first) {
        const action = initialVerb.exec(item)?.[0];
        if (
          nextAction.test(item) ||
          (action && !["wire", "wiring", "meter"].includes(action))
        )
          return false;
      }
      if (target(first ? item : (presence ? " for " : " ") + item)) return true;
      first = false;
    }
    if (parts[index + 1] !== ",") return false;
    index += 2;
    after = (parts[index] ?? "").replace(/^(?:and|or) /, "");
  }
}

// Only gerund subjects can refer a comma-separated list of work to a pro.
function listNeedsPro(
  parts: string[],
  index: number,
  before: string,
  after: string,
) {
  if (!/^(?:\w+ing (?:and|or) )?$/.test(before)) return false;
  let subject = after;
  while (parts[index + 1] === ",") {
    index += 2;
    const tail = parts[index] ?? "";
    const predicate = tail.search(needsPro);
    if (predicate >= 0) {
      const last = tail.slice(0, predicate);
      return (
        /\b(?:and|or) /.test(last) &&
        !/\b(?:which|that|yourself|on your own|you)\b/.test(
          `${subject} ${last}`,
        )
      );
    }
    subject += ` ${tail}`;
  }
  return false;
}

function allowedClause(parts: string[], index: number, listWarning: boolean) {
  const clause = parts[index] ?? "";
  for (const [action, target] of rules) {
    for (const match of clause.matchAll(action)) {
      const before = clause.slice(0, match.index);
      const after = clause.slice(match.index + match[0].length);
      if (!hasTarget(parts, index, after, target)) continue;
      if (listWarning && (!before || before === "or ")) continue;
      if (negatedVerbList(parts, index, before)) continue;
      if (warning.test(before.split(" and ").at(-1) ?? "")) continue;
      if (delegate.test(before) && !/\b(?:yourself|on your own)\b/.test(after))
        continue;
      if (conditional(parts, index, before)) continue;
      // "Stop testing" and "stop trying to test" are warnings. "Stop to test" isn't.
      if (match[0].replace(/ off$/, "").endsWith("ing")) {
        if (avoid.test(before) || forHelp.test(before)) continue;
        if (
          referral.test(after) ||
          (parts[index + 1] === "," &&
            (parts[index + 2] ?? "").search(referral) === 0)
        ) {
          if (
            !referralSubject.test(before) ||
            /\b(?:yourself|on your own)\b/.test(after)
          )
            return false;
          continue;
        }
        // Only work named as a subject can "need a pro", never an imperative.
        if (listNeedsPro(parts, index, before, after)) continue;
        if (
          (!before || /\b(?:and|or|leave) $/.test(before)) &&
          (needsPro.test(after) || leaveToPro.test(clause))
        )
          continue;
      }
      return false;
    }
  }
  return true;
}

export function allowedAction(text: unknown): boolean {
  if (Array.isArray(text)) return text.every(allowedAction);
  if (typeof text !== "string") return false;
  const parts = normalize(text)
    .split(clauseBoundary)
    .map((part) => part.trim());
  const warned = warningLists(parts);
  for (let index = 0; index < parts.length; index += 2) {
    if (!allowedClause(parts, index, warned.has(index))) return false;
  }
  return true;
}
