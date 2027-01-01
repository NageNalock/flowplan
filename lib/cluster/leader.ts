// Single-node leader duty shim: this process is always the sole leader.
type State = { stopped: boolean; duties: Set<Promise<unknown>> };
const holder = globalThis as unknown as { flowplanLeader?: State };
const state = (): State => (holder.flowplanLeader ??= { stopped: false, duties: new Set() });

export function isLeader(): boolean {
  return true;
}
export function leaderSince(): number | null {
  return null;
}
export function leaderError(): string | null {
  return null;
}
export function leaderTerm(): number | null {
  return null;
}
export const skippedDuties = () => 0;
export function onLeadership(_handler: (leader: boolean) => void) {
  return () => {};
}

export async function leaderDuty<T>(_name: string, fn: () => Promise<T>): Promise<T | undefined> {
  const s = state();
  if (s.stopped) return undefined;
  const p = fn();
  s.duties.add(p);
  try {
    return await p;
  } finally {
    s.duties.delete(p);
  }
}

export function stopDuties() {
  state().stopped = true;
}

export async function waitForDuties(deadline: number) {
  const s = state();
  while (s.duties.size && Date.now() < deadline) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      Promise.allSettled([...s.duties]),
      new Promise((r) => (timer = setTimeout(r, Math.max(0, deadline - Date.now())))),
    ]);
    clearTimeout(timer);
  }
}
