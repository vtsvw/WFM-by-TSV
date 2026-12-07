package main

import (
	"fmt"
	"sort"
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
		return normalizeBreakSet(d.Breaks, dur, false)
	}
	return normalizeBreakSet(st.Breaks, dur, true)
}

// normalizeBreakSet keeps the same v1.0.3 percentage positions while enforcing
// the fixed-break contract: three 10-minute breaks and one 30-minute lunch.
func normalizeBreakSet(in []nBreak, dur int, fromPercent bool) []nBreak {
	defaults := []nBreak{
		{ID: "b1", Name: "Перерыв 1", Kind: "rest", At: 16, Minutes: 10},
		{ID: "lunch", Name: "Обед", Kind: "lunch", At: 50, Minutes: 30},
		{ID: "b2", Name: "Перерыв 2", Kind: "rest", At: 75, Minutes: 10},
		{ID: "b3", Name: "Перерыв 3", Kind: "rest", At: 90, Minutes: 10},
	}
	used := make(map[int]bool, len(in))
	restIndexes := make([]int, 0, len(in))
	for i, item := range in {
		if item.Kind != "lunch" {
			restIndexes = append(restIndexes, i)
		}
	}
	sort.SliceStable(restIndexes, func(i, j int) bool {
		return in[restIndexes[i]].Offset < in[restIndexes[j]].Offset
	})
	nextRest := 0
	out := make([]nBreak, 0, len(defaults))
	for _, slot := range defaults {
		index := -1
		for i, item := range in {
			if !used[i] && item.ID != "" && item.ID == slot.ID {
				index = i
				break
			}
		}
		if index < 0 && slot.Kind == "lunch" {
			for i, item := range in {
				if !used[i] && item.Kind == "lunch" {
					index = i
					break
				}
			}
		}
		if index < 0 && slot.Kind == "rest" {
			for nextRest < len(restIndexes) {
				candidate := restIndexes[nextRest]
				nextRest++
				if !used[candidate] {
					index = candidate
					break
				}
			}
		}

		item := slot
		if index >= 0 {
			used[index] = true
			source := in[index]
			if source.ID != "" {
				item.ID = source.ID
			}
			if fromPercent {
				item.Offset = int(source.At / 100 * float64(dur))
			} else {
				item.Offset = source.Offset
			}
		} else {
			item.Offset = int(slot.At / 100 * float64(dur))
		}
		item.Minutes = slot.Minutes
		item.Name = slot.Name
		item.Kind = slot.Kind
		if item.Offset < 0 {
			item.Offset = 0
		}
		if item.Offset > dur-item.Minutes {
			item.Offset = max(0, dur-item.Minutes)
		}
		out = append(out, item)
	}
	sort.SliceStable(out, func(i, j int) bool { return out[i].Offset < out[j].Offset })
	return pushBreaks(out, dur)
}
