# regyre glossary

[简体中文](GLOSSARY.zh-CN.md)

This glossary defines product and domain terms with specific meanings in regyre.

## Runtime and identity

**Local mode**

The default form that runs the single binary, SQLite, and the browser interface on one computer.

**Hosted mode**

The deployment form where a Worker provides pages and identity boundaries, and a private Go service with PostgreSQL stores books and serves the API.

**Maintainer**

The one person with full read and write access to every book and authority to publish it.

**Anonymous visitor**

A browser user who has not signed in. Anonymous visitors can read only public books.

**Maintainer session**

The server-verified access state created after the maintainer signs in and valid for 30 days. It lets the browser read every book and perform writes and maintenance.

## Book structure

**Book**

A record of one historical subject. Each book has exactly one baseline branch.

**Visibility**

The scope in which a book is available to anonymous visitors. Its values are private and public.

**Private book**

A book visible only to the maintainer.

**Public book**

A book that anonymous visitors can read.

**Baseline branch**

The branch that records what happened. It has no events when the book is created.

**Fork**

The creation of a child branch at a visible event in its parent. That event is the fork point.

**Branch lineage**

The parent chain from the baseline branch to the current branch.

**Hypothesis**

The condition under which a child branch explores what follows its fork point. It applies when the fork point is in the current visible history.

**Revision and change version**

`revision` identifies shared history state (advanced by book, branch, or event edits and branch deletions, not appends or forks). `changeVersion` advances on every book mutation, including appends and forks, and is checked alongside `revision` when deleting a book.

## Reading and relationships

**Event**

A distinct record in a book with a title, body, and optional sources.

**Predecessor**

The event immediately before another event in reading order.

**Visible history**

The events reached from a branch head or pinned snapshot head through predecessors to the root.

**Head**

The last visible event of a branch. An empty branch has no head.

**Snapshot**

The history range formed when a context read pins a visible head.

**Causal link**

A directed relationship that explains how a visible earlier event influences a later one.

## Writing and maintenance

**Append**

The addition of one or more events to a branch from an expected head.

**Operation ID**

A caller-generated idempotency identifier for one append and its retries.

**Conflict**

The state in which an expected revision, expected head, or operation payload differs from current durable state.

**Shared edit**

An edit to one event included in multiple branches. The writer must confirm every affected branch before the change is stored.

## Data exchange

**JSON archive**

A lossless single-book snapshot used for import and export. It contains branches, events, sources, predecessors, and explicit causal links.

**JSON import**

An atomic operation that validates an archive and creates a private book with new IDs.

**Markdown export**

A single-book text representation for archival and reading.

## Interface

**Reading position**

The branch and event that the current browser stores for a book.

**Handoff**

An MCP continuation brief for an external agent. It includes the book, branch, revision, expected head, and reader link.

**Appearance**

A browser-local display setting composed of color scheme, font style, surface treatment, and motion feedback.
