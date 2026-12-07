import { useSyncExternalStore } from "react";
import {
  defaultState,
  makeBackup,
  migrate,
  reduceAddDayBreak,
  reduceAddTemplate,
  reduceApplyLearning,
  reduceDayBreaks,
  reduceDayClock,
  reducePatch,
  reduceRemoveTemplate,
  reduceResetDayBreaks,
  reduceResetTemplate,
  reduceStatus,
  reduceTemplate,
  type PlacedBreak,
  type DayStatus,
  type WfmState,
} from "./engine";

const KEY = "wfm-state-v1";

let state: WfmState = defaultState();
let link: "boot" | "server" | "local" | "offline" = "boot";
let flash = "";
let mode: "boot" | "server" | "local" = "boot";
const listeners = new Set<() => void>();
let channel: BroadcastChannel | null = null;
let started: Promise<void> | null = null;
let pushing = false;
let pushAgain = false;

function emit() {
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function cacheLocal() {
  try {
    localStorage.setItem(KEY, JSON.stringify(state));
  } catch {
    /* private mode */
  }
}

function adopt(next: WfmState) {
  if (next.revision <= state.revision) return;
  state = next;
  emit();
}

function listenPeers() {
  if (typeof window === "undefined") return;
  window.addEventListener("storage", (event) => {
    if (event.key !== KEY || !event.newValue) return;
    try {
      adopt(migrate(JSON.parse(event.newValue) as unknown));
    } catch {
      /* ignore broken cache */
    }
  });
  channel = new BroadcastChannel("wfm-v1");
  channel.onmessage = (event: MessageEvent<{ state?: unknown }>) => {
    if (!event.data?.state) return;
    adopt(migrate(event.data.state));
  };
}

async function push(force = false) {
  if (mode !== "server") return;
  if (pushing) {
    pushAgain = true;
    return;
  }
  pushing = true;
  const payload = state;
  try {
    const response = await fetch("/api/wfm/state", {
      method: "PUT",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify(payload),
    });
    const type = response.headers.get("content-type") || "";
    const body = type.includes("json") ? ((await response.json()) as { state?: unknown }) : null;
    if (response.status === 409 && body?.state && !force) {
      const remote = migrate(body.state);
      state = migrate({ ...payload, revision: remote.revision + 1 });
      cacheLocal();
      pushing = false;
      emit();
      await push(true);
      return;
    }
    if (!response.ok) link = "offline";
    else link = "server";
  } catch {
    link = "offline";
  } finally {
    pushing = false;
    if (pushAgain) {
      pushAgain = false;
      void push(false);
    }
  }
  emit();
}

function persist() {
  cacheLocal();
  if (mode === "local") channel?.postMessage({ state });
  if (mode === "server") void push();
}

function publish(next: WfmState, bump: boolean) {
  const revision = bump ? state.revision + 1 : next.revision;
  state = migrate({ ...next, revision });
  flash = "";
  persist();
  emit();
}

function openStream() {
  const stream = new EventSource("/api/wfm/events");
  stream.onmessage = (event) => {
    try {
      const body = JSON.parse(event.data) as { state?: unknown };
      if (!body.state) return;
      adopt(migrate(body.state));
      if (link === "offline") {
        link = "server";
        emit();
      }
    } catch {
      /* ignore keepalive */
    }
  };
}

function readCache(): WfmState | null {
  try {
    const raw = localStorage.getItem(KEY);
    return raw ? migrate(JSON.parse(raw) as unknown) : null;
  } catch {
    return null;
  }
}

export function initWfm(): Promise<void> {
  if (started) return started;
  started = (async () => {
    listenPeers();
    let remote = false;
    try {
      const response = await fetch("/api/wfm/state", {
        headers: { accept: "application/json" },
        cache: "no-store",
      });
      const type = response.headers.get("content-type") || "";
      if (response.ok && type.includes("application/json")) {
        remote = true;
        mode = "server";
        link = "server";
        const body = (await response.json()) as { state?: unknown };
        if (body.state) state = migrate(body.state);
        else {
          const cached = readCache();
          if (cached) {
            state = cached;
            void push();
          }
        }
        openStream();
      }
    } catch {
      remote = false;
    }
    if (!remote) {
      mode = "local";
      link = "local";
      const cached = readCache();
      if (cached) state = cached;
    }
    emit();
  })();
  return started;
}

export function useWfmState(): WfmState {
  return useSyncExternalStore(subscribe, () => state, () => state);
}

export function useLink(): typeof link {
  return useSyncExternalStore(subscribe, () => link, () => link);
}

export function useFlash(): string {
  return useSyncExternalStore(subscribe, () => flash, () => flash);
}

export function notify(message: string) {
  flash = message;
  emit();
}

export function patchSchedule(patch: Partial<Pick<WfmState, "year" | "anchor" | "anchorWork" | "start" | "end" | "learnEnabled">>) {
  const next = reducePatch(state, patch);
  if (next) publish(next, true);
}

export function updateTemplate(id: string, patch: { name?: string; minutes?: number; kind?: "rest" | "lunch"; at?: number }) {
  const result = reduceTemplate(state, id, patch);
  publish(result.state, true);
  if (result.cleared && (patch.at != null || patch.minutes != null)) notify("Память этого перерыва очищена — дальше снова от шаблона.");
}

export function addTemplateBreak() {
  publish(reduceAddTemplate(state), true);
}

export function removeTemplate(id: string) {
  publish(reduceRemoveTemplate(state, id), true);
}

export function resetTemplate() {
  publish(reduceResetTemplate(state), true);
  notify("Шаблон и память перерывов сброшены.");
}

export function setStatus(date: string, status: DayStatus) {
  publish(reduceStatus(state, date, status), true);
}

export function setDayClock(date: string, start: string, end: string) {
  const next = reduceDayClock(state, date, start, end);
  if (next) publish(next, true);
}

export function setDayBreaks(date: string, breaks: PlacedBreak[]) {
  const result = reduceDayBreaks(state, date, breaks);
  if (!result) return;
  publish(result.state, true);
  notify(result.message);
}

export function resetDayBreaks(date: string) {
  publish(reduceResetDayBreaks(state, date), true);
  notify("На этот день снова авторасстановка.");
}

export function addDayBreak(date: string) {
  const result = reduceAddDayBreak(state, date);
  if (!result) return;
  publish(result.state, true);
  notify(result.message);
}

export function applyLearning() {
  publish(reduceApplyLearning(state), true);
  notify("Привычки записаны в шаблон. Память начал заново.");
}

export function resetLearning() {
  publish({ ...state, learning: {} }, true);
  notify("Память перерывов стёрта. Шаблон не менялся.");
}

export function importBackup(raw: unknown) {
  const incoming = migrate(raw);
  publish({ ...incoming, revision: Math.max(state.revision, incoming.revision) + 1 }, false);
  notify("Бэкап восстановлен.");
}

export function setSalary(patch: Partial<WfmState["salary"]>) {
  const bonus = patch.bonusPct;
  const bonusPct = bonus === 0 || bonus === 10 || bonus === 20 || bonus === 30 ? bonus : state.salary.bonusPct;
  const gross = patch.gross == null ? state.salary.gross : Math.max(0, Math.round(Number(patch.gross) || 0));
  publish({ ...state, salary: { gross, bonusPct } }, true);
}

export function setVacationBalance(balance: number) {
  const value = Math.round((Number(balance) || 0) * 100) / 100;
  publish(
    {
      ...state,
      vacation: {
        ...state.vacation,
        balance: value,
        lastAccrual: new Date().toISOString().slice(0, 10),
      },
    },
    true,
  );
  notify("Остаток отпуска сохранён.");
}

export function exportPayload(): string {
  return JSON.stringify(makeBackup(state), null, 2);
}
