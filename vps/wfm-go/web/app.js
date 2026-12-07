import {
  MONTHS,
  STATUS_OPTIONS,
  WEEKDAYS,
  autoCaption,
  breakClock,
  clampOffset,
  dayTag,
  dayTone,
  daysInMonth,
  defaultState,
  durationMinutes,
  formatDate,
  formatISO,
  insights,
  liveFor,
  makeBackup,
  migrate,
  parseHM,
  formatHM,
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
  resolveDay,
  weekdayOffset,
  holidayInfo,
} from "./engine.js";

const VERSION = "1.5";
const NDFL = 0.13;
const root = document.querySelector("#app");

let state = ensureExtras(migrate(defaultState()));
let mode = "local";
let link = "Подключение…";
let flash = "";
let view = { year: state.year, month: 0 };
let selected = null;
let today = null;
let dragging = null;
let flashTimer = null;
let page = "schedule";
let updateInfo = { available: false, latest: "", applying: false };
let vacPage = 0;
let me = { user: "", admin: false };
let accountList = [];

const esc = (v) =>
  String(v ?? "").replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]);

function ensureExtras(s) {
  const next = { ...s };
  if (!Array.isArray(next.users) || !next.users.length) {
    next.users = [{ id: "u1", name: "Я", role: "Оператор", active: true }];
  }
  if (!next.salary || typeof next.salary !== "object") {
    next.salary = { gross: 0, bonusPct: 0 };
  }
  if (!next.vacation || typeof next.vacation !== "object") {
    next.vacation = {
      balance: 0,
      accrualPerMonth: 2.33,
      lastAccrual: formatDate(new Date()),
      blocks: [],
    };
  }
  if (!next.telegram || typeof next.telegram !== "object") {
    next.telegram = { token: "", chatId: "", enabled: false };
  }
  return next;
}

function note(message) {
  flash = message || "";
  render();
  if (flashTimer) clearTimeout(flashTimer);
  if (flash) {
    flashTimer = setTimeout(() => {
      flash = "";
      render();
    }, 2600);
  }
}

function commit(next, message) {
  if (!next || next === state) return;
  state = ensureExtras(migrate({ ...next, revision: (Number(state.revision) || 0) + 1 }));
  persist();
  if (message) note(message);
  else render();
}

async function persist() {
  if (mode !== "server") {
    try {
      localStorage.setItem("wfm-state-v1", JSON.stringify(state));
    } catch {
      /* ignore */
    }
    return;
  }
  try {
    const res = await fetch("/api/wfm/state", {
      method: "PUT",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({ state }),
    });
    if (res.status === 401) {
      location.href = "/login";
      return;
    }
    if (res.status === 409) {
      const remote = await res.json();
      if (remote.state) {
        state = ensureExtras(migrate(remote.state));
        note("Состояние обновлено с сервера");
      }
    }
  } catch {
    link = "Нет связи с сервером";
    render();
  }
}

function netPay(gross, bonusPct) {
  const g = Number(gross) || 0;
  const b = Number(bonusPct) || 0;
  const total = g * (1 + b / 100);
  return Math.round(total * (1 - NDFL));
}

function monthStats(year, month) {
  const count = daysInMonth(year, month);
  let shifts = 0;
  let hours = 0;
  let sick = 0;
  let vacation = 0;
  let timeoff = 0;
  let scheduledWork = 0;
  let actualWork = 0;
  for (let d = 1; d <= count; d += 1) {
    const iso = formatISO(year, month, d);
    const day = resolveDay(state, iso);
    if (day.cycleWork) scheduledWork += 1;
    if (day.status === "work" || day.status === "extra") {
      shifts += 1;
      actualWork += 1;
      hours += durationMinutes(day.start, day.end) / 60;
    } else if (day.status === "sick") sick += 1;
    else if (day.status === "vacation") vacation += 1;
    else if (day.status === "timeoff") timeoff += 1;
  }
  const compliance = scheduledWork ? Math.round((actualWork / scheduledWork) * 100) : 100;
  return {
    shifts,
    hours: Math.round(hours * 10) / 10,
    sick,
    vacation,
    timeoff,
    compliance,
    scheduledWork,
    actualWork,
  };
}

function accrueVacation(st) {
  const v = { ...(st.vacation || {}) };
  const rate = 2.33;
  let balance = Number(v.balance) || 0;
  const now = moscowNow();
  const thisFirst = `${now.iso.slice(0, 7)}-01`;
  let last = v.lastAccrual && /^\d{4}-\d{2}-\d{2}$/.test(v.lastAccrual) ? v.lastAccrual : "2026-11-01";
  if (now.iso >= thisFirst && last < thisFirst) {
    const ly = Number(last.slice(0, 4));
    const lm = Number(last.slice(5, 7));
    const cy = Number(thisFirst.slice(0, 4));
    const cm = Number(thisFirst.slice(5, 7));
    const months = (cy - ly) * 12 + (cm - lm);
    if (months > 0) balance = Math.round((balance + months * rate) * 100) / 100;
    last = thisFirst;
  }
  return { ...v, balance, lastAccrual: last, accrualPerMonth: rate };
}

function moscowNow(date = new Date()) {
  const fmt = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/Moscow",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
  const map = {};
  for (const part of fmt.formatToParts(date)) map[part.type] = part.value;
  return {
    iso: `${map.year}-${map.month}-${map.day}`,
    minutes: Number(map.hour) * 60 + Number(map.minute),
    label: `${map.hour}:${map.minute}`,
  };
}

function isWorkDay(iso) {
  return resolveDay(state, iso).working || resolveDay(state, iso).cycleWork;
}

function forbiddenVacation(iso) {
  const month = Number(iso.slice(5, 7));
  return month === 1 || month === 11;
}

function rangeHitsBan(from, days) {
  const start = new Date(`${from}T12:00:00`);
  for (let i = 0; i < days; i += 1) {
    const d = new Date(start);
    d.setDate(start.getDate() + i);
    if (forbiddenVacation(formatDate(d))) return true;
  }
  return false;
}

function addDaysISO(iso, days) {
  const d = new Date(`${iso}T12:00:00`);
  d.setDate(d.getDate() + days);
  return formatDate(d);
}

function spanWork(from, days) {
  let work = 0;
  const start = new Date(`${from}T12:00:00`);
  for (let i = 0; i < days; i += 1) {
    const d = new Date(start);
    d.setDate(start.getDate() + i);
    if (isWorkDay(formatDate(d))) work += 1;
  }
  return work;
}

function overlaps(aFrom, aDays, bFrom, bDays) {
  const a0 = new Date(`${aFrom}T12:00:00`).getTime();
  const a1 = a0 + aDays * 86400000;
  const b0 = new Date(`${bFrom}T12:00:00`).getTime();
  const b1 = b0 + bDays * 86400000;
  return a0 < b1 && b0 < a1;
}

function bestWindow(year, days, monthFrom, monthTo, taken) {
  let best = null;
  for (let month = monthFrom; month <= monthTo; month += 1) {
    const last = daysInMonth(year, month);
    for (let day = 1; day <= last; day += 1) {
      const from = formatISO(year, month, day);
      const end = addDaysISO(from, days - 1);
      if (Number(end.slice(0, 4)) !== year) continue;
      if (rangeHitsBan(from, days)) continue;
      if (taken.some((t) => overlaps(from, days, t.from, t.days))) continue;
      const work = spanWork(from, days);
      const score = work * 10 - Math.abs(month - (monthFrom + monthTo) / 2);
      if (!best || score > best.score) best = { from, to: end, days, workDays: work, score };
    }
  }
  return best;
}

