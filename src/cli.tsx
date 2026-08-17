#!/usr/bin/env -S node --experimental-ffi

import { randomUUID } from "node:crypto";
import { createCliRenderer } from "@opentui/core";
import { createRoot, useKeyboard, useRenderer, useTerminalDimensions } from "@opentui/react";
import { useEffect, useMemo, useRef, useState } from "react";
import { init, AgentRunError } from "@flue/runtime";
import type {
  AgentInstanceHandle,
  ConversationStreamChunk,
  DispatchReceipt,
} from "@flue/runtime";
import { start } from "@flue/runtime/node";
import { ForgeBuilder, ForgePlanner } from "./agents/forge.js";
import { activityEventToEntry, createActivityReducer, type ActivityEntry } from "./activity.js";
import { formatEnvironmentProblems, loadLocalEnvironment, validateForgeEnvironment } from "./env.js";
import { createForgeProviders } from "./providers.js";
import {
  prepareTargetDirectory,
  resolveTargetDirectory,
  scaffoldProject,
  type TargetDirectory,
} from "./tools/project.js";
import {
  formatVerification,
  planVerificationCommands,
  runVerification,
  type VerificationResult,
} from "./tools/verify.js";

type Stage = "starting" | "planning" | "approval" | "building" | "verifying" | "done" | "error" | "stopped";
type StepStatus = "pending" | "running" | "pass" | "fail";
type BuildOutcome = "done" | "failed" | "cancelled";

interface TranscriptEntry {
  role: "you" | "forge" | "system";
  text: string;
}

interface VerifyStepView {
  name: string;
  status: StepStatus;
}

interface RetryAction {
  label: string;
  run: () => Promise<void>;
}

const PLAN_PATTERN = /<forge-plan>\s*([\s\S]*?)\s*<\/forge-plan>/;

const THEME = {
  background: "#091014",
  panel: "#101a20",
  panelRaised: "#152229",
  border: "#29404a",
  text: "#d8e2e6",
  muted: "#71838c",
  cyan: "#57d3d9",
  orange: "#ff8a3d",
  green: "#65d58a",
  yellow: "#e9c46a",
  red: "#ff6b6b",
} as const;

const WORKFLOW: Array<{ stage: Stage; label: string }> = [
  { stage: "planning", label: "PLAN" },
  { stage: "approval", label: "APPROVE" },
  { stage: "building", label: "BUILD" },
  { stage: "verifying", label: "VERIFY" },
  { stage: "done", label: "DONE" },
];

function stageIndex(stage: Stage): number {
  if (stage === "starting") return 0;
  return WORKFLOW.findIndex((item) => item.stage === stage);
}

function stageColor(stage: Stage): string {
  if (stage === "error") return THEME.red;
  if (stage === "stopped") return THEME.yellow;
  if (stage === "done") return THEME.green;
  if (stage === "approval") return THEME.yellow;
  return THEME.cyan;
}

function shortenMiddle(value: string, maxLength: number): string {
  if (value.length <= maxLength) return value;
  const side = Math.max(4, Math.floor((maxLength - 1) / 2));
  return `${value.slice(0, side)}…${value.slice(-side)}`;
}

function StageRail({ stage, compact }: { stage: Stage; compact: boolean }) {
  const current = stageIndex(stage);
  if (compact) {
    const label = stage === "error"
      ? "ERROR"
      : stage === "stopped"
        ? "STOPPED"
        : (WORKFLOW[current]?.label ?? "START");
    return <text fg={stageColor(stage)}><strong>● {label}</strong></text>;
  }

  return (
    <box flexDirection="row" gap={1}>
      {WORKFLOW.map((item, index) => {
        const complete = stage === "done" || (current > index && stage !== "error" && stage !== "stopped");
        const active = current === index && stage !== "error" && stage !== "stopped";
        return (
          <text key={item.stage} fg={active ? stageColor(stage) : complete ? THEME.green : THEME.muted}>
            {complete ? "✓" : active ? "●" : "○"} {item.label}
          </text>
        );
      })}
    </box>
  );
}

