import { useEffect, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, Download, Plus, Trash2, Upload } from "lucide-react";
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
  durationMinutes,
  formatDate,
  formatISO,
  insights,
  liveFor,
  offsetFromClock,
  resolveDay,
  weekdayOffset,
  type PlacedBreak,
} from "@/lib/wfm/engine";
import {
  addDayBreak,
  addTemplateBreak,
  applyLearning,
  exportPayload,
  importBackup,
  initWfm,
  notify,
  patchSchedule,
  removeTemplate,
  resetDayBreaks,
  resetLearning,
  resetTemplate,
  setDayBreaks,
  setDayClock,
  setStatus,
  setSalary,
  setVacationBalance,
  updateTemplate,
  useFlash,
  useLink,
  useWfmState,
} from "@/lib/wfm/store";

export function WfmApp() {
  const state = useWfmState();
  const link = useLink();
  const flash = useFlash();
  const [view, setView] = useState({ year: state.year, month: 0 });
  const [selected, setSelected] = useState<string | null>(null);
  const [today, setToday] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    void initWfm();
    const now = new Date();
    const iso = formatDate(now);
    setToday(iso);
    setView({ year: now.getFullYear(), month: now.getMonth() });
    setSelected(iso);
  }, []);

  const count = daysInMonth(view.year, view.month);
  const offset = weekdayOffset(view.year, view.month);
  const cells = Array.from({ length: count }, (_, index) => formatISO(view.year, view.month, index + 1));

  function shiftYear(delta: number) {
    const year = Math.min(2200, Math.max(2000, view.year + delta));
    setView((current) => ({ ...current, year }));
    patchSchedule({ year });
  }

  function downloadBackup() {
    const blob = new Blob([exportPayload()], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const linkEl = document.createElement("a");
    const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, "-");
    linkEl.href = url;
    linkEl.download = `wfm-backup-${stamp}.json`;
    linkEl.click();
    URL.revokeObjectURL(url);
  }

  return (
    <main className="app">
      <header className="top">
        <div>
          <div className="brand">
            WFM <span>/ смены</span>
          </div>
          <div className="sub">График 2/2, перерывы и живая синхронизация</div>
        </div>
        <div className="tools">
          <div className={link === "offline" ? "pill warn" : "pill"}>
            {link === "server" ? "Сервер на связи" : link === "offline" ? "Нет связи с сервером" : link === "local" ? "Окна синхронизированы" : "Подключение"}
          </div>
          <div className="yearbox">
            <button className="icon-btn" type="button" aria-label="Предыдущий год" onClick={() => shiftYear(-1)}>
              <ChevronLeft size={18} />
            </button>
            <input
              aria-label="Год"
              type="number"
              min={2000}
              max={2200}
              value={view.year}
              onChange={(event) => {
                const year = Math.min(2200, Math.max(2000, Number(event.target.value) || view.year));
                setView((current) => ({ ...current, year }));
                patchSchedule({ year });
              }}
            />
            <button className="icon-btn" type="button" aria-label="Следующий год" onClick={() => shiftYear(1)}>
              <ChevronRight size={18} />
            </button>
          </div>
        </div>
      </header>
      <div className="layout">
        <section className="glass calendar">
          <div className="head">
            <h1>
              {MONTHS[view.month]} {view.year}
            </h1>
            <button
              className="btn"
              type="button"
              onClick={() => {
                const now = new Date();
                const iso = formatDate(now);
                setToday(iso);
                setView({ year: now.getFullYear(), month: now.getMonth() });
                setSelected(iso);
              }}
            >
              Сегодня
            </button>
          </div>
          <div className="months">
            {MONTHS.map((name, index) => (
              <button key={name} type="button" className={index === view.month ? "on" : ""} onClick={() => setView((current) => ({ ...current, month: index }))}>
                {name.slice(0, 3)}
              </button>
            ))}
          </div>
          <div className="cal">
            {WEEKDAYS.map((name) => (
              <div key={name} className="wd">
                {name}
              </div>
            ))}
            {Array.from({ length: offset }, (_, index) => (
              <div key={`pad-${index}`} />
            ))}
            {cells.map((iso) => {
              const day = resolveDay(state, iso);
              return (
                <button
                  key={iso}
                  type="button"
                  className={`cell ${dayTone(day)}${selected === iso ? " selected" : ""}${today === iso ? " today" : ""}`}
                  onClick={() => setSelected(iso)}
                  aria-label={`${iso} ${day.label}`}
                  aria-pressed={selected === iso}
                >
                  <span className="num">
                    {Number(iso.slice(8))}
                    {day.breaksCustom ? <i className="mark" /> : null}
                  </span>
                  <span className="tag">{dayTag(day)}</span>
                </button>
              );
            })}
          </div>
          <ul className="legend">
            <li><i className="swatch work" />Смена</li>
            <li><i className="swatch extra" />Доп</li>
            <li><i className="swatch sick" />Больничный</li>
            <li><i className="swatch timeoff" />Отгул</li>
            <li><i className="swatch vacation" />Отпуск</li>
          </ul>
          <p className="hint">Точка на числе — перерывы этого дня уже поправлены вручную.</p>
        </section>
        <div className="stack">
          <TodayCard today={today} />
          {selected ? <DayEditor date={selected} /> : <section className="glass">Выберите день в календаре.</section>}
          <SettingsCard />
          <SalaryCard />
          <VacationCard />
          <section className="glass">
            <div className="head">
              <h2>Бэкап</h2>
            </div>
            <div className="actions">
              <button className="btn primary" type="button" onClick={downloadBackup}>
                <Download size={16} /> Скачать данные
              </button>
              <button className="btn" type="button" onClick={() => fileRef.current?.click()}>
                <Upload size={16} /> Восстановить
              </button>
              <a className="btn" href="/wfm-go.zip" download>
                Сборка для VPS
              </a>
            </div>
            <input
              ref={fileRef}
              hidden
              type="file"
              accept="application/json,.json"
              onChange={async (event) => {
                const file = event.target.files?.[0];
                event.target.value = "";
                if (!file) return;
                try {
                  importBackup(JSON.parse(await file.text()) as unknown);
                } catch {
                  notify("Файл не похож на бэкап WFM.");
                }
              }}
            />
            <details className="fold">
              <summary>Перенос на другой сервер</summary>
              <p>
                Архив ставит только службу WFM. Caddy не используется: сертификат выпускается через DNS-01, порты 80 и 443 остаются у hiddify-manager.
                JSON из кнопки выше восстанавливается на новом сервере этой же кнопкой «Восстановить» или скриптом restore.
              </p>
            </details>
            {flash ? <p className="note">{flash}</p> : null}
          </section>
        </div>
      </div>
      <p className="hint" style={{ textAlign: "center", marginTop: 18 }}>
        Версия: beta v.0.0.1
      </p>
    </main>
  );
}

