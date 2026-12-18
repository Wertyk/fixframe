import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { createRepair } from "./application/repair";
import { browserArea } from "./infrastructure/area";
import { fetchScreen, fetchTool } from "./infrastructure/http";
import { createProgramParser } from "./infrastructure/parser";
import {
  createReplay,
  type Recording,
  recordedArea,
} from "./infrastructure/replay";
import { App } from "./presentation/App";
import { library } from "./presentation/openui/library";
import { RecordedApp } from "./presentation/RecordedApp";
import "./presentation/styles.css";

const root = document.getElementById("root");
if (!root) {
  throw new Error("Missing root element");
}

function page() {
  const parser = createProgramParser(library.toJSONSchema(), library.root);
  const id = new URLSearchParams(location.search).get("demo");
  const demoOnly = import.meta.env.VITE_DEMO_ONLY === "true";
  if (!demoOnly && id === null) {
    return (
      <App repair={createRepair(fetchScreen, fetchTool, parser, browserArea)} />
    );
  }

  const files = import.meta.glob<Recording>("./demo/*.json", {
    eager: true,
    import: "default",
  });
  const scenarios = Object.entries(files).map(([path, { input }]) => ({
    id: path.slice("./demo/".length, -".json".length),
    input,
  }));
  const { screens, tools } = createReplay(Object.values(files));
  const repair = createRepair(screens, tools, parser, {
    read: () => recordedArea,
    write: () => {},
  });
  return (
    <RecordedApp
      repair={repair}
      scenarios={scenarios}
      id={id ?? ""}
      liveAvailable={!demoOnly}
    />
  );
}

createRoot(root).render(<StrictMode>{page()}</StrictMode>);
