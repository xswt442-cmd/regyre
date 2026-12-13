# Contributing

Open changes against `dev`. The [review policy](REVIEW_POLICY.md) defines the
branch model and review rules, and the
[engineering standard](engineering/ENGINEERING_STANDARD.md) defines repository
content and document placement.

## Pull request descriptions

Use the [pull request template](PULL_REQUEST_TEMPLATE.md). State the change,
completed work, and checks actually run in a Simplified Chinese section and a
factually matching English section. Deferred work belongs in an issue.

## Commit messages

Start the subject with a Conventional Commit type: `feat:`, `fix:`, `docs:`,
`test:`, `refactor:`, `perf:`, `build:`, `ci:`, `chore:`, or `release:`. Add a
scope in parentheses when it clarifies the area (`fix(paths):`). Follow the
colon with one sentence describing the change. One commit carries one type;
split unrelated changes into separate commits.

## Documentation

Change the repository's bilingual document pairs together. The pair declarations
and check command live in [AGENTS.md](../AGENTS.md). Tracked files contain no
personal paths, credentials, private host details, or one-off logs.

## Verification

Run the checks listed under `Verify` in [AGENTS.md](../AGENTS.md) before opening
a pull request.

## Security reports

Security findings follow [SECURITY.md](SECURITY.md).
