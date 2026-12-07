package main

import "testing"

func TestVersionNewer(t *testing.T) {
	if !versionNewer("1.6", "1.5") {
		t.Fatal("1.6 should be newer than 1.5")
	}
	if versionNewer("1.4g", "1.5") {
		t.Fatal("1.4g is not newer than 1.5")
	}
	if versionNewer("1.5", "1.5") {
		t.Fatal("same version")
	}
	if !versionNewer("1.5.1", "1.5") {
		t.Fatal("patch")
	}
}
