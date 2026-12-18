import {
  createLibrary,
  defineComponent,
  reactive,
  useIsStreaming,
  useRendererQuery,
  useStateField,
  useTriggerAction,
} from "@openuidev/react-lang";
import {
  createContext,
  type ReactNode,
  useContext,
  useId,
  useState,
} from "react";
import { z } from "zod";
import { isHazard, strongest } from "../../domain/hazards";
import { checksComplete } from "../../domain/repair";
import { BuildProgress, ScreenContext } from "../Build";
import { Receipts } from "../Details";
import { DiyOrPro, PartsList, ProList } from "./Shopping";
import { Checklist, RepairSteps } from "./Steps";
import { StopScreen } from "./Stop";

export { promptOptions } from "./prompt-options";
export { Area } from "./Shopping";
export { StepActions } from "./Steps";
export const CauseAvailability = createContext<{
  available: (option: string) => boolean;
  reason: string;
} | null>(null);

const Diagnosis = defineComponent({
  name: "Diagnosis",
  description:
    "Explain the likely issue and evidence. Options let the user correct it.",
  props: z.object({
    issue: z.string(),
    evidence: z.string(),
    options: z.array(z.string()).optional(),
  }),
  component: function Diagnosis({ props: { issue, evidence, options } }) {
    const availability = useContext(CauseAvailability);
    const hint = useId();
    const trigger = useTriggerAction();
    const streaming = useIsStreaming();
    const input = useContext(ScreenContext)?.input;
    const [picked, setPicked] = useState<string>();
    const cause = input?.cause ?? picked;
    return (
      <section className="hero">
        <div className="hero-copy">
          <UserQuote />
          <h1>{issue}</h1>
          <p className="evidence">{evidence}</p>
        </div>
        {cause ? (
          <span className="cause">Selected cause · {cause}</span>
        ) : options?.length ? (
          <div className="causes">
            {Array.from(options.entries(), ([index, option]) => {
              const missing = availability && !availability.available(option);
              return (
                <button
                  key={index}
                  type="button"
                  className="option-button"
                  disabled={streaming || !!missing}
                  aria-describedby={missing ? hint : undefined}
                  onClick={() => {
                    setPicked(option);
                    trigger(option);
                  }}
                >
                  {option}
                </button>
              );
            })}
            {availability &&
              options.some((option) => !availability.available(option)) && (
                <p id={hint} className="w-full text-sm text-muted">
                  {availability.reason}
                </p>
              )}
          </div>
        ) : null}
      </section>
    );
  },
});

function UserQuote() {
  const input = useContext(ScreenContext)?.input;
  if (!input) return null;
  return (
    <>
      <div className="eyebrow mono">
        {input.text ? "You said" : "Your photo"}
      </div>
      <p className="user-quote">
        {input.text ? `“${input.text}”` : input.photo?.name}
      </p>
    </>
  );
}

type Child = { typeName: string; props: Record<string, unknown> };

function ScreenLayout({
  title,
  nodes,
  renderNode,
}: {
  title: string;
  nodes: Child[];
  renderNode: (value: unknown) => ReactNode;
}) {
  const [ticks, setTicks] = useState(new Map<number, Set<number>>());
  function complete(values: typeof ticks) {
    return (
      nodes.some((node) => node.typeName === "SafetyGate") &&
      nodes.every(
        ({ typeName, props }, position) =>
          typeName !== "SafetyGate" ||
          (Array.isArray(props.checks) &&
            checksComplete(values.get(position) ?? new Set(), props.checks)),
      )
    );
  }
  const allDone = complete(ticks);
  const screen = useContext(ScreenContext);
  const { isLoading } = useRendererQuery();
  const streaming = useIsStreaming();
  const blocks = Array.from(nodes.entries(), ([position, node]) => {
    function update(next: Set<number>) {
      const updated = new Map(ticks).set(position, next);
      setTicks(updated);
      return complete(updated);
    }
    return (
      <Checklist.Provider
        key={position}
        value={{
          checked: ticks.get(position) ?? new Set(),
          update,
          complete: allDone,
        }}
      >
        {renderNode(node)}
      </Checklist.Provider>
    );
  });
  const ofType = (name: string) =>
    blocks.filter((_, i) => nodes[i]?.typeName === name);
  const hero = ofType("Diagnosis");
  const side = [
    ...ofType("DiyOrPro"),
    ...ofType("PartsList"),
    ...ofType("ProList"),
  ];
  const body = [...ofType("SafetyGate"), ...ofType("RepairSteps")];
  const other = blocks.filter(
    (block) =>
      !hero.includes(block) && !side.includes(block) && !body.includes(block),
  );
  return (
    <article className="screen">
      {hero.length ? (
        hero
      ) : (
        <section className="hero">
          <div>
            <UserQuote />
            <h1>{title}</h1>
          </div>
        </section>
      )}
      <BuildProgress names={nodes.map((node) => node.typeName)} />
      <div className="columns">
        <div className="main-column">
          {body}
          {screen?.receipts && (
            <Receipts
              receipts={screen.receipts}
              loading={isLoading || streaming}
            />
          )}
          {other}
        </div>
        {!!side.length && <aside>{side}</aside>}
      </div>
    </article>
  );
}

