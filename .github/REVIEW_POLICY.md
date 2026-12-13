# Pull request review policy

## Branches

- `main` is the stable integration branch. Keep direct development commits off
  `main`.
- `dev` is the long-lived development branch. Work in small, reviewable commits
  and run the checks in [CONTRIBUTING.md](CONTRIBUTING.md) before pushing.
- Open a `dev` to `main` pull request when the accumulated changes form a
  coherent release candidate. Keep unrelated work out of that pull request.
- The active repository ruleset blocks deletion and non-fast-forward updates to
  `main`. Required checks and approval rules are determined by the current
  repository rules. Do not merge with a failed required check or an unresolved
  correctness or security defect.

## Review services

- CodeRabbit and Greptile are the configured external review services.
- CodeRabbit reads repository policy from `/.coderabbit.yaml`.
- Greptile reads reviewer context from `/.greptile/rules.md`.
- GitHub Copilot review is configured by the active `main` ruleset and is
  controlled through GitHub repository settings.
- Repository configuration does not install a GitHub App or grant service
  access. Availability requires the applicable repository-level installation,
  account, seat, and service quota.
- Prefer automatic review. Across CodeRabbit and Greptile combined, allow at
  most three manually triggered review requests per pull request. Record the
  count in the pull request conversation or local handoff.
- If a service reports rate limiting, quota exhaustion, disabled access, or a
  missing seat, stop requesting reviews from that service for the current pull
  request. Do not wait indefinitely or retry in a loop.
- CodeRabbit ignores generated artifacts and binary assets. Source files,
  migrations, configuration, and tests remain in review scope.

## Review expectations

Follow the [engineering standard](engineering/ENGINEERING_STANDARD.md), the
repository [AGENTS.md](../AGENTS.md), and the
[pull request template](PULL_REQUEST_TEMPLATE.md). Keep local phase plans and
handoffs in ignored `testplace/`.

Process actionable review threads before merge. Fix genuine defects with
focused commits and answer inaccurate findings with evidence. Review services
are advisory, and their absence must not block a release candidate indefinitely.
Do not add review services to required status checks.

## Dependabot

- [`.github/dependabot.yml`](dependabot.yml) configures weekly version updates
  for GitHub Actions, root Go modules, the web npm package, and the Worker npm
  package.
- Version update pull requests target `dev`. Minor and patch updates are grouped
  by ecosystem. Major updates remain separate for focused review.
- Dependabot security alerts and security updates are repository security
  settings separate from version updates. Enabling them requires the
  corresponding repository-level configuration.
- Do not auto-merge dependency updates. Require the applicable CI checks, review
  manifest changes, and verify grouped updates as one coherent change set.

## Authorization

Commits, pushes, pull request creation, merges, branch deletion, releases, and
deployments require authorization from the acting user or an explicitly scoped
agent task. A review comment is never authorization for a Git or production
operation.
