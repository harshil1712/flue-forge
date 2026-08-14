#!/usr/bin/env -S node --experimental-ffi

import { randomUUID } from "node:crypto";
import { createCliRenderer } from "@opentui/core";
import { createRoot, useKeyboard, useRenderer, useTerminalDimensions } from "@opentui/react";
import { useEffect, useMemo, useRef, useState } from "react";
import { init } from "@flue/runtime";
import type { AgentInstanceHandle, DispatchReceipt } from "@flue/runtime";
import { start } from "@flue/runtime/node";
import { ForgeBuilder, ForgePlanner } from "./agents/forge.js";
import { loadLocalEnvironment } from "./env.js";
import { createForgeProviders } from "./providers.js";
import {
  prepareTargetDirectory,
  resolveTargetDirectory,
  scaffoldProject,
  type TargetDirectory,
} from "./tools/project.js";
import {
  formatVerification,
  runVerification,
  type VerificationResult,
} from "./tools/verify.js";

type Stage = "starting" | "planning" | "approval" | "building" | "verifying" | "done" | "error";

interface TranscriptEntry {
  role: "you" | "forge" | "system";
  text: string;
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
    const label = stage === "error" ? "ERROR" : (WORKFLOW[current]?.label ?? "START");
    return <text fg={stageColor(stage)}><strong>● {label}</strong></text>;
  }

  return (
    <box flexDirection="row" gap={1}>
      {WORKFLOW.map((item, index) => {
        const complete = stage === "done" || (current > index && stage !== "error");
        const active = current === index && stage !== "error";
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
  const [lastBuilderReply, setLastBuilderReply] = useState("");
  const [spinnerFrame, setSpinnerFrame] = useState(0);

  const compact = width < 72;
  const busy = stage === "starting" || stage === "building" || stage === "verifying";
  const spinner = ["◐", "◓", "◑", "◒"][spinnerFrame] ?? "◐";

  const append = (entry: TranscriptEntry) => {
    setTranscript((current) => [...current, entry]);
  };

  async function quit() {
    const currentRuntime = runtime.current;
    runtime.current = null;
    try {
      if (currentRuntime) await currentRuntime.stop();
    } finally {
      renderer.destroy();
    }
  }

  useKeyboard((key) => {
    if (key.name === "escape" && input) {
      setInput("");
      return;
    }
    if (key.name === "escape" && (stage === "done" || stage === "error")) {
      void quit();
    }
    if (key.name === "q" && stage === "error") {
      void quit();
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
        setStage("error");
        setStatus(error instanceof Error ? error.message : String(error));
      }
    })();

    return () => {
      active = false;
      const currentRuntime = runtime.current;
      runtime.current = null;
      if (currentRuntime) void currentRuntime.stop();
    };
  }, [targetInput]);

  async function sendToPlanner(message: string) {
    setStage("starting");
    setStatus("Planner is thinking…");
    append({ role: "you", text: message });
    try {
      const planner = init(ForgePlanner, { id: plannerId });
      const receipt = await planner.dispatch(message);
      const reply = await planner.read(receipt, {
        signal: AbortSignal.timeout(5 * 60_000),
      });
      const match = reply.text.match(PLAN_PATTERN);
      if (match?.[1]) {
        const summary = reply.text.replace(PLAN_PATTERN, "").trim();
        if (summary) append({ role: "forge", text: summary });
        setPlan(match[1]);
        setStage("approval");
        setStatus("Approve this plan? Type y, or enter revision feedback. Type q to cancel.");
      } else {
        append({ role: "forge", text: reply.text });
        setStage("planning");
        setStatus("Answer the planner's question.");
      }
    } catch (error) {
      setStage("error");
      setStatus(error instanceof Error ? error.message : String(error));
    }
  }

  async function runBuildLoop(builder: AgentInstanceHandle, initialReceipt: DispatchReceipt) {
    const selectedTarget = target.current;
    if (!selectedTarget) throw new Error("Target directory is unavailable.");
    let receipt = initialReceipt;
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      const reply = await builder.read(receipt, {
        signal: AbortSignal.timeout(30 * 60_000),
        onEvent(event) {
          if (event.type === "tool-input") {
            setStatus(`Running tool: ${event.toolName}`);
          }
        },
      });
      setLastBuilderReply(reply.text);
      append({ role: "forge", text: reply.text });

      setStage("verifying");
      setStatus(`Running local verification (${attempt}/3)…`);
      const result = await runVerification(selectedTarget.absolutePath);
      setVerification(result);
      const report = formatVerification(result);

      if (result.ok) {
        setStage("done");
        setStatus(`Build verified locally: ${selectedTarget.absolutePath}`);
        return;
      }

      if (attempt === 3) {
        setStage("error");
        setStatus("Verification still fails after three implementation attempts.");
        return;
      }

      setStage("building");
      setStatus("Builder is fixing the failed verification…");
      receipt = await builder.dispatch(
        `Local verification failed. Fix the project, then summarize the changes.\n\n${report.slice(0, 30_000)}`,
      );
    }
  }

  async function buildApprovedPlan() {
    const selectedTarget = target.current;
    if (!selectedTarget) throw new Error("Target directory is unavailable.");

    setStage("building");
    setLastBuilderReply("");
    setStatus("Preparing project directory…");
    await prepareTargetDirectory(selectedTarget);
    setStatus("Creating Cloudflare Flue scaffold…");
    await scaffoldProject(selectedTarget.absolutePath);
    const builder = init(ForgeBuilder, { id: builderId });
    const receipt = await builder.dispatch({
      message: "Implement the approved plan now.",
      initialData: { cwd: selectedTarget.absolutePath, plan },
    });
    await runBuildLoop(builder, receipt);
  }

  async function applyFeedback(message: string) {
    const selectedTarget = target.current;
    if (!selectedTarget) throw new Error("Target directory is unavailable.");

    append({ role: "you", text: message });
    setVerification(null);
    setLastBuilderReply("");
    setStage("building");
    setStatus("Builder is applying your feedback…");
    const builder = init(ForgeBuilder, { id: builderId });
    const receipt = await builder.dispatch(
      `Improve the generated agent based on this user feedback. Keep the existing project working and summarize what changed.\n\n${message}`,
    );
    await runBuildLoop(builder, receipt);
  }

  async function submit(value: string) {
    const message = value.trim();
    if (!message || stage === "starting" || stage === "building" || stage === "verifying") return;
    setInput("");

    if (message.toLowerCase() === "q") {
      await quit();
      return;
    }

    if (stage === "approval" && ["y", "yes", "approve"].includes(message.toLowerCase())) {
      append({ role: "you", text: "Approved." });
      try {
        await buildApprovedPlan();
      } catch (error) {
        setStage("error");
        setStatus(error instanceof Error ? error.message : String(error));
      }
      return;
    }

    if (stage === "planning" || stage === "approval") {
      await sendToPlanner(message);
      return;
    }

    if (stage === "done") {
      try {
        await applyFeedback(message);
      } catch (error) {
        setStage("error");
        setStatus(error instanceof Error ? error.message : String(error));
      }
    }
  }

  const acceptsInput = stage === "planning" || stage === "approval" || stage === "done";
  const inputPlaceholder = stage === "approval"
    ? "Type y to approve, or describe what should change…"
    : stage === "done"
      ? "Tell Forge what to improve, add, or change…"
    : "Describe the agent, tools, and behavior you need…";
  const hints = stage === "approval"
    ? "ENTER submit   Y + ENTER approve   Q + ENTER cancel"
    : stage === "done"
      ? "ENTER improve   Q + ENTER close   ESC clear / close"
      : stage === "error"
        ? "Q / ESC close   CTRL+C exit"
      : acceptsInput
        ? "ENTER send   ESC clear   Q + ENTER cancel"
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

        {stage === "done" && lastBuilderReply && (
          <box
            flexDirection="column"
            border={["left"]}
            borderColor={THEME.cyan}
            backgroundColor={THEME.panel}
            paddingLeft={1}
            paddingRight={1}
            paddingTop={1}
            paddingBottom={1}
            marginBottom={1}
          >
            <text fg={THEME.cyan}><strong>LATEST BUILDER RESPONSE</strong></text>
            <text fg={THEME.text} wrapMode="word">{lastBuilderReply}</text>
          </box>
        )}

        {stage === "error" && (
          <box
            flexDirection="column"
            border
            borderStyle="rounded"
            borderColor={THEME.red}
            backgroundColor={THEME.panelRaised}
            padding={1}
            marginBottom={1}
            title=" FORGE STOPPED "
            titleColor={THEME.red}
          >
            <text fg={THEME.red}><strong>Something went wrong</strong></text>
            <text fg={THEME.text} wrapMode="word">{status}</text>
            <text fg={THEME.muted}>Review the last activity above, then close and try again.</text>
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
          {!compact && <text fg={THEME.muted}>LOCAL · HOST ACCESS</text>}
        </box>
      </box>
    </box>
  );
}

const targetInput = process.argv[2] ?? "./my-flue-agent";
loadLocalEnvironment();
if (!process.stdin.isTTY || !process.stdout.isTTY) {
  process.stderr.write("flue-forge requires an interactive terminal.\n");
  process.exitCode = 1;
} else {
  const renderer = await createCliRenderer();
  createRoot(renderer).render(<ForgeApp targetInput={targetInput} />);
}
