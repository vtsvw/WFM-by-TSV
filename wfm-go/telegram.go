package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"mime/multipart"
	"net/http"
	"sort"
	"strconv"
	"strings"
	"time"
)

func startServices(s *Server) {
	go notifyLoop(s)
	go botLoop(s)
}

func notifyLoop(s *Server) {
	sent := map[string]struct{}{}
	ticker := time.NewTicker(20 * time.Second)
	defer ticker.Stop()
	for {
		s.tickNotify(sent)
		<-ticker.C
	}
}

func (s *Server) readState() (nState, []byte, bool) {
	s.mu.Lock()
	raw := append([]byte(nil), s.state...)
	s.mu.Unlock()
	var st nState
	if json.Unmarshal(raw, &st) != nil {
		return st, nil, false
	}
	return st, raw, true
}

func (s *Server) tickNotify(sent map[string]struct{}) {
	st, _, ok := s.readState()
	if !ok || !st.Telegram.Enabled || st.Telegram.Token == "" || st.Telegram.ChatID == "" {
		return
	}
	now := moscowNow()
	iso := now.Format("2006-01-02")
	mins := now.Hour()*60 + now.Minute()
	if !workingToday(st, iso) {
		return
	}
	start, end := dayClock(st, iso)
	breaks := plannedBreaks(st, iso, end-start)
	second := isSecondPair(iso, st)
	type ev struct {
		at       int
		text, id string
	}
	events := []ev{
		{start - 10, "До начала смены 10 минут", ""},
		{start - 5, "Хорошей смены!", ""},
	}
	for _, br := range breaks {
		name := br.Name
		if name == "" {
			name = "Перерыв"
		}
		events = append(events, ev{start + br.Offset - 5, "Перерыв через 5 минут: " + name, br.ID})
		events = append(events, ev{start + br.Offset + br.Minutes - 2, "Скоро в работу", ""})
	}
	endText := "Хорошего вечера"
	if second {
		endText = "Отличных выходных"
	}
	events = append(events, ev{end - 5, endText, ""})
	for _, e := range events {
		if e.at != mins || e.at < 0 {
			continue
		}
		key := iso + "|" + e.text
		if _, ok := sent[key]; ok {
			continue
		}
		var markup any
		if e.id != "" {
			markup = moveKeyboard(e.id)
		}
		if tgSend(st.Telegram.Token, st.Telegram.ChatID, e.text, markup) {
			sent[key] = struct{}{}
		}
	}
}

func moveKeyboard(id string) any {
	return map[string]any{
		"inline_keyboard": []any{
			[]any{
				map[string]string{"text": "+10 мин", "callback_data": "mv:" + id + ":10"},
				map[string]string{"text": "+20 мин", "callback_data": "mv:" + id + ":20"},
				map[string]string{"text": "+30 мин", "callback_data": "mv:" + id + ":30"},
			},
		},
	}
}

func mainKeyboard() any {
	return map[string]any{
		"keyboard": []any{
			[]any{map[string]string{"text": "Сегодня"}, map[string]string{"text": "Зарплата"}},
			[]any{map[string]string{"text": "Аналитика"}, map[string]string{"text": "PDF"}},
			[]any{map[string]string{"text": "Отпуск"}, map[string]string{"text": "Неделя"}},
			[]any{map[string]string{"text": "Статус дня"}, map[string]string{"text": "Справка"}},
		},
		"resize_keyboard": true,
	}
}

func botLoop(s *Server) {
	var offset int
	for {
		st, _, ok := s.readState()
		if !ok || !st.Telegram.Enabled || st.Telegram.Token == "" || st.Telegram.ChatID == "" {
			time.Sleep(5 * time.Second)
			continue
		}
		updates, err := tgUpdates(st.Telegram.Token, offset)
		if err != nil {
			log.Printf("telegram poll: %v", err)
			time.Sleep(5 * time.Second)
			continue
		}
		for _, u := range updates {
			if u.UpdateID >= offset {
				offset = u.UpdateID + 1
			}
			s.handleUpdate(st, u)
		}
	}
}

