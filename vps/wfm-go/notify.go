package main

import (
	"fmt"
	"time"
)

type nBreak struct {
	ID      string  `json:"id"`
	Name    string  `json:"name"`
	Kind    string  `json:"kind"`
	At      float64 `json:"at"`
	Minutes int     `json:"minutes"`
	Offset  int     `json:"offset"`
}

type nDay struct {
	Status string   `json:"status"`
	Start  string   `json:"start"`
	End    string   `json:"end"`
	Breaks []nBreak `json:"breaks"`
}

type nState struct {
	Start      string          `json:"start"`
	End        string          `json:"end"`
	Anchor     string          `json:"anchor"`
	AnchorWork bool            `json:"anchorWork"`
	Schedule   string          `json:"schedule"`
	Breaks     []nBreak        `json:"breaks"`
	Days       map[string]nDay `json:"days"`
	Telegram   struct {
		Token   string `json:"token"`
		ChatID  string `json:"chatId"`
		Enabled bool   `json:"enabled"`
	} `json:"telegram"`
}

func parseClock(v string, fallback int) int {
	var h, m int
	if _, err := fmt.Sscanf(v, "%d:%d", &h, &m); err != nil {
		return fallback
	}
	return h*60 + m
}

func cycleWork(iso, anchor, schedule string, anchorWork bool) bool {
	if anchor == "" {
		anchor = "2026-12-31"
	}
	a, err1 := time.Parse("2006-01-02", anchor)
	b, err2 := time.Parse("2006-01-02", iso)
	if err1 != nil || err2 != nil {
		return false
	}
	idx := int(b.Sub(a).Hours() / 24)
	if schedule == "5/2" {
		mod := ((idx % 7) + 7) % 7
		if anchorWork {
			return mod < 5
		}
		return mod >= 2
	}
	mod := ((idx % 4) + 4) % 4
	pair := mod == 0 || mod == 1
	if anchorWork {
		return pair
	}
	return !pair
}

func dayStatus(st nState, iso string) string {
	if d, ok := st.Days[iso]; ok {
		return d.Status
	}
	return ""
}

func isSecondPair(iso string, st nState) bool {
	b, err := time.Parse("2006-01-02", iso)
	if err != nil {
		return false
	}
	prev := b.AddDate(0, 0, -1).Format("2006-01-02")
	next := b.AddDate(0, 0, 1).Format("2006-01-02")
	return cycleWork(iso, st.Anchor, st.Schedule, st.AnchorWork) && cycleWork(prev, st.Anchor, st.Schedule, st.AnchorWork) && !cycleWork(next, st.Anchor, st.Schedule, st.AnchorWork)
}

func plannedBreaks(st nState, iso string, dur int) []nBreak {
	if d, ok := st.Days[iso]; ok && len(d.Breaks) > 0 {
		return d.Breaks
	}
	out := make([]nBreak, 0, len(st.Breaks))
	for _, t := range st.Breaks {
		min := t.Minutes
		if min <= 0 {
			min = 10
		}
		off := int(t.At / 100 * float64(dur))
		if off < 0 {
			off = 0
		}
		if off > dur-min {
			off = dur - min
		}
		out = append(out, nBreak{ID: t.ID, Name: t.Name, Kind: t.Kind, Offset: off, Minutes: min})
	}
	return out
}
