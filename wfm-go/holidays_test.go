package main

import (
	"encoding/json"
	"testing"
)

func TestEmbeddedRussianProductionCalendar(t *testing.T) {
	raw, err := webRoot.ReadFile("web/holidays-ru.json")
	if err != nil {
		t.Fatalf("embedded calendar is missing: %v", err)
	}
	var calendar struct {
		SourceLicense string `json:"sourceLicense"`
		DataYears []string `json:"dataYears"`
		Years map[string]struct {
			Holidays []struct {
				Month int `json:"month"`
				Day int `json:"day"`
				Name string `json:"name"`
			} `json:"holidays"`
			Transferred []struct {
				Month int `json:"month"`
				Day int `json:"day"`
			} `json:"transferredHolidays"`
			Working []struct {
				Month int `json:"month"`
				Day int `json:"day"`
			} `json:"workingHolidays"`
			Short []struct {
				Month int `json:"month"`
				Day int `json:"day"`
			} `json:"shortDays"`
		} `json:"years"`
	}
	if err := json.Unmarshal(raw, &calendar); err != nil {
		t.Fatalf("embedded calendar JSON is invalid: %v", err)
	}
	if calendar.SourceLicense != "MIT" {
		t.Fatalf("expected MIT source license, got %q", calendar.SourceLicense)
	}
	for _, year := range []string{"2023", "2024", "2025", "2026", "2027"} {
		data, ok := calendar.Years[year]
		if !ok {
			t.Errorf("missing calendar year %s", year)
			continue
		}
		if len(data.Holidays) == 0 {
			t.Errorf("year %s has no public holidays", year)
		}
		for _, entry := range data.Holidays {
			if entry.Month < 0 || entry.Month > 11 || entry.Day < 1 || entry.Day > 31 || entry.Name == "" {
				t.Errorf("invalid public holiday in %s: %+v", year, entry)
			}
		}
	}
	if len(calendar.Years["2026"].Transferred) == 0 || len(calendar.Years["2027"].Short) == 0 {
		t.Fatal("transfer or shortened-day data is missing")
	}
}