type tgUpdate struct {
	UpdateID int `json:"update_id"`
	Message  *struct {
		Text string `json:"text"`
		Chat struct {
			ID int64 `json:"id"`
		} `json:"chat"`
	} `json:"message"`
	Callback *struct {
		ID   string `json:"id"`
		Data string `json:"data"`
		Msg  struct {
			MessageID int `json:"message_id"`
			Chat      struct {
				ID int64 `json:"id"`
			} `json:"chat"`
		} `json:"message"`
	} `json:"callback_query"`
}

func (s *Server) handleUpdate(st nState, u tgUpdate) {
	chat := st.Telegram.ChatID
	if u.Message != nil {
		if strconv.FormatInt(u.Message.Chat.ID, 10) != chat {
			return
		}
		s.onText(st, strings.TrimSpace(u.Message.Text))
		return
	}
	if u.Callback == nil {
		return
	}
	if strconv.FormatInt(u.Callback.Msg.Chat.ID, 10) != chat {
		return
	}
	token := st.Telegram.Token
	tgCall(token, "answerCallbackQuery", map[string]any{"callback_query_id": u.Callback.ID})
	parts := strings.Split(u.Callback.Data, ":")
	if len(parts) == 3 && parts[0] == "mv" {
		delta, _ := strconv.Atoi(parts[2])
		msg, err := s.shiftBreak(parts[1], delta)
		if err != nil {
			tgSend(token, chat, "Не удалось сдвинуть перерыв", nil)
			return
		}
		tgSend(token, chat, msg, nil)
		return
	}
	if len(parts) == 2 && parts[0] == "st" {
		msg, err := s.setTodayStatus(parts[1])
		if err != nil {
			tgSend(token, chat, "Не удалось сменить статус", nil)
			return
		}
		tgSend(token, chat, msg, nil)
		return
	}
	if len(parts) == 2 && parts[0] == "bn" {
		pct, _ := strconv.Atoi(parts[1])
		msg, err := s.setBonus(pct)
		if err != nil {
			tgSend(token, chat, "Не удалось изменить премию", nil)
			return
		}
		tgSend(token, chat, msg, nil)
	}
}

func (s *Server) onText(st nState, text string) {
	token, chat := st.Telegram.Token, st.Telegram.ChatID
	low := strings.ToLower(text)
	switch {
	case low == "/start" || low == "/help" || text == "Справка":
		tgSend(token, chat, helpText(), mainKeyboard())
	case low == "/today" || text == "Сегодня":
		tgSend(token, chat, s.todayText(), todayMarkup(s))
	case low == "/salary" || text == "Зарплата":
		tgSend(token, chat, s.salaryText(), bonusMarkup())
	case low == "/stats" || text == "Аналитика":
		tgSend(token, chat, s.statsText(), nil)
	case low == "/pdf" || text == "PDF":
		s.sendAnalyticsPDF(token, chat)
	case low == "/vacation" || text == "Отпуск":
		tgSend(token, chat, s.vacationText(), nil)
	case low == "/week" || text == "Неделя":
		tgSend(token, chat, s.weekText(), nil)
	case low == "/next":
		tgSend(token, chat, s.nextText(), nil)
	case low == "/status" || text == "Статус дня":
		tgSend(token, chat, "Статус сегодняшнего дня", statusMarkup())
	default:
		if strings.HasPrefix(low, "/gross") {
			fields := strings.Fields(text)
			if len(fields) == 2 {
				n, err := strconv.ParseFloat(strings.ReplaceAll(fields[1], ",", "."), 64)
				if err == nil {
					msg, err := s.setGross(n)
					if err == nil {
						tgSend(token, chat, msg, nil)
						return
					}
				}
			}
		}
		tgSend(token, chat, "Не понял. Нажмите «Справка».", mainKeyboard())
	}
}

