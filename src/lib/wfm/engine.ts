export type BreakKind = "rest" | "lunch";
export type DayStatus = "auto" | "extra" | "sick" | "timeoff" | "vacation" | "off";

export type BreakTemplate = {
  id: string;
  name: string;
  minutes: number;
  kind: BreakKind;
  at: number;
};

export type PlacedBreak = {
  id: string;
  name: string;
  minutes: number;
  kind: BreakKind;
  offset: number;
};

export type DayOverride = {
  status?: DayStatus;
  start?: string;
  end?: string;
  breaksCustom?: boolean;
  breaks?: PlacedBreak[];
};

export type Sample = { date: string; at: number; minutes: number };
export type LearnedSlot = { id: string; samples: Sample[] };

export type Salary = { gross: number; bonusPct: 0 | 10 | 20 | 30 };
export type VacationBlock = { from: string; to: string; workDays: number; days: number };
export type VacationState = {
  balance: number;
  accrualPerMonth: number;
  lastAccrual: string;
  blocks: VacationBlock[];
};

export type WfmState = {
  version: 1;
  year: number;
  anchor: string;
  anchorWork: boolean;
  start: string;
  end: string;
  breaks: BreakTemplate[];
  days: Record<string, DayOverride>;
  learning: Record<string, LearnedSlot>;
  learnEnabled: boolean;
  revision: number;
  salary: Salary;
  vacation: VacationState;
};

export type ResolvedDay = {
  date: string;
  cycleWork: boolean;
  status: DayStatus;
  work: boolean;
  label: string;
  start: string;
  end: string;
  breaksCustom: boolean;
  breaks: PlacedBreak[];
  source: "auto" | "custom" | "none";
};

export type Blend = {
  at: number;
  minutes: number;
  weight: number;
  count: number;
  stable: boolean;
  tone: "template" | "learning" | "mixed" | "unstable";
};

export type Insight = {
  id: string;
  name: string;
  kind: BreakKind;
  templateAt: number;
  suggestedAt: number;
  suggestedMinutes: number;
  suggestedClock: string;
  count: number;
  weight: number;
  stable: boolean;
  tone: Blend["tone"];
  text: string;
};

export const MONTHS = [
  "Январь",
  "Февраль",
  "Март",
  "Апрель",
  "Май",
  "Июнь",
  "Июль",
  "Август",
  "Сентябрь",
  "Октябрь",
  "Ноябрь",
  "Декабрь",
] as const;

export const WEEKDAYS = ["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"] as const;

export const STATUS_OPTIONS: { id: DayStatus; label: string }[] = [
  { id: "auto", label: "По графику" },
  { id: "extra", label: "Доп. смена" },
  { id: "sick", label: "Больничный" },
  { id: "timeoff", label: "Отгул" },
  { id: "vacation", label: "Отпуск" },
  { id: "off", label: "Выходной" },
];

const DEFAULT_IDS = ["b1", "lunch", "b2", "b3"];

export function clamp(n: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, n));
}

export function parseHM(value: string | undefined | null): number | null {
  if (!value || !/^\d{2}:\d{2}$/.test(value)) return null;
  const [h, m] = value.split(":").map(Number);
  if (h! > 23 || m! > 59) return null;
  return h! * 60 + m!;
}

export function isDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [y, m, d] = value.split("-").map(Number);
  const dt = new Date(Date.UTC(y!, (m ?? 1) - 1, d!));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === (m ?? 1) - 1 && dt.getUTCDate() === d;
}

