package main

import "testing"

func TestVersionNewer(t *testing.T) {
	if !versionNewer("1.6", "1.5") {
		t.Fatal("1.6 should be newer than 1.5")
	}
	if versionNewer("1.4", "1.5") {
		t.Fatal("1.4 is not newer")
	}
	if versionNewer("1.5", "1.5") {
		t.Fatal("same")
	}
	if !versionNewer("1.5.1", "1.5") {
		t.Fatal("patch")
	}
}
