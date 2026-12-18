import { defineComponent } from "@openuidev/react-lang";
import { useContext, useId, useState } from "react";
import { z } from "zod";
import { hazards, reasons } from "../../domain/hazards";
import { ScreenContext } from "../Build";

const dangers = {
  gas: ["Gas smell.", "Get out now.", "Call 911 from outside"],
  carbon_monoxide: [
    "Carbon monoxide.",
    "Get out now.",
    "Call 911 from outside",
  ],
  fire: ["Burning or smoke.", "Stay back.", "Call 911 from outside"],
  electricity: ["Live electricity.", "Don't touch it."],
  structure: ["Structural risk.", "Don't cut or drill."],
} as const;

export const StopScreen = defineComponent({
  name: "StopScreen",
  description:
    "Stop for a serious hazard. Must be the only child of RepairScreen.",
  props: z.object({
    reason: z.string(),
    hazard: z.enum(hazards),
  }),
  component: function StopScreen({ props: { hazard } }) {
    const reportId = useId();
    const [expanded, setExpanded] = useState(false);
    const reason = reasons[hazard];
    const screen = useContext(ScreenContext);
    const ms = screen?.timing.doneMs;
    const [danger, action, call] = dangers[hazard];
    return (
      <section className="stop" role="alert" data-hazard={hazard}>
        <div>
          <svg className="warning" viewBox="0 0 24 24" aria-hidden="true">
            <path d="M12 3l10 18H2zM12 10v5M12 18v.01" />
          </svg>
          <h1>
            {danger} <br />
            <span>{action}</span>
          </h1>
        </div>
        <ol>
          {Array.from(
            reason
              .trim()
              .split(/(?<=[.!?])\s+/)
              .entries(),
            ([index, sentence]) => (
              <li key={index}>
                <span className="mono">{index + 1}</span>
                <p>{sentence}</p>
              </li>
            ),
          )}
        </ol>
        {call && /\b911\b/.test(reason) && (
          <a className="call-911" href="tel:911">
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M5 4h4l2 5-2.5 1.5a11 11 0 005 5L15 13l5 2v4a2 2 0 01-2 2A16 16 0 013 6a2 2 0 012-2z" />
            </svg>
            {call}
          </a>
        )}
        {screen?.input.text && (
          <div>
            <p
              id={reportId}
              className={expanded ? "stop-quote" : "stop-quote line-clamp-3"}
            >
              “{screen.input.text}”
            </p>
            <button
              type="button"
              className="text-sm text-stop-text underline"
              aria-controls={reportId}
              aria-expanded={expanded}
              onClick={() => setExpanded(!expanded)}
            >
              {expanded ? "Collapse my message" : "Show my message"}
            </button>
          </div>
        )}
        <p className="stop-note">
          Stopped by FixFrame's safety rules
          {ms !== undefined && ` in ${Math.round(ms)}\u00a0ms`}.
        </p>
      </section>
    );
  },
});