function TodayCard({ today }: { today: string | null }) {
  const state = useWfmState();
  const [now, setNow] = useState<Date | null>(null);
  useEffect(() => {
    const tick = () => setNow(new Date());
    tick();
    const id = window.setInterval(tick, 1000);
    return () => window.clearInterval(id);
  }, []);
  const day = today ? resolveDay(state, today) : null;
  const live = day && now ? liveFor(day, now) : null;
  return (
    <section className="glass">
      <div className="live">
        <div>
          <div className="kicker">Сегодня</div>
          <h2>{live?.headline ?? "Смена"}</h2>
          <p className="hint">{live?.detail ?? today ?? "Считаю график"}</p>
        </div>
        <div className="count">{live?.countdown ?? "—"}</div>
      </div>
    </section>
  );
}

function DayEditor({ date }: { date: string }) {
  const state = useWfmState();
  const day = resolveDay(state, date);
  const dur = durationMinutes(day.start, day.end);
  const [draft, setDraft] = useState<PlacedBreak[]>(day.breaks);
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const drag = useRef<{ id: string; grab: number } | null>(null);
  const barRef = useRef<HTMLDivElement>(null);
  const signature = `${date}|${day.start}|${day.end}|${day.work}|${day.source}|${day.breaks.map((item) => `${item.id}:${item.offset}:${item.minutes}:${item.name}:${item.kind}`).join(",")}`;

  useEffect(() => {
    if (drag.current) return;
    setDraft(day.breaks);
  }, [signature, day.breaks]);

  function move(id: string, offset: number) {
    setDraft((current) => {
      const item = current.find((entry) => entry.id === id);
      if (!item) return current;
      const next = clampOffset(offset, item.minutes, current.filter((entry) => entry.id !== id), dur);
      return current.map((entry) => (entry.id === id ? { ...entry, offset: next } : entry));
    });
  }

  return (
    <section className="glass">
      <div className="head">
        <div>
          <h2>{day.label}</h2>
          <div className="kicker">{date}</div>
        </div>
      </div>
      <p className="hint">
        {day.cycleWork ? "По циклу 2/2 это рабочий день." : "По циклу 2/2 это выходной."}{" "}
        {day.status !== "auto" ? "Поверх стоит ваш выбор — нажмите его ещё раз, чтобы снять." : "Выбор можно добавить и снять."}
      </p>
      <div className="chips" role="group" aria-label="Статус дня">
        {STATUS_OPTIONS.map((option) => {
          const on = (day.status === "auto" && option.id === "auto") || day.status === option.id;
          return (
            <button key={option.id} type="button" className={on ? "chip on" : "chip"} aria-pressed={on} onClick={() => setStatus(date, option.id)}>
              {option.label}
            </button>
          );
        })}
      </div>
      {day.work ? (
        <>
          <div className="split" style={{ marginTop: 12 }}>
            <label className="field">
              <span>Начало этого дня</span>
              <input type="time" value={day.start} onChange={(event) => setDayClock(date, event.target.value, day.end)} />
            </label>
            <label className="field">
              <span>Конец этого дня</span>
              <input type="time" value={day.end} onChange={(event) => setDayClock(date, day.start, event.target.value)} />
            </label>
          </div>
          <p className="hint">{autoCaption(state, day)}. Потяните полоску перерыва или поправьте время.</p>
          <div
            className="bar"
            ref={barRef}
            onPointerMove={(event) => {
              const current = drag.current;
              if (!current || !barRef.current) return;
              const rect = barRef.current.getBoundingClientRect();
              const minutes = ((event.clientX - rect.left) / rect.width) * dur;
              move(current.id, Math.round((minutes - current.grab) / 5) * 5);
            }}
            onPointerUp={() => {
              if (!drag.current) return;
              drag.current = null;
              setDayBreaks(date, draftRef.current);
            }}
            onPointerCancel={() => {
              drag.current = null;
            }}
          >
            {draft.map((item) => (
              <button
                key={item.id}
                type="button"
                className={`seg ${item.kind === "lunch" ? "lunch" : "rest"}`}
                style={{ left: `${(item.offset / dur) * 100}%`, width: `${Math.max(1.2, (item.minutes / dur) * 100)}%` }}
                aria-label={`${item.name} ${breakClock(day.start, item.offset)}`}
                onPointerDown={(event) => {
                  if (!barRef.current) return;
                  const rect = barRef.current.getBoundingClientRect();
                  const minutes = ((event.clientX - rect.left) / rect.width) * dur;
                  drag.current = { id: item.id, grab: minutes - item.offset };
                  barRef.current.setPointerCapture(event.pointerId);
                }}
              />
            ))}
          </div>
          <div className="times">
            <span>{day.start}</span>
            <span>{day.end}</span>
          </div>
          <div className="rows">
            {draft.map((item) => (
              <div className="row" key={item.id}>
                <input
                  aria-label={`Название ${item.name}`}
                  type="text"
                  value={item.name}
                  onChange={(event) => setDraft((current) => current.map((entry) => (entry.id === item.id ? { ...entry, name: event.target.value.slice(0, 40) } : entry)))}
                  onBlur={(event) => {
                    const name = event.target.value.slice(0, 40);
                    const next = draftRef.current.map((entry) => (entry.id === item.id ? { ...entry, name } : entry));
                    setDraft(next);
                    setDayBreaks(date, next);
                  }}
                />
                <input
                  aria-label={`Время ${item.name}`}
                  type="time"
                  value={breakClock(day.start, item.offset)}
                  onChange={(event) => {
                    const offset = offsetFromClock(day.start, event.target.value, dur);
                    const next = draft.map((entry) =>
                      entry.id === item.id
                        ? { ...entry, offset: clampOffset(offset, entry.minutes, draft.filter((other) => other.id !== item.id), dur) }
                        : entry,
                    );
                    setDraft(next);
                    setDayBreaks(date, next);
                  }}
                />
                <input
                  className="mins"
                  aria-label={`Минуты ${item.name}`}
                  type="number"
                  min={1}
                  max={180}
                  value={item.minutes}
                  onChange={(event) => {
                    const minutes = Math.max(1, Math.min(180, Number(event.target.value) || item.minutes));
                    const next = draft.map((entry) =>
                      entry.id === item.id
                        ? { ...entry, minutes, offset: clampOffset(entry.offset, minutes, draft.filter((other) => other.id !== item.id), dur) }
                        : entry,
                    );
                    setDraft(next);
                    setDayBreaks(date, next);
                  }}
                />
                <button
                  className="icon-btn"
                  type="button"
                  aria-label={`Удалить ${item.name}`}
                  onClick={() => setDayBreaks(date, draft.filter((entry) => entry.id !== item.id))}
                >
                  <Trash2 size={16} />
                </button>
              </div>
            ))}
          </div>
          <div className="actions">
            <button className="btn" type="button" onClick={() => addDayBreak(date)}>
              <Plus size={16} /> Перерыв
            </button>
            <button className="btn ghost" type="button" onClick={() => resetDayBreaks(date)} disabled={!day.breaksCustom}>
              Вернуть авто
            </button>
          </div>
        </>
      ) : (
        <p className="hint">Смены нет: перерывы спрятаны, пока не снимете статус или не поставите доп. смену.</p>
      )}
    </section>
  );
}

