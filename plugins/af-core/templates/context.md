<!--
Project card template (ADR 0004). Lives in ~/ai-foundation-data/projects/<client>/<project>/context.md,
never in a repository. Up to 6,000 characters: the SessionStart hook cuts a longer card at a section boundary.
Facts with a source only; what we do not know, we do not write. The "Knowledge" section is generated from the knowledge tree.
-->
# <client>/<project>

<One paragraph: what the product is and who it is for.>

## Stack

- <language, framework, versions from manifests>

## Commands

| What | Command |
| --- | --- |
| Install | `<…>` |
| Run locally | `<…>` |
| Tests | `<…>` |
| Lint and types | `<…>` |

## Structure

- `<dir>/` — <what is there>

## Conventions

- <naming, style, how tests are written, branches and commits>

## Requirement sources

| ID pattern or link | Where to get it |
| --- | --- |
| `<PROJ-123>` | <tracker; how to fetch> |

## Sensitive paths

Changes here — review level 3 (ADR 0003): <auth, money, migrations, CI, public APIs>.

- `<path>`

## Knowledge

<!-- af:knowledge:start -->
No knowledge records yet.
<!-- af:knowledge:end -->