func helpText() string {
	return strings.Join([]string{
		"WFM by TSV",
		"Сегодня — смена и кнопки +10/+20/+30 к перерыву",
		"Зарплата — оклад, премия, на руки",
		"Аналитика — месяц по Москве",
		"PDF — файл аналитики",
		"Отпуск — остаток и блоки",
		"Неделя — 7 дней",
		"/next — ближайшая смена",
		"Статус дня — больничный, отгул, отпуск, доп. смена",
		"/gross 80000 — записать оклад",
	}, "\n")
}

func statusMarkup() any {
	row := func(a, b, la, lb string) []any {
		return []any{
			map[string]string{"text": la, "callback_data": "st:" + a},
			map[string]string{"text": lb, "callback_data": "st:" + b},
		}
	}
	return map[string]any{"inline_keyboard": []any{
		row("work", "extra", "Смена", "Доп. смена"),
		row("sick", "timeoff", "Больничный", "Отгул"),
		row("vacation", "off", "Отпуск", "Выходной"),
		[]any{map[string]string{"text": "По графику", "callback_data": "st:auto"}},
	}}
}

func bonusMarkup() any {
	return map[string]any{"inline_keyboard": []any{[]any{
		map[string]string{"text": "0%", "callback_data": "bn:0"},
		map[string]string{"text": "10%", "callback_data": "bn:10"},
		map[string]string{"text": "20%", "callback_data": "bn:20"},
		map[string]string{"text": "30%", "callback_data": "bn:30"},
	}}}
}

func todayMarkup(s *Server) any {
	st, _, ok := s.readState()
	if !ok {
		return nil
	}
	iso := moscowNow().Format("2006-01-02")
	if !workingToday(st, iso) {
		return nil
	}
	start, end := dayClock(st, iso)
	breaks := plannedBreaks(st, iso, end-start)
	rows := []any{}
	for _, br := range breaks {
		name := br.Name
		if name == "" {
			name = br.ID
		}
		rows = append(rows, []any{
			map[string]string{"text": name + " +10", "callback_data": "mv:" + br.ID + ":10"},
			map[string]string{"text": "+20", "callback_data": "mv:" + br.ID + ":20"},
			map[string]string{"text": "+30", "callback_data": "mv:" + br.ID + ":30"},
		})
	}
	if len(rows) == 0 {
		return nil
	}
	return map[string]any{"inline_keyboard": rows}
}

func (s *Server) todayText() string {
	st, _, ok := s.readState()
	if !ok {
		return "Нет данных"
	}
	now := moscowNow()
	iso := now.Format("2006-01-02")
	if !workingToday(st, iso) {
		return iso + " — не рабочий день\n" + statusName(dayStatus(st, iso))
	}
	start, end := dayClock(st, iso)
	var b strings.Builder
	fmt.Fprintf(&b, "%s\nСмена %s–%s\nСейчас %s МСК\n", iso, clockLabel(start), clockLabel(end), now.Format("15:04"))
	for _, br := range plannedBreaks(st, iso, end-start) {
		name := br.Name
		if name == "" {
			name = "Перерыв"
		}
		fmt.Fprintf(&b, "%s %s–%s (%d мин)\n", name, clockLabel(start+br.Offset), clockLabel(start+br.Offset+br.Minutes), br.Minutes)
	}
	return strings.TrimSpace(b.String())
}

func (s *Server) salaryText() string {
	_, raw, ok := s.readState()
	if !ok {
		return "Нет данных"
	}
	var extra struct {
		Salary struct {
			Gross    float64 `json:"gross"`
			BonusPct float64 `json:"bonusPct"`
		} `json:"salary"`
	}
	_ = json.Unmarshal(raw, &extra)
	g := extra.Salary.Gross
	p := extra.Salary.BonusPct
	total := g * (1 + p/100)
	ndfl := total * 0.13
	net := int(total - ndfl + 0.5)
	return fmt.Sprintf("Оклад: %.0f ₽\nПремия: %.0f%%\nНДФЛ 13%%: %.0f ₽\nНа руки: %d ₽", g, p, ndfl, net)
}

