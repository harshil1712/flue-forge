import { describe, expect, it } from "vitest";
import {
  activityEventToEntry,
  createActivityReducer,
  type ActivityEntry,
} from "../src/activity.js";

describe("createActivityReducer", () => {
  it("keeps only the most recent entries within the limit", () => {
    const reducer = createActivityReducer(2);
    reducer.update({ toolCallId: "a", toolName: "bash", status: "running" });
    reducer.update({ toolCallId: "b", toolName: "write", status: "running" });
    reducer.update({ toolCallId: "c", toolName: "read", status: "running" });

    expect(reducer.entries.map((entry) => entry.toolCallId)).toEqual(["b", "c"]);
  });

  it("updates an existing entry in place without reordering", () => {
    const reducer = createActivityReducer();
    reducer.update({ toolCallId: "a", toolName: "bash", status: "running" });
    reducer.update({ toolCallId: "b", toolName: "read", status: "running" });
    reducer.update({ toolCallId: "a", toolName: "bash", status: "pass", durationMs: 12 });

    expect(reducer.entries).toEqual([
      { toolCallId: "a", toolName: "bash", status: "pass", durationMs: 12 },
      { toolCallId: "b", toolName: "read", status: "running" },
    ]);
  });

  it("preserves the tool name from the input event when completing", () => {
    const reducer = createActivityReducer();
    reducer.update({ toolCallId: "a", toolName: "write", status: "running" });
    reducer.update({ toolCallId: "a", toolName: "tool", status: "fail", durationMs: 3 });

    expect(reducer.entries[0]).toEqual(
      { toolCallId: "a", toolName: "write", status: "fail", durationMs: 3 },
    );
  });
});

describe("activityEventToEntry", () => {
  it("maps a tool-input to a running entry", () => {
    expect(activityEventToEntry({
      type: "tool-input",
      toolCallId: "c1",
      toolName: "bash",
    })).toEqual({ toolCallId: "c1", toolName: "bash", status: "running" });
  });

  it("maps a tool-output to a passing entry with duration", () => {
    expect(activityEventToEntry({
      type: "tool-output",
      toolCallId: "c1",
      durationMs: 42,
    })).toEqual({ toolCallId: "c1", toolName: "tool", status: "pass", durationMs: 42 });
  });

  it("maps a tool-output-error to a failing entry", () => {
    expect(activityEventToEntry({
      type: "tool-output-error",
      toolCallId: "c1",
      durationMs: 7,
    })).toEqual({ toolCallId: "c1", toolName: "tool", status: "fail", durationMs: 7 });
  });
});