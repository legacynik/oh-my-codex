# Project wiki (OMX-native backport)

This note captures the approved OMX-native shape for the project wiki backport.
It is intentionally **not** a literal OMC port.

## Core shape

- Keep the reusable wiki domain under `src/wiki/*`.
- Expose wiki operations through the CLI-first JSON parity surface (`omx wiki <tool> --input <json> --json`). Keep `src/mcp/wiki-server.ts` as explicit compatibility implementation code.
- Register the optional compatibility server as `omx_wiki` only when MCP compat mode is explicitly enabled.
- Keep `omx_wiki/` as the backward-compatible default, while allowing a safe
  project-relative root for repositories that already have a canonical wiki.
- Do **not** add vector embeddings; query stays keyword/tag based.

## Config + generator contract

`omx setup` / the config generator should keep wiki access CLI-first by default and emit the dedicated wiki MCP block only in explicit compat mode:

```toml
[mcp_servers.omx_wiki]
command = "<absolute Node executable used by omx setup>"
args = ["<repo>/dist/mcp/wiki-server.js"]
enabled = true  # compat mode only
```

The bootstrap/config path should treat `omx_wiki` as a first-party OMX compatibility server alongside the existing built-ins, while keeping the diff small and idempotent. Setup-managed first-party MCP blocks must not appear in default CLI-first setup; when compat mode is explicit, they must use the stable absolute Node executable that ran `omx setup` rather than a PATH-dependent bare `node`.

## Storage contract

By default, Wiki state is project-local and should live under:

- `omx_wiki/*.md` — content pages
- `omx_wiki/index.md` — generated catalog
- `omx_wiki/log.md` — append-only operation log

Repositories with an existing canonical Markdown vault may configure it without
copying or symlinking:

```json
{
  "wiki": {
    "root": ".wiki",
    "recursive": true,
    "writeMode": "read-only"
  }
}
```

- `root` must be a non-empty project-relative path contained by the project root.
  Existing symlink components are rejected, including a symlinked Wiki root.
  The default remains `omx_wiki`.
- `recursive` discovers Markdown below nested directories and returns stable
  project-wiki-relative POSIX paths. The default remains `false`.
- `writeMode` is `read-write` by default. `read-only` keeps list, read, query,
  lint and lifecycle context available while blocking ingest, add, delete,
  refresh, index/log generation, project-memory feeding and session capture.
- Query and lint never append audit logs in read-only mode.
- Malformed or semantically invalid project Wiki configuration fails closed;
  it does not fall back to writable default storage. Inside a Git repository,
  the repository `.git` marker is authoritative over nested config files.
- Legacy `.omx/wiki/` fallback applies only when the default `omx_wiki` root is
  selected and absent.

Guardrails that must stay true:

- reserved-file guard for `index.md` and `log.md`
- Unicode-safe slugging
- CRLF-safe frontmatter parsing
- single-pass unescape for escaped newlines
- punctuation filtering during tokenization
- CJK + accented-Latin tokenization support

The docs and code should never regress back to `.omc/wiki/`.

## Lifecycle + hook contract

- `SessionStart` stays **native** and **bounded**.
  - It may read the configured wiki root and surface brief context when pages already exist.
  - It should stay read-mostly and must not block startup on heavy writes.
- `SessionEnd` stays **runtime-fallback** and **non-blocking**.
  - Best-effort capture is okay.
  - Missing wiki state should degrade to a no-op.
- `PreCompact` and `PostCompact` are native lifecycle seams that stay no-stdout by default unless a future Codex compact-hook output contract explicitly supports more.

## Routing contract

Wiki access should be explicit:

- prefer `$wiki`
- allow clear task verbs such as `wiki query`, `wiki add`, `wiki read`, `wiki delete`, `wiki ingest`, and `wiki lint`
- avoid implicit bare `wiki` noun activation in prompt routing

This keeps the routing surface specific enough to avoid false positives from ordinary prose.

## CLI-first tool surface

The CLI-first `omx wiki <tool> --input <json> --json` surface should expose the eight stabilized wiki tools; the optional `omx_wiki` MCP compatibility server mirrors the same tools when explicitly enabled:

- `wiki_ingest`
- `wiki_query`
- `wiki_lint`
- `wiki_add`
- `wiki_list`
- `wiki_read`
- `wiki_delete`
- `wiki_refresh`

These CLI operations use the configured root. Mutating operations fail when
`writeMode` is `read-only`. Legacy `.omx/wiki/` remains a conservative
read-only fallback only when the default `omx_wiki/` root is absent.
