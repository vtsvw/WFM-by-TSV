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
  migrate,
  parseHM,
  formatHM,
  reduceApplyLearning,
  reduceDayBreaks,
  reduceDayClock,
  reduceDayNote,
  reducePatch,
  reduceResetDayBreaks,
  reduceResetTemplate,
  reduceStatus,
  reduceTemplate,
  resolveDay,
  weekdayOffset,
} from "./engine.js";

const VERSION = "1.7.7";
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
let page = "schedule"; // schedule | stats | salary | vacation | settings | users
let updateInfo = { available: false, latest: "", applying: false };
let releaseNotesOpen = false;
let currentUser = { id: "admin", role: "admin", name: "Администратор" };
let lastInviteURL = "";
let viewingEmployee = null;

const RELEASE_NOTES = [
  "Добавлены личные заметки к каждому дню календаря длиной до 60 символов.",
  "Встроен российский производственный календарь на 2023–2027 годы: праздники, переносы выходных, рабочие выходные и сокращённые дни.",
  "Календарь праздников работает без обращения к внешним сайтам и не зависит от доступности КонсультантПлюс.",
  "Обновление загружает исходники только из тега опубликованного релиза и сверяет номер версии перед установкой.",
  "При ошибке проверки приложение автоматически возвращает предыдущую рабочую версию.",
  "После успешного обновления через сайт показывается окно «Что нового» с изменениями текущей версии.",
  "Список изменений появляется только после обновления, при первом входе после него, и запоминается в этом браузере.",
  "При обычной авторизации и при чистой установке окно с изменениями не появляется.",
  "В разделе «Настройки → Бэкап» появилась отправка резервной копии напрямую в Telegram.",
  "Добавлены приглашения сотрудников и отдельные личные кабинеты с индивидуальными графиками и данными.",
  "Администратор может открывать и редактировать график каждого зарегистрированного сотрудника.",
];
let holidayYear = null;
let holidays = {};
let holidayKinds = {};
let holidayDataPromise = null;

const RU_FIXED_HOLIDAYS = {
  "01-01": "Новогодние каникулы", "01-02": "Новогодние каникулы",
  "01-03": "Новогодние каникулы", "01-04": "Новогодние каникулы",
  "01-05": "Новогодние каникулы", "01-06": "Новогодние каникулы",
  "01-07": "Рождество Христово", "01-08": "Новогодние каникулы",
  "02-23": "День защитника Отечества", "03-08": "Международный женский день",
  "05-01": "Праздник Весны и Труда", "05-09": "День Победы",
  "06-12": "День России", "11-04": "День народного единства",
};

function fixedHolidays(year) {
  return Object.fromEntries(Object.entries(RU_FIXED_HOLIDAYS).map(([md, name]) => [`${year}-${md}`, name]));
}