export function formatISO(year: number, monthIndex: number, day: number): string {
  return `${year}-${String(monthIndex + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

export function formatDate(date: Date): string {
  return formatISO(date.getFullYear(), date.getMonth(), date.getDate());
}

export function addDays(iso: string, days: number): string {
  const [y, m, d] = iso.split("-").map(Number);
  const t = new Date(Date.UTC(y!, (m ?? 1) - 1, d! + days));
  return t.toISOString().slice(0, 10);
}

export function clockFromMinutes(mins: number): string {
  const m = ((mins % 1440) + 1440) % 1440;
  return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
}

export function durationMinutes(start: string, end: string): number {
  const s = parseHM(start);
  const e = parseHM(end);
  if (s == null || e == null) return 12 * 60;
  let d = e - s;
  if (d <= 0) d += 1440;
  return d;
}

export function breakClock(start: string, offset: number): string {
  return clockFromMinutes((parseHM(start) ?? 0) + offset);
}

export function offsetFromClock(start: string, clock: string, dur: number): number {
  const s = parseHM(start) ?? 0;
  const c = parseHM(clock);
  if (c == null) return 0;
  let off = c - s;
  if (off < 0) off += 1440;
  return clamp(off, 0, Math.max(0, dur));
}

export function defaultBreaks(): BreakTemplate[] {
  return [
    { id: "b1", name: "Перерыв 1", minutes: 10, kind: "rest", at: 16 },
    { id: "lunch", name: "Обед", minutes: 30, kind: "lunch", at: 38 },
    { id: "b2", name: "Перерыв 2", minutes: 10, kind: "rest", at: 62 },
    { id: "b3", name: "Перерыв 3", minutes: 10, kind: "rest", at: 82 },
  ];
}

export function defaultState(): WfmState {
  return {
    version: 1,
    year: 2027,
    anchor: "2026-12-31",
    anchorWork: true,
    start: "09:00",
    end: "21:00",
    breaks: defaultBreaks(),
    days: {},
    learning: {},
    learnEnabled: true,
    revision: 0,
    salary: { gross: 0, bonusPct: 0 },
    vacation: { balance: 0, accrualPerMonth: 2.33, lastAccrual: "2026-11-01", blocks: [] },
  };
}

export function daysBetween(anchor: string, date: string): number {
  const [ay, am, ad] = anchor.split("-").map(Number);
  const [by, bm, bd] = date.split("-").map(Number);
  const ua = Date.UTC(ay!, (am ?? 1) - 1, ad!);
  const ub = Date.UTC(by!, (bm ?? 1) - 1, bd!);
  return Math.round((ub - ua) / 86400000);
}

export function cycleWork(date: string, anchor: string, anchorWork: boolean): boolean {
  const delta = daysBetween(anchor, date);
  const n = ((delta % 4) + 4) % 4;
  return (n < 2) === anchorWork;
}

function median(nums: number[]): number {
  if (nums.length === 0) return 0;
  const s = [...nums].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
}

function quantile(sorted: number[], q: number): number {
  if (sorted.length === 0) return 0;
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  if (lo === hi) return sorted[lo]!;
  return sorted[lo]! * (hi - pos) + sorted[hi]! * (pos - lo);
}

export function blendSlot(template: BreakTemplate, slot: LearnedSlot | undefined, enabled: boolean): Blend {
  const base: Blend = {
    at: template.at,
    minutes: template.minutes,
    weight: 0,
    count: 0,
    stable: true,
    tone: "template",
  };
  if (!enabled || !slot || slot.samples.length === 0) return base;
  const ats = slot.samples.map((s) => s.at);
  const mins = slot.samples.map((s) => s.minutes);
  const sorted = [...ats].sort((a, b) => a - b);
  const spread = quantile(sorted, 0.75) - quantile(sorted, 0.25);
  const count = slot.samples.length;
  const stable = count < 3 || spread <= 12;
  let weight = Math.min(0.9, count / 6);
  if (!stable) weight *= 0.45;
  const at = clamp(Math.round(template.at * (1 - weight) + median(ats) * weight), 0, 100);
  const minutes = count >= 2 ? clamp(Math.round(median(mins)), 1, 180) : template.minutes;
  let tone: Blend["tone"] = "mixed";
  if (weight < 0.15) tone = "template";
  else if (!stable) tone = "unstable";
  else if (weight >= 0.6) tone = "learning";
  return { at, minutes, weight, count, stable, tone };
}

export function resolveOverlaps(breaks: PlacedBreak[], duration: number): PlacedBreak[] {
  const dur = Math.max(0, duration);
  const items = breaks.map((b) => ({
    ...b,
    minutes: clamp(Math.round(b.minutes) || 10, 1, 180),
    offset: Math.round(Number.isFinite(b.offset) ? b.offset : 0),
  }));
  items.sort((a, b) => a.offset - b.offset || a.id.localeCompare(b.id));
  let cursor = 0;
  for (const b of items) {
    if (b.offset < cursor) b.offset = cursor;
    if (b.minutes > dur) b.minutes = Math.max(1, dur);
    if (b.offset + b.minutes > dur) b.offset = Math.max(cursor, dur - b.minutes);
    if (b.offset < cursor) b.offset = cursor;
    if (b.offset + b.minutes > dur) b.minutes = Math.max(1, dur - b.offset);
    cursor = b.offset + b.minutes;
  }
  return items.filter((b) => b.minutes > 0 && b.offset < dur);
}

export function clampOffset(offset: number, minutes: number, others: PlacedBreak[], dur: number): number {
  const blocks = [...others].sort((a, b) => a.offset - b.offset);
  const gaps: { start: number; end: number }[] = [];
  let cursor = 0;
  for (const block of blocks) {
    if (block.offset > cursor) gaps.push({ start: cursor, end: block.offset });
    cursor = Math.max(cursor, block.offset + block.minutes);
  }
  if (cursor < dur) gaps.push({ start: cursor, end: dur });
  const fits = gaps.filter((gap) => gap.end - gap.start >= minutes);
  if (fits.length === 0) return clamp(offset, 0, Math.max(0, dur - minutes));
  let best = fits[0]!;
  let bestDist = Infinity;
  for (const gap of fits) {
    const clamped = clamp(offset, gap.start, gap.end - minutes);
    const dist = Math.abs(clamped - offset);
    if (dist < bestDist) {
      bestDist = dist;
      best = gap;
    }
  }
  return clamp(offset, best.start, best.end - minutes);
}

export function planBreaks(
  templates: BreakTemplate[],
  start: string,
  end: string,
  learning: Record<string, LearnedSlot>,
  learnEnabled: boolean,
): PlacedBreak[] {
  const dur = durationMinutes(start, end);
  const placed = templates.map((template) => {
    const blend = blendSlot(template, learning[template.id], learnEnabled);
    return {
      id: template.id,
      name: template.name,
      minutes: blend.minutes,
      kind: template.kind,
      offset: Math.round((dur * blend.at) / 100),
    };
  });
  return resolveOverlaps(placed, dur);
}

export function resolveDay(state: WfmState, date: string): ResolvedDay {
  const cycle = cycleWork(date, state.anchor, state.anchorWork);
  const ov = state.days[date];
  const status: DayStatus = ov?.status && ov.status !== "auto" ? ov.status : "auto";
  let work = cycle;
  if (status === "extra") work = true;
  if (status === "sick" || status === "timeoff" || status === "vacation" || status === "off") work = false;
  const start = ov?.start && parseHM(ov.start) != null ? ov.start : state.start;
  const end = ov?.end && parseHM(ov.end) != null ? ov.end : state.end;
  let breaks: PlacedBreak[] = [];
  let source: ResolvedDay["source"] = "none";
  let breaksCustom = false;
  if (work) {
    if (ov?.breaksCustom && ov.breaks) {
      breaks = resolveOverlaps(ov.breaks, durationMinutes(start, end));
      source = "custom";
      breaksCustom = true;
    } else {
      breaks = planBreaks(state.breaks, start, end, state.learning, state.learnEnabled);
      source = "auto";
    }
  }
  const labels: Record<DayStatus, string> = {
    auto: work ? "Смена" : "Выходной",
    extra: "Доп. смена",
    sick: "Больничный",
    timeoff: "Отгул",
    vacation: "Отпуск",
    off: "Выходной",
  };
  return { date, cycleWork: cycle, status, work, label: labels[status], start, end, breaksCustom, breaks, source };
}

export function dayTag(day: ResolvedDay): string {
  if (day.status === "sick") return "Больничный";
  if (day.status === "timeoff") return "Отгул";
  if (day.status === "vacation") return "Отпуск";
  if (day.status === "off") return "Выходной";
  if (day.status === "extra") return `Доп ${day.start.slice(0, 5)}`;
  if (!day.work) return "Выходной";
  return `${day.start.slice(0, 5)}–${day.end.slice(0, 5)}`;
}

export function dayTone(day: ResolvedDay): string {
  if (day.status === "sick") return "sick";
  if (day.status === "timeoff") return "timeoff";
  if (day.status === "vacation") return "vacation";
  if (day.status === "extra") return "extra";
  if (day.work) return "work";
  return "off";
}

export function autoCaption(state: WfmState, day: ResolvedDay): string {
  if (!day.work) return day.label;
  if (day.source === "custom") return "Свои часы только на этот день";
  if (!state.learnEnabled) return "Авто по шаблону";
  const learned = state.breaks.some((b) => (state.learning[b.id]?.samples.length ?? 0) > 0);
  return learned ? "Авто с учётом ваших правок" : "Авто по шаблону";
}

export function weekdayOffset(year: number, monthIndex: number): number {
  return (new Date(year, monthIndex, 1).getDay() + 6) % 7;
}

export function daysInMonth(year: number, monthIndex: number): number {
  return new Date(year, monthIndex + 1, 0).getDate();
}

export function absorbLearning(
  learning: Record<string, LearnedSlot>,
  templates: BreakTemplate[],
  placed: PlacedBreak[],
  dur: number,
  date: string,
): Record<string, LearnedSlot> {
  const next: Record<string, LearnedSlot> = {};
  for (const [id, slot] of Object.entries(learning)) {
    const samples = slot.samples.filter((sample) => sample.date !== date);
    if (samples.length) next[id] = { id, samples };
  }
  const used = new Set<string>();
  const push = (template: BreakTemplate, hit: PlacedBreak) => {
    used.add(hit.id);
    const at = dur <= 0 ? template.at : clamp(Math.round((hit.offset / dur) * 100), 0, 100);
    const prev = next[template.id]?.samples ?? [];
    next[template.id] = {
      id: template.id,
      samples: [...prev.filter((sample) => sample.date !== date), { date, at, minutes: clamp(hit.minutes, 1, 180) }].slice(-16),
    };
  };
  const unmatched: BreakTemplate[] = [];
  for (const template of templates) {
    const hit = placed.find((item) => item.id === template.id);
    if (hit) push(template, hit);
    else unmatched.push(template);
  }
  for (const template of unmatched) {
    const hit = placed.find((item) => item.kind === template.kind && !used.has(item.id));
    if (hit) push(template, hit);
  }
  return next;
}

export function forgetDate(learning: Record<string, LearnedSlot>, date: string): Record<string, LearnedSlot> {
  const next: Record<string, LearnedSlot> = {};
  for (const [id, slot] of Object.entries(learning)) {
    const samples = slot.samples.filter((sample) => sample.date !== date);
    if (samples.length) next[id] = { id, samples };
  }
  return next;
}

export function insights(state: WfmState): Insight[] {
  const dur = durationMinutes(state.start, state.end);
  return state.breaks.map((template) => {
    const blend = blendSlot(template, state.learning[template.id], state.learnEnabled);
    const offset = Math.round((dur * blend.at) / 100);
    const text =
      blend.count === 0
        ? "Пока по шаблону"
        : blend.tone === "unstable"
          ? `Правки расходятся · ${blend.count} дн.`
          : blend.tone === "learning"
            ? `Ставлю как вам привычнее · ${blend.count} дн.`
            : `Смешиваю с шаблоном · ${blend.count} дн.`;
    return {
      id: template.id,
      name: template.name,
      kind: template.kind,
      templateAt: template.at,
      suggestedAt: blend.at,
      suggestedMinutes: blend.minutes,
      suggestedClock: breakClock(state.start, offset),
      count: blend.count,
      weight: blend.weight,
      stable: blend.stable,
      tone: blend.tone,
      text,
    };
  });
}

export function addBreakInGap(breaks: PlacedBreak[], dur: number): PlacedBreak[] {
  const sorted = resolveOverlaps(breaks, dur);
  const gaps: { start: number; end: number }[] = [];
  let cursor = 0;
  for (const item of sorted) {
    if (item.offset > cursor) gaps.push({ start: cursor, end: item.offset });
    cursor = Math.max(cursor, item.offset + item.minutes);
  }
  if (cursor < dur) gaps.push({ start: cursor, end: dur });
  gaps.sort((a, b) => b.end - b.start - (a.end - a.start));
  const gap = gaps[0];
  if (!gap || gap.end - gap.start < 5) return sorted;
  const minutes = Math.min(10, gap.end - gap.start);
  const offset = gap.start + Math.max(0, Math.floor((gap.end - gap.start - minutes) / 2));
  const id = `x${Math.random().toString(36).slice(2, 7)}${Date.now().toString(36).slice(-3)}`;
  const n = sorted.filter((item) => item.kind === "rest").length + 1;
  return resolveOverlaps(
    [...sorted, { id, name: `Перерыв ${n}`, minutes, kind: "rest", offset }],
    dur,
  );
}

export type Live = { headline: string; countdown: string; detail: string; active: boolean };

function formatRemain(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = s % 60;
  return [h, m, ss].map((n) => String(n).padStart(2, "0")).join(":");
}

export function shiftOffsetSeconds(day: ResolvedDay, now: Date): number | null {
  if (day.date !== formatDate(now)) return null;
  const startMin = parseHM(day.start) ?? 0;
  const endMin = parseHM(day.end) ?? 0;
  const nowMin = now.getHours() * 60 + now.getMinutes();
  let offset = nowMin - startMin;
  if (endMin <= startMin && offset < 0 && nowMin <= endMin) offset += 1440;
  return offset * 60 + now.getSeconds();
}

export function liveFor(day: ResolvedDay, now: Date): Live {
  if (!day.work) {
    return {
      headline: day.label,
      countdown: "—",
      detail: day.status === "auto" ? "Выходной по графику 2/2" : day.label,
      active: false,
    };
  }
  const today = formatDate(now);
  const dur = durationMinutes(day.start, day.end);
  const startMin = parseHM(day.start) ?? 0;
  if (day.date !== today) {
    if (day.date > today) {
      return { headline: "До смены", countdown: day.start, detail: `${day.date} · начало ${day.start}`, active: false };
    }
    return { headline: "Смена прошла", countdown: "—", detail: day.date, active: false };
  }
  const pos = shiftOffsetSeconds(day, now) ?? 0;
  if (pos < 0) {
    return { headline: "До начала смены", countdown: formatRemain(-pos), detail: `Начало ${day.start}`, active: false };
  }
  if (pos >= dur * 60) {
    return { headline: "Смена завершена", countdown: "00:00:00", detail: `Конец ${day.end}`, active: false };
  }
  for (const item of day.breaks) {
    const from = item.offset * 60;
    const to = (item.offset + item.minutes) * 60;
    if (pos >= from && pos < to) {
      return {
        headline: item.name,
        countdown: formatRemain(to - pos),
        detail: `Сейчас · до ${clockFromMinutes(startMin + item.offset + item.minutes)}`,
        active: true,
      };
    }
  }
  const next = day.breaks.find((item) => item.offset * 60 > pos);
  if (next) {
    return {
      headline: "Работа",
      countdown: formatRemain(next.offset * 60 - pos),
      detail: `Дальше ${next.name} · ${clockFromMinutes(startMin + next.offset)}`,
      active: false,
    };
  }
  return { headline: "Работа", countdown: formatRemain(dur * 60 - pos), detail: `Конец смены ${day.end}`, active: false };
}

function cleanId(value: unknown, fallback: string): string {
  const raw = String(value ?? "").replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 40);
  return raw || fallback;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function normalizeTemplate(value: unknown, index: number): BreakTemplate | null {
  const rec = asRecord(value);
  if (!rec) return null;
  const name = String(rec.name ?? `Перерыв ${index + 1}`).trim().slice(0, 40) || `Перерыв ${index + 1}`;
  const kind: BreakKind =
    rec.kind === "lunch" || rec.kind === "rest" ? rec.kind : name.toLowerCase().includes("обед") ? "lunch" : "rest";
  const minutes = clamp(Math.round(Number(rec.minutes) || 10), 1, 180);
  const at = clamp(Math.round(Number(rec.at) || 0), 0, 100);
  const id = cleanId(rec.id, DEFAULT_IDS[index] || `b${index + 1}`);
  return { id, name, kind, minutes, at };
}

function normalizePlaced(value: unknown, index: number): PlacedBreak | null {
  const rec = asRecord(value);
  if (!rec) return null;
  const name = String(rec.name ?? `Перерыв ${index + 1}`).trim().slice(0, 40) || `Перерыв`;
  const kind: BreakKind = rec.kind === "lunch" ? "lunch" : "rest";
  return {
    id: cleanId(rec.id, `x${index + 1}`),
    name,
    kind,
    minutes: clamp(Math.round(Number(rec.minutes) || 10), 1, 180),
    offset: clamp(Math.round(Number(rec.offset) || 0), 0, 1440),
  };
}

const STATUSES = new Set<DayStatus>(["auto", "extra", "sick", "timeoff", "vacation", "off"]);

export function migrate(raw: unknown): WfmState {
  const base = defaultState();
  const root = asRecord(raw);
  if (!root) return base;
  const source = root.kind === "wfm-backup" && asRecord(root.state) ? asRecord(root.state)! : root;
  const year = clamp(Math.round(Number(source.year) || base.year), 2000, 2200);
  const anchor = typeof source.anchor === "string" && isDate(source.anchor) ? source.anchor : base.anchor;
  const start = typeof source.start === "string" && parseHM(source.start) != null ? source.start : base.start;
  const end = typeof source.end === "string" && parseHM(source.end) != null ? source.end : base.end;
  const incomingBreaks = Array.isArray(source.breaks) ? source.breaks : base.breaks;
  const seen = new Set<string>();
  const breaks: BreakTemplate[] = [];
  incomingBreaks.slice(0, 8).forEach((item, index) => {
    const br = normalizeTemplate(item, index);
    if (!br || seen.has(br.id)) return;
    seen.add(br.id);
    breaks.push(br);
  });
  const days: Record<string, DayOverride> = {};
  const rawDays = asRecord(source.days);
  if (rawDays) {
    for (const [key, value] of Object.entries(rawDays).slice(0, 2000)) {
      if (!isDate(key)) continue;
      const rec = asRecord(value);
      if (!rec) continue;
      const ov: DayOverride = {};
      if (typeof rec.status === "string" && STATUSES.has(rec.status as DayStatus) && rec.status !== "auto") {
        ov.status = rec.status as DayStatus;
      }
      if (typeof rec.start === "string" && parseHM(rec.start) != null && rec.start !== start) ov.start = rec.start;
      if (typeof rec.end === "string" && parseHM(rec.end) != null && rec.end !== end) ov.end = rec.end;
      if (rec.breaksCustom === true) {
        ov.breaksCustom = true;
        ov.breaks = (Array.isArray(rec.breaks) ? rec.breaks : []).slice(0, 8).flatMap((item, index) => {
          const placed = normalizePlaced(item, index);
          return placed ? [placed] : [];
        });
      }
      if (ov.status || ov.start || ov.end || ov.breaksCustom) days[key] = ov;
    }
  }
  const learning: Record<string, LearnedSlot> = {};
  const rawLearning = asRecord(source.learning);
  if (rawLearning) {
    for (const [key, value] of Object.entries(rawLearning)) {
      const id = cleanId(key, "");
      if (!id) continue;
      const rec = asRecord(value);
      const list = Array.isArray(rec?.samples) ? rec.samples : Array.isArray(value) ? value : [];
      const samples: Sample[] = [];
      for (const sample of list.slice(-16)) {
        const row = asRecord(sample);
        if (!row || typeof row.date !== "string" || !isDate(row.date)) continue;
        samples.push({
          date: row.date,
          at: clamp(Math.round(Number(row.at) || 0), 0, 100),
          minutes: clamp(Math.round(Number(row.minutes) || 10), 1, 180),
        });
      }
      if (samples.length) learning[id] = { id, samples };
    }
  }
  return {
    version: 1,
    year,
    anchor,
    anchorWork: source.anchorWork !== false && source.anchorWork !== "false",
    start,
    end,
    breaks: breaks.length ? breaks : defaultBreaks(),
    days,
    learning,
    learnEnabled: source.learnEnabled !== false && source.learnEnabled !== "false",
    revision: clamp(Math.round(Number(source.revision) || 0), 0, 1_000_000_000),
    salary: normalizeSalary(source.salary),
    vacation: normalizeVacation(source.vacation),
  };
}

function normalizeSalary(raw: unknown): Salary {
  const rec = asRecord(raw);
  const gross = Number(rec?.gross);
  const bonus = Number(rec?.bonusPct);
  const bonusPct: Salary["bonusPct"] = bonus === 10 || bonus === 20 || bonus === 30 ? bonus : 0;
  return { gross: Number.isFinite(gross) && gross >= 0 ? Math.round(gross) : 0, bonusPct };
}

function normalizeVacation(raw: unknown): VacationState {
  const rec = asRecord(raw);
  const balance = Number(rec?.balance);
  const blocks: VacationBlock[] = [];
  if (Array.isArray(rec?.blocks)) {
    for (const item of rec.blocks.slice(0, 24)) {
      const row = asRecord(item);
      if (!row || typeof row.from !== "string" || typeof row.to !== "string") continue;
      if (!isDate(row.from) || !isDate(row.to)) continue;
      blocks.push({
        from: row.from,
        to: row.to,
        workDays: Math.max(0, Math.round(Number(row.workDays) || 0)),
        days: Math.max(0, Math.round(Number(row.days) || 0)),
      });
    }
  }
  const last = typeof rec?.lastAccrual === "string" && isDate(rec.lastAccrual) ? rec.lastAccrual : "2026-11-01";
  return {
    balance: Number.isFinite(balance) ? Math.round(balance * 100) / 100 : 0,
    accrualPerMonth: 2.33,
    lastAccrual: last,
    blocks,
  };
}

export function makeBackup(state: WfmState) {
  return {
    kind: "wfm-backup" as const,
    version: 1 as const,
    exportedAt: new Date().toISOString(),
    state,
  };
}

export function emptyOverride(ov: DayOverride | undefined): boolean {
  return !ov || (!ov.status && !ov.start && !ov.end && !ov.breaksCustom);
}

export function reduceStatus(state: WfmState, date: string, status: DayStatus): WfmState {
  const current = state.days[date]?.status ?? "auto";
  const nextStatus = status !== "auto" && current === status ? "auto" : status;
  const ov: DayOverride = { ...(state.days[date] ?? {}) };
  if (nextStatus === "auto") delete ov.status;
  else ov.status = nextStatus;
  const days = { ...state.days };
  if (emptyOverride(ov)) delete days[date];
  else days[date] = ov;
  return { ...state, days };
}

export function reducePatch(
  state: WfmState,
  patch: Partial<Pick<WfmState, "year" | "anchor" | "anchorWork" | "start" | "end" | "learnEnabled">>,
): WfmState | null {
  const next = { ...state, ...patch };
  if (parseHM(next.start) == null || parseHM(next.end) == null || !isDate(next.anchor)) return null;
  next.year = clamp(Math.round(next.year), 2000, 2200);
  return next;
}

export function reduceTemplate(state: WfmState, id: string, patch: Partial<BreakTemplate>): { state: WfmState; cleared: boolean } {
  const breaks = state.breaks.map((item) => (item.id === id ? { ...item, ...patch, name: (patch.name ?? item.name).slice(0, 40) } : item));
  const learning = { ...state.learning };
  const cleared = patch.at != null || patch.minutes != null || patch.kind != null;
  if (cleared) delete learning[id];
  return { state: { ...state, breaks, learning }, cleared };
}

export function reduceAddTemplate(state: WfmState): WfmState {
  if (state.breaks.length >= 8) return state;
  const id = `b${Date.now().toString(36)}`;
  return { ...state, breaks: [...state.breaks, { id, name: "Перерыв", minutes: 10, kind: "rest", at: 50 }] };
}

export function reduceRemoveTemplate(state: WfmState, id: string): WfmState {
  if (state.breaks.length <= 1) return state;
  const learning = { ...state.learning };
  delete learning[id];
  return { ...state, breaks: state.breaks.filter((item) => item.id !== id), learning };
}

export function reduceResetTemplate(state: WfmState): WfmState {
  const fresh = defaultState();
  return { ...state, breaks: fresh.breaks, start: fresh.start, end: fresh.end, learning: {} };
}

export function reduceDayClock(state: WfmState, date: string, start: string, end: string): WfmState | null {
  if (parseHM(start) == null || parseHM(end) == null) return null;
  const before = resolveDay(state, date);
  const ov: DayOverride = { ...(state.days[date] ?? {}) };
  if (start === state.start) delete ov.start;
  else ov.start = start;
  if (end === state.end) delete ov.end;
  else ov.end = end;
  if (ov.breaksCustom && ov.breaks) {
    const oldDur = durationMinutes(before.start, before.end);
    const newDur = durationMinutes(start, end);
    if (oldDur > 0 && oldDur !== newDur) {
      ov.breaks = resolveOverlaps(
        ov.breaks.map((item) => ({ ...item, offset: Math.round((item.offset / oldDur) * newDur) })),
        newDur,
      );
    }
  }
  const days = { ...state.days };
  if (emptyOverride(ov)) delete days[date];
  else days[date] = ov;
  return { ...state, days };
}

export function reduceDayBreaks(state: WfmState, date: string, breaks: PlacedBreak[]): { state: WfmState; message: string } | null {
  const day = resolveDay(state, date);
  if (!day.work) return null;
  const dur = durationMinutes(day.start, day.end);
  const clean = resolveOverlaps(breaks, dur);
  const learning = state.learnEnabled ? absorbLearning(state.learning, state.breaks, clean, dur, date) : state.learning;
  const days = { ...state.days, [date]: { ...(state.days[date] ?? {}), breaksCustom: true, breaks: clean } };
  return {
    state: { ...state, days, learning },
    message: state.learnEnabled ? "Запомнил. Следующие автосмены сдвинутся к этому времени." : "Изменено только на этот день.",
  };
}

export function reduceResetDayBreaks(state: WfmState, date: string): WfmState {
  const ov: DayOverride = { ...(state.days[date] ?? {}) };
  delete ov.breaks;
  delete ov.breaksCustom;
  const days = { ...state.days };
  if (emptyOverride(ov)) delete days[date];
  else days[date] = ov;
  return { ...state, days, learning: forgetDate(state.learning, date) };
}

export function reduceAddDayBreak(state: WfmState, date: string): { state: WfmState; message: string } | null {
  const day = resolveDay(state, date);
  if (!day.work) return null;
  const seed = day.breaks.map((item) => ({ ...item }));
  return reduceDayBreaks(state, date, addBreakInGap(seed, durationMinutes(day.start, day.end)));
}

export function reduceApplyLearning(state: WfmState): WfmState {
  const breaks = state.breaks.map((template) => {
    const slot = state.learning[template.id];
    if (!slot || slot.samples.length < 2) return template;
    const at = medianNumbers(slot.samples.map((sample) => sample.at));
    const minutes = medianNumbers(slot.samples.map((sample) => sample.minutes));
    return {
      ...template,
      at: clamp(Math.round(at), 0, 100),
      minutes: clamp(Math.round(minutes), 1, 180),
    };
  });
  return { ...state, breaks, learning: {} };
}

function medianNumbers(nums: number[]): number {
  if (nums.length === 0) return 0;
  const sorted = [...nums].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

