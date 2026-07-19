# OMX Wiki

OMX Wiki is a compiled markdown knowledge layer for agents.

## What it is

- commit-friendly project knowledge stored under repository `omx_wiki/` by default
- optional project-relative roots for existing canonical vaults, including recursive read-only access
- markdown-first and search-first
- designed for agentic retrieval workflows, not vector-first RAG

## Core user surfaces

- `omx wiki add`
- `omx wiki query`
- `omx wiki lint`
- `omx wiki refresh`
- `omx wiki list`
- `omx wiki read`
- `omx wiki delete`

## Retrieval model

- Wiki pages are queried first when useful
- `omx explore` is deprecated and compatibility-only; prefer the wiki workflow plus normal Codex repository inspection before broader repository search
- repository search remains the fallback when wiki evidence is weak or missing

## Lifecycle model

- SessionStart can inject compact wiki context through the native hook path
- SessionEnd can capture session-log pages through the runtime cleanup path

## Existing project vaults

Use project configuration instead of a copy or symlink:

```json
{
  "wiki": {
    "root": ".wiki",
    "recursive": true,
    "writeMode": "read-only"
  }
}
```

Read-only mode permits list, read, query, lint and bounded lifecycle context,
but blocks native Wiki mutations and derived index/log writes.
OMX rejects symlinked roots or intermediate path components, fails closed on
invalid project Wiki fields, and anchors nested working directories to the
repository `.git` marker before considering configuration files.

## Constraints

- no vector embeddings required
- wiki is source-visible project knowledge intended for review/commit when useful
