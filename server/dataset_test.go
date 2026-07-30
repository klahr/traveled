package main

import (
	"encoding/json"
	"math"
	"sort"
	"strings"
	"testing"
)

// loadDataset reads the embedded data set the server actually ships, so these
// tests exercise the real file rather than a fixture that could drift from it.
func loadDataset(t *testing.T) map[string]Dimensions {
	t.Helper()
	raw, err := embeddedData.ReadFile(dataFile)
	if err != nil {
		t.Fatalf("reading embedded %s: %v", dataFile, err)
	}
	var countries map[string]Dimensions
	if err := json.Unmarshal(raw, &countries); err != nil {
		t.Fatalf("parsing %s: %v", dataFile, err)
	}
	if len(countries) == 0 {
		t.Fatalf("%s contained no countries", dataFile)
	}
	return countries
}

func key(codes []string) string { return strings.Join(codes, "+") }

// TestNoNewDuplicateVectors is the ratchet described in dataset.go. Two
// countries sharing an identical vector sit at cultural distance 0.0 from each
// other, so choosing one as home reports the other as indistinguishable from
// the user's own country. The known backlog is grandfathered; anything new
// fails, and fixing a listed group forces it off the list.
func TestNoNewDuplicateVectors(t *testing.T) {
	countries := loadDataset(t)

	known := make(map[string]bool, len(knownDuplicateGroups))
	for _, g := range knownDuplicateGroups {
		sorted := append([]string(nil), g...)
		sort.Strings(sorted)
		known[key(sorted)] = true
	}

	found := make(map[string]bool)
	for _, g := range duplicateVectorGroups(countries) {
		found[key(g)] = true
		if !known[key(g)] {
			labels := make([]string, len(g))
			for i, c := range g {
				labels[i] = c + " (" + countries[c].Country + ")"
			}
			t.Errorf("new duplicate cultural vector: %s\n"+
				"  These countries would read as cultural distance 0.0 from each other.\n"+
				"  Give them distinct dimension values from a real source — do not\n"+
				"  perturb the numbers to break the tie.", strings.Join(labels, ", "))
		}
	}

	// Keep the ratchet honest: a group that is no longer duplicated must be
	// removed from knownDuplicateGroups, or the list silently rots into a
	// permanent exemption list.
	for k := range known {
		if !found[k] {
			t.Errorf("knownDuplicateGroups lists %q but it is no longer duplicated — "+
				"remove it from the list in dataset.go", k)
		}
	}

	t.Logf("%d duplicate-vector group(s) outstanding, all known", len(found))
}

// TestDatasetIsWellFormed asserts the properties that are fatal at startup, so
// a bad edit is caught by `go test` before it reaches a deploy.
func TestDatasetIsWellFormed(t *testing.T) {
	errs, _ := validateDataset(loadDataset(t))
	for _, err := range errs {
		t.Errorf("%v", err)
	}
}

// TestDefaultHomeExists guards the one country code the server hard-requires.
func TestDefaultHomeExists(t *testing.T) {
	if _, ok := loadDataset(t)[defaultHome]; !ok {
		t.Fatalf("default home %q is missing from the data set", defaultHome)
	}
}

// TestGBAndUSAreDistinct pins the specific fix made in dataset.go's "Resolved
// so far" note, so the collapse can't silently return. It asserts the property
// that actually matters (a US-based user must not be told the UK is home) rather
// than the exact values, which are data and may legitimately be re-sourced.
func TestGBAndUSAreDistinct(t *testing.T) {
	countries := loadDataset(t)
	gb, us := countries["GB"], countries["US"]
	d := euclid(gb.vector(), us.vector())
	if d == 0 {
		t.Fatalf("GB and US share an identical cultural vector; a US-based user " +
			"would see the United Kingdom at cultural distance 0.0")
	}
	t.Logf("GB..US raw distance %.2f", d)
}

// ── Distance and normalization math ──────────────────────────────────────

func TestEuclidMatchesHandComputedDistance(t *testing.T) {
	// 3-4-5 triangle padded with zeros: an independent check that euclid sums
	// squares over all eight positions rather than a subset.
	a := [numDimensions]float64{0, 0, 0, 0, 0, 0, 0, 0}
	b := [numDimensions]float64{3, 4, 0, 0, 0, 0, 0, 0}
	if got := euclid(a, b); math.Abs(got-5) > 1e-12 {
		t.Errorf("euclid = %v, want 5", got)
	}
	if got := euclid(a, a); got != 0 {
		t.Errorf("euclid(a, a) = %v, want 0", got)
	}
	// Symmetry.
	if euclid(a, b) != euclid(b, a) {
		t.Error("euclid is not symmetric")
	}
}