function VerificationCard({ result }: { result: VerificationResult }) {
  return (
    <box
      flexDirection="column"
      border
      borderStyle="rounded"
      borderColor={result.ok ? THEME.green : THEME.red}
      backgroundColor={THEME.panel}
      paddingLeft={1}
      paddingRight={1}
      marginBottom={1}
    >
      <text fg={result.ok ? THEME.green : THEME.red}>
        <strong>{result.ok ? "VERIFICATION PASSED" : "VERIFICATION FAILED"}</strong>
      </text>
      <box flexDirection="row" gap={2} flexWrap="wrap">
        {result.steps.map((step) => (
          <text key={step.name} fg={step.exitCode === 0 ? THEME.green : THEME.red}>
            {step.exitCode === 0 ? "✓" : "✕"} {step.name}
          </text>
        ))}
      </box>
    </box>
  );
}

function stepColor(status: StepStatus): string {
  if (status === "pass") return THEME.green;
  if (status === "fail") return THEME.red;
  if (status === "running") return THEME.cyan;
  return THEME.muted;
}

function stepGlyph(status: StepStatus): string {
  if (status === "pass") return "✓";
  if (status === "fail") return "✕";
  if (status === "running") return "●";
  return "○";
}

function VerificationProgress({ steps }: { steps: VerifyStepView[] }) {
  return (
    <box
      flexDirection="column"
      border
      borderStyle="rounded"
      borderColor={THEME.cyan}
      backgroundColor={THEME.panel}
      paddingLeft={1}
      paddingRight={1}
      marginBottom={1}
      title=" VERIFYING "
      titleColor={THEME.cyan}
    >
      <box flexDirection="row" gap={2} flexWrap="wrap">
        {steps.map((step) => (
          <text key={step.name} fg={stepColor(step.status)}>
            {stepGlyph(step.status)} {step.name}
          </text>
        ))}
      </box>
    </box>
  );
}

function formatDuration(milliseconds: number): string {
  if (milliseconds < 1000) return `${Math.round(milliseconds)}ms`;
  return `${(milliseconds / 1000).toFixed(1)}s`;
}

function ActivityCard({ entries }: { entries: ActivityEntry[] }) {
  if (entries.length === 0) return null;
  return (
    <box
      flexDirection="column"
      border
      borderStyle="rounded"
      borderColor={THEME.muted}
      backgroundColor={THEME.panel}
      paddingLeft={1}
      paddingRight={1}
      marginBottom={1}
      title=" TOOL ACTIVITY "
      titleColor={THEME.muted}
    >
      {entries.map((entry) => {
        const glyph = entry.status === "pass" ? "✓" : entry.status === "fail" ? "✕" : "●";
        const fg = entry.status === "pass" ? THEME.green : entry.status === "fail" ? THEME.red : THEME.cyan;
        const duration = entry.durationMs !== undefined
          ? ` · ${formatDuration(entry.durationMs)}`
          : "";
        return (
          <text key={entry.toolCallId} fg={fg} truncate>
            {glyph} {entry.toolName}{duration}
          </text>
        );
      })}
    </box>
  );
}

