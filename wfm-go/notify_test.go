package main

import (
	"reflect"
	"testing"
)

func TestNormalizeBreakSetKeepsFixedDurations(t *testing.T) {
	input := []nBreak{
		{ID: "b1", Kind: "rest", At: 16, Minutes: 25},
		{ID: "lunch", Kind: "lunch", At: 50, Minutes: 90},
		{ID: "b2", Kind: "rest", At: 75, Minutes: 15},
		{ID: "b3", Kind: "rest", At: 90, Minutes: 5},
		{ID: "extra", Kind: "rest", At: 95, Minutes: 60},
	}

	got := normalizeBreakSet(input, 720, true, nState{})
	if len(got) != 4 {
		t.Fatalf("expected 4 breaks, got %d", len(got))
	}
	minutes := make([]int, len(got))
	for i, item := range got {
		minutes[i] = item.Minutes
	}
	if want := []int{10, 30, 10, 10}; !reflect.DeepEqual(minutes, want) {
		t.Fatalf("expected durations %v, got %v", want, minutes)
	}
}

func TestPlannedBreaksNormalizesSavedOverrides(t *testing.T) {
	st := nState{
		Start:  "09:00",
		End:    "21:00",
		Anchor: "2026-12-31",
		Days: map[string]nDay{
			"2026-12-31": {
				Breaks: []nBreak{
					{ID: "b1", Kind: "rest", Offset: 100, Minutes: 40},
					{ID: "lunch", Kind: "lunch", Offset: 300, Minutes: 80},
					{ID: "b2", Kind: "rest", Offset: 500, Minutes: 20},
					{ID: "b3", Kind: "rest", Offset: 650, Minutes: 50},
					{ID: "extra", Kind: "rest", Offset: 700, Minutes: 10},
				},
			},
		},
	}

	got := plannedBreaks(st, "2026-12-31", 720)
	if len(got) != 4 {
		t.Fatalf("expected 4 breaks, got %d", len(got))
	}
	minutes := make([]int, len(got))
	for i, item := range got {
		minutes[i] = item.Minutes
	}
	if want := []int{10, 30, 10, 10}; !reflect.DeepEqual(minutes, want) {
		t.Fatalf("expected durations %v, got %v", want, minutes)
	}
}


func TestPlannedBreaksUseLearningLikeCalendar(t *testing.T) {
	st := nState{
		LearnEnabled: true,
		Breaks: []nBreak{
			{ID: "b1", At: 16, Kind: "rest"},
			{ID: "lunch", At: 50, Kind: "lunch"},
			{ID: "b2", At: 75, Kind: "rest"},
			{ID: "b3", At: 90, Kind: "rest"},
		},
		Learning: map[string]nLearningSlot{
			"b1": {Samples: []nLearningSample{{At: 40}, {At: 40}, {At: 40}, {At: 40}, {At: 40}, {At: 40}}},
		},
	}
	got := plannedBreaks(st, "2026-12-31", 720)
	if len(got) != 4 { t.Fatalf("expected 4 breaks, got %d", len(got)) }
	if got[0].ID != "b1" || got[0].Offset != 274 {
		t.Fatalf("learned break mismatch: first break = %+v, want b1 at offset 274", got[0])
	}
}

func TestLearningDisabledKeepsTemplatePosition(t *testing.T) {
	st := nState{
		LearnEnabled: false,
		Breaks: []nBreak{{ID:"b1",At:16,Kind:"rest"}},
		Learning: map[string]nLearningSlot{
			"b1": {Samples: []nLearningSample{{At:40},{At:40},{At:40},{At:40},{At:40},{At:40}}},
		},
	}
	got := plannedBreaks(st, "2026-12-31", 720)
	if got[0].Offset != 115 {
		t.Fatalf("learning disabled should keep 16%% template: got %d, want 115", got[0].Offset)
	}
}
