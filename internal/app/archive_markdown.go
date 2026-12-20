package app

import (
	"fmt"
	"strings"
)

func sanitizeMarkdownLine(value string) string {
	replaced := strings.NewReplacer("\r\n", " ", "\r", " ", "\n", " ").Replace(value)
	return strings.TrimSpace(replaced)
}

func escapeMarkdownLinkLabel(label string) string {
	clean := sanitizeMarkdownLine(label)
	return strings.NewReplacer(`\`, `\\`, `[`, `\[`, `]`, `\]`).Replace(clean)
}

func formatMarkdownLinkURL(raw string) string {
	clean := sanitizeMarkdownLine(raw)
	return strings.NewReplacer(
		`\`, `%5C`,
		" ", "%20",
		"\t", "%09",
		"<", "%3C",
		">", "%3E",
		`"`, "%22",
		"(", `\(`,
		")", `\)`,
	).Replace(clean)
}

func shortEventID(id string) string {
	if len(id) <= 8 {
		return id
	}
	return id[:8]
}

func (archive BookArchive) Markdown() string {
	var output strings.Builder
	fmt.Fprintf(&output, "# %s\n\n", sanitizeMarkdownLine(archive.Book.Title))
	if archive.Book.Description != "" {
		fmt.Fprintf(&output, "%s\n\n", archive.Book.Description)
	}
	fmt.Fprintf(&output, "## 史书信息\n\n")
	fmt.Fprintf(&output, "- 格式版本：`%s`\n", archive.FormatVersion)
	fmt.Fprintf(&output, "- 史书 ID：`%s`\n", archive.Book.ID)
	fmt.Fprintf(&output, "- 可见性：`%s`\n", archive.Book.Visibility)
	fmt.Fprintf(&output, "- 基线分支 ID：`%s`\n\n", archive.Book.BaselineBranchID)

	branchByID := make(map[string]Branch, len(archive.Branches))
	eventByID := make(map[string]Event, len(archive.Events))
	eventsByBranch := make(map[string][]Event, len(archive.Branches))
	for _, branch := range archive.Branches {
		branchByID[branch.ID] = branch
	}
	for _, event := range archive.Events {
		eventByID[event.ID] = event
		eventsByBranch[event.BranchID] = append(eventsByBranch[event.BranchID], event)
	}

	for _, branch := range archive.Branches {
		if !branch.Baseline {
			continue
		}
		writeArchiveBranch(&output, branch, branchByID, eventByID, eventsByBranch[branch.ID])
	}
	for _, branch := range archive.Branches {
		if branch.Baseline {
			continue
		}
		writeArchiveBranch(&output, branch, branchByID, eventByID, eventsByBranch[branch.ID])
	}

	output.WriteString("## 显式因果\n\n")
	if len(archive.CausalEdges) == 0 {
		output.WriteString("_无显式因果边。_\n\n")
	} else {
		for _, edge := range archive.CausalEdges {
			source, hasSource := eventByID[edge.SourceEventID]
			sourceTitle := edge.SourceEventID
			sourceID := edge.SourceEventID
			if hasSource {
				sourceTitle = source.Title
				sourceID = source.ID
			}
			target, hasTarget := eventByID[edge.TargetEventID]
			targetTitle := edge.TargetEventID
			targetID := edge.TargetEventID
			if hasTarget {
				targetTitle = target.Title
				targetID = target.ID
			}
			fmt.Fprintf(
				&output,
				"- **%s** (`%s`) → **%s** (`%s`)：%s\n",
				sanitizeMarkdownLine(sourceTitle),
				sourceID,
				sanitizeMarkdownLine(targetTitle),
				targetID,
				sanitizeMarkdownLine(edge.Explanation),
			)
		}
		output.WriteString("\n")
	}

	output.WriteString("## 资料来源\n\n")
	sourceTitleCounts := make(map[string]int, len(archive.Events))
	for _, event := range archive.Events {
		if len(event.Sources) == 0 {
			continue
		}
		sourceTitleCounts[sanitizeMarkdownLine(event.Title)]++
	}
	wroteSources := false
	for _, event := range archive.Events {
		if len(event.Sources) == 0 {
			continue
		}
		wroteSources = true
		headingTitle := sanitizeMarkdownLine(event.Title)
		if sourceTitleCounts[headingTitle] > 1 {
			fmt.Fprintf(&output, "### %s (`%s`)\n\n", headingTitle, shortEventID(event.ID))
		} else {
			fmt.Fprintf(&output, "### %s\n\n", headingTitle)
		}
		for _, source := range event.Sources {
			if source.URL == "" {
				fmt.Fprintf(&output, "- %s\n", sanitizeMarkdownLine(source.Label))
			} else {
				fmt.Fprintf(&output, "- [%s](%s)\n", escapeMarkdownLinkLabel(source.Label), formatMarkdownLinkURL(source.URL))
			}
		}
		output.WriteString("\n")
	}
	if !wroteSources {
		output.WriteString("_无资料来源。_\n")
	}
	return output.String()
}