async function syncHolidays(year) {
  holidays = { ...fixedHolidays(year) };
  holidayKinds = {};
  holidayYear = year;
  try {
    if (!holidayDataPromise) {
      holidayDataPromise = fetch("/holidays-ru.json", { cache: "force-cache" }).then((response) => {
        if (!response.ok) throw new Error(`Встроенный календарь: HTTP ${response.status}`);
        return response.json();
      });
    }
    const calendar = await holidayDataPromise;
    const yearData = calendar.years?.[String(year)];
    if (!yearData) throw new Error(`Во встроенном календаре нет данных за ${year} год`);
    const addEntries = (items, kind, outline = false) => {
      for (const item of items || []) {
        const iso = `${year}-${String(item.month + 1).padStart(2, "0")}-${String(item.day).padStart(2, "0")}`;
        if (outline || !holidays[iso]) holidays[iso] = item.name;
        holidayKinds[iso] = kind;
      }
    };
    addEntries(yearData.holidays, "holiday", true);
    addEntries(yearData.transferredHolidays, "transfer");
    addEntries(yearData.workingHolidays, "working");
    addEntries(yearData.shortDays, "short");
  } catch (error) {
    console.warn("Не удалось загрузить встроенный производственный календарь; используются федеральные даты:", error);
  }
  if (view.year === year) render();
}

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
  if (!next.profile || typeof next.profile !== "object") next.profile = { name: "", role: "", phone: "", email: "" };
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
    const endpoint = currentUser.role === "admin" && viewingEmployee ? `/api/admin/users/${encodeURIComponent(viewingEmployee.id)}/state` : "/api/wfm/state";
    const res = await fetch(endpoint, {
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
  const rate = Number(v.accrualPerMonth) || 2.33;
  let balance = Number(v.balance) || 0;
  let last = v.lastAccrual || formatDate(new Date());
  const now = new Date();
  const lastD = new Date(`${last}T12:00:00`);
  let months = (now.getFullYear() - lastD.getFullYear()) * 12 + (now.getMonth() - lastD.getMonth());
  if (months > 0) {
    balance = Math.round((balance + months * rate) * 100) / 100;
    last = formatDate(now);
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

function renderSchedule() {
  const count = daysInMonth(view.year, view.month);
  const offset = weekdayOffset(view.year, view.month);
  const day = selected ? resolveDay(state, selected) : null;
  const cells = [];
  for (let i = 0; i < offset; i += 1) cells.push("<div></div>");
  for (let d = 1; d <= count; d += 1) {
    const iso = formatISO(view.year, view.month, d);
    const item = resolveDay(state, iso);
    const holidayName = holidays[iso] || "";
    cells.push(
      `<button type="button" title="${esc(holidayName)}" class="cell ${dayTone(item)}${(["holiday", "transfer"].includes(holidayKinds[iso]) || (!holidayKinds[iso] && Boolean(holidayName))) ? " holiday" : ""}${holidayKinds[iso] === "working" ? " working-day" : ""}${holidayKinds[iso] === "short" ? " short-day" : ""}${selected === iso ? " selected" : ""}${today === iso ? " today" : ""}" data-act="pick" data-date="${iso}"><span class="num">${d}${item.breaksCustom ? '<i class="mark"></i>' : ""}${item.note ? '<i class="note-mark" title="Есть заметка"></i>' : ""}</span><span class="tag">${holidayName ? `<span class="holiday-name">${esc(holidayName)}</span>` : ""}<span class="day-label">${esc(dayTag(item))}</span></span></button>`,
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
          <div class="calendar-title"><button class="btn year-nav" type="button" data-act="year-prev" aria-label="Предыдущий год">‹</button><h1>${MONTHS[view.month]} ${view.year}</h1><button class="btn year-nav" type="button" data-act="year-next" aria-label="Следующий год">›</button></div>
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
              <div class="day-note">
                <label for="day-note-input">Заметка</label>
                <div class="day-note-control">
                  <input id="day-note-input" data-k="dnote" type="text" maxlength="120" value="${esc(day.note || "")}" placeholder="Короткая заметка к этому дню" autocomplete="off">
                  <span class="day-note-count" data-note-count>${Array.from(day.note || "").length}/60</span>
                </div>
              </div>`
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
              <button class="btn" type="button" data-act="auto">Авторасстановка</button>
            </div>`
          : ""
      }
    </section>
  `;
}

function renderStats() {
  const st = monthStats(view.year, view.month);
  return `
    <section class="glass">
      <div class="head">
        <h1>Статистика · ${MONTHS[view.month]} ${view.year}</h1>
        <div class="row">
          <button class="btn" type="button" data-act="month" data-month="${(view.month + 11) % 12}">‹</button>
          <button class="btn" type="button" data-act="month" data-month="${(view.month + 1) % 12}">›</button>
          <button class="btn primary" type="button" data-act="pdf">Скачать PDF</button>
        </div>
      </div>
      <div class="stat-grid">
        <div class="stat-card"><div class="label">Смен</div><div class="value">${st.shifts}</div></div>
        <div class="stat-card"><div class="label">Часов</div><div class="value">${st.hours}</div></div>
        <div class="stat-card"><div class="label">Соблюдение графика</div><div class="value">${st.compliance}%</div></div>
        <div class="stat-card"><div class="label">Больничные</div><div class="value">${st.sick}</div></div>
        <div class="stat-card"><div class="label">Отпуска</div><div class="value">${st.vacation}</div></div>
        <div class="stat-card"><div class="label">Отгулы</div><div class="value">${st.timeoff}</div></div>
      </div>
      <p class="sub" style="margin-top:14px">По графику рабочих дней: ${st.scheduledWork}, фактически смен: ${st.actualWork}</p>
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
  const plan = yearVacationPlan(view.year);
  const labels = ["14 дней", "7 дней", "7 дней"];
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
      <p class="sub">На год: один отпуск 14 дней и два по 7. Январь и ноябрь закрыты.</p>
      <div class="section-title">План на ${view.year}</div>
      ${plan.length
        ? plan.map((s, i) => `<div class="suggest"><b>${labels[i] || ""}</b> · ${esc(s.from)} → ${esc(s.to)} · ${s.workDays} раб. дн.</div>`).join("")
          + `<button class="btn primary" type="button" data-act="vac-plan" data-year="${view.year}">Применить план</button>`
        : `<p class="sub">Не удалось собрать план без января и ноября.</p>`}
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
  return `
    <section class="glass">
      <div class="head"><h1>Люди</h1></div>
      <p class="sub">Приглашение действует 48 часов и может быть использовано один раз. Сотрудник самостоятельно создаёт логин и пароль.</p>
      <div class="section-title">Пригласить сотрудника</div>
      <div class="row">
        <input data-k="invite-name" type="text" maxlength="80" placeholder="Имя сотрудника">
        <input data-k="invite-role" type="text" maxlength="80" placeholder="Должность (необязательно)">
        <button class="btn primary" type="button" data-act="invite-create">Создать ссылку</button>
      </div>
      ${lastInviteURL ? `<div class="suggest"><b>Ссылка готова</b><div class="sub" style="overflow-wrap:anywhere">${esc(lastInviteURL)}</div><button class="btn" type="button" data-act="invite-copy">Копировать ссылку</button></div>` : ""}
      <div class="section-title">Сотрудники</div>
      <div class="stack">
        ${users.length ? users.map((u) => {
          const initials = (u.name || "?").slice(0, 1).toUpperCase();
          return `<div class="user-row">
            <div class="avatar">${esc(initials)}</div>
            <div style="flex:1;min-width:0">
              <input data-k="uname" data-id="${esc(u.id)}" type="text" value="${esc(u.name)}" style="width:100%;background:transparent;border:0;outline:none;font-weight:600">
              <input data-k="urole" data-id="${esc(u.id)}" type="text" value="${esc(u.role || "")}" placeholder="Должность" style="width:100%;background:transparent;border:0;outline:none;font-size:12px;color:var(--muted)">
              <div class="sub">${u.login ? "Логин: " + esc(u.login) + " · " : ""}${u.active ? "Аккаунт активен" : "Ожидает регистрации"}</div>
            </div>
            ${u.active && u.login ? `<button class="btn" type="button" data-act="user-open" data-id="${esc(u.id)}">График</button>` : ""}
            <button class="icon-btn" type="button" data-act="user-del" data-id="${esc(u.id)}" title="Удалить сотрудника" aria-label="Удалить сотрудника">×</button>
          </div>`;
        }).join("") : `<p class="sub">Пока нет сотрудников. Создайте первую ссылку-приглашение.</p>`}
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
      <div class="section-title">Личная информация</div>
      <div class="row">
        <input data-k="profile-name" type="text" maxlength="80" placeholder="Имя и фамилия" value="${esc(state.profile?.name || currentUser.name || "")}">
        <input data-k="profile-role" type="text" maxlength="80" placeholder="Должность" value="${esc(state.profile?.role || "")}">
      </div>
      <div class="row">
        <input data-k="profile-phone" type="tel" maxlength="40" placeholder="Телефон" value="${esc(state.profile?.phone || "")}">
        <input data-k="profile-email" type="email" maxlength="120" placeholder="Электронная почта" value="${esc(state.profile?.email || "")}">
      </div>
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
      <div class="section-title">Перерывы смены</div>
      <p class="sub">Всегда 4 перерыва: три по 10 минут и обед 30 минут. Авторасстановка и обучение времени сохранены.</p>
      <div class="row">
        <label class="chip ${state.learnEnabled ? "on" : ""}" style="cursor:pointer">
          <input data-act="learn" type="checkbox" ${state.learnEnabled ? "checked" : ""} style="margin-right:6px">Обучение времени
        </label>
        ${canApply ? `<button class="btn primary" type="button" data-act="apply">Применить время</button>` : ""}
        <button class="btn" type="button" data-act="forget">Стереть память</button>
        <button class="btn danger" type="button" data-act="reset-tpl">Сбросить время</button>
      </div>
      <div class="stack">${state.breaks
        .map((item) => {
          const insight = learned[item.id];
          const durationLabel = item.kind === "lunch" ? "30 минут" : "10 минут";
          return `<div>
            <div class="row">
              <div style="flex:1;min-width:120px"><b>${esc(item.name)}</b><div class="sub">${durationLabel}</div></div>
              <label class="sub" style="min-width:120px">Положение, %
                <input data-k="tat" data-id="${esc(item.id)}" type="number" min="0" max="100" value="${item.at}">
              </label>
            </div>
            <div class="sub">Авто ${esc(insight?.suggestedClock || "")} · ${esc(insight?.text || "")}</div>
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
      ${currentUser.role === "admin" && !viewingEmployee ? `
      <div class="section-title">Бэкап</div>
      <div class="row">
        <button class="btn" type="button" data-act="backup">Скачать данные</button>
        <button class="icon-btn" type="button" data-act="backup-telegram" title="Отправить бэкап в Telegram" aria-label="Отправить бэкап в Telegram">
          <svg viewBox="0 0 24 24" width="19" height="19" aria-hidden="true"><path fill="currentColor" d="M23.91 3.79 20.3 20.84c-.27 1.21-.99 1.51-2 .94l-5.53-4.08-2.67 2.57c-.3.3-.55.55-1.13.55l.4-5.63L19.6 6.9c.36-.4-.08-.62-.56-.22L8.7 15.7 3.2 14c-1.2-.37-1.22-1.2.25-1.78L21.9 5.1c1.02-.37 1.91.25 1.58 1.3z"/></svg>
        </button>
        <label class="btn" style="display:inline-block">Восстановить<input data-act="restore" type="file" accept="application/json,.json" hidden></label>
      </div>
      ` : ""}
    </section>
  `;
}

function updateLabel() {
  if (updateInfo.applying) return "Обновление…";
  if (updateInfo.available) return "Обнаружена новая версия";
  return "Проверка обновлений";
}

async function showReleaseNotesAfterUpdate() {
  if (mode !== "server" || currentUser.role !== "admin") return;
  const seenKey = `wfm-release-notes-seen:${VERSION}`;
  try {
    if (localStorage.getItem(seenKey) === "1") return;
    const response = await fetch(`/api/wfm/update/status?t=${Date.now()}`, { cache: "no-store" });
    if (!response.ok) return;
    const status = await response.json();
    // Статус создаётся только механизмом обновления из веб-интерфейса.
    if (status.status !== "success" || status.version !== VERSION) return;
    localStorage.setItem(seenKey, "1");
    releaseNotesOpen = true;
    render();
  } catch {
    // Если браузер не разрешает localStorage или сеть недоступна, не мешаем запуску WFM.
  }
}

function renderReleaseNotes() {
  return `
    <div class="release-notes-backdrop">
      <section class="release-notes-dialog" role="dialog" aria-modal="true" aria-labelledby="release-notes-title">
        <div class="release-notes-top">
          <span class="release-notes-version">WFM ${VERSION}</span>
          <button class="release-notes-x" type="button" data-act="release-notes-close" aria-label="Закрыть">×</button>
        </div>
        <h2 id="release-notes-title">Что нового</h2>
        <p class="release-notes-caption">Изменения версии ${VERSION}</p>
        <ul class="release-notes-list">${RELEASE_NOTES.map((item) => `<li>${esc(item)}</li>`).join("")}</ul>
        <button class="btn primary release-notes-done" type="button" data-act="release-notes-close">Понятно</button>
      </section>
    </div>
  `;
}

async function checkUpdate() {
  if (currentUser.role !== "admin") return;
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
    ...(currentUser.role === "admin" && !viewingEmployee ? [{ id: "users", label: "Люди" }] : []),
    { id: "settings", label: "Настройки" },
  ];
  if ((currentUser.role !== "admin" || viewingEmployee) && page === "users") page = "schedule";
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
            <div class="sub">${viewingEmployee ? `График сотрудника: ${esc(viewingEmployee.name)} · режим администратора` : `${esc(currentUser.name || "")} · ${currentUser.role === "admin" ? "Администратор" : "Личный кабинет"} · ${pages.find((p) => p.id === page)?.label || ""}`}</div>
          </div>
          <div class="tools">
            ${viewingEmployee ? `<button class="btn" type="button" data-act="employee-back">К списку людей</button>` : ""}
            <div class="${link.startsWith("Нет") ? "pill warn" : "pill"}">${esc(link)}</div>
            <button class="btn" type="button" data-act="logout">Выйти</button>
          </div>
        </header>
        ${body}
        <div class="footer">
          <span>Версия: ${VERSION}</span>
          ${currentUser.role === "admin" ? `<button class="btn glass-btn ${updateInfo.available ? "shimmer" : ""}" type="button" data-act="update" ${updateInfo.applying ? "disabled" : ""}>${updateLabel()}</button>` : ""}
          <a href="/api/logout">Выйти</a>
        </div>
        ${flash ? `<div class="flash">${esc(flash)}</div>` : ""}
        ${releaseNotesOpen ? renderReleaseNotes() : ""}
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

  if (act === "release-notes-close") {
    releaseNotesOpen = false;
    render();
  } else if (act === "page") {
    page = btn.dataset.page;
    render();
  } else if (act === "pick") {
    selected = btn.dataset.date;
    render();
  } else if (act === "today") {
    const now = new Date();
    today = formatDate(now);
    selected = today;
    view = { year: now.getFullYear(), month: now.getMonth() };
    render();
  } else if (act === "month") {
    view = { ...view, month: Number(btn.dataset.month) };
    render();
  } else if (act === "year-prev" || act === "year-next") {
    view = { ...view, year: view.year + (act === "year-next" ? 1 : -1) };
    selected = null;
    render();
    if (holidayYear !== view.year) syncHolidays(view.year);
  } else if (act === "status" && selected) {
    commit(reduceStatus(state, selected, btn.dataset.status));
  } else if (act === "learn") {
    commit(reducePatch(state, { learnEnabled: !state.learnEnabled }));
  } else if (act === "apply") commit(reduceApplyLearning(state), "Положения перерывов обновлены.");
  else if (act === "forget") commit({ ...state, learning: {} }, "Память стёрта.");
  else if (act === "reset-tpl") commit(reduceResetTemplate(state), "Шаблон сброшен.");
  else if (act === "auto" && selected) commit(reduceResetDayBreaks(state, selected), "Авторасстановка.");
  else if (act === "backup") {
    fetch("/api/wfm/backup", { headers: { accept: "application/json" }, cache: "no-store" })
      .then(async (response) => {
        if (!response.ok) throw new Error("Не удалось скачать резервную копию");
        const blob = await response.blob();
        const a = document.createElement("a");
        a.href = URL.createObjectURL(blob);
        a.download = `wfm-backup-${formatDate(new Date())}.json`;
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 1000);
      })
      .catch((error) => note(error.message));
  } else if (act === "backup-telegram") {
    btn.disabled = true;
    fetch("/api/wfm/backup/telegram", { method: "POST", headers: { accept: "application/json" } })
      .then(async (response) => {
        const result = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(result.error || "Не удалось отправить бэкап в Telegram");
        note(result.message || "Резервная копия отправлена в Telegram");
      })
      .catch((error) => note(error.message || "Ошибка отправки бэкапа в Telegram"))
      .finally(() => { btn.disabled = false; });
  } else if (act === "update") {
    if (updateInfo.applying) return;
    if (!updateInfo.available) {
      checkUpdate().then(() => {
        if (!updateInfo.available) note("Установлена последняя версия");
      });
      return;
    }
    updateInfo = { ...updateInfo, applying: true };
    render();
    const controller = new AbortController();
    const requestTimeout = setTimeout(() => controller.abort(), 30000);
    fetch("/api/wfm/update", {
      method: "POST",
      headers: { accept: "application/json" },
      cache: "no-store",
      signal: controller.signal,
    })
      .then(async (response) => {
        const body = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(body.error || `HTTP ${response.status}`);
        if (!body.started) {
          updateInfo = { ...updateInfo, applying: false };
          render();
          note(body.message || "Обновление не запущено");
          return;
        }
        note("Обновление запущено. Проверяю результат…");
        const deadline = Date.now() + 900000;
        const poll = async () => {
          try {
            const statusResponse = await fetch(`/api/wfm/update/status?t=${Date.now()}`, { cache: "no-store" });
            if (statusResponse.ok) {
              const status = await statusResponse.json();
              if (status.status === "error") {
                updateInfo = { ...updateInfo, applying: false };
                render();
                note(status.message || "Обновление завершилось ошибкой. Журнал: /root/.wfm/update.log");
                return;
              }
              if (status.status === "success") {
                const versionResponse = await fetch(`/api/version?t=${Date.now()}`, { cache: "no-store" });
                if (versionResponse.ok) {
                  const data = await versionResponse.json();
                  if (data.version === status.version || data.version !== VERSION) {
                    location.reload();
                    return;
                  }
                }
              }
            }
            const versionResponse = await fetch(`/api/version?t=${Date.now()}`, { cache: "no-store" });
            if (versionResponse.ok) {
              const data = await versionResponse.json();
              if (data.version && data.version !== VERSION) {
                location.reload();
                return;
              }
            }
          } catch {
            // Служба может быть недоступна во время перезапуска.
          }
          if (Date.now() >= deadline) {
            updateInfo = { ...updateInfo, applying: false };
            render();
            note("Обновление не завершилось за 15 минут. Проверьте /root/.wfm/update.log и службу WFM.");
            return;
          }
          setTimeout(poll, 2500);
        };
        poll();
      })
      .catch((error) => {
        updateInfo = { ...updateInfo, applying: false };
        render();
        note(error.name === "AbortError" ? "Сервер не ответил на запрос обновления за 30 секунд" : `Не удалось запустить обновление: ${error.message}`);
      })
      .finally(() => clearTimeout(requestTimeout));
  } else if (act === "bonus") {
    const pct = Number(btn.dataset.pct);
    if (![0, 10, 20, 30].includes(pct)) return;
    commit({ ...state, salary: { ...(state.salary || {}), bonusPct: pct } });
  } else if (act === "invite-create") {
    if (currentUser.role !== "admin") return;
    const name = root.querySelector('[data-k="invite-name"]')?.value?.trim() || "";
    const role = root.querySelector('[data-k="invite-role"]')?.value?.trim() || "Сотрудник";
    if (!name) { note("Укажите имя сотрудника"); return; }
    btn.disabled = true;
    fetch("/api/admin/invitations", { method: "POST", headers: { "content-type": "application/json", accept: "application/json" }, body: JSON.stringify({ name, role }) })
      .then(async (response) => {
        const data = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(data.error || "Не удалось создать приглашение");
        lastInviteURL = data.url || "";
        const usersResponse = await fetch("/api/wfm/state", { cache: "no-store" });
        if (usersResponse.ok) {
          const payload = await usersResponse.json();
          if (payload.state) state = ensureExtras(migrate(payload.state));
        }
        render();
        note("Ссылка создана. Отправьте её сотруднику.");
      })
      .catch((error) => note(error.message))
      .finally(() => { btn.disabled = false; });
  } else if (act === "invite-copy") {
    if (lastInviteURL && navigator.clipboard?.writeText) navigator.clipboard.writeText(lastInviteURL).then(() => note("Ссылка скопирована")).catch(() => note("Не удалось скопировать ссылку"));
    else note(lastInviteURL || "Сначала создайте приглашение");
  } else if (act === "user-open") {
    if (currentUser.role !== "admin") return;
    const person = (state.users || []).find((u) => u.id === btn.dataset.id);
    if (!person || !person.active) return;
    fetch("/api/admin/users/" + encodeURIComponent(person.id) + "/state", { headers: { accept: "application/json" }, cache: "no-store" })
      .then(async (response) => {
        const payload = await response.json().catch(() => ({}));
        if (!response.ok || !payload.state) throw new Error(payload.error || "Не удалось открыть график сотрудника");
        viewingEmployee = { id: person.id, name: person.name, role: person.role };
        state = ensureExtras(migrate(payload.state));
        page = "schedule";
        selected = today;
        render();
      })
      .catch((error) => note(error.message));
  } else if (act === "employee-back") {
    fetch("/api/wfm/state", { headers: { accept: "application/json" }, cache: "no-store" })
      .then(async (response) => {
        const payload = await response.json();
        if (!response.ok || !payload.state) throw new Error("Не удалось вернуться к общему графику");
        viewingEmployee = null;
        state = ensureExtras(migrate(payload.state));
        page = "users";
        render();
      })
      .catch((error) => note(error.message));
  } else if (act === "user-del") {
    if (currentUser.role !== "admin") return;
    if (!confirm("Удалить сотрудника и его личный график?")) return;
    fetch("/api/admin/users/" + encodeURIComponent(btn.dataset.id), { method: "DELETE", headers: { accept: "application/json" } })
      .then(async (response) => {
        const data = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(data.error || "Не удалось удалить сотрудника");
        const users = (state.users || []).filter((u) => u.id !== btn.dataset.id);
        commit({ ...state, users }, "Сотрудник удалён");
      })
      .catch((error) => note(error.message));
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
  } else if (act === "vac-plan") {
    const plan = yearVacationPlan(Number(btn.dataset.year) || view.year);
    if (plan.length < 3) {
      note("План 14+7+7 не собрался");
      return;
    }
    const blocks = plan.map((s) => ({ from: s.from, to: s.to, workDays: s.workDays, days: s.days }));
    const v = accrueVacation(state);
    const used = blocks.reduce((sum, b) => sum + b.workDays, 0);
    const balance = Math.round(((Number(v.balance) || 0) - used) * 100) / 100;
    commit({ ...state, vacation: { ...v, balance, blocks } }, "План 14+7+7 записан");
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

root.addEventListener("input", (event) => {
  const input = event.target;
  if (!(input instanceof HTMLInputElement) || input.dataset.k !== "dnote") return;
  const chars = Array.from(input.value);
  if (chars.length > 60) input.value = chars.slice(0, 60).join("");
  const counter = root.querySelector("[data-note-count]");
  if (counter) counter.textContent = Array.from(input.value).length + "/60";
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
  else if (key === "tat")
    commit(reduceTemplate(state, input.dataset.id, { at: Math.max(0, Math.min(100, Number(input.value) || 0)) }));
  else if (key === "dnote" && selected) commit(reduceDayNote(state, selected, input.value));
  else if (key === "dstart" && selected) {
    const day = resolveDay(state, selected);
    commit(reduceDayClock(state, selected, input.value, day.end));
  } else if (key === "dend" && selected) {
    const day = resolveDay(state, selected);
    commit(reduceDayClock(state, selected, day.start, input.value));
  } else if (key === "profile-name" || key === "profile-role" || key === "profile-phone" || key === "profile-email") {
    const field = key.replace("profile-", "");
    const profile = { ...(state.profile || {}), [field]: input.value };
    if (field === "name" && input.value.trim()) { if (viewingEmployee) viewingEmployee.name = input.value.trim(); else currentUser.name = input.value.trim(); }
    commit({ ...state, profile });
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
    if (currentUser.role !== "admin" || viewingEmployee) {
      note("Восстановление резервной копии доступно только администратору.");
      input.value = "";
      return;
    }
    input.files[0].text().then(async (text) => {
      try {
        const parsed = JSON.parse(text);
        if (currentUser.role === "admin") {
          const response = await fetch("/api/wfm/restore", { method: "POST", headers: { "content-type": "application/json", accept: "application/json" }, body: text });
          const result = await response.json().catch(() => ({}));
          if (!response.ok) throw new Error(result.error || "Не удалось восстановить резервную копию");
          const stateResponse = await fetch("/api/wfm/state", { cache: "no-store" });
          const payload = await stateResponse.json();
          if (payload.state) state = ensureExtras(migrate(payload.state));
          render();
          note(result.message || "Бэкап восстановлен.");
        } else {
          if (parsed.format === "wfm-full-backup-v1") throw new Error("Полную резервную копию может восстановить только администратор");
          commit(ensureExtras(migrate(parsed)), "Личный бэкап восстановлен.");
        }
      } catch (error) {
        note(error.message || "Файл не похож на бэкап WFM.");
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
    const sessionResponse = await fetch("/api/session", { headers: { accept: "application/json" }, cache: "no-store" });
    if (sessionResponse.status === 401) { location.href = "/login"; return; }
    if (sessionResponse.ok) currentUser = await sessionResponse.json();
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
          if (!payload.state || dragging || viewingEmployee) return;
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
  syncHolidays(view.year);
  if (mode === "server" && currentUser.role === "admin") {
    checkUpdate();
    showReleaseNotesAfterUpdate();
  }
}

boot();
