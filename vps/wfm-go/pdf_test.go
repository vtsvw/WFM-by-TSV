package main

import (
	"os"
	"testing"
)

func TestPDF(t *testing.T) {
	b, err := cyrPDF([]string{"WFM by TSV", "Аналитика март 2026", "Смен: 15", "На руки: 69600"})
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile("/tmp/wfm.pdf", b, 0644); err != nil {
		t.Fatal(err)
	}
	if len(b) < 1000 {
		t.Fatal("small", len(b))
	}
}