func writeArchiveBranch(
	output *strings.Builder,
	branch Branch,
	branchByID map[string]Branch,
	eventByID map[string]Event,
	branchEvents []Event,
) {
	if branch.Baseline {
		fmt.Fprintf(output, "## 基线分支：%s\n\n", sanitizeMarkdownLine(branch.Name))
	} else {
		fmt.Fprintf(output, "## 子分支：%s\n\n", sanitizeMarkdownLine(branch.Name))
		if branch.ParentBranchID != nil {
			if parent, ok := branchByID[*branch.ParentBranchID]; ok {
				fmt.Fprintf(output, "- 父分支：%s\n", sanitizeMarkdownLine(parent.Name))
			} else {
				fmt.Fprintf(output, "- 父分支：`%s`\n", *branch.ParentBranchID)
			}
		} else {
			output.WriteString("- 父分支：未知\n")
		}
		if branch.ForkEventID != nil {
			if forkEvent, ok := eventByID[*branch.ForkEventID]; ok {
				fmt.Fprintf(output, "- 分叉事件：%s (`%s`)\n", sanitizeMarkdownLine(forkEvent.Title), forkEvent.ID)
			} else {
				fmt.Fprintf(output, "- 分叉事件：`%s`\n", *branch.ForkEventID)
			}
		} else {
			output.WriteString("- 分叉事件：未知\n")
		}
		fmt.Fprintf(output, "- 假设：%s\n", sanitizeMarkdownLine(branch.Hypothesis))
	}
	fmt.Fprintf(output, "- 分支 ID：`%s`\n", branch.ID)
	if branch.HeadEventID == nil {
		output.WriteString("- 末尾事件：无\n\n")
	} else if headEvent, ok := eventByID[*branch.HeadEventID]; ok {
		fmt.Fprintf(output, "- 末尾事件：%s (`%s`)\n\n", sanitizeMarkdownLine(headEvent.Title), headEvent.ID)
	} else {
		fmt.Fprintf(output, "- 末尾事件：`%s`\n\n", *branch.HeadEventID)
	}

	if len(branchEvents) == 0 {
		output.WriteString("_该分支尚无独立事件。_\n\n")
		return
	}
	for _, event := range branchEvents {
		fmt.Fprintf(output, "### %s\n\n", sanitizeMarkdownLine(event.Title))
		fmt.Fprintf(output, "- 事件 ID：`%s`\n", event.ID)
		fmt.Fprintf(output, "- 类型：`%s`\n", event.Kind)
		if event.DisplayTime != "" {
			fmt.Fprintf(output, "- 展示时间：%s\n", sanitizeMarkdownLine(event.DisplayTime))
		}
		output.WriteString("\n")
		output.WriteString(event.Body)
		output.WriteString("\n\n")
	}
}
