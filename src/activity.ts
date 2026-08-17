export type ActivityStatus = "running" | "pass" | "fail";

export interface ActivityEntry {
  toolCallId: string;
  toolName: string;
  status: ActivityStatus;
  durationMs?: number;
}

export interface ActivityReducer {
  readonly entries: ActivityEntry[];
  update: (entry: ActivityEntry) => void;
}

export function createActivityReducer(limit = 5): ActivityReducer {
  let entries: ActivityEntry[] = [];

  const update = (entry: ActivityEntry) => {
    const existingIndex = entries.findIndex(
      (item) => item.toolCallId === entry.toolCallId,
    );
    if (existingIndex === -1) {
      entries = [...entries, entry].slice(-limit);
      return;
    }
    entries = entries.map((item, index) => {
      if (index !== existingIndex) return item;
      const toolName = entry.toolName !== "tool" ? entry.toolName : item.toolName;
      return { ...item, ...entry, toolName };
    });
  };

  return {
    get entries() {
      return entries;
    },
    update,
  };
}

export function activityEventToEntry(
  event: {
    type: "tool-input" | "tool-output" | "tool-output-error";
    toolCallId: string;
    toolName?: string;
    durationMs?: number;
  },
): ActivityEntry {
  switch (event.type) {
    case "tool-input":
      return {
        toolCallId: event.toolCallId,
        toolName: event.toolName ?? "tool",
        status: "running",
      };
    case "tool-output":
      return {
        toolCallId: event.toolCallId,
        toolName: "tool",
        status: "pass",
        ...(event.durationMs !== undefined ? { durationMs: event.durationMs } : {}),
      };
    case "tool-output-error":
      return {
        toolCallId: event.toolCallId,
        toolName: "tool",
        status: "fail",
        ...(event.durationMs !== undefined ? { durationMs: event.durationMs } : {}),
      };
  }
}