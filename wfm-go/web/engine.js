/* WFM engine — pure scheduling / learning logic (ES module) */

export const MONTHS = [
  "Январь", "Февраль", "Март", "Апрель", "Май", "Июнь",
  "Июль", "Август", "Сентябрь", "Октябрь", "Ноябрь", "Декабрь",
];

export const WEEKDAYS = ["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"];

export const STATUS_OPTIONS = [
  { id: "auto", label: "По графику" },
  { id: "extra", label: "Доп. смена" },
  { id: "sick", label: "Больничный" },
  { id: "timeoff", label: "Отгул" },
  { id: "vacation", label: "Отпуск" },
  { id: "off", label: "Выходной" },
];

// Fixed break contract for every shift: 3 x 10 minutes + 1 x 30-minute lunch.
// The `at` percentages intentionally match v1.0.3 so auto-placement stays unchanged.
const DEFAULT_BREAKS = () => [
  { id: "b1", name: "Перерыв 1", kind: "rest", at: 16, minutes: 10 },
  { id: "lunch", name: "Обед", kind: "lunch", at: 50, minutes: 30 },
  { id: "b2", name: "Перерыв 2", kind: "rest", at: 75, minutes: 10 },
  { id: "b3", name: "Перерыв 3", kind: "rest", at: 90, minutes: 10 },
];

function clamp(n, min, max) {
  return Math.max(min, Math.min(max, n));
}

function uid(prefix = "b") {
  return `${prefix}${Math.random().toString(36).slice(2, 8)}`;
}

export function parseHM(value) {
  if (typeof value !== "string") return null;
  const m = value.trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h > 23 || min > 59) return null;
  return h * 60 + min;
}