func (s *Server) statsText() string {
	return strings.Join(s.analyticsLines(), "\n")
}

func (s *Server) vacationText() string {
	_, raw, ok := s.readState()
	if !ok {
		return "Нет данных"
	}
	var extra struct {
		Vacation struct {
			Balance float64 `json:"balance"`
			Blocks  []struct {
				From     string `json:"from"`
				To       string `json:"to"`
				WorkDays int    `json:"workDays"`
				Days     int    `json:"days"`
			} `json:"blocks"`
		} `json:"vacation"`
	}
	_ = json.Unmarshal(raw, &extra)
	var b strings.Builder
	fmt.Fprintf(&b, "Остаток отпуска: %.2f дн.\nЯнварь и ноябрь закрыты.\n", extra.Vacation.Balance)
	if len(extra.Vacation.Blocks) == 0 {
		b.WriteString("Блоки не заданы. На год: 14 + 7 + 7.")
	}
	for _, bl := range extra.Vacation.Blocks {
		fmt.Fprintf(&b, "%s → %s · %d календ. / %d раб.\n", bl.From, bl.To, bl.Days, bl.WorkDays)
	}
	return strings.TrimSpace(b.String())
}

func (s *Server) weekText() string {
	st, _, ok := s.readState()
	if !ok {
		return "Нет данных"
	}
	now := moscowNow()
	var b strings.Builder
	b.WriteString("7 дней\n")
	for i := 0; i < 7; i++ {
		d := now.AddDate(0, 0, i)
		iso := d.Format("2006-01-02")
		label := "выходной"
		if workingToday(st, iso) {
			a, z := dayClock(st, iso)
			label = clockLabel(a) + "–" + clockLabel(z)
		} else if stt := dayStatus(st, iso); stt != "" && stt != "off" && stt != "auto" {
			label = statusName(stt)
		}
		fmt.Fprintf(&b, "%s %s — %s\n", iso, weekdayRu(d), label)
	}
	return strings.TrimSpace(b.String())
}

func (s *Server) nextText() string {
	st, _, ok := s.readState()
	if !ok {
		return "Нет данных"
	}
	now := moscowNow()
	for i := 0; i < 14; i++ {
		d := now.AddDate(0, 0, i)
		iso := d.Format("2006-01-02")
		if workingToday(st, iso) {
			a, z := dayClock(st, iso)
			return fmt.Sprintf("Ближайшая смена %s %s–%s", iso, clockLabel(a), clockLabel(z))
		}
	}
	return "В ближайшие 14 дней смен нет"
}

func (s *Server) analyticsLines() []string {
	st, raw, ok := s.readState()
	if !ok {
		return []string{"Нет данных"}
	}
	now := moscowNow()
	year, month := now.Year(), int(now.Month())
	var shifts, sick, vacation, timeoff, scheduled, actual int
	var hours float64
	for d := 1; d <= daysIn(year, month); d++ {
		iso := fmt.Sprintf("%04d-%02d-%02d", year, month, d)
		if cycleWork(iso, st.Anchor, st.Schedule, st.AnchorWork) {
			scheduled++
		}
		status := dayStatus(st, iso)
		if status == "" {
			if cycleWork(iso, st.Anchor, st.Schedule, st.AnchorWork) {
				status = "work"
			} else {
				status = "off"
			}
		}
		if status == "auto" {
			if cycleWork(iso, st.Anchor, st.Schedule, st.AnchorWork) {
				status = "work"
			} else {
				status = "off"
			}
		}
		switch status {
		case "work", "extra":
			shifts++
			actual++
			a, z := dayClock(st, iso)
			hours += float64(z-a) / 60
		case "sick":
			sick++
		case "vacation":
			vacation++
		case "timeoff":
			timeoff++
		}
	}
	comp := 100
	if scheduled > 0 {
		comp = actual * 100 / scheduled
	}
	var extra struct {
		Salary struct {
			Gross    float64 `json:"gross"`
			BonusPct float64 `json:"bonusPct"`
		} `json:"salary"`
		Vacation struct {
			Balance float64 `json:"balance"`
		} `json:"vacation"`
	}
	_ = json.Unmarshal(raw, &extra)
	g := extra.Salary.Gross
	p := extra.Salary.BonusPct
	net := int(g*(1+p/100)*0.87 + 0.5)
	return []string{
		"WFM by TSV",
		fmt.Sprintf("Аналитика %s %d", monthRu(month), year),
		fmt.Sprintf("Смен: %d", shifts),
		fmt.Sprintf("Часов: %.1f", hours),
		fmt.Sprintf("Соблюдение графика: %d%%", comp),
		fmt.Sprintf("По графику: %d", scheduled),
		fmt.Sprintf("Фактически: %d", actual),
		fmt.Sprintf("Больничные: %d", sick),
		fmt.Sprintf("Отпуска: %d", vacation),
		fmt.Sprintf("Отгулы: %d", timeoff),
		fmt.Sprintf("Остаток отпуска: %.2f", extra.Vacation.Balance),
		fmt.Sprintf("Оклад: %.0f", g),
		fmt.Sprintf("Премия: %.0f%%", p),
		fmt.Sprintf("На руки: %d", net),
	}
}