function yearVacationPlan(year) {
  const long = bestWindow(year, 14, 5, 7, []);
  const spring = bestWindow(year, 7, 2, 4, long ? [long] : []);
  const autumn = bestWindow(year, 7, 8, 9, [long, spring].filter(Boolean));
  return [long, spring, autumn].filter(Boolean);
}

function collectWindows(year, length) {
  const out = [];
  for (let month = 0; month < 12; month += 1) {
    if (month === 0 || month === 10) continue;
    const last = daysInMonth(year, month);
    for (let day = 1; day <= last; day += 3) {
      const from = formatISO(year, month, day);
      if (rangeHitsBan(from, length)) continue;
      const to = addDaysISO(from, length - 1);
      if (Number(to.slice(0, 4)) !== year) continue;
      out.push({ from, to, days: length, workDays: spanWork(from, length) });
    }
  }
  return out;
}

function vacationOffers(year, balance, page) {
  const days = Math.max(0, Math.floor(Number(balance) || 0));
  const packs = [];
  if (days >= 28) {
    const base = yearVacationPlan(year);
    if (base.length === 3) packs.push(base);
    const alt14 = collectWindows(year, 14);
    const alt7 = collectWindows(year, 7);
    for (let i = 0; i < alt14.length && packs.length < 12; i += 2) {
      const a = alt14[i];
      const b = alt7.find((w) => !overlaps(a.from, a.days, w.from, w.days) && Number(w.from.slice(5, 7)) <= 5);
      const c = alt7.find((w) => Number(w.from.slice(5, 7)) >= 8 && !overlaps(a.from, a.days, w.from, w.days) && (!b || !overlaps(b.from, b.days, w.from, w.days)));
      if (b && c) packs.push([a, b, c]);
    }
  } else if (days >= 14) {
    const rest = days - 14 >= 2 ? Math.min(7, days - 14) : 0;
    for (const a of collectWindows(year, 14)) {
      if (!rest) {
        packs.push([a]);
        continue;
      }
      const b = collectWindows(year, rest).find((w) => !overlaps(a.from, 14, w.from, rest));
      packs.push(b ? [a, b] : [a]);
      if (packs.length > 16) break;
    }
  } else if (days >= 2) {
    const len = days >= 7 ? 7 : days;
    for (const w of collectWindows(year, len)) packs.push([w]);
  }
  const uniq = [];
  const seen = new Set();
  for (const pack of packs) {
    const key = pack.map((w) => w.from).join("|");
    if (seen.has(key)) continue;
    seen.add(key);
    uniq.push(pack);
  }
  const start = page * 3;
  return { packs: uniq.slice(start, start + 3), more: start + 3 < uniq.length, total: uniq.length };
}

function hmToMin(v) {
  const n = parseHM(v);
  return n == null ? null : n;
}

function spanMinutes(out, inn) {
  const a = hmToMin(out);
  const b = hmToMin(inn);
  if (a == null || b == null) return 0;
  let d = b - a;
  if (d < 0) d += 1440;
  return d;
}

function factSummary(day) {
  const fact = day?.fact;
  if (!fact) return null;
  const plannedDur = durationMinutes(day.start, day.end);
  const plannedBreak = (day.breaks || []).reduce((s, b) => s + (b.minutes || 0), 0);
  const plannedWork = Math.max(0, plannedDur - plannedBreak);
  let rest = 0;
  let openBreak = false;
  for (const b of fact.breaks || []) {
    if (b.in) rest += spanMinutes(b.out, b.in);
    else openBreak = true;
  }
  let pause = 0;
  let openPause = false;
  for (const p of fact.pauses || []) {
    if (p.in) pause += spanMinutes(p.out, p.in);
    else openPause = true;
  }
  let actual = 0;
  if (fact.start && fact.end) actual = Math.max(0, spanMinutes(fact.start, fact.end) - rest - pause);
  const delta = fact.end ? actual - plannedWork : null;
  return { plannedWork, actual, rest, pause, plannedBreak, delta, openBreak, openPause, started: !!fact.start, ended: !!fact.end };
}

function punch(date, kind) {
  const now = moscowNow().label;
  const day = resolveDay(state, date);
  const fact = {
    start: day.fact?.start || "",
    end: day.fact?.end || "",
    breaks: [...(day.fact?.breaks || [])],
    pauses: [...(day.fact?.pauses || [])],
  };
  if (kind === "start") {
    if (!fact.start) fact.start = now;
  } else if (kind === "break") {
    fact.breaks.push({ out: now, in: "" });
  } else if (kind === "back") {
    const last = [...fact.breaks].reverse().find((b) => !b.in);
    if (last) last.in = now;
  } else if (kind === "pause") {
    fact.pauses.push({ out: now, in: "" });
  } else if (kind === "unpause") {
    const last = [...fact.pauses].reverse().find((b) => !b.in);
    if (last) last.in = now;
  } else if (kind === "end") {
    fact.end = now;
  }
  const days = { ...state.days, [date]: { ...(state.days[date] || {}), fact } };
  commit({ ...state, days }, "Факт записан");
}

function isSecondWorkDay(iso) {
  const prev = addDaysISO(iso, -1);
  const next = addDaysISO(iso, 1);
  const today = resolveDay(state, iso);
  return today.cycleWork && resolveDay(state, prev).cycleWork && !resolveDay(state, next).cycleWork;
}

function nowPct(day) {
  if (!day || !day.working) return null;
  const a = parseHM(day.start) ?? 0;
  let b = parseHM(day.end) ?? 0;
  if (b <= a) b += 1440;
  const now = moscowNow();
  if (now.iso !== day.date) return null;
  if (now.minutes < a || now.minutes > b) return null;
  return { pct: ((now.minutes - a) / (b - a)) * 100, label: `${now.label} МСК` };
}

function timelineSegments(day) {
  if (!day || !day.working) return [];
  const dur = durationMinutes(day.start, day.end);
  const startMin = parseHM(day.start) ?? 0;
  const segs = [];
  const breaks = [...(day.breaks || [])].sort((a, b) => a.offset - b.offset);
  let cursor = 0;
  for (const b of breaks) {
    if (b.offset > cursor) {
      segs.push({
        kind: "work",
        name: "Работа",
        offset: cursor,
        minutes: b.offset - cursor,
        draggable: false,
      });
    }
    segs.push({
      id: b.id,
      kind: b.kind === "lunch" ? "lunch" : "rest",
      name: b.name,
      offset: b.offset,
      minutes: b.minutes,
      draggable: true,
    });
    cursor = b.offset + b.minutes;
  }
  if (cursor < dur) {
    segs.push({ kind: "work", name: "Работа", offset: cursor, minutes: dur - cursor, draggable: false });
  }
  return segs.map((s) => ({ ...s, startMin, dur }));
}

function hourMarks(start, end) {
  const a = parseHM(start) ?? 9 * 60;
  let b = parseHM(end) ?? 21 * 60;
  if (b <= a) b += 1440;
  const marks = [];
  for (let t = Math.ceil(a / 60) * 60; t <= b; t += 60) {
    const pct = ((t - a) / (b - a)) * 100;
    marks.push({ label: formatHM(t % 1440), pct });
  }
  return marks;
}

