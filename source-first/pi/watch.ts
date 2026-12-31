/** Log what Pi does, from its own events: times and outcomes only. */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { log, newOp, prune, workspace } from "./log.ts";

const TICK = 1000, PAUSE = 2000;
/** A stuck process cannot say so. It can say afterwards how long it did nothing, and whether it was busy. */
function pauses() {
  let last = performance.now(), cpu = process.cpuUsage();
  const timer = setInterval(() => {
    const now = performance.now(), gap = now - last - TICK;
    if (gap > PAUSE) {
      const used = process.cpuUsage(cpu);
      log.write("pi.paused", { ms: gap, cpu: (used.user + used.system) / 1000 });
    }
    last = now;
    cpu = process.cpuUsage();
  }, TICK);
  timer.unref();
  return timer;
}

/** Pi's own events. Starts are written too: what never ended is the best clue to what it was waiting for. */
export function watch(pi: ExtensionAPI) {
  type Span = { op: string; at: number };
  const span = (): Span => ({ op: newOp(), at: performance.now() });
  const since = ({ op, at }: Span) => ({ op, ms: performance.now() - at });
  let timer: ReturnType<typeof setInterval> | undefined;
  let run: Span | undefined, request: (Span & { answered?: true }) | undefined, dialog: Span | undefined;
  let failed = false;
  const tools = new Map<string, Span & { kind: string }>();

  pi.on("session_start", (event, ctx) => {
    if (ctx.mode !== "tui") return;
    prune();
    log.ws = workspace(ctx.cwd);
    log.write("session.started", { kind: event.reason });
    clearInterval(timer);
    timer = pauses();
  });
  pi.on("session_shutdown", event => {
    if (!timer) return;
    clearInterval(timer);
    timer = run = request = dialog = undefined;
    tools.clear();
    log.write("session.ended", { kind: event.reason });
  });
  pi.on("agent_start", () => {
    if (!timer || run) return;
    run = span();
    failed = false;
    log.write("run.started", { op: run.op });
  });
  pi.on("agent_end", event => {
    const reply = event.messages.findLast(m => m.role === "assistant");
    failed = reply?.role === "assistant" && reply.stopReason === "error";
  });
  pi.on("agent_settled", event => {
    if (!run) return;
    log.write(event.aborted ? "run.aborted" : failed ? "run.failed" : "run.done", since(run));
    run = undefined;
  });
  pi.on("before_provider_request", () => {
    if (!timer) return;
    request = span();
    log.write("provider.sent", { op: request.op });
  });
  pi.on("after_provider_response", event => {
    if (request) log.write(event.status >= 400 ? "provider.http_error" : "provider.responded", { ...since(request), status: event.status });
  });
  // A proxy accepts a request at once, starts a message and sends pings before the model has said anything.
  pi.on("message_update", ({ assistantMessageEvent: { type } }) => {
    if (!request || request.answered || !/^(text|thinking|toolcall)_/.test(type)) return;
    request.answered = true;
    log.write("provider.output", since(request));
  });
  pi.on("message_end", ({ message }) => {
    if (!request || message.role !== "assistant") return;
    log.write(message.stopReason === "error" ? "provider.failed" : message.stopReason === "aborted" ? "provider.aborted" : "provider.done", since(request));
    request = undefined;
  });
  pi.on("tool_execution_start", event => {
    if (!timer) return;
    const tool = { ...span(), kind: event.toolName };
    tools.set(event.toolCallId, tool);
    log.write("tool.started", { op: tool.op, kind: tool.kind });
  });
  pi.on("tool_execution_end", event => {
    const tool = tools.get(event.toolCallId);
    if (!tool) return;
    tools.delete(event.toolCallId);
    log.write(event.isError ? "tool.failed" : "tool.done", { ...since(tool), kind: tool.kind });
  });
  pi.on("ui_prompt_start", event => {
    if (!timer) return;
    dialog = span();
    log.write("dialog.opened", { op: dialog.op, kind: event.kind });
  });
  pi.on("ui_prompt_end", () => {
    if (dialog) log.write("dialog.closed", since(dialog));
    dialog = undefined;
  });
}
