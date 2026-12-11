# regyre glossary

[简体中文](GLOSSARY.zh-CN.md)

## Terms

**Book**

A record of one historical subject. Each book has a baseline branch.

**Baseline branch**

The branch that records what happened in the book's history. It starts with no events when the book is created.

**Event**

A distinct record in a book with a title, body, and optional sources. Each event has a stable identifier.

**Predecessor**

The event immediately before another event in reading order. A branch's history follows its predecessors from the head.

**Head**

The last visible event of a branch. An empty branch has no head.

**Append**

The addition of events to a branch starting from an expected head. An append operation ID identifies one submission and its retries.
