package app

import (
	"errors"
	"strconv"
	"testing"
)

func TestNormalizeBatchInput(t *testing.T) {
	events := make([]BatchEvent, 100)
	for index := range events {
		events[index] = BatchEvent{
			Key: "event-" + strconv.Itoa(index),
			EventInput: EventInput{
				Title: "Title",
				Body:  "Body",
			},
		}
	}

	normalized, err := normalizeBatchInput(BatchInput{
		OperationID: "operation",
		Events:      events,
	})
	if err != nil {
		t.Fatal(err)
	}
	if normalized.Causality == nil {
		t.Fatal("causality should be an empty slice")
	}

	tooMany := append(events, BatchEvent{
		Key:        "overflow",
		EventInput: EventInput{Title: "Title", Body: "Body"},
	})
	_, err = normalizeBatchInput(BatchInput{OperationID: "operation", Events: tooMany})
	if !errors.Is(err, ErrInvalid) {
		t.Fatalf("too many events error = %v, want ErrInvalid", err)
	}

	duplicate := []BatchEvent{
		{Key: "same", EventInput: EventInput{Title: "Title", Body: "Body"}},
		{Key: "same", EventInput: EventInput{Title: "Title", Body: "Body"}},
	}
	_, err = normalizeBatchInput(BatchInput{OperationID: "operation", Events: duplicate})
	if !errors.Is(err, ErrInvalid) {
		t.Fatalf("duplicate key error = %v, want ErrInvalid", err)
	}
}

func TestPlanCausalEdges(t *testing.T) {
	events := []BatchEvent{{Key: "first"}, {Key: "second"}, {Key: "third"}}
	visible := map[string]struct{}{"visible": {}}

	plans, err := planCausalEdges(events, []CausalInput{
		{
			Source:      EventRef{EventID: "visible"},
			TargetKey:   "third",
			Explanation: "visible history influenced the target",
		},
		{
			Source:      EventRef{Key: "first"},
			TargetKey:   "second",
			Explanation: "the earlier batch event influenced the next event",
		},
	}, visible)
	if err != nil {
		t.Fatal(err)
	}
	if len(plans) != 2 || plans[0].sourceEventID != "visible" || plans[1].sourceKey != "first" {
		t.Fatalf("plans = %+v", plans)
	}

	for name, causal := range map[string]CausalInput{
		"outside history": {
			Source:      EventRef{EventID: "outside"},
			TargetKey:   "third",
			Explanation: "outside",
		},
		"self": {
			Source:      EventRef{Key: "second"},
			TargetKey:   "second",
			Explanation: "self",
		},
		"reverse": {
			Source:      EventRef{Key: "third"},
			TargetKey:   "first",
			Explanation: "reverse",
		},
		"duplicate": {
			Source:      EventRef{Key: "first"},
			TargetKey:   "second",
			Explanation: "duplicate",
		},
	} {
		t.Run(name, func(t *testing.T) {
			causality := []CausalInput{causal}
			if name == "duplicate" {
				first := causal
				first.Explanation = "first"
				causality = []CausalInput{first, causal}
			}
			_, err := planCausalEdges(events, causality, visible)
			want := ErrInvalid
			if name == "outside history" {
				want = ErrOutsideHistory
			}
			if !errors.Is(err, want) {
				t.Fatalf("error = %v, want %v", err, want)
			}
		})
	}
}
