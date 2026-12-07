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
} from "./engine.js";

const VERSION = "1.0";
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
  if (!next.vacation.blocks) next.vacation.blocks = [];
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

function isWorkDay(iso) {
  return resolveDay(state, iso).working || resolveDay(state, iso).cycleWork;
}

function suggestVacations(daysNeeded) {
  const need = Math.max(2, Number(daysNeeded) || 14);
  const out = [];
  const start = new Date();
  start.setHours(12, 0, 0, 0);
  for (let offset = 0; offset < 180 && out.length < 5; offset += 1) {
    const from = new Date(start);
    from.setDate(from.getDate() + offset);
    const isoFrom = formatDate(from);
    // prefer starting on work day
    if (!isWorkDay(isoFrom) && need >= 14) continue;
    let workCovered = 0;
    let totalDays = 0;
    const cursor = new Date(from);
    while (workCovered < need && totalDays < 40) {
      const iso = formatDate(cursor);
      if (isWorkDay(iso)) workCovered += 1;
      totalDays += 1;
      cursor.setDate(cursor.getDate() + 1);
    }
    cursor.setDate(cursor.getDate() - 1);
    const isoTo = formatDate(cursor);
    // score: fewer calendar days for same work coverage is better; also prefer near weekends for 14+
    const score = workCovered * 10 - totalDays;
    out.push({ from: isoFrom, to: isoTo, workDays: workCovered, calendarDays: totalDays, score });
  }
  out.sort((a, b) => b.score - a.score);
  return out.slice(0, 4);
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

function nowPct(day) {
  if (!day || !day.working) return null;
  const a = parseHM(day.start) ?? 0;
  let b = parseHM(day.end) ?? 0;
  if (b <= a) b += 1440;
  const now = new Date();
  const n = now.getHours() * 60 + now.getMinutes();
  if (n < a || n > b) return null;
  return { pct: ((n - a) / (b - a)) * 100, label: formatHM(n) };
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
    cells.push(
      `<button type="button" class="cell ${dayTone(item)}${selected === iso ? " selected" : ""}${today === iso ? " today" : ""}" data-act="pick" data-date="${iso}"><span class="num">${d}${item.breaksCustom ? '<i class="mark"></i>' : ""}</span><span class="tag">${esc(dayTag(item))}</span></button>`,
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
          <h1>${MONTHS[view.month]} ${view.year}</h1>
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
              <button class="btn" type="button" data-act="addbreak">+ Перерыв</button>
              <button class="btn" type="button" data-act="auto">Авто</button>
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
  const has14 = blocks.some((b) => (b.workDays || 0) >= 14 || (b.days || 0) >= 14);
  const suggestions = suggestVacations(has14 ? 2 : 14);
  return `
    <section class="glass">
      <div class="head"><h1>Отпуска</h1></div>
      <div class="stat-grid">
        <div class="stat-card"><div class="label">Остаток дней</div><div class="value">${balance}</div></div>
        <div class="stat-card"><div class="label">Начисление</div><div class="value">2,33</div><div class="sub">дней / месяц</div></div>
      </div>
      <div class="row" style="margin-top:12px">
        <label class="sub">Скорректировать остаток</label>
        <input data-k="vbal" type="number" step="0.01" value="${balance}" style="width:100px">
        <button class="btn" type="button" data-act="vac-save-bal">Сохранить</button>
      </div>
      <div class="section-title">Запланированные блоки</div>
      ${
        blocks.length
          ? `<div class="stack">${blocks
              .map(
                (b, i) =>
                  `<div class="user-row"><div><b>${esc(b.from)} → ${esc(b.to)}</b><div class="sub">${b.workDays || "?"} раб. дн.</div></div><button class="icon-btn" type="button" data-act="vac-del" data-i="${i}">×</button></div>`,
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
      <p class="sub">Обязательно один блок ≥ 14 календарных/рабочих дней. Остальные — от 2 дней, лучше закрывая рабочие дни.</p>
      <div class="section-title">Рекомендации</div>
      ${suggestions
        .map(
          (s) =>
            `<div class="suggest">${esc(s.from)} → ${esc(s.to)} · ${s.workDays} раб. / ${s.calendarDays} календ.
              <button class="btn" type="button" data-act="vac-suggest" data-from="${esc(s.from)}" data-to="${esc(s.to)}" data-wd="${s.workDays}">Выбрать</button>
            </div>`,
        )
        .join("")}
    </section>
  `;
}

function renderUsers() {
  const users = state.users || [];
  return `
    <section class="glass">
      <div class="head">
        <h1>Пользователи</h1>
        <button class="btn primary" type="button" data-act="user-add">+ Добавить</button>
      </div>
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
      <div class="section-title">График 2/2</div>
      <div class="row">
        <input data-k="start" type="time" value="${esc(state.start)}">
        <input data-k="end" type="time" value="${esc(state.end)}">
      </div>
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
      <div class="section-title">Бэкап</div>
      <div class="row">
        <button class="btn" type="button" data-act="backup">Скачать данные</button>
        <label class="btn" style="display:inline-block">Восстановить<input data-act="restore" type="file" accept="application/json,.json" hidden></label>
      </div>
    </section>
  `;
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
        <div class="footer">Версия: ${VERSION}<a href="/api/logout">Выйти</a></div>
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
  else if (act === "bonus") {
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
  } else if (act === "vac-suggest") {
    const from = btn.dataset.from;
    const to = btn.dataset.to;
    const workDays = Number(btn.dataset.wd) || 0;
    const calendarDays = Math.round((new Date(`${to}T12:00:00`) - new Date(`${from}T12:00:00`)) / 86400000) + 1;
    const blocks = [...(state.vacation?.blocks || []), { from, to, workDays, days: calendarDays }];
    const v = accrueVacation(state);
    let balance = Number(v.balance) || 0;
    balance = Math.round((balance - workDays) * 100) / 100;
    commit({ ...state, vacation: { ...v, balance, blocks } }, "Рекомендация применена");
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
    <div class="sub">WFM by TSV · Версия ${VERSION}</div>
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

setInterval(() => {
  if (!today || page !== "schedule") return;
  const live = liveFor(resolveDay(state, today), new Date());
  const count = root.querySelector("[data-live-count]");
  const title = root.querySelector("[data-live-title]");
  const detail = root.querySelector("[data-live-detail]");
  if (count) count.textContent = live.countdown;
  if (title) title.textContent = live.headline;
  if (detail) detail.textContent = live.detail;
  // update now-line
  const day = selected === today ? resolveDay(state, today) : null;
  const n = day ? nowPct(day) : null;
  const line = root.querySelector(".now-line");
  if (line && n) {
    line.style.left = `${n.pct}%`;
    line.setAttribute("data-time", n.label);
  } else if (line && !n) {
    line.remove();
  }
}, 1000);

async function boot() {
  const now = new Date();
  today = formatDate(now);
  selected = today;
  view = { year: now.getFullYear(), month: now.getMonth() };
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
}

boot();