function SalaryCard() {
  const state = useWfmState();
  const [gross, setGross] = useState(String(state.salary.gross || ""));
  useEffect(() => {
    setGross(String(state.salary.gross || ""));
  }, [state.salary.gross]);
  const bonus = state.salary.bonusPct;
  const grossNum = Math.max(0, Math.round(Number(gross.replace(",", ".")) || 0));
  const net = (pct: number) => Math.round(grossNum * (1 + pct / 100) * 0.87);
  return (
    <section className="glass">
      <div className="head">
        <h2>Зарплата</h2>
      </div>
      <label className="field">
        <span>Оклад до вычета НДФЛ (13%)</span>
        <input
          type="number"
          min={0}
          step={100}
          inputMode="decimal"
          value={gross}
          onChange={(event) => setGross(event.target.value)}
          onBlur={() => setSalary({ gross: Math.max(0, Math.round(Number(gross.replace(",", ".")) || 0)) })}
        />
      </label>
      <p className="hint">К получению после НДФЛ{bonus ? ` и премии ${bonus}%` : ""}</p>
      <div className="count">{net(bonus).toLocaleString("ru-RU")} ₽</div>
      <div className="chips" role="group" aria-label="Премия">
        {[0, 10, 20, 30].map((pct) => (
          <button key={pct} type="button" className={bonus === pct ? "chip on" : "chip"} aria-pressed={bonus === pct} onClick={() => setSalary({ bonusPct: pct as 0 | 10 | 20 | 30 })}>
            {pct === 0 ? "Без премии" : `+${pct}%`}
          </button>
        ))}
      </div>
    </section>
  );
}