function ForgeApp({ targetInput }: { targetInput: string }) {
  const renderer = useRenderer();
  const { width, height } = useTerminalDimensions();
  const runtime = useRef<Awaited<ReturnType<typeof start>> | null>(null);
  const target = useRef<TargetDirectory | null>(null);
  const plannerId = useMemo(() => `planner-${randomUUID()}`, []);
  const builderId = useMemo(() => `builder-${randomUUID()}`, []);
  const [stage, setStage] = useState<Stage>("starting");
  const [input, setInput] = useState("");
  const [plan, setPlan] = useState("");
  const [status, setStatus] = useState("Starting Flue runtime…");
  const [targetPath, setTargetPath] = useState(targetInput);
  const [transcript, setTranscript] = useState<TranscriptEntry[]>([]);
  const [verification, setVerification] = useState<VerificationResult | null>(null);
  const [verifySteps, setVerifySteps] = useState<VerifyStepView[]>([]);
  const [activity, setActivity] = useState<ActivityEntry[]>([]);
  const [queueCount, setQueueCount] = useState(0);
  const [retryLabel, setRetryLabel] = useState<string | null>(null);
  const [spinnerFrame, setSpinnerFrame] = useState(0);

  const operationRef = useRef<AbortController | null>(null);
  const activeHandleRef = useRef<AgentInstanceHandle | null>(null);
  const cancelledRef = useRef(false);
  const quittingRef = useRef(false);
  const busyRef = useRef(false);
  const retryRef = useRef<RetryAction | null>(null);
  const queueRef = useRef<string[]>([]);
  const builderHandleRef = useRef<AgentInstanceHandle | null>(null);
  const activityReducerRef = useRef(createActivityReducer(5));

  const compact = width < 72;
  const busy = stage === "starting" || stage === "building" || stage === "verifying";
  const spinner = ["◐", "◓", "◑", "◒"][spinnerFrame] ?? "◐";

  const append = (entry: TranscriptEntry) => {
    setTranscript((current) => [...current, entry]);
  };

  const setRetry = (action: RetryAction | null) => {
    retryRef.current = action;
    setRetryLabel(action?.label ?? null);
  };

  function beginOperation(): AbortSignal {
    const controller = new AbortController();
    operationRef.current = controller;
    return controller.signal;
  }

  function clearOperation(signal: AbortSignal) {
    if (operationRef.current?.signal === signal) operationRef.current = null;
  }

  function enqueue(message: string) {
    queueRef.current = [...queueRef.current, message];
    setQueueCount(queueRef.current.length);
  }

  function dequeue(): string {
    const [next, ...rest] = queueRef.current;
    queueRef.current = rest;
    setQueueCount(rest.length);
    return next ?? "";
  }

  function drainPlannerQueue(): string {
    return dequeue();
  }

  function drainBuilderQueue(): string {
    const all = queueRef.current.slice();
    queueRef.current = [];
    setQueueCount(0);
    return all.join("\n");
  }

  function isCancellation(error: unknown): boolean {
    return cancelledRef.current
      || (error instanceof AgentRunError && error.outcome === "aborted")
      || (error instanceof Error && error.name === "AbortError")
      || (error instanceof DOMException && error.name === "AbortError");
  }

  function enterStopped(message: string, retry: RetryAction) {
    if (quittingRef.current) return;
    setStage("stopped");
    setStatus(message);
    setRetry(retry);
  }

  function enterError(error: unknown, retry: RetryAction | null) {
    if (quittingRef.current) return;
    setStage("error");
    setStatus(error instanceof Error ? error.message : String(error));
    setRetry(retry);
  }

  async function quit() {
    if (quittingRef.current) return;
    quittingRef.current = true;
    cancelCurrentWork();
    const currentRuntime = runtime.current;
    runtime.current = null;
    try {
      if (currentRuntime) await currentRuntime.stop();
    } finally {
      renderer.destroy();
    }
  }

  function cancelCurrentWork() {
    cancelledRef.current = true;
    operationRef.current?.abort();
    const handle = activeHandleRef.current;
    if (handle) void handle.abort();
  }

  function recordToolEvent(event: ConversationStreamChunk) {
    if (event.type !== "tool-input" && event.type !== "tool-output" && event.type !== "tool-output-error") {
      return;
    }
    activityReducerRef.current.update(activityEventToEntry(event));
    setActivity(activityReducerRef.current.entries);
  }

  function handleToolEvent(event: ConversationStreamChunk) {
    recordToolEvent(event);
  }

  useKeyboard((key) => {
    if (key.name === "escape") {
      if (input) {
        setInput("");
        return;
      }
      if (busy) {
        cancelCurrentWork();
        return;
      }
      if (stage === "done" || stage === "error" || stage === "stopped") {
        void quit();
        return;
      }
      return;
    }
    if (key.name === "y" && key.ctrl && stage === "approval" && !input) {
      append({ role: "you", text: "Approved." });
      void startBuild();
      return;
    }
    if (key.name === "r" && !input && (stage === "error" || stage === "stopped") && retryRef.current) {
      if (busyRef.current) return;
      const retry = retryRef.current;
      setRetry(null);
      void retry.run();
      return;
    }
    if (key.name === "q" && (stage === "error" || stage === "stopped")) {
      void quit();
      return;
    }
  });

  useEffect(() => {
    if (!busy) return;
    const timer = setInterval(() => setSpinnerFrame((frame) => (frame + 1) % 4), 120);
    return () => clearInterval(timer);
  }, [busy]);

  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        target.current = await resolveTargetDirectory(targetInput);
        setTargetPath(target.current.absolutePath);
        runtime.current = await start({
          agents: [ForgePlanner, ForgeBuilder],
          providers: createForgeProviders(),
        });
        if (!active) return;
        setStage("planning");
        setStatus(`Target: ${target.current.absolutePath}`);
        append({
          role: "system",
          text: "Describe the Flue agent you want to build.",
        });
      } catch (error) {
        if (!active) return;
        enterError(error, null);
      }
    })();

    return () => {
      active = false;
      const currentRuntime = runtime.current;
      runtime.current = null;
      if (currentRuntime) void currentRuntime.stop();
    };
  }, [targetInput]);

  async function runVerificationWithProgress(signal: AbortSignal): Promise<VerificationResult> {
    const selectedTarget = target.current;
    if (!selectedTarget) throw new Error("Target directory is unavailable.");
    const commands = await planVerificationCommands(selectedTarget.absolutePath);
    setVerification(null);
    setVerifySteps(commands.map((command) => ({ name: command.name, status: "pending" })));
    setStage("verifying");
    setStatus("Running local verification…");
    return runVerification(selectedTarget.absolutePath, {
      signal,
      callbacks: {
        onStepStart: (step) => {
          setVerifySteps((current) => current.map((item) =>
            item.name === step.name ? { name: item.name, status: "running" } : item));
        },
        onStepFinish: (step) => {
          setVerifySteps((current) => current.map((item) =>
            item.name === step.name
              ? { name: item.name, status: step.exitCode === 0 ? "pass" : "fail" }
              : item));
        },
      },
    });
  }

  async function buildLoop(
    builder: AgentInstanceHandle,
    initialReceipt: DispatchReceipt,
    signal: AbortSignal,
  ): Promise<BuildOutcome> {
    let receipt = initialReceipt;
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      signal.throwIfAborted();
      setStage("building");
      setStatus(attempt === 1
        ? "Builder is implementing the plan…"
        : `Builder is fixing the failed verification (${attempt}/3)…`);

      let reply;
      try {
        reply = await builder.read(receipt, {
          signal: AbortSignal.any([signal, AbortSignal.timeout(30 * 60_000)]),
          onEvent: handleToolEvent,
        });
      } catch (error) {
        if (signal.aborted || (error instanceof AgentRunError && error.outcome === "aborted")) {
          return "cancelled";
        }
        throw error;
      }
      signal.throwIfAborted();
      append({ role: "forge", text: reply.text });

      const result = await runVerificationWithProgress(signal);
      setVerification(result);
      const report = formatVerification(result);

      if (result.ok) {
        setStage("done");
        setStatus(`Build verified locally: ${target.current?.absolutePath}`);
        return "done";
      }

      if (attempt === 3) {
        setStage("error");
        setStatus("Verification still fails after three implementation attempts.");
        return "failed";
      }

      receipt = await builder.dispatch(
        `Local verification failed. Fix the project, then summarize the changes.\n\n${report.slice(0, 30_000)}`,
      );
    }
    return "failed";
  }

  function builderRetry(message: string): RetryAction {
    return {
      label: "continue build",
      run: () => resumeBuilder(message),
    };
  }

  async function resumeBuilder(message: string) {
    const builder = builderHandleRef.current;
    if (!builder) {
      enterError(new Error("Builder session is unavailable."), null);
      return;
    }
    busyRef.current = true;
    cancelledRef.current = false;
    const signal = beginOperation();
    activeHandleRef.current = builder;
    setRetry(builderRetry(message));
    setVerification(null);
    setVerifySteps([]);
    activityReducerRef.current = createActivityReducer(5);
    setActivity([]);
    try {
      const receipt = await builder.dispatch(message);
      const outcome = await buildLoop(builder, receipt, signal);
      if (outcome === "done") {
        setRetry(null);
        const more = drainBuilderQueue();
        if (more) {
          append({ role: "you", text: more });
          await resumeBuilder(
            `Improve the generated agent based on this user feedback. Keep the existing project working and summarize what changed.\n\n${more}`,
          );
        }
      } else if (outcome === "cancelled") {
        enterStopped("Build cancelled. R to continue, Q/Esc to exit.", builderRetry(message));
      } else {
        enterError(
          new Error("Verification still fails after three implementation attempts."),
          builderRetry("Local verification still fails. Fix the project, then summarize the changes."),
        );
      }
    } catch (error) {
      if (isCancellation(error)) {
        enterStopped("Build cancelled. R to continue, Q/Esc to exit.", builderRetry(message));
      } else {
        enterError(error, builderRetry(message));
      }
    } finally {
      busyRef.current = false;
      activeHandleRef.current = null;
      clearOperation(signal);
    }
  }

  async function startBuild() {
    if (busyRef.current) return;
    busyRef.current = true;
    cancelledRef.current = false;
    const selectedTarget = target.current;
    if (!selectedTarget) {
      enterError(new Error("Target directory is unavailable."), null);
      busyRef.current = false;
      return;
    }
    setStage("building");
    setVerification(null);
    setVerifySteps([]);
    activityReducerRef.current = createActivityReducer(5);
    setActivity([]);
    const signal = beginOperation();
    activeHandleRef.current = null;
    try {
      // Scaffolding is a fatal setup step: not retried blindly.
      setStatus("Preparing project directory…");
      await prepareTargetDirectory(selectedTarget);
      setStatus("Creating Cloudflare Flue scaffold…");
      await scaffoldProject(selectedTarget.absolutePath);
      const builder = init(ForgeBuilder, { id: builderId });
      builderHandleRef.current = builder;
      activeHandleRef.current = builder;
      const receipt = await builder.dispatch({
        message: "Implement the approved plan now.",
        initialData: { cwd: selectedTarget.absolutePath, plan },
      });
      const outcome = await buildLoop(builder, receipt, signal);
      if (outcome === "done") {
        setRetry(null);
        const more = drainBuilderQueue();
        if (more) {
          append({ role: "you", text: more });
          await resumeBuilder(
            `Improve the generated agent based on this user feedback. Keep the existing project working and summarize what changed.\n\n${more}`,
          );
        }
      } else if (outcome === "cancelled") {
        enterStopped(
          "Build paused. R to continue the build, Q/Esc to exit.",
          builderRetry("Continue implementing the approved plan from where you left off."),
        );
      } else {
        enterError(
          new Error("Verification still fails after three implementation attempts."),
          builderRetry("Local verification still fails. Fix the project, then summarize the changes."),
        );
      }
    } catch (error) {
      if (isCancellation(error)) {
        enterStopped(
          "Build paused. R to continue the build, Q/Esc to exit.",
          builderRetry("Continue implementing the approved plan from where you left off."),
        );
      } else {
        enterError(error, null);
      }
    } finally {
      busyRef.current = false;
      activeHandleRef.current = null;
      clearOperation(signal);
    }
  }

  function plannerRetry(message: string): RetryAction {
    return {
      label: "retry planning",
      run: () => plannerWork(message),
    };
  }

  async function plannerWork(initialMessage: string) {
    busyRef.current = true;
    cancelledRef.current = false;
    const planner = init(ForgePlanner, { id: plannerId });
    activeHandleRef.current = planner;
    const signal = beginOperation();
    setRetry(plannerRetry(initialMessage));

    let message = initialMessage;
    try {
      while (message) {
        signal.throwIfAborted();
        append({ role: "you", text: message });
        setStage("starting");
        setStatus("Planner is thinking…");
        const receipt = await planner.dispatch(message);
        const reply = await planner.read(receipt, {
          signal: AbortSignal.any([signal, AbortSignal.timeout(5 * 60_000)]),
        });
        signal.throwIfAborted();
        const match = reply.text.match(PLAN_PATTERN);
        if (match?.[1]) {
          const summary = reply.text.replace(PLAN_PATTERN, "").trim();
          if (summary) append({ role: "forge", text: summary });
          setPlan(match[1]);
          setStage("approval");
          setStatus("Approve this plan? Type y, or enter revision feedback. Type q to cancel.");
          message = drainPlannerQueue();
          continue;
        }
        append({ role: "forge", text: reply.text });
        setStage("planning");
        setStatus("Answer the planner's question.");
        message = drainPlannerQueue();
      }
    } catch (error) {
      if (isCancellation(error)) {
        enterStopped("Planning cancelled. R to retry, Q/Esc to exit.", plannerRetry(message));
      } else {
        enterError(error, plannerRetry(message));
      }
    } finally {
      busyRef.current = false;
      activeHandleRef.current = null;
      clearOperation(signal);
    }
  }

  function runFeedback(message: string) {
    append({ role: "you", text: message });
    setRetry(builderRetry(message));
    return resumeBuilder(
      `Improve the generated agent based on this user feedback. Keep the existing project working and summarize what changed.\n\n${message}`,
    );
  }

  function isApproval(value: string): boolean {
    return ["y", "yes", "approve"].includes(value.toLowerCase());
  }

  function submit(value: string) {
    const message = value.trim();
    if (!message) return;
    setInput("");

    if (message.toLowerCase() === "q") {
      void quit();
      return;
    }

    if (busyRef.current) {
      enqueue(message);
      return;
    }

    if (stage === "approval" && isApproval(message)) {
      append({ role: "you", text: "Approved." });
      void startBuild();
      return;
    }

    if (stage === "planning" || stage === "approval") {
      void plannerWork(message);
      return;
    }

    if (stage === "done") {
      void runFeedback(message);
      return;
    }

    if (stage === "error" || stage === "stopped") {
      if (message.toLowerCase() === "r" && retryRef.current) {
        if (busyRef.current) return;
        const retry = retryRef.current;
        setRetry(null);
        void retry.run();
      }
      return;
    }
  }

  const interactiveBusy = operationRef.current !== null
    && (stage === "starting" || stage === "building" || stage === "verifying");
  const acceptsInput = stage === "planning"
    || stage === "approval"
    || interactiveBusy
    || stage === "building"
    || stage === "verifying"
    || stage === "done"
    || stage === "error"
    || stage === "stopped";

  const inputPlaceholder = stage === "approval"
    ? "Type y to approve, or describe what should change…"
    : stage === "done"
      ? "Tell Forge what to improve, add, or change…"
      : stage === "error" || stage === "stopped"
        ? "Type r to retry, or q to exit…"
    : interactiveBusy
      ? stage === "starting"
        ? "Type feedback to queue it for after the planner replies…"
        : "Type feedback to queue it for after the build…"
      : "Describe the agent, tools, and behavior you need…";

  const hints = stage === "approval"
    ? "CTRL+Y approve   [type feedback] revise   Q cancel   ESC clear"
    : stage === "done"
      ? "ENTER improve   Q close   ESC clear / close"
      : stage === "error" || stage === "stopped"
        ? "R retry   Q / ESC exit"
      : interactiveBusy
        ? `ESC cancel   Q exit${queueCount > 0 ? `   ${queueCount} queued` : ""}`
      : acceptsInput
        ? "ENTER send   ESC clear   Q cancel"
        : "CTRL+C cancel and exit";

  return (
    <box
      flexDirection="column"
      width="100%"
      height="100%"
      backgroundColor={THEME.background}
      paddingLeft={compact ? 1 : 2}
      paddingRight={compact ? 1 : 2}
    >
      <box
        flexDirection="row"
        justifyContent="space-between"
        border={["bottom"]}
        borderColor={THEME.border}
        paddingTop={1}
        paddingBottom={1}
      >
        <text>
          <strong><span fg={THEME.orange}>FLUE</span><span fg={THEME.muted}> / </span><span fg={THEME.cyan}>FORGE</span></strong>
        </text>
        <text fg={THEME.muted}>{shortenMiddle(targetPath, compact ? 30 : Math.max(32, width - 38))}</text>
      </box>

      <box
        flexDirection={compact ? "column" : "row"}
        justifyContent="space-between"
        gap={compact ? 0 : 2}
        paddingTop={1}
        paddingBottom={1}
      >
        <StageRail stage={stage} compact={compact} />
        <text fg={busy ? THEME.cyan : THEME.muted} truncate>
          {busy ? `${spinner} ` : ""}{status}
        </text>
      </box>

      <scrollbox
        flexGrow={1}
        flexDirection="column"
        width="100%"
        stickyScroll
        stickyStart="bottom"
        verticalScrollbarOptions={{
          showArrows: false,
          trackOptions: { backgroundColor: THEME.panel, foregroundColor: THEME.border },
        }}
      >
        {transcript.length === 0 && (
          <box flexGrow={1} alignItems="center" justifyContent="center">
            <text fg={THEME.muted}>{spinner} Heating the forge…</text>
          </box>
        )}

        {transcript.map((entry, index) => (
          <box
            key={`${entry.role}-${index}`}
            border={["left"]}
            borderColor={entry.role === "you" ? THEME.green : entry.role === "forge" ? THEME.cyan : THEME.yellow}
            backgroundColor={THEME.panel}
            paddingLeft={1}
            paddingRight={1}
            paddingTop={height < 20 ? 0 : 1}
            paddingBottom={height < 20 ? 0 : 1}
            marginBottom={1}
            flexDirection="column"
          >
            <text fg={entry.role === "you" ? THEME.green : entry.role === "forge" ? THEME.cyan : THEME.yellow}>
              <strong>{entry.role === "system" ? "GUIDE" : entry.role.toUpperCase()}</strong>
            </text>
            <text fg={THEME.text} wrapMode="word">{entry.text}</text>
          </box>
        ))}

        {activity.length > 0 && <ActivityCard entries={activity} />}

        {!verification && verifySteps.length > 0 && (
          stage === "verifying" || stage === "error" || stage === "stopped"
        ) && <VerificationProgress steps={verifySteps} />}

        {stage === "approval" && (
          <box
            flexDirection="column"
            border
            borderStyle="rounded"
            borderColor={THEME.yellow}
            backgroundColor={THEME.panelRaised}
            paddingLeft={1}
            paddingRight={1}
            paddingTop={1}
            paddingBottom={1}
            marginBottom={1}
            title=" APPROVAL REQUIRED "
            titleColor={THEME.yellow}
          >
            <text fg={THEME.muted}>No files have been changed. Approving writes to:</text>
            <text fg={THEME.orange}>{targetPath}</text>
            <box height={1} />
            <text fg={THEME.text} wrapMode="word">{plan}</text>
            <box height={1} />
            <text fg={THEME.muted}>
              [Y] Approve   [type feedback] Revise   [Q] Quit
            </text>
          </box>
        )}

        {verification && <VerificationCard result={verification} />}

        {stage === "done" && (
          <box
            flexDirection="column"
            border
            borderStyle="rounded"
            borderColor={THEME.green}
            backgroundColor={THEME.panelRaised}
            padding={1}
            marginBottom={1}
            title=" BUILD COMPLETE "
            titleColor={THEME.green}
          >
            <text fg={THEME.green}><strong>✓ Agent created and verified locally</strong></text>
            <text fg={THEME.muted}>Project</text>
            <text fg={THEME.text}>{targetPath}</text>
            <text fg={THEME.muted}>Next</text>
            <text fg={THEME.orange}>cd {targetPath}</text>
            <text fg={THEME.muted}>Or describe another improvement below to keep iterating.</text>
          </box>
        )}

        {(stage === "error" || stage === "stopped") && (
          <box
            flexDirection="column"
            border
            borderStyle="rounded"
            borderColor={stage === "error" ? THEME.red : THEME.yellow}
            backgroundColor={THEME.panelRaised}
            padding={1}
            marginBottom={1}
            title={stage === "error" ? " FORGE STOPPED " : " OPERATION STOPPED "}
            titleColor={stage === "error" ? THEME.red : THEME.yellow}
          >
            <text fg={stage === "error" ? THEME.red : THEME.yellow}>
              <strong>{stage === "error" ? "Something went wrong" : "Work was stopped"}</strong>
            </text>
            <text fg={THEME.text} wrapMode="word">{status}</text>
            {retryLabel && (
              <text fg={THEME.muted}>Press R to {retryLabel}, or Q / ESC to exit.</text>
            )}
            {!retryLabel && (
              <text fg={THEME.muted}>Press Q / ESC to exit.</text>
            )}
          </box>
        )}
      </scrollbox>

      <box
        flexDirection="column"
        border={["top"]}
        borderColor={THEME.border}
        paddingTop={1}
        paddingBottom={1}
      >
        {acceptsInput && (
          <box
            flexDirection="row"
            backgroundColor={THEME.panelRaised}
            paddingLeft={1}
            paddingRight={1}
          >
            <text fg={stage === "approval" ? THEME.yellow : THEME.green}>› </text>
            <input
              value={input}
              focused
              flexGrow={1}
              placeholder={inputPlaceholder}
              placeholderColor={THEME.muted}
              textColor={THEME.text}
              cursorColor={stage === "approval" ? THEME.yellow : THEME.green}
              backgroundColor={THEME.panelRaised}
              focusedBackgroundColor={THEME.panelRaised}
              onInput={setInput}
              onSubmit={(value) => void submit(typeof value === "string" ? value : input)}
            />
          </box>
        )}
        <box flexDirection="row" justifyContent="space-between">
          <text fg={THEME.muted}>{hints}</text>
          {queueCount > 0 && !compact && (
            <text fg={THEME.yellow}>{queueCount} queued</text>
          )}
        </box>
      </box>
    </box>
  );
}

const targetInput = process.argv[2] ?? "./my-flue-agent";
loadLocalEnvironment();

const environmentProblems = validateForgeEnvironment();
if (environmentProblems.length > 0) {
  process.stderr.write("flue-forge is missing required Cloudflare credentials.\n\n");
  process.stderr.write(`${formatEnvironmentProblems(environmentProblems)}\n\n`);
  process.stderr.write("Add them to your project .env file or export them in your shell, then try again.\n");
  process.exitCode = 1;
} else if (!process.stdin.isTTY || !process.stdout.isTTY) {
  process.stderr.write("flue-forge requires an interactive terminal.\n");
  process.exitCode = 1;
} else {
  const renderer = await createCliRenderer();
  createRoot(renderer).render(<ForgeApp targetInput={targetInput} />);
}