export function formatHM(total) {
  const t = ((Math.round(total) % 1440) + 1440) % 1440;
  const h = Math.floor(t / 60);
  const m = t % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

export function durationMinutes(start, end) {
  const a = parseHM(start) ?? 9 * 60;
  const b = parseHM(end) ?? 21 * 60;
  let d = b - a;
  if (d <= 0) d += 1440;
  return d;
}

export function breakClock(start, offset) {
  const base = parseHM(start) ?? 9 * 60;
  return formatHM(base + offset);
}

export function formatDate(date) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function formatISO(year, monthIndex, day) {
  return `${year}-${String(monthIndex + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

export function isDate(value) {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value);
}

export function daysInMonth(year, monthIndex) {
  return new Date(year, monthIndex + 1, 0).getDate();
}

export function weekdayOffset(year, monthIndex) {
  // Monday-first grid
  const day = new Date(year, monthIndex, 1).getDay();
  return (day + 6) % 7;
}

function median(nums) {
  if (!nums.length) return 0;
  const sorted = [...nums].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function iqrSpread(nums) {
  if (nums.length < 2) return 0;
  const sorted = [...nums].sort((a, b) => a - b);
  const q = (p) => {
    const idx = (sorted.length - 1) * p;
    const lo = Math.floor(idx);
    const hi = Math.ceil(idx);
    if (lo === hi) return sorted[lo];
    return sorted[lo] + (sorted[hi] - sorted[lo]) * (idx - lo);
  };
  return q(0.75) - q(0.25);
}

export function defaultState() {
  const now = new Date();
  return {
    version: 1,
    revision: 1,
    year: now.getFullYear(),
    start: "09:00",
    end: "21:00",
    anchor: "2026-12-31",
    anchorWork: true,
    schedule: "2/2",
    learnEnabled: true,
    breaks: DEFAULT_BREAKS(),
    learning: {},
    days: {},
    users: [{ id: "u1", name: "Я", role: "Оператор", active: true }],
    profile: { name: "", role: "", phone: "", email: "" },
    salary: { gross: 0, bonusPct: 0 },
    vacation: { balance: 0, accrualPerMonth: 2.33, lastAccrual: "2026-11-01", blocks: [] },
  };
}

function normalizeBreakTemplates(raw) {
  const incoming = Array.isArray(raw) ? raw : [];
  return DEFAULT_BREAKS().map((slot, index) => {
    const item = incoming[index];
    const at = Number(item?.at);
    return {
      id: typeof item?.id === "string" && item.id ? item.id : slot.id,
      name: slot.name,
      kind: slot.kind,
      at: clamp(Number.isFinite(at) ? at : slot.at, 0, 100),
      minutes: slot.minutes,
    };
  });
}

function normalizeOverride(raw, state) {
  if (!raw || typeof raw !== "object") return null;
  const out = {};
  if (typeof raw.status === "string") out.status = raw.status;
  if (typeof raw.start === "string") out.start = raw.start;
  if (typeof raw.end === "string") out.end = raw.end;
  if (typeof raw.note === "string") {
    const note = Array.from(raw.note.trim()).slice(0, 60).join("");
    if (note) out.note = note;
  }
  if (Array.isArray(raw.breaks)) {
    out.breaks = raw.breaks.length
      ? normalizeDayBreakSet(raw.breaks, state, out.start || state.start, out.end || state.end)
      : [];
  }
  if (raw.breaksCustom === true) out.breaksCustom = true;
  return out;
}

function normalizeSalary(raw) {
  const gross = Number(raw?.gross);
  const bonus = Number(raw?.bonusPct);
  const allowed = new Set([0, 10, 20, 30]);
  return {
    gross: Number.isFinite(gross) && gross >= 0 ? Math.round(gross) : 0,
    bonusPct: allowed.has(bonus) ? bonus : 0,
  };
}

function normalizeUsers(raw) {
  if (!Array.isArray(raw) || !raw.length) {
    return [{ id: "u1", name: "Я", role: "Оператор", active: true }];
  }
  return raw.slice(0, 40).map((item, index) => ({
    id: typeof item?.id === "string" && item.id ? item.id : uid(`u${index}`),
    name: typeof item?.name === "string" && item.name.trim() ? item.name.trim().slice(0, 40) : "Сотрудник",
    role: typeof item?.role === "string" ? item.role.slice(0, 40) : "",
    active: item?.active !== false,
    login: typeof item?.login === "string" ? item.login.slice(0, 32) : "",
  }));
}

function normalizeVacation(raw) {
  const balance = Number(raw?.balance);
  const blocks = Array.isArray(raw?.blocks)
    ? raw.blocks
        .filter((b) => b && isDate(b.from) && isDate(b.to))
        .slice(0, 24)
        .map((b) => ({
          from: b.from,
          to: b.to,
          workDays: Math.max(0, Math.round(Number(b.workDays) || 0)),
          days: Math.max(0, Math.round(Number(b.days) || 0)),
        }))
    : [];
  return {
    balance: Number.isFinite(balance) ? Math.round(balance * 100) / 100 : 0,
    accrualPerMonth: 2.33,
    lastAccrual: isDate(raw?.lastAccrual) ? raw.lastAccrual : "2026-11-01",
    blocks,
  };
}

function normalizeTelegram(raw) {
  return {
    token: typeof raw?.token === "string" ? raw.token.trim() : "",
    chatId: typeof raw?.chatId === "string" ? raw.chatId.trim() : "",
    enabled: raw?.enabled === true,
  };
}

export function migrate(source) {
  const base = defaultState();
  if (!source || typeof source !== "object") return base;

  const next = {
    ...base,
    version: 1,
    revision: clamp(Number(source.revision) || 1, 1, 1e12),
    year: clamp(Number(source.year) || base.year, 2000, 2200),
    start: typeof source.start === "string" && parseHM(source.start) != null ? source.start : base.start,
    end: typeof source.end === "string" && parseHM(source.end) != null ? source.end : base.end,
    anchor: isDate(source.anchor) ? source.anchor : base.anchor,
    anchorWork: source.anchorWork !== false && source.anchorWork !== "false",
    schedule: source.schedule === "5/2" ? "5/2" : "2/2",
    learnEnabled: source.learnEnabled !== false && source.learnEnabled !== "false",
    breaks: normalizeBreakTemplates(
      Array.isArray(source.breaks) ? source.breaks : Array.isArray(source.templates) ? source.templates : [],
    ),
    learning: {},
    days: {},
    users: normalizeUsers(source.users),
    profile: {
      name: typeof source.profile?.name === "string" ? source.profile.name.slice(0, 80) : "",
      role: typeof source.profile?.role === "string" ? source.profile.role.slice(0, 80) : "",
      phone: typeof source.profile?.phone === "string" ? source.profile.phone.slice(0, 40) : "",
      email: typeof source.profile?.email === "string" ? source.profile.email.slice(0, 120) : "",
    },
    salary: normalizeSalary(source.salary),
    vacation: normalizeVacation(source.vacation),
    telegram: normalizeTelegram(source.telegram),
  };

  if (source.learning && typeof source.learning === "object") {
    for (const [id, slot] of Object.entries(source.learning)) {
      if (!slot || typeof slot !== "object") continue;
      const samples = Array.isArray(slot.samples)
        ? slot.samples
            .filter((s) => s && isDate(s.date) && typeof s.at === "number" && typeof s.minutes === "number")
            .slice(-16)
            .map((s) => ({
              date: s.date,
              at: clamp(Number(s.at), 0, 100),
              minutes: clamp(Number(s.minutes), 1, 180),
            }))
        : [];
      next.learning[id] = { samples };
    }
  }

  if (source.days && typeof source.days === "object") {
    for (const [date, raw] of Object.entries(source.days)) {
      if (!isDate(date)) continue;
      const ov = normalizeOverride(raw, next);
      if (ov) next.days[date] = ov;
    }
  }


  return next;
}

function dayIndexFromAnchor(date, anchor) {
  const a = new Date(`${anchor}T12:00:00`);
  const b = new Date(`${date}T12:00:00`);
  return Math.round((b - a) / 86400000);
}

function isWorkByCycle(date, state) {
  const idx = dayIndexFromAnchor(date, state.anchor || "2026-12-31");
  if (state.schedule === "5/2") {
    const mod = ((idx % 7) + 7) % 7;
    return state.anchorWork ? mod < 5 : mod >= 2;
  }
  const mod = ((idx % 4) + 4) % 4;
  const workPair = mod === 0 || mod === 1;
  return state.anchorWork ? workPair : !workPair;
}

function blendSlot(template, slot) {
  const samples = slot?.samples || [];
  const count = samples.length;
  if (!count) {
    return {
      at: template.at,
      minutes: template.minutes,
      weight: 0,
      stable: true,
      count: 0,
    };
  }
  const medAt = median(samples.map((s) => s.at));
  const medMin = median(samples.map((s) => s.minutes));
  const spread = iqrSpread(samples.map((s) => s.at));
  const stable = spread <= 12;
  const weight = Math.min(0.9, count / 6) * (stable ? 1 : 0.55);
  return {
    at: clamp(Math.round(template.at * (1 - weight) + medAt * weight), 0, 100),
    minutes: clamp(Math.round(template.minutes * (1 - weight) + medMin * weight), 1, 180),
    weight,
    stable,
    count,
  };
}

function planBreaks(state, start, end) {
  const dur = durationMinutes(start, end);
  const planned = state.breaks.map((tpl) => {
    const blend = state.learnEnabled ? blendSlot(tpl, state.learning[tpl.id]) : { at: tpl.at, minutes: tpl.minutes };
    const offset = clamp(Math.round((blend.at / 100) * dur), 0, Math.max(0, dur - tpl.minutes));
    return {
      id: tpl.id,
      name: tpl.name,
      kind: tpl.kind,
      offset,
      minutes: tpl.minutes,
      at: blend.at,
    };
  });
  return resolveOverlaps(planned, dur);
}

function normalizeDayBreakSet(rawBreaks, state, start, end) {
  const planned = planBreaks(state, start, end);
  const incoming = Array.isArray(rawBreaks) ? rawBreaks : [];
  const used = new Set();
  const restQueue = incoming
    .map((item, index) => ({ item, index }))
    .filter(({ item }) => item && item.kind !== "lunch")
    .sort((a, b) => (Number(a.item.offset) || 0) - (Number(b.item.offset) || 0));

  const normalized = planned.map((slot) => {
    let candidateIndex = incoming.findIndex((item, index) => !used.has(index) && item?.id === slot.id);

    if (candidateIndex < 0 && slot.kind === "lunch") {
      candidateIndex = incoming.findIndex((item, index) => !used.has(index) && item?.kind === "lunch");
    }

    if (candidateIndex < 0 && slot.kind === "rest") {
      const fallback = restQueue.find(({ index }) => !used.has(index));
      if (fallback) candidateIndex = fallback.index;
    }

    const candidate = candidateIndex >= 0 ? incoming[candidateIndex] : null;
    if (candidateIndex >= 0) used.add(candidateIndex);
    const candidateOffset = Number(candidate?.offset);

    return {
      id: typeof candidate?.id === "string" && candidate.id ? candidate.id : slot.id,
      name: slot.name,
      kind: slot.kind,
      offset: clamp(Number.isFinite(candidateOffset) ? candidateOffset : slot.offset, 0, durationMinutes(start, end)),
      minutes: slot.minutes,
      at: slot.at,
    };
  });

  return resolveOverlaps(normalized, durationMinutes(start, end));
}

export function resolveOverlaps(breaks, dur) {
  const sorted = [...breaks].sort((a, b) => a.offset - b.offset);
  for (let i = 0; i < sorted.length; i += 1) {
    const item = sorted[i];
    item.offset = clamp(item.offset, 0, Math.max(0, dur - item.minutes));
    if (i === 0) continue;
    const prev = sorted[i - 1];
    const minStart = prev.offset + prev.minutes + 5;
    if (item.offset < minStart) item.offset = minStart;
    item.offset = clamp(item.offset, 0, Math.max(0, dur - item.minutes));
  }
  // second pass backward if overflow
  for (let i = sorted.length - 2; i >= 0; i -= 1) {
    const item = sorted[i];
    const next = sorted[i + 1];
    const maxEnd = next.offset - 5;
    if (item.offset + item.minutes > maxEnd) {
      item.offset = clamp(maxEnd - item.minutes, 0, Math.max(0, dur - item.minutes));
    }
  }
  return sorted;
}

export function gapsFor(others, dur) {
  const sorted = [...others].sort((a, b) => a.offset - b.offset);
  const gaps = [];
  let cursor = 0;
  for (const o of sorted) {
    if (o.offset > cursor) gaps.push([cursor, o.offset]);
    cursor = Math.max(cursor, o.offset + o.minutes);
  }
  if (cursor < dur) gaps.push([cursor, dur]);
  return gaps;
}

export function clampOffset(offset, minutes, others, dur) {
  let o = clamp(offset, 0, Math.max(0, dur - minutes));
  const sorted = [...others].sort((a, b) => a.offset - b.offset);
  for (const other of sorted) {
    const left = other.offset - minutes - 5;
    const right = other.offset + other.minutes + 5;
    if (o + minutes + 5 > other.offset && o < other.offset + other.minutes + 5) {
      // push to nearer side
      const toLeft = Math.abs(o - left);
      const toRight = Math.abs(o - right);
      o = toLeft <= toRight ? left : right;
    }
  }
  return clamp(o, 0, Math.max(0, dur - minutes));
}

export function offsetFromClock(start, clock) {
  const a = parseHM(start) ?? 0;
  const b = parseHM(clock) ?? a;
  let d = b - a;
  if (d < 0) d += 1440;
  return d;
}

export function resolveDay(state, date) {
  const ov = state.days?.[date] || {};
  const cycleWork = isWorkByCycle(date, state);
  let status = ov.status || (cycleWork ? "work" : "off");
  if (status === "auto") status = cycleWork ? "work" : "off";

  const start = ov.start || state.start;
  const end = ov.end || state.end;
  const working = status === "work" || status === "extra";

  let breaks = [];
  let breaksCustom = false;
  if (working) {
    if (Array.isArray(ov.breaks) && ov.breaks.length) {
      breaks = normalizeDayBreakSet(ov.breaks, state, start, end);
      breaksCustom = true;
    } else {
      breaks = planBreaks(state, start, end);
    }
  }

  return {
    date,
    status,
    start,
    end,
    working,
    cycleWork,
    breaks,
    breaksCustom: breaksCustom || !!ov.breaksCustom,
    note: typeof ov.note === "string" ? ov.note : "",
  };
}

export function dayTone(day) {
  if (!day) return "off";
  if (day.status === "sick") return "sick";
  if (day.status === "timeoff") return "timeoff";
  if (day.status === "vacation") return "vacation";
  if (day.status === "extra") return "extra";
  if (day.status === "work" || (day.working && day.status !== "off")) return "work";
  return "off";
}

export function dayTag(day) {
  if (!day) return "";
  switch (day.status) {
    case "sick":
      return "Бол.";
    case "timeoff":
      return "Отг.";
    case "vacation":
      return "Отп.";
    case "extra":
      return "Доп";
    case "work":
      return "Смена";
    case "off":
      return "Вых.";
    default:
      return day.working ? "Смена" : "Вых.";
  }
}

export function autoCaption(day) {
  if (!day) return "";
  if (!day.working) return "В этот день смены нет";
  if (day.breaksCustom) return "Свои перерывы на этот день";
  return "Авторасстановка по шаблону";
}

export function liveFor(day, now = new Date()) {
  if (!day || !day.working) {
    return {
      headline: "Сегодня без смены",
      detail: dayTag(day) || "Выходной",
      countdown: "—",
      phase: "off",
    };
  }
  const startMin = parseHM(day.start) ?? 0;
  const endMin = parseHM(day.end) ?? 0;
  const nowMin = now.getHours() * 60 + now.getMinutes();
  const toClock = (mins) => {
    const m = Math.max(0, Math.round(mins));
    const h = Math.floor(m / 60);
    const mm = m % 60;
    if (h > 0) return `${h} ч ${String(mm).padStart(2, "0")} мин`;
    return `${mm} мин`;
  };

  // find current / next break
  const breaks = [...(day.breaks || [])].sort((a, b) => a.offset - b.offset);
  for (const b of breaks) {
    const bStart = startMin + b.offset;
    const bEnd = bStart + b.minutes;
    if (nowMin >= bStart && nowMin < bEnd) {
      return {
        headline: `Сейчас: ${b.name}`,
        detail: `до ${breakClock(day.start, b.offset + b.minutes)}`,
        countdown: toClock(bEnd - nowMin),
        phase: "break",
      };
    }
  }

  if (nowMin < startMin) {
    return {
      headline: "До начала смены",
      detail: `${day.start}–${day.end}`,
      countdown: toClock(startMin - nowMin),
      phase: "before",
    };
  }
  if (nowMin >= endMin && !(endMin < startMin)) {
    return {
      headline: "Смена завершена",
      detail: `${day.start}–${day.end}`,
      countdown: "0 мин",
      phase: "after",
    };
  }

  // next break
  for (const b of breaks) {
    const bStart = startMin + b.offset;
    if (nowMin < bStart) {
      return {
        headline: `До: ${b.name}`,
        detail: `в ${breakClock(day.start, b.offset)}`,
        countdown: toClock(bStart - nowMin),
        phase: "work",
      };
    }
  }

  const remain = endMin >= startMin ? endMin - nowMin : endMin + 1440 - nowMin;
  return {
    headline: "До конца смены",
    detail: `${day.start}–${day.end}`,
    countdown: toClock(remain),
    phase: "work",
  };
}

export function insights(state) {
  const out = {};
  for (const tpl of state.breaks || []) {
    const slot = state.learning?.[tpl.id];
    const blend = blendSlot(tpl, slot);
    const dur = durationMinutes(state.start, state.end);
    const offset = Math.round((blend.at / 100) * dur);
    const suggestedClock = breakClock(state.start, offset);
    let text = "Пока мало правок";
    if (blend.count >= 2) {
      text = blend.stable
        ? `Устойчиво · ${blend.count} правок`
        : `Есть разброс · ${blend.count} правок`;
    } else if (blend.count === 1) {
      text = "1 правка в памяти";
    }
    out[tpl.id] = {
      suggestedClock,
      text,
      count: blend.count,
      stable: blend.stable,
      at: blend.at,
      minutes: blend.minutes,
    };
  }
  return out;
}

function ensureDay(state, date) {
  const days = { ...state.days };
  days[date] = { ...(days[date] || {}) };
  return days;
}

export function absorbLearning(state, date, breaks, start, end) {
  if (!state.learnEnabled) return state.learning || {};
  const dur = durationMinutes(start, end);
  if (dur <= 0) return state.learning || {};
  const learning = { ...(state.learning || {}) };
  for (const b of breaks) {
    const at = clamp(Math.round((b.offset / dur) * 100), 0, 100);
    const prev = learning[b.id]?.samples || [];
    const filtered = prev.filter((s) => s.date !== date);
    filtered.push({ date, at, minutes: b.minutes });
    learning[b.id] = { samples: filtered.slice(-16) };
  }
  return learning;
}

export function reducePatch(state, patch) {
  return migrate({ ...state, ...patch });
}

export function reduceStatus(state, date, status) {
  if (!isDate(date)) return state;
  const days = ensureDay(state, date);
  if (status === "auto") {
    const cur = { ...days[date] };
    delete cur.status;
    if (!cur.start && !cur.end && !cur.breaks && !cur.note) delete days[date];
    else days[date] = cur;
  } else {
    days[date] = { ...days[date], status };
  }
  return migrate({ ...state, days });
}

export function reduceDayNote(state, date, note) {
  if (!isDate(date)) return state;
  const days = ensureDay(state, date);
  const cur = { ...days[date] };
  const value = Array.from(String(note ?? "").trim()).slice(0, 60).join("");
  if (value) cur.note = value;
  else delete cur.note;
  if (!cur.status && !cur.start && !cur.end && !cur.breaks && !cur.note) delete days[date];
  else days[date] = cur;
  return migrate({ ...state, days });
}

export function reduceDayClock(state, date, start, end) {
  if (!isDate(date)) return state;
  const days = ensureDay(state, date);
  days[date] = {
    ...days[date],
    start: parseHM(start) != null ? start : state.start,
    end: parseHM(end) != null ? end : state.end,
  };
  return migrate({ ...state, days });
}

export function reduceDayBreaks(state, date, breaks) {
  if (!isDate(date)) return null;
  const day = resolveDay(state, date);
  const dur = durationMinutes(day.start, day.end);
  const normalized = normalizeDayBreakSet(breaks, state, day.start, day.end);
  const days = ensureDay(state, date);
  days[date] = { ...days[date], breaks: normalized, breaksCustom: true };
  const learning = absorbLearning(state, date, normalized, day.start, day.end);
  return {
    state: migrate({ ...state, days, learning }),
    message: "Перерывы дня сохранены",
  };
}

export function reduceResetDayBreaks(state, date) {
  if (!isDate(date)) return state;
  const days = ensureDay(state, date);
  const cur = { ...days[date] };
  delete cur.breaks;
  delete cur.breaksCustom;
  // also forget samples for this date
  const learning = { ...(state.learning || {}) };
  for (const id of Object.keys(learning)) {
    const samples = (learning[id].samples || []).filter((s) => s.date !== date);
    learning[id] = { samples };
  }
  if (!cur.status && !cur.start && !cur.end && !cur.note) delete days[date];
  else days[date] = cur;
  return migrate({ ...state, days, learning });
}

export function reduceAddDayBreak(state, date) {
  // Break count is fixed in 1.4~f; manual changes are time shifts only.
  return null;
}

export function reduceTemplate(state, id, patch) {
  const breaks = state.breaks.map((item) => {
    if (item.id !== id) return item;
    const at = Number(patch?.at);
    return { ...item, at: clamp(Number.isFinite(at) ? at : item.at, 0, 100) };
  });
  return migrate({ ...state, breaks });
}

export function reduceAddTemplate(state) {
  return state;
}

export function reduceRemoveTemplate(state, id) {
  return state;
}

export function reduceResetTemplate(state) {
  return migrate({
    ...state,
    breaks: DEFAULT_BREAKS(),
    learning: {},
  });
}

export function reduceApplyLearning(state) {
  const breaks = state.breaks.map((tpl) => {
    const blend = blendSlot(tpl, state.learning?.[tpl.id]);
    if (blend.count < 2) return tpl;
    return { ...tpl, at: blend.at };
  });
  // clear learning after applying into template
  return migrate({ ...state, breaks, learning: {} });
}

export function makeBackup(state) {
  return JSON.stringify(migrate(state), null, 2);
}
