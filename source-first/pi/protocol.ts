/** Wire types only: Pi runs on Node; the editor's one-shot bridge runs on Bun. */
export type ContextRequest = {
  token: string; source: string; target: string; pid: number;
  project: string; task: string; window: string; cwd: string;
  kind: "code" | "patch" | "plan" | "location" | "path" | "inspect" | "hold" | "release" | "places" | "engine" | "model" | "effort";
  path?: string; modified?: boolean;
  first?: number; last?: number; text?: string; side?: string; clipped?: boolean;
  name?: string; step?: string; // a plan: what to call it, and the number of the one step it holds
  handoff?: string; // under which Pi reports on that step
  provider?: string; id?: string; level?: string;
  version?: number; ticket?: string;
  op?: string; // the same action in both logs
};

export type EditorRequest = Omit<ContextRequest, "token" | "source" | "target" | "project" | "task" | "window" | "cwd" | "kind"> & {
  parent: number;
  kind: ContextRequest["kind"] | "focus";
};

export type ContextReply =
  | { ok: false; message: string }
  | { ok: true; lines: unknown }
  | { ok: true; message: string; session: string };