func (s *Server) sendAnalyticsPDF(token, chat string) {
	lines := s.analyticsLines()
	pdf, err := cyrPDF(lines)
	if err != nil {
		log.Printf("pdf: %v", err)
		tgSend(token, chat, strings.Join(lines, "\n"), nil)
		return
	}
	if err := tgDoc(token, chat, "wfm-analytics.pdf", pdf, "Аналитика WFM by TSV"); err != nil {
		log.Printf("pdf send: %v", err)
		tgSend(token, chat, strings.Join(lines, "\n"), nil)
	}
}

func (s *Server) shiftBreak(id string, delta int) (string, error) {
	if delta != 10 && delta != 20 && delta != 30 {
		return "", fmt.Errorf("delta")
	}
	iso := moscowNow().Format("2006-01-02")
	return s.mutate(func(obj map[string]any) (string, error) {
		st := stateFromMap(obj)
		if !workingToday(st, iso) {
			return "", fmt.Errorf("off")
		}
		start, end := dayClock(st, iso)
		dur := end - start
		breaks := plannedBreaks(st, iso, dur)
		found := false
		for i := range breaks {
			if breaks[i].ID == id {
				breaks[i].Offset += delta
				found = true
			}
		}
		if !found {
			return "", fmt.Errorf("missing")
		}
		breaks = pushBreaks(breaks, dur)
		days := asMap(obj["days"])
		day := asMap(days[iso])
		arr := make([]any, 0, len(breaks))
		var moved nBreak
		for _, br := range breaks {
			if br.ID == id {
				moved = br
			}
			arr = append(arr, map[string]any{
				"id": br.ID, "name": br.Name, "kind": br.Kind, "offset": br.Offset, "minutes": br.Minutes,
			})
		}
		day["breaks"] = arr
		days[iso] = day
		obj["days"] = days
		name := moved.Name
		if name == "" {
			name = "Перерыв"
		}
		return fmt.Sprintf("%s сдвинут на %d мин: %s–%s", name, delta, clockLabel(start+moved.Offset), clockLabel(start+moved.Offset+moved.Minutes)), nil
	})
}

