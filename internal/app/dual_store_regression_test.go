package app_test

import (
	"context"
	"errors"
	"fmt"
	"testing"

	"github.com/xswt442-cmd/regyre/internal/app"
)

func TestDualStoreRejectsNULInPersistedText(t *testing.T) {
	for _, backend := range dualBackends(t) {
		t.Run(backend.name, func(t *testing.T) {
			service, closeDB := backend.open(t)
			defer closeDB()

			_, err := service.CreateBook(context.Background(), "Invalid\x00title", "")
			if !errors.Is(err, app.ErrInvalid) {
				t.Fatalf("CreateBook error = %v, want ErrInvalid", err)
			}

			ctx := context.Background()
			book, err := service.CreateBook(ctx, "NUL validation", "")
			if err != nil {
				t.Fatal(err)
			}
			branches, err := service.ListBranches(ctx, book.ID)
			if err != nil {
				t.Fatal(err)
			}
			baseline := branches[0]
			eventA, err := service.Append(ctx, book.ID, baseline.ID, app.AppendInput{
				ExpectedRevision: 1,
				OperationID:      "valid-a",
				Event: app.EventInput{
					Title: "Valid A",
					Body:  "Valid A body",
					Sources: []app.Source{{
						Label: "Valid source",
						URL:   "https://example.test/source",
					}},
				},
			})
			if err != nil {
				t.Fatal(err)
			}
			if _, err := service.Fork(ctx, book.ID, baseline.ID, app.ForkInput{
				Name:       "Valid child",
				Hypothesis: "Valid hypothesis",
				EventID:    eventA.Event.ID,
			}); err != nil {
				t.Fatal(err)
			}
			if _, err := service.AppendBatch(ctx, book.ID, baseline.ID, app.BatchInput{
				ExpectedRevision: 1,
				OperationID:      "valid-batch",
				ExpectedHeadID:   &eventA.Event.ID,
				Events: []app.BatchEvent{{
					Key: "b",
					EventInput: app.EventInput{
						Title: "Valid B",
						Body:  "Valid B body",
					},
				}},
				Causality: []app.CausalInput{{
					Source:      app.EventRef{EventID: eventA.Event.ID},
					TargetKey:   "b",
					Explanation: "Valid causality",
				}},
			}); err != nil {
				t.Fatal(err)
			}
			history, err := service.ReadBranch(ctx, book.ID, baseline.ID)
			if err != nil {
				t.Fatal(err)
			}
			archive, err := service.ExportBook(ctx, book.ID)
			if err != nil {
				t.Fatal(err)
			}

			validEvent := app.EventInput{Title: "Valid", Body: "Valid body"}
			cases := []struct {
				name string
				call func() error
			}{
				{
					name: "book description",
					call: func() error {
						_, err := service.CreateBook(ctx, "Invalid description", "bad\x00description")
						return err
					},
				},
				{
					name: "book update description",
					call: func() error {
						_, err := service.UpdateBook(ctx, book.ID, app.BookEdit{
							Title:            book.Title,
							Description:      "bad\x00description",
							ExpectedRevision: 1,
						})
						return err
					},
				},
				{
					name: "append operation ID",
					call: func() error {
						_, err := service.Append(ctx, book.ID, baseline.ID, app.AppendInput{
							ExpectedRevision: 1,
							OperationID:      "bad\x00operation",
							ExpectedHeadID:   history.Branch.HeadEventID,
							Event:            validEvent,
						})
						return err
					},
				},
				{
					name: "append event title",
					call: func() error {
						_, err := service.Append(ctx, book.ID, baseline.ID, app.AppendInput{
							ExpectedRevision: 1,
							OperationID:      "invalid-event-title",
							ExpectedHeadID:   history.Branch.HeadEventID,
							Event:            app.EventInput{Title: "bad\x00title", Body: "Valid body"},
						})
						return err
					},
				},
				{
					name: "append event body",
					call: func() error {
						_, err := service.Append(ctx, book.ID, baseline.ID, app.AppendInput{
							ExpectedRevision: 1,
							OperationID:      "invalid-event-body",
							ExpectedHeadID:   history.Branch.HeadEventID,
							Event:            app.EventInput{Title: "Valid", Body: "bad\x00body"},
						})
						return err
					},
				},
				{
					name: "append event display time",
					call: func() error {
						_, err := service.Append(ctx, book.ID, baseline.ID, app.AppendInput{
							ExpectedRevision: 1,
							OperationID:      "invalid-display-time",
							ExpectedHeadID:   history.Branch.HeadEventID,
							Event: app.EventInput{
								Title:       "Valid",
								Body:        "Valid body",
								DisplayTime: "bad\x00time",
							},
						})
						return err
					},
				},
				{
					name: "append source label",
					call: func() error {
						_, err := service.Append(ctx, book.ID, baseline.ID, app.AppendInput{
							ExpectedRevision: 1,
							OperationID:      "invalid-source-label",
							ExpectedHeadID:   history.Branch.HeadEventID,
							Event: app.EventInput{
								Title:   "Valid",
								Body:    "Valid body",
								Sources: []app.Source{{Label: "bad\x00label"}},
							},
						})
						return err
					},
				},
				{
					name: "batch event key",
					call: func() error {
						_, err := service.AppendBatch(ctx, book.ID, baseline.ID, app.BatchInput{
							ExpectedRevision: 1,
							OperationID:      "invalid-batch-key",
							ExpectedHeadID:   history.Branch.HeadEventID,
							Events: []app.BatchEvent{{
								Key:        "bad\x00key",
								EventInput: validEvent,
							}},
						})
						return err
					},
				},
				{
					name: "batch causality target key",
					call: func() error {
						_, err := service.AppendBatch(ctx, book.ID, baseline.ID, app.BatchInput{
							ExpectedRevision: 1,
							OperationID:      "invalid-target-key",
							ExpectedHeadID:   history.Branch.HeadEventID,
							Events: []app.BatchEvent{{
								Key:        "valid",
								EventInput: validEvent,
							}},
							Causality: []app.CausalInput{{
								Source:      app.EventRef{EventID: eventA.Event.ID},
								TargetKey:   "bad\x00target",
								Explanation: "Valid causality",
							}},
						})
						return err
					},
				},
				{
					name: "batch causality source key",
					call: func() error {
						_, err := service.AppendBatch(ctx, book.ID, baseline.ID, app.BatchInput{
							ExpectedRevision: 1,
							OperationID:      "invalid-source-key",
							ExpectedHeadID:   history.Branch.HeadEventID,
							Events: []app.BatchEvent{
								{Key: "first", EventInput: validEvent},
								{Key: "second", EventInput: validEvent},
							},
							Causality: []app.CausalInput{{
								Source:      app.EventRef{Key: "bad\x00source"},
								TargetKey:   "second",
								Explanation: "Valid causality",
							}},
						})
						return err
					},
				},
				{
					name: "batch causality explanation",
					call: func() error {
						_, err := service.AppendBatch(ctx, book.ID, baseline.ID, app.BatchInput{
							ExpectedRevision: 1,
							OperationID:      "invalid-explanation",
							ExpectedHeadID:   history.Branch.HeadEventID,
							Events: []app.BatchEvent{{
								Key:        "valid",
								EventInput: validEvent,
							}},
							Causality: []app.CausalInput{{
								Source:      app.EventRef{EventID: eventA.Event.ID},
								TargetKey:   "valid",
								Explanation: "bad\x00explanation",
							}},
						})
						return err
					},
				},
				{
					name: "fork name",
					call: func() error {
						_, err := service.Fork(ctx, book.ID, baseline.ID, app.ForkInput{
							Name:       "bad\x00name",
							Hypothesis: "Valid hypothesis",
							EventID:    eventA.Event.ID,
						})
						return err
					},
				},
				{
					name: "fork hypothesis",
					call: func() error {
						_, err := service.Fork(ctx, book.ID, baseline.ID, app.ForkInput{
							Name:       "Valid name",
							Hypothesis: "bad\x00hypothesis",
							EventID:    eventA.Event.ID,
						})
						return err
					},
				},
				{
					name: "branch update name",
					call: func() error {
						_, err := service.UpdateBranch(ctx, book.ID, baseline.ID, app.BranchEdit{
							Name:             "bad\x00name",
							ExpectedRevision: 1,
							ExpectedHeadID:   history.Branch.HeadEventID,
						})
						return err
					},
				},
				{
					name: "branch update hypothesis",
					call: func() error {
						_, err := service.UpdateBranch(ctx, book.ID, baseline.ID, app.BranchEdit{
							Name:             baseline.Name,
							Hypothesis:       "bad\x00hypothesis",
							ExpectedRevision: 1,
							ExpectedHeadID:   history.Branch.HeadEventID,
						})
						return err
					},
				},
				{
					name: "event update body",
					call: func() error {
						_, err := service.UpdateEvent(ctx, book.ID, baseline.ID, eventA.Event.ID, app.EventEdit{
							Event: app.EventInput{
								Title: "Valid",
								Body:  "bad\x00body",
							},
							ExpectedRevision: 1,
							ExpectedHeadID:   history.Branch.HeadEventID,
						})
						return err
					},
				},
			}

			archiveCases := []struct {
				name   string
				mutate func(*app.BookArchive)
			}{
				{
					name: "archive book description",
					mutate: func(archive *app.BookArchive) {
						archive.Book.Description = "bad\x00description"
					},
				},
				{
					name: "archive branch name",
					mutate: func(archive *app.BookArchive) {
						archive.Branches[0].Name = "bad\x00name"
					},
				},
				{
					name: "archive branch hypothesis",
					mutate: func(archive *app.BookArchive) {
						archive.Branches[1].Hypothesis = "bad\x00hypothesis"
					},
				},
				{
					name: "archive event body",
					mutate: func(archive *app.BookArchive) {
						archive.Events[0].Body = "bad\x00body"
					},
				},
				{
					name: "archive source label",
					mutate: func(archive *app.BookArchive) {
						archive.Events[0].Sources[0].Label = "bad\x00label"
					},
				},
				{
					name: "archive causal explanation",
					mutate: func(archive *app.BookArchive) {
						archive.CausalEdges[0].Explanation = "bad\x00explanation"
					},
				},
			}
			for _, testCase := range archiveCases {
				invalidArchive := cloneBookArchive(t, archive)
				testCase.mutate(&invalidArchive)
				cases = append(cases, struct {
					name string
					call func() error
				}{
					name: testCase.name,
					call: func() error {
						_, err := service.ImportBook(ctx, invalidArchive)
						return err
					},
				})
			}

			for index, testCase := range cases {
				t.Run(fmt.Sprintf("%02d_%s", index, testCase.name), func(t *testing.T) {
					if err := testCase.call(); !errors.Is(err, app.ErrInvalid) {
						t.Fatalf("error = %v, want ErrInvalid", err)
					}
				})
			}
		})
	}
}