const SafetyGate = defineComponent({
  name: "SafetyGate",
  description: "Checks to confirm before any repair steps. Bind safe to $safe.",
  props: z.object({
    hazard: z.enum(["water", "electricity", "general"]),
    checks: z.array(z.string()),
    safe: reactive(z.boolean()),
  }),
  component: function SafetyGate({ props: { hazard, checks, safe } }) {
    const field = useStateField("safe", safe);
    const checklist = useContext(Checklist);
    const streaming = useIsStreaming();
    if (!checklist) return null;
    const { checked, update } = checklist;
    function toggle(index: number) {
      const next = new Set(checked);
      if (next.has(index)) next.delete(index);
      else next.add(index);
      field.setValue(update(next));
    }
    const done = checklist.complete && !streaming;
    return (
      <section
        className={done ? "repair-card gate complete" : "repair-card gate"}
      >
        <div className="section-title">
          <h2>Make it safe first · {hazard}</h2>
          <span className="mono">
            {checked.size} of {checks.length} · videos{" "}
            {done ? "unlocked" : "locked"}
          </span>
        </div>
        <div className="track">
          <div
            style={{ width: `${(100 * checked.size) / (checks.length || 1)}%` }}
          />
        </div>
        <div className="checks">
          {Array.from(checks.entries(), ([index, check]) => (
            <label key={index}>
              <input
                type="checkbox"
                disabled={streaming}
                checked={checked.has(index)}
                onChange={() => toggle(index)}
              />
              {check}
            </label>
          ))}
        </div>
      </section>
    );
  },
});

// A partial or invalid tree can contain nested arrays and screens. Look for
// warnings throughout the tree before rendering any repair content.
function findStop(value: unknown): Child | undefined {
  if (!value || typeof value !== "object") return;
  if (
    "typeName" in value &&
    value.typeName === "StopScreen" &&
    "props" in value
  ) {
    const child = value as Child;
    return isHazard(child.props.hazard) ? child : undefined;
  }
  let stop: Child | undefined;
  for (const nested of Object.values(value)) {
    const warning = findStop(nested);
    if (
      warning &&
      strongest(stop?.props.hazard, warning.props.hazard) ===
        warning.props.hazard
    )
      stop = warning;
  }
  return stop;
}

function screenChildren(value: unknown): Child[] {
  if (Array.isArray(value)) return value.flatMap(screenChildren);
  if (
    !value ||
    typeof value !== "object" ||
    !("typeName" in value) ||
    !("props" in value)
  )
    return [];
  const node = value as Child;
  return node.typeName === "RepairScreen"
    ? screenChildren(node.props.children)
    : [node];
}

const repairChild = z.union([
  Diagnosis.ref,
  SafetyGate.ref,
  RepairSteps.ref,
  PartsList.ref,
  DiyOrPro.ref,
  ProList.ref,
]);
const RepairScreen = defineComponent({
  name: "RepairScreen",
  description: "Root with relevant repair components or a single StopScreen.",
  props: z.object({
    title: z.string(),
    children: z.union([
      z.array(repairChild),
      z.array(StopScreen.ref).length(1),
    ]),
  }),
  component: ({ props: { title, children }, renderNode }) => {
    const stop = findStop(children);
    if (stop) return renderNode(stop);
    const nodes = screenChildren(children);
    const gates = nodes.flatMap(({ typeName, props }, position) =>
      typeName === "SafetyGate" ? [[position, props.hazard, props.checks]] : [],
    );
    return (
      <ScreenLayout
        title={title}
        key={JSON.stringify(gates)}
        nodes={nodes}
        renderNode={renderNode}
      />
    );
  },
});

export const library = createLibrary({
  root: "RepairScreen",
  components: [
    RepairScreen,
    Diagnosis,
    SafetyGate,
    RepairSteps,
    PartsList,
    DiyOrPro,
    ProList,
    StopScreen,
  ],
});