func pushBreaks(in []nBreak, dur int) []nBreak {
	sorted := append([]nBreak(nil), in...)
	sort.SliceStable(sorted, func(i, j int) bool { return sorted[i].Offset < sorted[j].Offset })
	for i := range sorted {
		if sorted[i].Minutes <= 0 {
			sorted[i].Minutes = 10
		}
		if sorted[i].Offset < 0 {
			sorted[i].Offset = 0
		}
		if sorted[i].Offset > dur-sorted[i].Minutes {
			sorted[i].Offset = max(0, dur-sorted[i].Minutes)
		}
		if i == 0 {
			continue
		}
		minStart := sorted[i-1].Offset + sorted[i-1].Minutes + 5
		if sorted[i].Offset < minStart {
			sorted[i].Offset = minStart
		}
		if sorted[i].Offset > dur-sorted[i].Minutes {
			sorted[i].Offset = max(0, dur-sorted[i].Minutes)
		}
	}
	// Match engine.js resolveOverlaps: pull earlier breaks backward when
	// a later break was clamped at the end of the shift.
	for i := len(sorted) - 2; i >= 0; i-- {
		item := &sorted[i]
		next := sorted[i+1]
		maxEnd := next.Offset - 5
		if item.Offset+item.Minutes > maxEnd {
			item.Offset = max(0, min(maxEnd-item.Minutes, dur-item.Minutes))
		}
	}
	return sorted
}

func (s *Server) setTodayStatus(status string) (string, error) {
	iso := moscowNow().Format("2006-01-02")
	allowed := map[string]string{
		"work": "Смена", "extra": "Доп. смена", "sick": "Больничный",
		"timeoff": "Отгул", "vacation": "Отпуск", "off": "Выходной", "auto": "По графику",
	}
	label, ok := allowed[status]
	if !ok {
		return "", fmt.Errorf("status")
	}
	return s.mutate(func(obj map[string]any) (string, error) {
		days := asMap(obj["days"])
		day := asMap(days[iso])
		if status == "auto" {
			delete(day, "status")
		} else {
			day["status"] = status
		}
		days[iso] = day
		obj["days"] = days
		return iso + ": " + label, nil
	})
}

func (s *Server) setBonus(pct int) (string, error) {
	if pct != 0 && pct != 10 && pct != 20 && pct != 30 {
		return "", fmt.Errorf("pct")
	}
	return s.mutate(func(obj map[string]any) (string, error) {
		sal := asMap(obj["salary"])
		sal["bonusPct"] = pct
		obj["salary"] = sal
		return fmt.Sprintf("Премия %d%%", pct), nil
	})
}

func (s *Server) setGross(v float64) (string, error) {
	if v < 0 || v > 100000000 {
		return "", fmt.Errorf("gross")
	}
	return s.mutate(func(obj map[string]any) (string, error) {
		sal := asMap(obj["salary"])
		sal["gross"] = v
		obj["salary"] = sal
		return fmt.Sprintf("Оклад %.0f ₽", v), nil
	})
}

func (s *Server) mutate(fn func(map[string]any) (string, error)) (string, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	var obj map[string]any
	if err := json.Unmarshal(s.state, &obj); err != nil {
		return "", err
	}
	msg, err := fn(obj)
	if err != nil {
		return "", err
	}
	rev := s.rev + 1
	obj["revision"] = rev
	b, err := json.Marshal(obj)
	if err != nil {
		return "", err
	}
	s.state = b
	s.rev = rev
	if err := s.persistState(); err != nil {
		return "", err
	}
	payload, _ := json.Marshal(map[string]json.RawMessage{"state": s.state})
	go s.hub.broadcast(payload)
	return msg, nil
}

func stateFromMap(obj map[string]any) nState {
	b, _ := json.Marshal(obj)
	var st nState
	_ = json.Unmarshal(b, &st)
	return st
}

func asMap(v any) map[string]any {
	if m, ok := v.(map[string]any); ok {
		return m
	}
	return map[string]any{}
}

func workingToday(st nState, iso string) bool {
	status := dayStatus(st, iso)
	if status == "sick" || status == "timeoff" || status == "vacation" || status == "off" {
		return false
	}
	if status == "work" || status == "extra" {
		return true
	}
	return cycleWork(iso, st.Anchor, st.Schedule, st.AnchorWork)
}

func dayClock(st nState, iso string) (int, int) {
	start := parseClock(st.Start, 9*60)
	end := parseClock(st.End, 21*60)
	if d, ok := st.Days[iso]; ok {
		if d.Start != "" {
			start = parseClock(d.Start, start)
		}
		if d.End != "" {
			end = parseClock(d.End, end)
		}
	}
	if end <= start {
		end += 1440
	}
	return start, end
}

