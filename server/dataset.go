package main

// Dataset integrity checks for cultural_dimensions.json.
//
// The dimension values are acknowledged approximations (see the README), so
// this file does not try to validate them against published research. It
// enforces the properties the *app* depends on regardless of how the numbers
// were sourced:
//
//   - well-formedness (ISO-shaped codes, names present, values in range), and
//   - distinguishability: two countries must not share an identical vector.
//
// The second one matters because an identical vector is not a precision
// caveat, it is a visibly wrong answer. Two countries with the same eight
// values sit at cultural distance 0.0 from each other, so picking one as home
// reports the other as "basically home" — indistinguishable from the user's own
// country. Cultural distance is the app's headline number; it must not be able
// to say that two different countries are the same place.
//
// Well-formedness is fatal at startup. Duplicates are reported but not fatal,
// because the data set ships with a known backlog of them (see
// knownDuplicateGroups) and taking a running service down over a pre-existing
// data defect helps nobody. The ratchet lives in the tests instead: any
// duplicate group *not* on the known list fails dataset_test.go, so the backlog
// can only shrink.

import (
	"fmt"
	"sort"
)

// knownDuplicateGroups is the accepted backlog of country groups that share an
// identical eight-dimension vector. It is a ratchet, not a permanent exemption:
// TestNoNewDuplicateVectors fails if a group appears that is not listed here,
// and also fails if a listed group is no longer duplicated — so fixing one
// forces its removal and the list can only get shorter.
//
// Every group here needs real per-country dimension values to resolve. That is
// a data-sourcing task, not a code change: inventing numbers to break the tie
// would reproduce exactly the problem the check exists to catch. Groups whose
// members have published Hofstede scores (Malaysia, the Philippines, Vietnam,
// Egypt, Trinidad & Tobago, Jordan) are the tractable ones; the microstates and
// small island states have no survey coverage in either source and may be
// better dropped from the data set than estimated.
//
// Resolved so far:
//   - GB/US — separated using published Hofstede scores for the six Hofstede
//     dimensions. The two are not close on that model (LTO 51 vs 26, UAI 35 vs
//     46, IDV 89 vs 91), and collapsing them meant a US-based user was told the
//     United Kingdom sat at cultural distance 0.0. The two WVS-derived columns
//     (sec/exp) are the project's own rescaling rather than published figures,
//     so they were left untouched; the Hofstede columns alone separate the pair.
var knownDuplicateGroups = [][]string{
	{"AD", "VA"},       // Andorra, Vatican City
	{"BJ", "UG"},       // Benin, Uganda
	{"BS", "TT"},       // Bahamas, Trinidad & Tobago
	{"DO", "VC"},       // Dominican Republic, St. Vincent & Grenadines
	{"EG", "TN"},       // Egypt, Tunisia
	{"GW", "TG"},       // Guinea-Bissau, Togo
	{"GY", "VE"},       // Guyana, Venezuela
	{"JO", "YE"},       // Jordan, Yemen
	{"LS", "TZ", "ZM"}, // Lesotho, Tanzania, Zambia
	{"LY", "SY"},       // Libya, Syria
	{"MY", "TL"},       // Malaysia, Timor-Leste
	{"PH", "VN"},       // Philippines, Vietnam
	{"SB", "TO", "WS"}, // Solomon Islands, Tonga, Samoa
	{"SZ", "ZW"},       // Eswatini, Zimbabwe
	{"TV", "VU"},       // Tuvalu, Vanuatu
}

// duplicateVectorGroups returns every group of two or more country codes that
// share an identical dimension vector. Groups and the codes within them are
// sorted, so the result is stable and directly comparable to
// knownDuplicateGroups.
func duplicateVectorGroups(countries map[string]Dimensions) [][]string {
	byVector := make(map[[numDimensions]float64][]string, len(countries))
	for code, d := range countries {
		v := d.vector()
		byVector[v] = append(byVector[v], code)
	}
	groups := make([][]string, 0, 8)
	for _, codes := range byVector {
		if len(codes) < 2 {
			continue
		}
		sort.Strings(codes)
		groups = append(groups, codes)
	}
	sort.Slice(groups, func(i, j int) bool { return groups[i][0] < groups[j][0] })
	return groups
}

// validateDataset checks the properties the app depends on. Violations that
// would make the app serve nonsense are returned as errors (fatal at startup);
// the duplicate-vector backlog is returned separately as warnings, since it is
// a known data-sourcing gap rather than a code defect.
func validateDataset(countries map[string]Dimensions) (errs []error, warnings []string) {
	if len(countries) == 0 {
		return []error{fmt.Errorf("data set is empty")}, nil
	}

	// Well-formedness. A bad code or an out-of-range value silently corrupts
	// every distance that touches it, so these are hard errors.
	names := make(map[string]string, len(countries))
	codes := make([]string, 0, len(countries))
	for code := range countries {
		codes = append(codes, code)
	}
	sort.Strings(codes)
	for _, code := range codes {
		d := countries[code]
		if len(code) != 2 || code != upperASCII(code) {
			errs = append(errs, fmt.Errorf("%q: code must be two uppercase ASCII letters", code))
		}
		if d.Country == "" {
			errs = append(errs, fmt.Errorf("%s: missing country name", code))
		}
		if prev, dup := names[d.Country]; dup {
			errs = append(errs, fmt.Errorf("%s and %s share the country name %q", prev, code, d.Country))
		} else if d.Country != "" {
			names[d.Country] = code
		}
		for i, v := range d.vector() {
			if v < 0 || v > maxDimValue {
				errs = append(errs, fmt.Errorf("%s: %s = %.0f is outside 0..%.0f",
					code, dimensionNames[i], v, maxDimValue))
			}
		}
	}

	// Distinguishability. Reported, not fatal — see the file comment.
	for _, g := range duplicateVectorGroups(countries) {
		labels := make([]string, len(g))
		for i, c := range g {
			labels[i] = fmt.Sprintf("%s (%s)", c, countries[c].Country)
		}
		warnings = append(warnings, fmt.Sprintf(
			"identical cultural vector, so these read as distance 0.0 from each other: %s",
			joinComma(labels)))
	}
	return errs, warnings
}

// dimensionNames labels the dimension vector positions for error messages, in
// the same order as Dimensions.vector.
var dimensionNames = [numDimensions]string{
	"pdi", "idv", "mas", "uai", "lto", "ind", "sec", "exp",
}

func upperASCII(s string) string {
	b := []byte(s)
	for i, c := range b {
		if c >= 'a' && c <= 'z' {
			b[i] = c - 32
		}
	}
	return string(b)
}

func joinComma(parts []string) string {
	out := ""
	for i, p := range parts {
		if i > 0 {
			out += ", "
		}
		out += p
	}
	return out
}
