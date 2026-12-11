# regyre glossary

[简体中文](GLOSSARY.zh-CN.md)

## Terms

**Book**

A record of one historical subject. Each book has a baseline branch.

**Baseline branch**

The branch that records what happened in the book's history. It starts with no events when the book is created.

**Fork**

The creation of a child branch at a visible event in its parent. That event is the fork point, and the child inherits the history through it.

**Hypothesis**

The condition under which a child branch explores what follows its fork point. It applies when the current visible history includes that fork point.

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