func clockLabel(mins int) string {
	mins = ((mins % 1440) + 1440) % 1440
	return fmt.Sprintf("%02d:%02d", mins/60, mins%60)
}

func moscowNow() time.Time {
	loc, err := time.LoadLocation("Europe/Moscow")
	if err != nil {
		loc = time.FixedZone("MSK", 3*3600)
	}
	return time.Now().In(loc)
}

func statusName(s string) string {
	switch s {
	case "sick":
		return "больничный"
	case "timeoff":
		return "отгул"
	case "vacation":
		return "отпуск"
	case "extra":
		return "доп. смена"
	case "work":
		return "смена"
	case "off":
		return "выходной"
	default:
		return "по графику"
	}
}

func weekdayRu(t time.Time) string {
	return [...]string{"вс", "пн", "вт", "ср", "чт", "пт", "сб"}[t.Weekday()]
}

func monthRu(m int) string {
	names := []string{"", "январь", "февраль", "март", "апрель", "май", "июнь", "июль", "август", "сентябрь", "октябрь", "ноябрь", "декабрь"}
	if m < 1 || m > 12 {
		return ""
	}
	return names[m]
}

func daysIn(year, month int) int {
	return time.Date(year, time.Month(month)+1, 0, 0, 0, 0, 0, time.UTC).Day()
}

func tgSend(token, chat, text string, markup any) bool {
	payload := map[string]any{"chat_id": chat, "text": text}
	if markup != nil {
		payload["reply_markup"] = markup
	}
	_, err := tgCall(token, "sendMessage", payload)
	if err != nil {
		log.Printf("telegram: %v", err)
		return false
	}
	return true
}

func tgUpdates(token string, offset int) ([]tgUpdate, error) {
	body, err := tgCall(token, "getUpdates", map[string]any{"offset": offset, "timeout": 25})
	if err != nil {
		return nil, err
	}
	var wrap struct {
		OK     bool       `json:"ok"`
		Result []tgUpdate `json:"result"`
	}
	if json.Unmarshal(body, &wrap) != nil || !wrap.OK {
		return nil, fmt.Errorf("updates")
	}
	return wrap.Result, nil
}

func tgCall(token, method string, payload any) ([]byte, error) {
	b, _ := json.Marshal(payload)
	req, err := http.NewRequest(http.MethodPost, "https://api.telegram.org/bot"+token+"/"+method, bytes.NewReader(b))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "application/json")
	client := &http.Client{Timeout: 35 * time.Second}
	resp, err := client.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	out, _ := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if resp.StatusCode >= 300 {
		return nil, fmt.Errorf("%s %s", method, resp.Status)
	}
	return out, nil
}

func tgDoc(token, chat, name string, data []byte, caption string) error {
	var buf bytes.Buffer
	w := multipart.NewWriter(&buf)
	_ = w.WriteField("chat_id", chat)
	_ = w.WriteField("caption", caption)
	part, err := w.CreateFormFile("document", name)
	if err != nil {
		return err
	}
	if _, err := part.Write(data); err != nil {
		return err
	}
	_ = w.Close()
	req, err := http.NewRequest(http.MethodPost, "https://api.telegram.org/bot"+token+"/sendDocument", &buf)
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", w.FormDataContentType())
	client := &http.Client{Timeout: 40 * time.Second}
	resp, err := client.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	body, _ := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if resp.StatusCode >= 300 {
		return fmt.Errorf("document %s", resp.Status)
	}
	var result struct {
		OK          bool   `json:"ok"`
		Description string `json:"description"`
	}
	if err := json.Unmarshal(body, &result); err != nil {
		return fmt.Errorf("invalid Telegram response")
	}
	if !result.OK {
		if result.Description == "" {
			result.Description = "Telegram API error"
		}
		return fmt.Errorf("%s", result.Description)
	}
	return nil
}
