// Single-node graceful shutdown runtime.
import { stopDuties, waitForDuties } from "./leader";

export const SHUTDOWN_PHASE = { work: 10, files: 20, release: 30, close: 40 } as const;
type Task = { name: string; phase: number; run: (deadline: number) => Promise<unknown> };
type State = {
  started: boolean;
  stopping: boolean;
  stoppingSince: number | null;
  closers: Set<() => void>;
  tasks: Map<string, Task>;
  shutdown?: Promise<void>;
  finish?: Promise<void>;
  exitHeld?: boolean;
  deadline: number;
};
const holder = globalThis as unknown as { flowplanRuntime?: State };
const state = (): State => (holder.flowplanRuntime ??= { started: false, stopping: false, stoppingSince: null, closers: new Set(), tasks: new Map(), deadline: 0 });

export const shuttingDown = () => state().stopping;
export const liveStreamCount = () => state().closers.size;

export function shutdownBudgetMs(env: Record<string, string | undefined> = process.env) {
  const seconds = Number(env.FLOWPLAN_SHUTDOWN_SECONDS);
  return Math.round((Number.isFinite(seconds) && seconds > 0 ? Math.min(seconds, 3600) : 20) * 1000);
}

export function onShutdown(close: () => void) {
  const s = state();
  s.closers.add(close);
  return () => s.closers.delete(close);
}

export function onShutdownTask(name: string, phase: number, run: (deadline: number) => Promise<unknown>) {
  state().tasks.set(name, { name, phase, run });
}

export async function untilDeadline(promise: Promise<unknown>, deadline: number) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const left = Math.max(0, deadline - Date.now());
  try {
    return await Promise.race([
      promise.then(() => true, () => true),
      new Promise<boolean>((resolve) => {
        timer = setTimeout(() => resolve(false), left);
        timer.unref?.();
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export async function startInstance(_options: { pool?: () => unknown; version?: string | null } = {}) {
  const s = state();
  if (s.started) return;
  s.started = true;
  const manual = !!process.env.NEXT_MANUAL_SIG_HANDLE;
  const underNext = process.env.NEXT_RUNTIME === "nodejs" && !manual;
  for (const [signal, code] of [["SIGTERM", 143], ["SIGINT", 130]] as const)
    process.once(signal, () => {
      void stopInstance(signal, { waitForServer: underNext }).then(() => {
        if (manual) process.exit(code);
      });
    });
  holdExit();
}

function holdExit() {
  const s = state();
  if (s.exitHeld) return;
  s.exitHeld = true;
  const exit = process.exit.bind(process);
  process.exit = ((code?: number | string | null) => {
    if (!s.stopping) return exit(code ?? undefined);
    void finishShutdown().finally(() => exit(code ?? process.exitCode ?? undefined));
    return undefined as never;
  }) as typeof process.exit;
}

export function stopInstance(reason = "stop", options: { waitForServer?: boolean } = {}): Promise<void> {
  const s = state();
  return (s.shutdown ??= (async () => {
    s.stopping = true;
    s.stoppingSince = Date.now();
    const budget = shutdownBudgetMs();
    s.deadline = Date.now() + budget;
    console.log(`Stopping (${reason}): closing live streams`);
    stopDuties();
    for (const close of [...s.closers])
      try {
        close();
      } catch {}
    s.closers.clear();
    if (options.waitForServer) {
      const timer = setTimeout(() => void finishShutdown(), Math.round(budget / 2));
      timer.unref?.();
      await finishShutdown().finally(() => clearTimeout(timer));
      return;
    }
    await finishShutdown();
  })());
}

export function finishShutdown(): Promise<void> {
  const s = state();
  if (!s.stopping) {
    s.stopping = true;
    s.stoppingSince = Date.now();
    s.deadline = Date.now() + shutdownBudgetMs();
  }
  return (s.finish ??= (async () => {
    const all: Task[] = [{ name: "leader-duties", phase: SHUTDOWN_PHASE.work, run: (deadline) => waitForDuties(deadline) }, ...s.tasks.values()];
    const phases = [...new Set(all.map((t) => t.phase))].sort((a, b) => a - b);
    for (const phase of phases) {
      const tasks = all.filter((t) => t.phase === phase);
      const deadline = phase >= SHUTDOWN_PHASE.close ? Math.max(s.deadline, Date.now() + 1000) : s.deadline;
      await Promise.all(
        tasks.map((task) =>
          untilDeadline(
            Promise.resolve()
              .then(() => task.run(deadline))
              .catch((error) => console.error(`Shutdown: ${task.name} failed`, error)),
            deadline,
          ),
        ),
      );
    }
  })());
}
