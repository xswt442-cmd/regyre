# regyre glossary

[简体中文](GLOSSARY.zh-CN.md)

## Terms

**Book**

A record of one historical subject. Each book has a baseline branch.

**Baseline branch**

The branch that records what happened in the book's history. It starts with no events when the book is created.

**Fork**

The creation of a child branch at a visible event in its parent. That event is the fork point, and the child inherits the history through it.

**Branch lineage**

The parent chain from the baseline branch to the current branch. Each fork records its parent, fork event, and hypothesis.

**Hypothesis**

The condition under which a child branch explores what follows its fork point. It applies when the current visible history includes that fork point.

**Visible history**

The events reached from a branch head or pinned snapshot head through predecessors to the root. Shared ancestors are visible from multiple branches.

**Snapshot**

The history range formed when a context read pins a visible head. Pagination reuses `snapshotHeadId`, and the returned head and final lineage entry stay fixed at that event.

**Event**

A distinct record in a book with a title, body, and optional sources. Each event has a stable identifier.

**Predecessor**

The event immediately before another event in reading order. A branch's history follows its predecessors from the head.

**Causal link**

A directed, explained relationship describing how a visible earlier event influences a later one.

**Head**

The last visible event of a branch. An empty branch has no head.

**Append**

The addition of events to a branch starting from an expected head. An append operation ID identifies one submission and its retries.

**Handoff**

An MCP append instruction for an external agent that includes the book, branch, expected head, and reader link. Generating or copying it does not write an event.

**Reading position**

The branch and event stored by the bookshelf in the current browser. It controls the Continue reading entry and is separate from the server's latest append.
