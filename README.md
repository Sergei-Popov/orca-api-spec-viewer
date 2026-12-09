# API Spec Viewer for Orca

![API Spec Viewer: the Bookshelf API's operations by tag, beside Add a book and its request body](images/cover.png)

An interactive API reference for [Orca](https://orca.dev)'s editor tabs. It reads OpenAPI 3.0, 3.1
and 3.2, Swagger 2.0, AsyncAPI 2.x and 3.x, Arazzo 1.0 and Overlay 1.0 documents in YAML, JSON or
JSON with comments, and shows them as pages you can browse, search and check, without leaving the
editor and without a network.

API Spec Viewer is independent; it is not affiliated with the OpenAPI Initiative, SmartBear
(Swagger) or the AsyncAPI Initiative.

## What opens it

| File                                                                                          | What happens                                    |
| --------------------------------------------------------------------------------------------- | ----------------------------------------------- |
| `openapi`, `swagger`, `asyncapi` + `.yaml`/`.yml`/`.json` (exact names)                       | Opens in **API Spec Viewer** by default          |
| `*.openapi.*`, `*.swagger.*`, `*.asyncapi.*` with `.yaml`/`.yml`/`.json`                      | Opens in **API Spec Viewer** by default          |
| Any other `.yaml`, `.yml`, `.json`, `.jsonc` (including Arazzo, Overlay, `*.oas.*`)          | Opens in Orca's text editor; **API Spec Viewer** is one click away in the view toggle beside Source |

Only the names in the first two rows open in the viewer by themselves. Orca opens plain YAML and
JSON itself, so a plugin can only be offered for them, never take them over. Orca matches exact
file names and suffixes that start with a dot, so `petstore-openapi.yaml` (a hyphen, not a dot),
`api.yaml` or `spec.json` open as text: pick **API Spec Viewer** in the view toggle (Orca keeps
that choice for the open tab only), or rename the file to `petstore.openapi.yaml`.

The viewer reads the content, not the name. A YAML or JSON file that is not an API description
gets a short page that says what it looks like instead (an empty file, a JSON Schema, a
Kubernetes manifest, a `package.json`, a Swagger 1.x file, and so on).

## Features

- **Overview:** title, version, summary and description, contact, licence, terms, external
  docs, servers with their variables, security schemes with OAuth flows and scopes, tags with
  operation counts.
- **Sidebar & review filters:** operations by tag (or by `x-tagGroups`), webhooks, and every kind
  of component; for AsyncAPI, operations, channels, servers and messages; for Arazzo, workflows and
  steps. Method badges in colours that read in light and dark themes, deprecated operations struck
  through, a text filter, HTTP method filter, quick review chips (**Problems**, **Changed**,
  **Pinned**, **Deprecated**), per-item problem dots and diff badges (`+` / `~` / `!`), a switch
  between summaries and paths, and keyboard navigation. Back and forward (⌘[ / ⌘], Alt+← / Alt+→,
  mouse buttons) remember where you were on each page.
- **Brief for AI agent (copy & save `.md`):** one-click **For agent** buttons on operations, tags,
  components, problems, diff reviews and payload bug reports, plus a toolbar **For agent** dialog
  to assemble a self-contained Markdown contract slice for Orca's coding agents. Pick the current
  page, **pinned endpoints** (pin multiple operations/schemas straight from the sidebar or page
  headers), **changed endpoints** (diff + full contracts), or **visible problems** (with line
  numbers, JSON pointers and source excerpts). Local `$ref` schemas are emitted once as
  deduplicated TypeScript definitions within a strict size budget. Copy to clipboard or export with
  **Save .md…** (`orca.files.saveAs`).
- **Live Contract Diff & Breaking Changes:** snapshots the version that opened in the tab so live
  edits (yours or an Orca coding agent's) immediately surface semantic **Breaking**, **Non-breaking**
  and **Info** changes across OpenAPI 3.x, Swagger 2.0 and AsyncAPI 2/3 — accounting for request vs
  response direction (new required request fields, removed response fields, narrowed enums, type and
  nullability changes, tightened bounds, removed parameters or media types, added auth). Also lets
  you **Compare with file…** against any other YAML/JSON spec, reset the baseline, jump to changed
  lines/pages, and copy or save a diff review brief for an agent.
- **Interactive Payload Builder & Offline Validator:** on every operation and schema page, generate
  **Minimal** (required fields only), **Full**, **Edge** (nulls and boundary values), `oneOf`/`anyOf`
  variant or spec-defined JSON examples, or paste any captured JSON/JSONC request or response
  payload to validate offline against the schema (types, required, `additionalProperties`, bounds,
  patterns, formats, `allOf`/`oneOf`/`anyOf`/`not`/`if`/`then`/`else`, `readOnly`/`writeOnly`).
  When violations are found, click **Copy bug report for agent** (or save `.md`) to export exact
  JSONPath mismatches, the observed payload and the expected TypeScript contract.
- **TypeScript & Zod code generation:** ready-to-paste **TypeScript** interfaces/types and **Zod**
  schemas (with transitive `$ref` declarations and `z.lazy` recursion handling) for any operation
  (params, request body, responses) or component schema, with clipboard copy and **Save .ts…**.
- **Search (⌘F or Ctrl+F):** across paths, operationIds, summaries, descriptions, tags,
  component and property names, channels, messages and workflows, with highlighted matches. It
  lists the best 200 matches and says how many there are in all.
- **Operation page:** method and path, summary and description, deprecation, operationId,
  servers that override the root ones, security requirements, parameters by location with
  style, explode and schema, the request body per media type, responses per status with
  headers, links and media types, and callbacks.
- **Schemas:** a tree that opens on demand with types and formats, constraints (length, range,
  pattern, enum, const, default), required, nullable, readOnly, writeOnly and deprecated;
  `allOf` merged into one list, `oneOf` and `anyOf` as tabs named by the discriminator mapping;
  `additionalProperties`, `patternProperties`, `items`, `prefixItems` and examples. A recursive
  schema shows as a link to itself rather than an endless tree. "Expand all" opens a few levels
  and stops at a budget, so even huge schemas stay fast.
- **Examples:** the examples the document gives, each in its own tab, or one generated from the
  schema (marked as generated) when it gives none.
- **Code samples:** curl, JavaScript `fetch`, Python `requests` and HTTPie, built from the
  operation, its first server, security and example body, with copy buttons. Parameters are
  written as their `style`, `explode` or `collectionFormat` says. Every value from the document is
  quoted for the shell and sent as text: an example such as `@notes.txt` never makes curl or
  HTTPie read a local file. An operation whose method is not a valid HTTP method name gets no
  samples, and a NUL, carriage return or stray line break (one a shell command cannot carry
  safely) leaves out the curl and HTTPie samples. API Spec Viewer never sends requests: Orca's
  plugin views have no network, and the page says so instead of offering a "Try it out" button
  that could not work.
- **References:** internal `$ref` and `$dynamicRef` are followed lazily, across chains and cycles,
  as JSON Schema 2020-12 does: `$id` and `$anchor` by URI against OpenAPI 3.2's `$self`, and
  `$dynamicRef` in its dynamic scope. From OpenAPI 3.1 on, a reference's siblings apply (a
  `description` beside a `$ref` overrides, a `maxLength` adds). AsyncAPI traits are merged into
  their messages and operations. A chain of more than 128 references is reported rather than
  followed. References to other files or URLs are shown as external, with the file and the place
  in it. Each component page lists where it is used.
- **Problems panel:** structural checks for the document's version (required and unknown fields,
  wrong types, fields from another version) and lint: unresolved references, duplicate
  operationIds, path parameters that are not declared or not used, equivalent paths, missing or
  no successful responses, unknown security schemes, unused components, `enum`, `default` and
  examples that do not fit their schema, invalid patterns, `minimum` above `maximum`, broken
  discriminators, undeclared tags, and AsyncAPI, Arazzo and Overlay checks. Each problem has its
  line and column and its JSON pointer; click it to open the page, or its line to see the source
  with the problem marked. The source view scrolls sideways; a line longer than 4,000 characters
  shows the part around the problem and says how many characters are left out.
- **Live:** when the file changes (in Orca's text editor or on disk), the view redraws in place
  and keeps the page, scroll position, open tree nodes and tabs.
- **Damaged files:** a file with YAML or JSON errors still shows what could be read, with a banner
  that points at the first error.
- **YAML anchors and aliases** are resolved once. An alias inside the node it names becomes a
  `$ref` to that node, with a warning, and expansion stops at a million values, so a file built to
  blow up gets an error instead of a frozen tab. A file with several YAML documents (`---`) shows
  the first one and says so.
- English and Russian, following Orca's language; light and dark, following Orca's theme.

## Known limits

- **Size.** Orca sends a custom editor at most about 50 MiB and shows its own notice for larger
  files. Up to that size the viewer works: a 45 MiB OpenAPI JSON with 12,000 pages opens in about
  0.6 s, a 14 MiB one (GitHub's REST API) in about 0.2 s, and the same API as 10.5 MiB of YAML in
  under a second, with a spinner while it parses. YAML written as short `{ … }` mappings is the
  slowest to read: 8 MiB of them, about 150,000, takes about 1.2 s. Long lists (the sidebar,
  problems, source lines) draw only the rows on screen. The problems panel keeps the first 5,000
  problems and counts the rest.
- **Other files.** Orca gives an editor only the open file, never its path or the files beside
  it, so references to other files cannot load by themselves. They are shown as external, with
  a **Load referenced file…** button and drag-and-drop to add those files by hand for the
  session. This is best-effort: the button opens the system file picker; if your Orca blocks it
  (or a drop), external refs stay listed as links.
- **YAML and JSON messages** come from the parsers and are in English in both languages.
- **Code samples** never throw and never quietly differ from the document: where a client cannot
  send something as written, the sample leaves it out or sends what it can, and says so under the
  samples. That covers:
  - a body on GET in `fetch` and on HEAD in curl (`-I`);
  - TRACE, TRACK and CONNECT in `fetch`, which forbids them;
  - methods not in capitals in Python `requests` and HTTPie, which send them in capitals;
  - headers the HTTP client sets itself (Content-Length, Transfer-Encoding, Host, Connection,
    Keep-Alive, TE, Trailer, Upgrade, Expect), in every sample;
  - header values outside ASCII in `fetch` and Python `requests`;
  - header names that are not HTTP tokens, and values with a line break;
  - Cookie and the other headers browsers do not let `fetch` set;
  - a part's own `Content-Type` or headers from the Encoding Object, files included;
  - line breaks in `fetch` multipart text (FormData sends CRLF);
  - a `.` or `..` path value outside curl;
  - multipart names curl or HTTPie cannot write;
  - `pipeDelimited` items that hold a `|`, which Python `requests` and HTTPie encode like the
    separators.

  `deepObject` values nested deeper than OpenAPI defines use the common forms: `name[a][b]=value`
  for nested objects, `name[key][]=value` for lists of values and `name[key][0][field]=value`
  for lists of objects. A sequence body (`itemSchema`) sends one generated item. A required
  multipart body whose schema names no parts (an array of files, say) sends one file part named
  `file`, and a urlencoded one sends no body. OpenAPI 3.0 bodies on GET, HEAD and DELETE are left
  out, since the specification has consumers ignore them. File parts use `file.bin` (curl,
  Python, HTTPie) and a file `<input>` (JavaScript) as stand-ins, and the samples say so.
- **Schema & reference checks:** `default`, `example` and `examples` are checked against `type`,
  `enum`, `const` and numeric/string/array/object bounds; OpenAPI 3.1+ `$ref` siblings are checked
  against their resolved local target for contradictory `type`, `enum` or bounds as well as sibling
  `default`/`example` values; links inside `components.responses`, AsyncAPI `$ref` security schemes
  and OpenAPI 3.2 security requirement URI targets are validated.
- **Known limits on edge cases:**
  - in `x-` extensions and AsyncAPI bindings, a `$ref` under a property named `default` (outside
    `responses`), `enum`, `example` or `const` is read as data;
  - in a multipart body, a file property inside `allOf` or `oneOf` is sent as text.
- **`$ref` siblings** (OpenAPI 3.1+): bounds, `enum`, `type`, `required` and `properties` are
  combined with the target's; for other keywords both have, such as `pattern` or `format`, both
  apply and the target's is shown.
- **Schemas that are not JSON Schema** (Avro, Protobuf, RAML…) are shown as their source with
  their `schemaFormat`, and no example is generated from them. In AsyncAPI 2.x the format belongs
  to the message, so a component schema used by an Avro message is still drawn as a schema on
  its own page.
- Read-only: the viewer never edits the file.

## Privacy

No capabilities, no network, no storage. The document stays in the editor frame; links in
descriptions open in your browser only after Orca asks, and images in descriptions are shown as
their alt text, never fetched.

## Install

From the catalog: Orca → Settings → Plugins → ⋯ → **Catalog sources…** → add
`https://github.com/Sergei-Popov/orca-plugin.git`, then install **API Spec Viewer**.

From source:

```sh
git clone https://github.com/Sergei-Popov/orca-api-spec-viewer.git
orca plugin dev load ./orca-api-spec-viewer   # prints the access it needs and an --approve fingerprint
```

`test-files/` has documents to try: `bookshelf.openapi.yaml` (OpenAPI 3.1),
`bookshelf-draft.openapi.yaml` (the same with mistakes for the problems panel),
`greenhouse.asyncapi.yaml` (AsyncAPI 3) and `damaged.openapi.yaml` (a YAML error).

## Develop

No build step: Orca transpiles the TypeScript in `src/` on load.

```sh
orca plugin dev watch . --check   # load, reload on save, stream logs
orca plugin test .                # unit tests (src/**/*.test.ts)
npx -y -p typescript@5.9.3 tsc -p .   # type check (after `orca plugin types .`)
orca plugin check . && orca plugin validate .
orca plugin shot local.api-spec-viewer --editor test-files/bookshelf.openapi.yaml
```

- `src/editor.ts` — the custom editor entry: text document → `App`.
- `src/parse/` — JSON and JSONC (own parser) and YAML (vendored `yaml`) with line positions.
- `src/spec/` — version detection, references, and the OpenAPI, AsyncAPI, Arazzo and Overlay
  models; generated examples, offline payload validation, TypeScript/Zod codegen, semantic contract
  diff, agent Markdown briefs and code samples.
- `src/lint/` — the problems engine: per-version structure tables, schema checks and semantic
  rules.
- `src/markdown/` — a small CommonMark and GFM renderer that drops raw HTML and builds DOM nodes,
  never HTML strings. It parses in linear time and caps emphasis nesting and table columns.
- `src/view/` — the sidebar tree and the search index; `src/ui/` — the pages and the shell.
- `tools/rasterize-icons.sh` — makes the icon PNGs from their SVG sources with headless Chrome.

## Licences

The plugin is MIT. It includes [yaml](https://github.com/eemeli/yaml) 2.9.1 by Eemeli Aro (ISC) as
a readable ES module in `vendor/yaml/`; see `vendor/README.md` for its source, hash and rebuild
steps.

Branches follow git-flow: `feature/*` from `develop`, releases through `release/x.y.z` into
`main`, tagged `vX.Y.Z`. Only the maintainers push and open pull requests.
