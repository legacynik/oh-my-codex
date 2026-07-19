---
name: wiki
description: Persistent markdown project wiki with configurable project-relative storage, keyword search, and lifecycle controls
triggers: ["wiki add", "wiki lint", "wiki query", "wiki read", "wiki delete"]
---

# Wiki

Persistent, self-maintained markdown knowledge base for project and session knowledge.

## Operations

### Ingest
```bash
omx wiki wiki_ingest --input '{"title":"Auth Architecture","content":"...","tags":["auth","architecture"],"category":"architecture"}' --json
```

### Query
```bash
omx wiki wiki_query --input '{"query":"authentication","tags":["auth"],"category":"architecture"}' --json
```

### Lint
```bash
omx wiki wiki_lint --json
```

### Quick Add
```bash
omx wiki wiki_add --input '{"title":"Page Title","content":"...","tags":["tag1"],"category":"decision"}' --json
```

### List / Read / Delete
```bash
omx wiki wiki_list --json
omx wiki wiki_read --input '{"page":"auth-architecture"}' --json
omx wiki wiki_delete --input '{"page":"outdated-page"}' --json
omx wiki wiki_refresh --json
```

## Categories
`architecture`, `decision`, `pattern`, `debugging`, `environment`, `session-log`, `reference`, `convention`

## Storage
- Default pages: `omx_wiki/*.md`
- Default index: `omx_wiki/index.md`
- Default log: `omx_wiki/log.md`
- Existing canonical vaults may set `wiki.root`, `wiki.recursive`, and
  `wiki.writeMode: "read-only"` in `.omx-config.json`

## Cross-References
Use `[[page-name]]` wiki-link syntax to create cross-references between pages.

## Auto-Capture
At session end, discoveries can be captured as `session-log-*` pages. Configure via `wiki.autoCapture` in `.omx-config.json`.

## Hard Constraints
- No vector embeddings — query uses keyword + tag matching only
- Wiki files are repository project knowledge under the configured root
- `omx_wiki/` remains the default; legacy `.omx/wiki/` is read-only compatibility input only when that default is selected and absent
- In read-only mode, list/read/query/lint remain available and all native Wiki writes are blocked