// TestMaxPairwiseDistanceIsTheActualMaximum re-derives the normalizer by brute
// force over the shipped data and checks the function agrees. This is the value
// the entire 0..100 CD scale is divided by, so it is worth an independent check.
func TestMaxPairwiseDistanceIsTheActualMaximum(t *testing.T) {
	countries := loadDataset(t)
	got := maxPairwiseDistance(countries)

	codes := make([]string, 0, len(countries))
	for c := range countries {
		codes = append(codes, c)
	}
	sort.Strings(codes)
	var want float64
	var wi, wj string
	for i := 0; i < len(codes); i++ {
		for j := i + 1; j < len(codes); j++ {
			if d := euclid(countries[codes[i]].vector(), countries[codes[j]].vector()); d > want {
				want, wi, wj = d, codes[i], codes[j]
			}
		}
	}
	if math.Abs(got-want) > 1e-9 {
		t.Errorf("maxPairwiseDistance = %v, want %v", got, want)
	}
	if got <= 0 {
		t.Fatal("maxPairwiseDistance must be positive; it is a divisor")
	}
	t.Logf("normalizer %.4f, set by %s..%s", got, wi, wj)
}

// TestNormalizedCDSpansZeroToOneHundred checks the contract the UI and the
// README both state: home reads 0, the most dissimilar pair on record reads
// exactly 100, and nothing exceeds 100.
func TestNormalizedCDSpansZeroToOneHundred(t *testing.T) {
	countries := loadDataset(t)
	srv := &server{
		countries:   countries,
		maxDistance: maxPairwiseDistance(countries),
		centroid:    culturalCentroid(countries),
	}

	if got := srv.normalizedCD(0); got != 0 {
		t.Errorf("normalizedCD(0) = %v, want 0", got)
	}
	if got := srv.normalizedCD(srv.maxDistance); got != 100 {
		t.Errorf("normalizedCD(maxDistance) = %v, want 100", got)
	}

	// No pair may exceed 100, from any home. maxDistance is the maximum over
	// all pairs, so this holds by construction — assert it anyway, because a
	// future change to the normalizer (e.g. a quantile) would break it silently
	// and the client clamps CD to 100 without complaint.
	for home, h := range countries {
		for code, c := range countries {
			if cd := srv.normalizedCD(euclid(h.vector(), c.vector())); cd < 0 || cd > 100 {
				t.Fatalf("CD from %s to %s = %v, outside 0..100", home, code, cd)
			}
		}
	}
}

// TestCentroidIsTheMeanProfile checks the synthetic CENTROID home, which is what
// makes head-to-head Compare home-independent.
func TestCentroidIsTheMeanProfile(t *testing.T) {
	countries := loadDataset(t)
	c := culturalCentroid(countries)
	n := float64(len(countries))
	for i := 0; i < numDimensions; i++ {
		var sum float64
		for _, d := range countries {
			sum += d.vector()[i]
		}
		if math.Abs(c[i]-sum/n) > 1e-9 {
			t.Errorf("centroid[%s] = %v, want %v", dimensionNames[i], c[i], sum/n)
		}
		if c[i] < 0 || c[i] > maxDimValue {
			t.Errorf("centroid[%s] = %v is outside 0..%v", dimensionNames[i], c[i], maxDimValue)
		}
	}
}

// TestCentroidIsMoreCentralThanAnyRealHome is the property that justifies using
// the centroid as the neutral basis for Compare: no real country is a more
// even-handed vantage point than the mean profile.
func TestCentroidIsMoreCentralThanAnyRealHome(t *testing.T) {
	countries := loadDataset(t)
	centroid := culturalCentroid(countries)

	meanDist := func(from [numDimensions]float64) float64 {
		var sum float64
		for _, d := range countries {
			sum += euclid(from, d.vector())
		}
		return sum / float64(len(countries))
	}

	centroidMean := meanDist(centroid)
	for code, d := range countries {
		if m := meanDist(d.vector()); m < centroidMean {
			t.Errorf("%s has mean distance %.2f, below the centroid's %.2f", code, m, centroidMean)
		}
	}
	t.Logf("centroid mean distance to all countries: %.2f", centroidMean)
}