function VacationCard() {
  const state = useWfmState();
  const [balance, setBalance] = useState(String(state.vacation.balance));
  useEffect(() => {
    setBalance(String(state.vacation.balance));
  }, [state.vacation.balance, state.vacation.lastAccrual]);
  return (
    <section className="glass">
      <div className="head">
        <h2>Отпуск</h2>
      </div>
      <p className="hint">Остаток на сейчас. Дальше прибавляется 2,33 дня за каждый месяц.</p>
      <div className="actions">
        <label className="field">
          <span>Остаток дней</span>
          <input type="number" step="0.01" value={balance} onChange={(event) => setBalance(event.target.value)} />
        </label>
        <button
          className="btn primary"
          type="button"
          onClick={() => setVacationBalance(Number(balance.replace(",", ".")) || 0)}
        >
          Сохранить
        </button>
      </div>
    </section>
  );
}

function SettingsCard() {
  const state = useWfmState();
  const learned = insights(state);
  const canApply = state.breaks.some((item) => (state.learning[item.id]?.samples.length ?? 0) >= 2);
  return (
    <section className="glass">
      <div className="head">
        <h2>Шаблон графика</h2>
      </div>
      <div className="split">
        <label className="field">
          <span>Начало смены</span>
          <input type="time" value={state.start} onChange={(event) => patchSchedule({ start: event.target.value })} />
        </label>
        <label className="field">
          <span>Конец смены</span>
          <input type="time" value={state.end} onChange={(event) => patchSchedule({ end: event.target.value })} />
        </label>
        <label className="field">
          <span>Опорная дата</span>
          <input type="date" value={state.anchor} onChange={(event) => patchSchedule({ anchor: event.target.value })} />
        </label>
        <label className="field">
          <span>Опорный день</span>
          <select value={String(state.anchorWork)} onChange={(event) => patchSchedule({ anchorWork: event.target.value === "true" })}>
            <option value="true">Рабочий</option>
            <option value="false">Выходной</option>
          </select>
        </label>
      </div>
      <div className="switch-row">
        <div>
          <div className="label">Учиться на правках</div>
          <p className="hint">Куда сдвигаете перерыв, туда авто поставит его в другие дни.</p>
        </div>
        <button className={state.learnEnabled ? "switch on" : "switch"} type="button" role="switch" aria-checked={state.learnEnabled} onClick={() => patchSchedule({ learnEnabled: !state.learnEnabled })}>
          <i />
        </button>
      </div>
      <div className="rows">
        {state.breaks.map((item) => {
          const insight = learned.find((entry) => entry.id === item.id);
          return (
            <div key={item.id}>
              <div className="row">
                <input aria-label="Название шаблона" type="text" defaultValue={item.name} key={`${item.id}-${item.name}`} onBlur={(event) => updateTemplate(item.id, { name: event.target.value.slice(0, 40) })} />
                <input aria-label="Процент смены" type="number" min={0} max={100} value={item.at} onChange={(event) => updateTemplate(item.id, { at: Math.max(0, Math.min(100, Number(event.target.value) || 0)) })} />
                <input className="mins" aria-label="Минуты шаблона" type="number" min={1} max={180} value={item.minutes} onChange={(event) => updateTemplate(item.id, { minutes: Math.max(1, Math.min(180, Number(event.target.value) || 10)) })} />
                <button className="icon-btn" type="button" aria-label="Убрать из шаблона" onClick={() => removeTemplate(item.id)}>
                  <Trash2 size={16} />
                </button>
              </div>
              <div className="insight">
                <span>{item.kind === "lunch" ? "Обед" : "Перерыв"} · авто {insight?.suggestedClock}</span>
                <b>{insight?.text}</b>
              </div>
            </div>
          );
        })}
      </div>
      <div className="actions">
        <button className="btn" type="button" onClick={addTemplateBreak}>
          <Plus size={16} /> В шаблон
        </button>
        <button className="btn primary" type="button" disabled={!canApply} onClick={applyLearning}>
          Записать привычки
        </button>
        <button className="btn ghost" type="button" onClick={resetLearning}>
          Забыть правки
        </button>
        <button className="btn danger" type="button" onClick={resetTemplate}>
          Исходный шаблон
        </button>
      </div>
      <p className="hint">Процент — место перерыва внутри смены. Если подвинуть шаблон вручную, память этого перерыва очистится.</p>
    </section>
  );
}
