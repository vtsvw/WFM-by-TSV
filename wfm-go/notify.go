package main

import (
	"fmt"
	"math"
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

type nLearningSample struct {
	At float64 `json:"at"`
}

type nLearningSlot struct {
	Samples []nLearningSample `json:"samples"`
}

type nState struct {
	LearnEnabled bool `json:"learnEnabled"`
	Learning map[string]nLearningSlot `json:"learning"`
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
		return normalizeBreakSet(d.Breaks, dur, false, st)
	}
	return normalizeBreakSet(st.Breaks, dur, true, st)
}

// learnedBreakAt mirrors engine.js blendSlot.
func learnedBreakAt(st nState, id string, templateAt float64) float64 {
	if !st.LearnEnabled || st.Learning == nil { return templateAt }
	values := make([]float64, 0, len(st.Learning[id].Samples))
	for _, sample := range st.Learning[id].Samples {
		if sample.At >= 0 && sample.At <= 100 { values = append(values, sample.At) }
	}
	if len(values) == 0 { return templateAt }
	med := medianFloat(values)
	weight := math.Min(.9, float64(len(values))/6)
	if quantileFloat(values, .75)-quantileFloat(values, .25) > 12 { weight *= .55 }
	return math.Max(0, math.Min(100, math.Round(templateAt*(1-weight)+med*weight)))
}

func medianFloat(values []float64) float64 {
	sorted := append([]float64(nil), values...)
	sort.Float64s(sorted)
	mid := len(sorted)/2
	if len(sorted)%2 == 1 { return sorted[mid] }
	return (sorted[mid-1]+sorted[mid])/2
}

func quantileFloat(values []float64, p float64) float64 {
	sorted := append([]float64(nil), values...)
	sort.Float64s(sorted)
	if len(sorted) == 0 { return 0 }
	idx := float64(len(sorted)-1)*p
	lo, hi := int(math.Floor(idx)), int(math.Ceil(idx))
	if lo == hi { return sorted[lo] }
	return sorted[lo]+(sorted[hi]-sorted[lo])*(idx-float64(lo))
}

// normalizeBreakSet keeps the same v1.0.3 percentage positions while enforcing
// the fixed-break contract: three 10-minute breaks and one 30-minute lunch.
func normalizeBreakSet(in []nBreak, dur int, fromPercent bool, st nState) []nBreak {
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
		templateAt := slot.At
		if index >= 0 {
			used[index] = true
			source := in[index]
			if source.ID != "" { item.ID = source.ID }
			if fromPercent { templateAt = source.At } else { item.Offset = source.Offset }
		}
		item.At = learnedBreakAt(st, item.ID, templateAt)
		if fromPercent || index < 0 {
			item.Offset = int(math.Round(item.At / 100 * float64(dur)))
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
