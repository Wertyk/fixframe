import {
  defineComponent,
  reactive,
  useIsStreaming,
  useStateField,
} from "@openuidev/react-lang";
import { createContext, useContext, useEffect, useRef, useState } from "react";
import { z } from "zod";
import type { StepTarget } from "../../application/ports";
import type { StepChange } from "../../domain/session";
import { Skeleton } from "../Build";
import { useLookup } from "./lookup";
import { moment } from "./schemas";
// Require actual ticks as well as the binding. A generated $safe = true or
// a missing gate must never grant access to the player.
export const Checklist = createContext<{
  checked: ReadonlySet<number>;
  update: (next: Set<number>) => boolean;
  complete: boolean;
} | null>(null);

export const StepActions = createContext<{
  report: (target: StepTarget) => void;
  change?: StepChange;
} | null>(null);

type Clip = z.infer<typeof moment>;

function time(seconds: number) {
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

function PlayMark() {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24">
      <path d="M7 5v14l11-7z" />
    </svg>
  );
}

function Video({ clip }: { clip: Clip }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <div className="player">
        {open ? (
          <iframe
            title={clip.title}
            allowFullScreen
            src={`https://www.youtube-nocookie.com/embed/${encodeURIComponent(clip.video)}?start=${clip.second}&end=${clip.end}`}
          />
        ) : (
          <>
            <svg className="blueprint" viewBox="0 0 640 360" aria-hidden="true">
              <path d="M150 300h340M220 300v-90h200v90M260 210v-60h120v60M300 150V90h40v60" />
              <path
                className="text-accent"
                d="M420 120c40-20 90-10 110 30M320 40V20"
              />
              <rect
                className="text-accent"
                x="290"
                y="40"
                width="60"
                height="50"
                rx="8"
              />
            </svg>
            <span className="clip-title">{clip.title}</span>
            <button
              type="button"
              className="play"
              aria-label={`Play from ${time(clip.second)}`}
              onClick={() => setOpen(true)}
            >
              <PlayMark />
            </button>
          </>
        )}
      </div>
      {open && (
        <button
          className="option-button"
          type="button"
          onClick={() => setOpen(false)}
        >
          Close video
        </button>
      )}
      <div className="clip-line mono">
        <span className="play-chip">
          <PlayMark />
          {time(clip.second)}
        </span>
        <span className="clip-bar" />
        {time(clip.end)} · {clip.end - clip.second}&nbsp;s clip
      </div>
    </>
  );
}

function UpdatedStep() {
  const [visible, setVisible] = useState(true);
  useEffect(() => {
    const timer = setTimeout(() => setVisible(false), 3000);
    return () => clearTimeout(timer);
  }, []);
  return visible ? (
    <span role="status" className="updated">
      Updated
    </span>
  ) : null;
}

export const RepairSteps = defineComponent({
  name: "RepairSteps",
  description:
    "Use steps, video_moments result.items and the same $safe as SafetyGate.",
  props: z.object({
    steps: z.array(z.string()),
    moments: z.array(moment),
    safe: reactive(z.boolean()),
  }),
  component: function RepairSteps({
    statementId,
    props: { steps, moments, safe },
  }) {
    const field = useStateField("safe", safe);
    const { isLoading, failure, current } = useLookup(statementId, steps);
    const actions = useContext(StepActions);
    const checklist = useContext(Checklist);
    const streaming = useIsStreaming();
    const panel = useRef<HTMLDivElement>(null);
    const [selected, setSelected] = useState(0);
    const unlocked =
      field.isReactive &&
      field.value === true &&
      checklist?.complete &&
      !streaming;
    const index = steps?.[selected] ? selected : 0;
    const stepText = steps?.[index];
    const change = actions?.change;
    const status =
      change?.plan === statementId && change?.step === index + 1
        ? change.status
        : undefined;
    const clips =
      current && Array.isArray(moments)
        ? moments.filter((item) => item.end > item.second)
        : [];
    const clip = clips.find((item) => item.step === index + 1);
    const pending = change?.status === "pending";
    return (
      <section className="repair-card steps">
        <div className="section-title">
          <h2>Repair steps</h2>
          {clips.length > 0 && <p>Clips found in the video's subtitles</p>}
        </div>
        {streaming ? (
          <Skeleton label="Building repair steps" />
        ) : (
          <div className="step-layout">
            <ol aria-disabled={!unlocked} className="step-list">
              {Array.from(steps.entries(), ([i, step]) => {
                const video = clips.find((item) => item.step === i + 1);
                const updated =
                  change &&
                  change.plan === statementId &&
                  change.step === i + 1 &&
                  change.status === "updated";
                return (
                  <li key={i}>
                    <button
                      type="button"
                      disabled={!unlocked}
                      aria-current={index === i ? "step" : undefined}
                      onClick={() => {
                        setSelected(i);
                        panel.current?.scrollIntoView?.({ block: "nearest" });
                      }}
                    >
                      <span className="step-number mono">{i + 1}</span>
                      <span className="step-text">
                        {updated && <UpdatedStep />}
                        {step}
                      </span>
                      {video &&
                        (unlocked ? (
                          <span className="play-chip mono">
                            <PlayMark />
                            {time(video.second)}
                          </span>
                        ) : (
                          <span className="mono text-muted">locked</span>
                        ))}
                    </button>
                  </li>
                );
              })}
            </ol>
            <div ref={panel} className="step-panel">
              <h3>
                Step {index + 1} of {steps.length}{" "}
                {status === "updated" && <UpdatedStep />}
              </h3>
              {isLoading && !clip ? (
                <div className="player">
                  <Skeleton label="Looking for video moments" rows={1} />
                </div>
              ) : !clip ? (
                <div className="player">
                  <p>{failure ?? "No video for this step"}</p>
                </div>
              ) : !unlocked ? (
                <div className="player">
                  <div>
                    <svg
                      className="lock"
                      viewBox="0 0 24 24"
                      aria-hidden="true"
                    >
                      <rect x="5" y="11" width="14" height="10" rx="2" />
                      <path d="M8 11V8a4 4 0 018 0v3" />
                    </svg>
                    Videos unlock after the safety checks
                  </div>
                </div>
              ) : (
                <Video key={JSON.stringify([steps, index, clip])} clip={clip} />
              )}
              <p className="selected-instruction">{stepText}</p>
              {unlocked && clip?.quote && <blockquote>{clip.quote}</blockquote>}
              <div className="step-navigation">
                <button
                  type="button"
                  className="option-button"
                  disabled={!unlocked || index === 0}
                  onClick={() => setSelected(index - 1)}
                >
                  Back
                </button>
                <button
                  type="button"
                  className="primary"
                  disabled={!unlocked || index === steps.length - 1}
                  onClick={() => setSelected(index + 1)}
                >
                  Done, next step
                </button>
              </div>
              {unlocked && actions && statementId && stepText && (
                <button
                  type="button"
                  className="option-button replace"
                  disabled={pending}
                  onClick={() =>
                    actions.report({
                      plan: statementId,
                      step: index + 1,
                      stepText,
                    })
                  }
                >
                  This didn't work
                </button>
              )}
              {status === "pending" && (
                <p role="status">Finding another way…</p>
              )}
              {status === "failed" && (
                <p role="alert">Couldn't replace this step. Try again.</p>
              )}
            </div>
          </div>
        )}
      </section>
    );
  },
});