function navIcon(name) {
  const icons = {
    schedule: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="4" width="18" height="18" rx="2"/><path d="M16 2v4M8 2v4M3 10h18"/></svg>`,
    stats: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 19V5M10 19V9M16 19v-6M22 19V7"/></svg>`,
    salary: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="2" y="6" width="20" height="12" rx="2"/><circle cx="12" cy="12" r="2"/></svg>`,
    vacation: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 2v4M12 18v4M4.9 4.9l2.8 2.8M16.3 16.3l2.8 2.8M2 12h4M18 12h4M4.9 19.1l2.8-2.8M16.3 7.7l2.8-2.8"/><circle cx="12" cy="12" r="3"/></svg>`,
    users: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75"/></svg>`,
    settings: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="3"/><path d="M12 1v2M12 21v2M4.2 4.2l1.4 1.4M18.4 18.4l1.4 1.4M1 12h2M21 12h2M4.2 19.8l1.4-1.4M18.4 5.6l1.4-1.4"/></svg>`,
  };
  return icons[name] || "";
}

function factButtons(date, day) {
  const sum = factSummary(day);
  const line = sum
    ? `<p class="sub">Факт: ${sum.started ? "начало есть" : "не начата"}${sum.ended ? `, работа ${Math.round(sum.actual)} мин` : ""}. Отдых ${sum.rest} мин, пауза ${sum.pause} мин${sum.delta == null ? "" : sum.delta >= 0 ? `, переработка ${sum.delta} мин` : `, недоработка ${-sum.delta} мин`}.</p>`
    : `<p class="sub">План и факт сравнятся после отметок.</p>`;
  return `<div class="fact-row">
      <button class="btn" type="button" data-act="punch" data-kind="start" data-date="${date}">Начал</button>
      <button class="btn" type="button" data-act="punch" data-kind="break" data-date="${date}">На перерыв</button>
      <button class="btn" type="button" data-act="punch" data-kind="back" data-date="${date}">Вернулся</button>
      <button class="btn" type="button" data-act="punch" data-kind="pause" data-date="${date}">Пауза</button>
      <button class="btn" type="button" data-act="punch" data-kind="unpause" data-date="${date}">С паузы</button>
      <button class="btn primary" type="button" data-act="punch" data-kind="end" data-date="${date}">Закончил</button>
    </div>${line}`;
}

function renderSchedule() {
  const count = daysInMonth(view.year, view.month);
  const offset = weekdayOffset(view.year, view.month);
  const day = selected ? resolveDay(state, selected) : null;
  const cells = [];
  for (let i = 0; i < offset; i += 1) cells.push("<div></div>");
  for (let d = 1; d <= count; d += 1) {
    const iso = formatISO(view.year, view.month, d);
    const item = resolveDay(state, iso);
    const holiday = holidayInfo(iso);
    cells.push(
      `<button type="button" class="cell ${dayTone(item)}${selected === iso ? " selected" : ""}${today === iso ? " today" : ""}${holiday ? " holiday" : ""}" data-act="pick" data-date="${iso}" title="${esc(holiday || "")}"><span class="num">${d}${item.breaksCustom ? '<i class="mark"></i>' : ""}</span><span class="tag">${esc(holiday ? "праздник" : dayTag(item))}</span></button>`,
    );
  }
  const live = today ? liveFor(resolveDay(state, today), new Date()) : null;
  const marks = day ? hourMarks(day.start, day.end) : hourMarks(state.start, state.end);
  const segs = day ? timelineSegments(day) : [];
  const now = day && selected === today ? nowPct(day) : null;
  const dur = day ? durationMinutes(day.start, day.end) : durationMinutes(state.start, state.end);

  return `
    <div class="layout">
      <section class="glass">
        <div class="head">
          <button class="btn" type="button" data-act="year" data-delta="-1">‹</button>
          <h1>${MONTHS[view.month]} ${view.year}</h1>
          <button class="btn" type="button" data-act="year" data-delta="1">›</button>
          <button class="btn" type="button" data-act="today">Сегодня</button>
        </div>
        <div class="months">${MONTHS.map((name, index) => `<button type="button" class="${index === view.month ? "on" : ""}" data-act="month" data-month="${index}">${esc(name.slice(0, 3))}</button>`).join("")}</div>
        <div class="cal">${WEEKDAYS.map((n) => `<div class="wd">${n}</div>`).join("")}${cells.join("")}</div>
      </section>
      <section class="glass">
        ${
          live
            ? `<div class="live-mini"><span data-live-title>${esc(live.headline)}</span><b data-live-count>${esc(live.countdown)}</b><span data-live-detail>${esc(live.detail)}</span></div>`
            : ""
        }
        ${
          day
            ? `<div class="head"><h2>${esc(selected)}</h2><span class="pill">${esc(autoCaption(day))}</span></div>
              <div class="chips">${STATUS_OPTIONS.map(
                (o) =>
                  `<button type="button" class="chip ${(day.status === o.id || (o.id === "auto" && !state.days?.[selected]?.status)) ? "on" : ""}" data-act="status" data-status="${o.id}">${esc(o.label)}</button>`,
              ).join("")}</div>
              <div class="row">
                <input data-k="dstart" type="time" value="${esc(day.start)}">
                <input data-k="dend" type="time" value="${esc(day.end)}">
              </div>
              <input data-k="dnote" type="text" maxlength="240" placeholder="Заметка к смене" value="${esc(state.days?.[selected]?.note || "")}" style="width:100%;margin-top:8px">
              ${holidayInfo(selected) ? `<p class="sub">Праздник РФ: ${esc(holidayInfo(selected))}</p>` : ""}
              ${factButtons(selected, day)}`
            : `<p class="sub">Выберите день</p>`
        }
      </section>
    </div>

    <section class="glass" style="margin-top:14px">
      <div class="head">
        <h2>Таймлайн смены</h2>
        <div class="legend-row">
          <span><i class="work"></i>Работа</span>
          <span><i class="lunch"></i>Обед</span>
          <span><i class="rest"></i>Перерыв</span>
        </div>
      </div>
      <div class="timeline-wrap">
        <div class="timeline-header">
          <div></div>
          <div class="timeline-hours">${marks.map((m) => `<span style="left:${m.pct}%">${esc(m.label)}</span>`).join("")}</div>
        </div>
        <div class="timeline-row">
          <div class="timeline-label"><b>${day?.working ? "Смена" : "—"}</b>${day ? esc(day.start + "–" + day.end) : ""}</div>
          <div class="timeline-track" data-bar>
            ${segs
              .map((s) => {
                const left = (s.offset / dur) * 100;
                const width = Math.max(0.8, (s.minutes / dur) * 100);
                const label = s.minutes >= 20 ? esc(s.name) : "";
                if (s.draggable) {
                  return `<button type="button" class="tl-seg ${s.kind}" data-seg="${esc(s.id)}" style="left:${left}%;width:${width}%">${label}</button>`;
                }
                return `<div class="tl-seg ${s.kind}" style="left:${left}%;width:${width}%">${label}</div>`;
              })
              .join("")}
            ${now ? `<div class="now-line" data-time="${esc(now.label)}" style="left:${now.pct}%"></div>` : ""}
          </div>
        </div>
      </div>
      ${
        day?.working
          ? `<div class="row" style="margin-top:12px">
              <button class="btn" type="button" data-act="addbreak">+ Перерыв</button>
              <button class="btn" type="button" data-act="auto">Авто</button>
            </div>`
          : ""
      }
    </section>
  `;
}

function trendReport(year, month) {
  const count = daysInMonth(year, month);
  let plannedMin = 0;
  let actualMin = 0;
  let factDays = 0;
  let rest = 0;
  let pause = 0;
  let plannedRest = 0;
  const byWd = Array.from({ length: 7 }, () => ({ n: 0, min: 0 }));
  for (let d = 1; d <= count; d += 1) {
    const iso = formatISO(year, month, d);
    const day = resolveDay(state, iso);
    if (!day.working) continue;
    const sum = factSummary(day);
    const planned = sum ? sum.plannedWork : Math.max(0, durationMinutes(day.start, day.end));
    plannedMin += planned;
    const wd = new Date(`${iso}T12:00:00`).getDay();
    if (sum && sum.ended) {
      actualMin += sum.actual;
      factDays += 1;
      rest += sum.rest;
      pause += sum.pause;
      plannedRest += sum.plannedBreak;
      byWd[wd].n += 1;
      byWd[wd].min += sum.actual;
    } else {
      byWd[wd].n += 1;
      byWd[wd].min += planned;
    }
  }
  const deltaH = Math.round(((actualMin - (factDays ? plannedMin : 0)) / 60) * 10) / 10;
  let drift = "Пока мало данных, чтобы судить о сдвиге перерывов.";
  const shifts = [];
  const dur = durationMinutes(state.start, state.end) || 1;
  for (const tpl of state.breaks || []) {
    const samples = state.learning?.[tpl.id]?.samples || [];
    if (samples.length < 3) continue;
    const med = [...samples.map((s) => s.at)].sort((a, b) => a - b)[Math.floor(samples.length / 2)];
    shifts.push(Math.round(((med - tpl.at) / 100) * dur));
  }
  if (shifts.length) {
    const avg = Math.round(shifts.reduce((a, b) => a + b, 0) / shifts.length);
    if (Math.abs(avg) < 15) drift = "Перерывы держатся близко к шаблону.";
    else if (avg > 0) drift = `Перерывы стабильно сдвигаются примерно на ${avg} мин позже.`;
    else drift = `Перерывы стабильно сдвигаются примерно на ${-avg} мин раньше.`;
  }
  const names = ["вс", "пн", "вт", "ср", "чт", "пт", "сб"];
  const week = byWd
    .map((b, i) => (b.n ? `${names[i]} ${Math.round((b.min / b.n / 60) * 10) / 10} ч` : ""))
    .filter(Boolean)
    .join(" · ");
  let headline = "В этом месяце факт ещё не закрыт отметкой «Закончил».";
  if (factDays) {
    headline = deltaH >= 0 ? `В этом месяце переработка ${deltaH} ч.` : `В этом месяце недоработка ${Math.abs(deltaH)} ч.`;
  }
  return { headline, drift, week, rest, pause, plannedRest, factDays };
}

function renderStats() {
  const st = monthStats(view.year, view.month);
  const trend = trendReport(view.year, view.month);
  return `
    <section class="glass">
      <div class="head">
        <h1>Статистика · ${MONTHS[view.month]} ${view.year}</h1>
        <div class="row">
          <button class="btn" type="button" data-act="year" data-delta="-1">‹ год</button>
          <button class="btn" type="button" data-act="month" data-month="${(view.month + 11) % 12}">‹</button>
          <button class="btn" type="button" data-act="month" data-month="${(view.month + 1) % 12}">›</button>
          <button class="btn" type="button" data-act="year" data-delta="1">год ›</button>
          <button class="btn primary" type="button" data-act="pdf">Скачать PDF</button>
        </div>
      </div>
      <p class="sub">${esc(trend.headline)}</p>
      <p class="sub">${esc(trend.drift)}</p>
      <div class="stat-grid">
        <div class="stat-card"><div class="label">Смен</div><div class="value">${st.shifts}</div></div>
        <div class="stat-card"><div class="label">Часов по статусу</div><div class="value">${st.hours}</div></div>
        <div class="stat-card"><div class="label">Соблюдение графика</div><div class="value">${st.compliance}%</div></div>
        <div class="stat-card"><div class="label">Больничные</div><div class="value">${st.sick}</div></div>
        <div class="stat-card"><div class="label">Отпуска</div><div class="value">${st.vacation}</div></div>
        <div class="stat-card"><div class="label">Отгулы</div><div class="value">${st.timeoff}</div></div>
        <div class="stat-card"><div class="label">Отдых, мин</div><div class="value">${trend.rest}</div><div class="sub">план ${trend.plannedRest}</div></div>
        <div class="stat-card"><div class="label">Пауза, мин</div><div class="value">${trend.pause}</div><div class="sub">не входит в работу</div></div>
      </div>
      <p class="sub" style="margin-top:14px">Средняя длина смены по дням недели: ${esc(trend.week || "нет")}</p>
      <p class="sub">По графику рабочих дней: ${st.scheduledWork}, смен со статусом работы: ${st.actualWork}, закрыто фактом: ${trend.factDays}</p>
    </section>
  `;
}

function renderSalary() {
  const gross = Number(state.salary?.gross) || 0;
  const bonus = Number(state.salary?.bonusPct) || 0;
  const net = netPay(gross, bonus);
  const netBase = netPay(gross, 0);
  return `
    <section class="glass">
      <div class="head"><h1>Зарплата</h1></div>
      <div class="salary-box">
        <div class="field">
          <label>Оклад до вычета НДФЛ (13%)</label>
          <input data-k="gross" type="number" min="0" step="100" value="${gross}" inputmode="decimal" style="width:100%;font-size:20px;font-weight:700;background:transparent;border:0;outline:none;padding:4px 0">
        </div>
        <div class="field">
          <label>К получению (после НДФЛ${bonus ? ` + премия ${bonus}%` : ""})</label>
          <div class="big" data-net>${net.toLocaleString("ru-RU")} ₽</div>
          <div class="sub" data-net-base ${bonus ? "" : "hidden"}>Без премии: ${netBase.toLocaleString("ru-RU")} ₽</div>
        </div>
      </div>
      <div class="section-title">Премия</div>
      <div class="row">
        <button class="btn ${bonus === 0 ? "on" : ""}" type="button" data-act="bonus" data-pct="0">Без премии</button>
        <button class="btn ${bonus === 10 ? "on" : ""}" type="button" data-act="bonus" data-pct="10">+10%</button>
        <button class="btn ${bonus === 20 ? "on" : ""}" type="button" data-act="bonus" data-pct="20">+20%</button>
        <button class="btn ${bonus === 30 ? "on" : ""}" type="button" data-act="bonus" data-pct="30">+30%</button>
      </div>
      <p class="sub">Премия считается от оклада, затем из суммы вычитается НДФЛ 13%.</p>
    </section>
  `;
}

function renderVacation() {
  const v = accrueVacation(state);
  const balance = Number(v.balance) || 0;
  const blocks = Array.isArray(v.blocks) ? v.blocks : [];
  return `
    <section class="glass">
      <div class="head"><h1>Отпуска · ${view.year}</h1></div>
      <div class="stat-grid">
        <div class="stat-card"><div class="label">Остаток дней</div><div class="value">${balance}</div></div>
        <div class="stat-card"><div class="label">Начисление</div><div class="value">2,33</div><div class="sub">дней / месяц</div></div>
      </div>
      <div class="row" style="margin-top:12px">
        <label class="sub">Скорректировать остаток</label>
        <input data-k="vbal" type="number" step="0.01" value="${balance}" style="width:100px">
        <button class="btn" type="button" data-act="vac-save-bal">Сохранить</button>
      </div>
      <p class="sub">1-го числа каждого месяца к остатку добавляется 2,33 дня. Предложения учитывают текущий остаток. Январь и ноябрь закрыты.</p>
      <div class="section-title">Предложения на ${view.year}</div>
      ${(() => {
        const offer = vacationOffers(view.year, balance, vacPage);
        if (!offer.packs.length) return `<p class="sub">Остатка не хватает даже на 2 дня или год закрыт.</p>`;
        return offer.packs
          .map(
            (pack, i) =>
              `<div class="suggest">${pack.map((s) => `${s.days} дн. · ${esc(s.from)} → ${esc(s.to)} · ${s.workDays} раб.`).join("<br>")}
                <button class="btn" type="button" data-act="vac-pack" data-i="${i}">Выбрать</button>
              </div>`,
          )
          .join("") + (offer.more ? `<button class="btn" type="button" data-act="vac-more">Ещё</button>` : `<p class="sub">Других вариантов нет.</p>`);
      })()}
      <div class="section-title">Запланированные блоки</div>
      ${
        blocks.length
          ? `<div class="stack">${blocks
              .map(
                (b, i) =>
                  `<div class="user-row"><div><b>${esc(b.from)} → ${esc(b.to)}</b><div class="sub">${b.days || "?"} календ. · ${b.workDays || "?"} раб.</div></div><button class="icon-btn" type="button" data-act="vac-del" data-i="${i}">×</button></div>`,
              )
              .join("")}</div>`
          : `<p class="sub">Пока нет запланированных отпусков</p>`
      }
      <div class="section-title">Добавить период</div>
      <div class="row">
        <input data-k="vfrom" type="date">
        <input data-k="vto" type="date">
        <button class="btn primary" type="button" data-act="vac-add">Добавить</button>
      </div>
    </section>
  `;
}

function renderUsers() {
  const users = state.users || [];
  const accounts = accountList.map((a) => `<div class="user-row"><div class="avatar">${esc((a.name || a.login || "?").slice(0, 1).toUpperCase())}</div><div style="flex:1"><b>${esc(a.name || a.login)}</b><div class="sub">${esc(a.login)}${a.admin ? " · администратор" : ""}</div></div>${a.admin ? "" : `<button class="icon-btn" type="button" data-act="acc-del" data-login="${esc(a.login)}">×</button>`}</div>`).join("");
  return `
    <section class="glass">
      <div class="head"><h1>Доступ к сайту</h1></div>
      ${me.admin ? `<div class="row">
          <input data-k="alogin" type="text" placeholder="Логин" autocomplete="off">
          <input data-k="aname" type="text" placeholder="Имя">
          <input data-k="apass" type="password" placeholder="Пароль" autocomplete="new-password">
          <button class="btn primary" type="button" data-act="acc-add">Дать доступ</button>
        </div>` : `<p class="sub">Добавлять логины может только администратор. Вы вошли как ${esc(me.user || "—")}.</p>`}
      <div class="stack" style="margin-top:12px">${accounts || `<p class="sub">Список загружается…</p>`}</div>
      <div class="section-title">Имена в графике</div>
      <div class="row"><button class="btn" type="button" data-act="user-add">+ Имя</button></div>
      <div class="stack">
        ${users
          .map((u) => {
            const initials = (u.name || "?").slice(0, 1).toUpperCase();
            return `<div class="user-row">
              <div class="avatar">${esc(initials)}</div>
              <div style="flex:1">
                <input data-k="uname" data-id="${esc(u.id)}" type="text" value="${esc(u.name)}" style="width:100%;background:transparent;border:0;outline:none;font-weight:600">
                <input data-k="urole" data-id="${esc(u.id)}" type="text" value="${esc(u.role || "")}" placeholder="Должность" style="width:100%;background:transparent;border:0;outline:none;font-size:12px;color:var(--muted)">
              </div>
              <button class="icon-btn" type="button" data-act="user-del" data-id="${esc(u.id)}">×</button>
            </div>`;
          })
          .join("")}
      </div>
    </section>
  `;
}

function renderSettings() {
  const learned = insights(state);
  const canApply = state.breaks.some((item) => (state.learning[item.id]?.samples.length ?? 0) >= 2);
  return `
    <section class="glass">
      <div class="head"><h1>Настройки</h1></div>
      <div class="section-title">График</div>
      <div class="row">
        <select data-k="schedule">
          <option value="2/2" ${state.schedule !== "5/2" ? "selected" : ""}>2/2</option>
          <option value="5/2" ${state.schedule === "5/2" ? "selected" : ""}>5/2</option>
        </select>
        <input data-k="start" type="time" value="${esc(state.start)}">
        <input data-k="end" type="time" value="${esc(state.end)}">
      </div>
      <p class="sub">${state.schedule === "5/2" ? "Пять рабочих дней и два выходных от даты якоря." : "Два рабочих дня и два выходных от даты якоря."}</p>
      <div class="row">
        <input data-k="anchor" type="date" value="${esc(state.anchor)}">
        <select data-k="anchorWork">
          <option value="true" ${state.anchorWork ? "selected" : ""}>Якорь = рабочий</option>
          <option value="false" ${!state.anchorWork ? "selected" : ""}>Якорь = выходной</option>
        </select>
      </div>
      <div class="section-title">Шаблон перерывов</div>
      <div class="row">
        <label class="chip ${state.learnEnabled ? "on" : ""}" style="cursor:pointer">
          <input data-act="learn" type="checkbox" ${state.learnEnabled ? "checked" : ""} style="margin-right:6px">Обучение
        </label>
        <button class="btn" type="button" data-act="addtpl">+ Шаблон</button>
        ${canApply ? `<button class="btn primary" type="button" data-act="apply">В шаблон</button>` : ""}
        <button class="btn" type="button" data-act="forget">Стереть память</button>
        <button class="btn danger" type="button" data-act="reset-tpl">Сброс</button>
      </div>
      <div class="stack">${state.breaks
        .map((item) => {
          const insight = learned[item.id];
          return `<div>
            <div class="row">
              <input data-k="tname" data-id="${esc(item.id)}" type="text" value="${esc(item.name)}">
              <input data-k="tat" data-id="${esc(item.id)}" type="number" min="0" max="100" value="${item.at}">
              <input data-k="tmin" data-id="${esc(item.id)}" type="number" min="1" max="180" value="${item.minutes}">
              <button class="icon-btn" type="button" data-act="deltpl" data-id="${esc(item.id)}">×</button>
            </div>
            <div class="sub">${item.kind === "lunch" ? "Обед" : "Перерыв"} · авто ${esc(insight?.suggestedClock || "")} · ${esc(insight?.text || "")}</div>
          </div>`;
        })
        .join("")}</div>
      <div class="section-title">Уведомления и Telegram</div>
      <div class="row">
        <button class="btn" type="button" data-act="notify-ask">Разрешить уведомления сайта</button>
        <button class="btn" type="button" data-act="pwa">Установить приложение</button>
      </div>
      <p class="sub">Сайт и Telegram шлют одни фразы по Москве. В боте: Сегодня, Зарплата, Аналитика, PDF, Отпуск, Неделя, статус дня и кнопки +10/+20/+30 к перерыву. Команда /gross записывает оклад.</p>
      <div class="row">
        <input data-k="tgtoken" type="password" placeholder="Токен бота" value="${esc(state.telegram?.token || "")}" style="min-width:220px">
        <input data-k="tgchat" type="text" placeholder="Chat ID" value="${esc(state.telegram?.chatId || "")}">
        <button class="btn ${state.telegram?.enabled ? "on" : ""}" type="button" data-act="tg-toggle">${state.telegram?.enabled ? "Telegram включён" : "Включить Telegram"}</button>
      </div>
      <div class="section-title">Бэкап</div>
      <div class="row">
        <button class="btn" type="button" data-act="backup">Скачать данные</button>
        <label class="btn" style="display:inline-block">Восстановить<input data-act="restore" type="file" accept="application/json,.json" hidden></label>
      </div>
    </section>
  `;
}

function updateLabel() {
  if (updateInfo.applying) return "Обновление…";
  if (updateInfo.available) return "Обнаружена новая версия";
  return "Проверка обновлений";
}

async function checkUpdate() {
  try {
    const response = await fetch("/api/wfm/update", { headers: { accept: "application/json" }, cache: "no-store" });
    if (!response.ok) return;
    const body = await response.json();
    updateInfo = { ...updateInfo, ...body, applying: false };
    render();
  } catch {
    /* offline */
  }
}

function render() {
  const pages = [
    { id: "schedule", label: "Смены" },
    { id: "stats", label: "Статистика" },
    { id: "salary", label: "Зарплата" },
    { id: "vacation", label: "Отпуска" },
    { id: "users", label: "Люди" },
    { id: "settings", label: "Настройки" },
  ];
  let body = "";
  if (page === "schedule") body = renderSchedule();
  else if (page === "stats") body = renderStats();
  else if (page === "salary") body = renderSalary();
  else if (page === "vacation") body = renderVacation();
  else if (page === "users") body = renderUsers();
  else if (page === "settings") body = renderSettings();

  root.innerHTML = `
    <div class="shell">
      <nav class="nav">
        <div class="nav-brand">WFM</div>
        ${pages
          .map(
            (p) =>
              `<button type="button" class="nav-item ${page === p.id ? "on" : ""}" data-act="page" data-page="${p.id}">${navIcon(p.id)}<span>${p.label}</span></button>`,
          )
          .join("")}
      </nav>
      <div class="main">
        <header class="top">
          <div>
            <div class="brand">WFM <span>by TSV</span></div>
            <div class="sub">${pages.find((p) => p.id === page)?.label || ""}</div>
          </div>
          <div class="tools">
            <div class="${link.startsWith("Нет") ? "pill warn" : "pill"}">${esc(link)}</div>
            <button class="btn" type="button" data-act="logout">Выйти</button>
          </div>
        </header>
        ${body}
        <div class="footer">
          <span>Версия: ${VERSION}</span>
          <button class="btn glass-btn ${updateInfo.available ? "shimmer" : ""}" type="button" data-act="update" ${updateInfo.applying ? "disabled" : ""}>${updateLabel()}</button>
          <a href="/api/logout">Выйти</a>
        </div>
        ${flash ? `<div class="flash">${esc(flash)}</div>` : ""}
      </div>
    </div>
  `;
}

function currentBreaks() {
  if (!selected) return [];
  return resolveDay(state, selected).breaks.map((b) => ({ ...b }));
}

function uid(prefix = "x") {
  return `${prefix}${Math.random().toString(36).slice(2, 8)}`;
}

root.addEventListener("click", (event) => {
  const btn = event.target.closest("[data-act]");
  if (!btn) return;
  const act = btn.dataset.act;

  if (act === "page") {
    page = btn.dataset.page;
    render();
    if (page === "users") loadAccounts();
  } else if (act === "pick") {
    selected = btn.dataset.date;
    render();
  } else if (act === "today") {
    const msk = moscowNow();
    today = msk.iso;
    selected = today;
    view = { year: Number(msk.iso.slice(0, 4)), month: Number(msk.iso.slice(5, 7)) - 1 };
    render();
  } else if (act === "year") {
    view = { ...view, year: Math.min(2036, Math.max(2024, view.year + Number(btn.dataset.delta || 0))) };
    render();
  } else if (act === "month") {
    view = { ...view, month: Number(btn.dataset.month) };
    render();
  } else if (act === "punch") {
    punch(btn.dataset.date, btn.dataset.kind);
  } else if (act === "status" && selected) {
    commit(reduceStatus(state, selected, btn.dataset.status));
  } else if (act === "learn") {
    commit(reducePatch(state, { learnEnabled: !state.learnEnabled }));
  } else if (act === "addtpl") commit(reduceAddTemplate(state));
  else if (act === "deltpl") commit(reduceRemoveTemplate(state, btn.dataset.id));
  else if (act === "apply") commit(reduceApplyLearning(state), "Привычки записаны в шаблон.");
  else if (act === "forget") commit({ ...state, learning: {} }, "Память стёрта.");
  else if (act === "reset-tpl") commit(reduceResetTemplate(state), "Шаблон сброшен.");
  else if (act === "addbreak" && selected) {
    const result = reduceAddDayBreak(state, selected);
    if (result) commit(result.state, result.message);
  } else if (act === "auto" && selected) commit(reduceResetDayBreaks(state, selected), "Авторасстановка.");
  else if (act === "backup") {
    const blob = new Blob([makeBackup(state)], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `wfm-backup-${formatDate(new Date())}.json`;
    a.click();
    URL.revokeObjectURL(a.href);
  } else if (act === "logout") location.href = "/api/logout";
  else if (act === "update") {
    if (updateInfo.applying) return;
    if (!updateInfo.available) {
      checkUpdate().then(() => {
        if (!updateInfo.available) note("Установлена последняя версия");
      });
      return;
    }
    updateInfo = { ...updateInfo, applying: true };
    render();
    fetch("/api/wfm/update", { method: "POST", headers: { accept: "application/json" } })
      .then((r) => r.json())
      .then((body) => {
        if (body.started) {
          note("Обновление запущено, страница перезагрузится");
          const timer = setInterval(async () => {
            try {
              const v = await fetch("/api/version", { cache: "no-store" });
              const data = await v.json();
              if (data.version && data.version !== VERSION) location.reload();
            } catch {
              /* restarting */
            }
          }, 3000);
          setTimeout(() => clearInterval(timer), 120000);
        } else {
          updateInfo = { ...updateInfo, applying: false };
          note(body.message || body.error || "Обновление не запущено");
        }
      })
      .catch(() => {
        updateInfo = { ...updateInfo, applying: false };
        note("Не удалось запустить обновление");
      });
  } else if (act === "bonus") {
    const pct = Number(btn.dataset.pct);
    if (![0, 10, 20, 30].includes(pct)) return;
    commit({ ...state, salary: { ...(state.salary || {}), bonusPct: pct } });
  } else if (act === "user-add") {
    const users = [...(state.users || []), { id: uid("u"), name: "Новый", role: "Оператор", active: true }];
    commit({ ...state, users }, "Пользователь добавлен");
  } else if (act === "user-del") {
    const users = (state.users || []).filter((u) => u.id !== btn.dataset.id);
    commit({ ...state, users });
  } else if (act === "vac-save-bal") {
    const input = root.querySelector('[data-k="vbal"]');
    const balance = Math.round((Number(String(input?.value ?? "").replace(",", ".")) || 0) * 100) / 100;
    const v = { ...accrueVacation(state), balance, lastAccrual: formatDate(new Date()) };
    commit({ ...state, vacation: v }, "Остаток обновлён");
  } else if (act === "vac-add") {
    const from = root.querySelector('[data-k="vfrom"]')?.value;
    const to = root.querySelector('[data-k="vto"]')?.value;
    if (!from || !to || to < from) {
      note("Укажите корректные даты");
      return;
    }
    let workDays = 0;
    const a = new Date(`${from}T12:00:00`);
    const b = new Date(`${to}T12:00:00`);
    for (let d = new Date(a); d <= b; d.setDate(d.getDate() + 1)) {
      if (isWorkDay(formatDate(d))) workDays += 1;
    }
    const calendarDays = Math.round((b - a) / 86400000) + 1;
    if (calendarDays < 2 && workDays < 2) {
      note("Минимум 2 дня");
      return;
    }
    if (rangeHitsBan(from, calendarDays)) {
      note("Январь и ноябрь для отпуска закрыты");
      return;
    }
    const blocks = [...(state.vacation?.blocks || []), { from, to, workDays, days: calendarDays }];
    const v = accrueVacation(state);
    let balance = Number(v.balance) || 0;
    balance = Math.round((balance - workDays) * 100) / 100;
    commit({ ...state, vacation: { ...v, balance, blocks } }, "Отпуск добавлен");
  } else if (act === "vac-del") {
    const i = Number(btn.dataset.i);
    const blocks = [...(state.vacation?.blocks || [])];
    const removed = blocks.splice(i, 1)[0];
    const v = accrueVacation(state);
    let balance = Number(v.balance) || 0;
    if (removed) balance = Math.round((balance + (removed.workDays || 0)) * 100) / 100;
    commit({ ...state, vacation: { ...v, balance, blocks } });
  } else if (act === "vac-more") {
    vacPage += 1;
    render();
  } else if (act === "vac-pack") {
    const offer = vacationOffers(view.year, accrueVacation(state).balance, vacPage);
    const pack = offer.packs[Number(btn.dataset.i)];
    if (!pack) return;
    const blocks = pack.map((s) => ({ from: s.from, to: s.to, workDays: s.workDays, days: s.days }));
    const v = accrueVacation(state);
    const used = blocks.reduce((sum, b) => sum + b.days, 0);
    const balance = Math.round(((Number(v.balance) || 0) - used) * 100) / 100;
    commit({ ...state, vacation: { ...v, balance, blocks } }, "Отпуск записан");
  } else if (act === "acc-add") {
    const login = root.querySelector('[data-k="alogin"]')?.value?.trim() || "";
    const name = root.querySelector('[data-k="aname"]')?.value?.trim() || login;
    const pass = root.querySelector('[data-k="apass"]')?.value || "";
    fetch("/api/wfm/accounts", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ login, name, pass }),
    }).then(async (res) => {
      if (!res.ok) {
        note("Не удалось добавить доступ");
        return;
      }
      note("Доступ выдан");
      loadAccounts();
    });
  } else if (act === "acc-del") {
    fetch("/api/wfm/accounts", {
      method: "DELETE",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ login: btn.dataset.login }),
    }).then(() => loadAccounts());
  } else if (act === "notify-ask") {
    if (!("Notification" in window)) {
      note("Браузер не умеет уведомления — включите Telegram");
      return;
    }
    Notification.requestPermission().then((p) => note(p === "granted" ? "Уведомления сайта включены" : "Браузер запретил уведомления"));
  } else if (act === "pwa") {
    if (window.__wfmInstall) {
      window.__wfmInstall.prompt();
    } else {
      note("Откройте сайт в Chrome или Safari и добавьте на экран");
    }
  } else if (act === "tg-toggle") {
    const token = root.querySelector('[data-k="tgtoken"]')?.value?.trim() || state.telegram?.token || "";
    const chatId = root.querySelector('[data-k="tgchat"]')?.value?.trim() || state.telegram?.chatId || "";
    commit({ ...state, telegram: { token, chatId, enabled: !state.telegram?.enabled } }, state.telegram?.enabled ? "Telegram выключен" : "Telegram включён");
  } else if (act === "pdf") {
    exportPdf();
  }
});

root.addEventListener("change", (event) => {
  const input = event.target;
  if (!(input instanceof HTMLInputElement) && !(input instanceof HTMLSelectElement)) return;
  const key = input.dataset.k;
  if (key === "start") commit(reducePatch(state, { start: input.value }));
  else if (key === "end") commit(reducePatch(state, { end: input.value }));
  else if (key === "anchor") commit(reducePatch(state, { anchor: input.value }));
  else if (key === "anchorWork") commit(reducePatch(state, { anchorWork: input.value === "true" }));
  else if (key === "schedule") commit(reducePatch(state, { schedule: input.value === "5/2" ? "5/2" : "2/2" }));
  else if (key === "tname") commit(reduceTemplate(state, input.dataset.id, { name: input.value }));
  else if (key === "tat")
    commit(reduceTemplate(state, input.dataset.id, { at: Math.max(0, Math.min(100, Number(input.value) || 0)) }));
  else if (key === "tmin")
    commit(reduceTemplate(state, input.dataset.id, { minutes: Math.max(1, Math.min(180, Number(input.value) || 10)) }));
  else if (key === "dstart" && selected) {
    const day = resolveDay(state, selected);
    commit(reduceDayClock(state, selected, input.value, day.end));
  } else if (key === "dend" && selected) {
    const day = resolveDay(state, selected);
    commit(reduceDayClock(state, selected, day.start, input.value));
  } else if (key === "gross") {
    const gross = Math.max(0, Math.round(Number(String(input.value).replace(",", ".")) || 0));
    commit({ ...state, salary: { ...(state.salary || {}), gross } });
  } else if (key === "tgtoken" || key === "tgchat") {
    commit({
      ...state,
      telegram: {
        token: key === "tgtoken" ? input.value.trim() : state.telegram?.token || "",
        chatId: key === "tgchat" ? input.value.trim() : state.telegram?.chatId || "",
        enabled: !!state.telegram?.enabled,
      },
    });
  } else if (key === "uname") {
    const users = (state.users || []).map((u) => (u.id === input.dataset.id ? { ...u, name: input.value } : u));
    commit({ ...state, users });
  } else if (key === "urole") {
    const users = (state.users || []).map((u) => (u.id === input.dataset.id ? { ...u, role: input.value } : u));
    commit({ ...state, users });
  } else if (input.dataset.act === "restore" && input.files?.[0]) {
    input.files[0].text().then((text) => {
      try {
        commit(ensureExtras(migrate(JSON.parse(text))), "Бэкап восстановлен.");
      } catch {
        note("Файл не похож на бэкап WFM.");
      }
    });
  }
});

root.addEventListener("pointerdown", (event) => {
  const seg = event.target.closest("[data-seg]");
  const bar = root.querySelector("[data-bar]");
  if (!seg || !bar || !selected) return;
  const day = resolveDay(state, selected);
  const dur = durationMinutes(day.start, day.end);
  const rect = bar.getBoundingClientRect();
  const minutes = ((event.clientX - rect.left) / rect.width) * dur;
  const item = day.breaks.find((entry) => entry.id === seg.dataset.seg);
  if (!item) return;
  dragging = {
    id: item.id,
    grab: minutes - item.offset,
    dur,
    breaks: day.breaks.map((entry) => ({ ...entry })),
  };
  bar.setPointerCapture(event.pointerId);
});

root.addEventListener("pointermove", (event) => {
  if (!dragging) return;
  const bar = root.querySelector("[data-bar]");
  if (!bar) return;
  const rect = bar.getBoundingClientRect();
  const minutes = ((event.clientX - rect.left) / rect.width) * dragging.dur;
  let offset = Math.round((minutes - dragging.grab) / 5) * 5;
  const item = dragging.breaks.find((entry) => entry.id === dragging.id);
  if (!item) return;
  offset = clampOffset(
    offset,
    item.minutes,
    dragging.breaks.filter((entry) => entry.id !== item.id),
    dragging.dur,
  );
  item.offset = offset;
  const seg = bar.querySelector(`[data-seg="${CSS.escape(item.id)}"]`);
  if (seg) {
    seg.style.left = `${(offset / dragging.dur) * 100}%`;
    // also need to rebuild work segments visually - full re-render on pointerup is enough
  }
});

root.addEventListener("pointerup", () => {
  if (!dragging || !selected) return;
  const result = reduceDayBreaks(state, selected, dragging.breaks);
  dragging = null;
  if (result) commit(result.state, result.message);
});

function exportPdf() {
  const st = monthStats(view.year, view.month);
  const title = `WFM статистика — ${MONTHS[view.month]} ${view.year}`;
  const w = window.open("", "_blank", "width=800,height=900");
  if (!w) {
    note("Разрешите всплывающие окна для PDF");
    return;
  }
  w.document.write(`<!doctype html><html lang="ru"><head><meta charset="utf-8"><title>${title}</title>
    <style>
      body{font-family:system-ui,sans-serif;padding:32px;color:#111}
      h1{font-size:20px;margin:0 0 8px}
      .sub{color:#666;margin-bottom:24px}
      table{width:100%;border-collapse:collapse;margin-top:16px}
      td,th{border:1px solid #ddd;padding:10px 12px;text-align:left}
      th{background:#f5f7fb}
      .foot{margin-top:28px;color:#888;font-size:12px}
    </style></head><body>
    <h1>${title}</h1>
    <div class="sub">WFM by TSV</div>
    <table>
      <tr><th>Показатель</th><th>Значение</th></tr>
      <tr><td>Смен</td><td>${st.shifts}</td></tr>
      <tr><td>Часов</td><td>${st.hours}</td></tr>
      <tr><td>Соблюдение графика</td><td>${st.compliance}%</td></tr>
      <tr><td>Больничные</td><td>${st.sick}</td></tr>
      <tr><td>Отпуска</td><td>${st.vacation}</td></tr>
      <tr><td>Отгулы</td><td>${st.timeoff}</td></tr>
      <tr><td>Рабочих по графику</td><td>${st.scheduledWork}</td></tr>
      <tr><td>Фактических смен</td><td>${st.actualWork}</td></tr>
    </table>
    <div class="foot">Сформировано ${new Date().toLocaleString("ru-RU")}</div>
    <script>window.onload=()=>{window.print()}</script>
    </body></html>`);
  w.document.close();
}

const noted = new Set();

function pushNote(text) {
  if (!("Notification" in window) || Notification.permission !== "granted") return;
  try {
    new Notification("WFM", { body: text, lang: "ru" });
  } catch {
    /* ignore */
  }
}

function scanAlerts() {
  const now = moscowNow();
  const day = resolveDay(state, now.iso);
  if (!day.working) return;
  const start = parseHM(day.start) ?? 0;
  let end = parseHM(day.end) ?? 0;
  if (end <= start) end += 1440;
  const events = [
    { at: start - 10, text: "До начала смены 10 минут" },
    { at: start - 5, text: "Хорошей смены!" },
  ];
  for (const br of day.breaks || []) {
    const name = br.name || "Перерыв";
    events.push({ at: start + br.offset - 5, text: `Перерыв через 5 минут: ${name}` });
    events.push({ at: start + br.offset + br.minutes - 2, text: "Скоро в работу" });
  }
  events.push({
    at: end - 5,
    text: isSecondWorkDay(now.iso) ? "Отличных выходных" : "Хорошего вечера",
  });
  for (const ev of events) {
    if (ev.at !== now.minutes || ev.at < 0) continue;
    const key = `${now.iso}|${ev.text}`;
    if (noted.has(key)) continue;
    noted.add(key);
    pushNote(ev.text);
  }
}

setInterval(() => {
  scanAlerts();
  const msk = moscowNow();
  today = msk.iso;
  if (page !== "schedule") return;
  const live = liveFor(resolveDay(state, today), new Date());
  const count = root.querySelector("[data-live-count]");
  const title = root.querySelector("[data-live-title]");
  const detail = root.querySelector("[data-live-detail]");
  if (count) count.textContent = live.countdown;
  if (title) title.textContent = live.headline;
  if (detail) detail.textContent = live.detail;
  const day = selected === today ? resolveDay(state, today) : null;
  const n = day ? nowPct(day) : null;
  const line = root.querySelector(".now-line");
  if (line && n) {
    line.style.left = `${n.pct}%`;
    line.setAttribute("data-time", n.label);
  }
}, 1000);

window.addEventListener("beforeinstallprompt", (event) => {
  event.preventDefault();
  window.__wfmInstall = event;
});

async function boot() {
  const msk = moscowNow();
  today = msk.iso;
  selected = today;
  const [y, m] = msk.iso.split("-").map(Number);
  view = { year: y, month: m - 1 };
  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("/sw.js").catch(() => {});
  }
  try {
    const response = await fetch("/api/wfm/state", { headers: { accept: "application/json" }, cache: "no-store" });
    if (response.status === 401) {
      location.href = "/login";
      return;
    }
    const type = response.headers.get("content-type") || "";
    if (response.ok && type.includes("application/json")) {
      mode = "server";
      link = "Сервер на связи";
      const body = await response.json();
      if (body.state) state = ensureExtras(migrate(body.state));
      const stream = new EventSource("/api/wfm/events");
      stream.onmessage = (event) => {
        try {
          const payload = JSON.parse(event.data);
          if (!payload.state || dragging) return;
          const next = ensureExtras(migrate(payload.state));
          if (next.revision > state.revision) {
            state = next;
            render();
          }
        } catch {
          /* ping */
        }
      };
      stream.onerror = () => {
        link = "Нет связи с сервером";
        render();
      };
    }
  } catch {
    mode = "local";
  }
  if (mode !== "server") {
    link = "Локальный режим";
    try {
      const cached = localStorage.getItem("wfm-state-v1");
      if (cached) state = ensureExtras(migrate(JSON.parse(cached)));
    } catch {
      /* ignore */
    }
  }
  // accrue vacation on boot
  const v = accrueVacation(state);
  if (v.lastAccrual !== state.vacation?.lastAccrual || v.balance !== state.vacation?.balance) {
    state = { ...state, vacation: v };
  }
  render();
  if (mode === "server") checkUpdate();
}

boot();
