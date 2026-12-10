# Changelog

All notable changes to this plugin are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and versions follow
[Semantic Versioning](https://semver.org/). `scripts/release-plugin.sh` in the hub turns
`[Unreleased]` into the released version.

## [Unreleased]

## [0.2.1] - 2026-12-10

### Changed

- Updated store cover and screenshots (`images/`) to showcase Agent Briefs, live Contract Diff &
  Breaking Changes, the offline JSON payload builder/validator, TypeScript/Zod generation, and
  the refreshed Problems panel.
- Made the Problems panel save-brief button icon-only so the filter input keeps room on narrower
  splits.

## [0.2.0] - 2026-12-09

### Added

- **Brief for AI agent** (`For agent` toolbar dialog and one-click buttons on operations, tags,
  components, problems, diff reviews and bug reports): generates compact, budget-capped Markdown
  contracts with deduplicated TypeScript types, `curl` samples, source line numbers and pointers;
  supports pinning multiple endpoints/schemas into a shared brief and exporting via clipboard or
  `orca.files.saveAs` (`.md`).
- **Live Contract Diff & Breaking Changes** (`Diff` toolbar view): automatically compares live
  edits against the opened baseline (or any file chosen via **Compare with file…**) across OpenAPI
  3.x, Swagger 2.0 and AsyncAPI 2/3, classifying breaking, compatible and informational changes
  separately for request and response directions, with sidebar badges and agent review export.
- **Interactive Payload Builder & Offline Validator**: generate Minimal (required-only), Full,
  Edge (nulls and bounds), variant or document examples on operation and schema pages, paste real
  JSON/JSONC payloads to validate offline with exact JSONPath mismatches, and copy or save an
  actionable **Bug report for agent**.
- **TypeScript & Zod code generation**: copy or save (`.ts`) generated TypeScript interfaces/types
  and Zod schemas (with transitive `$ref` declarations and `z.lazy` recursion support) for
  operations and component schemas.
- **Review navigation & filters**: HTTP method dropdown and quick sidebar filter chips
  (**Problems**, **Changed**, **Pinned**, **Deprecated**), per-item problem dots, diff badges and
  inline page problem chips.

### Fixed

- Closed remaining validation gaps: `default`, `example` and `examples` are now checked against
  `enum`, `const` and schema bounds; OpenAPI 3.1+ `$ref` siblings are validated against resolved
  local targets for contradictory `type`, `enum`, bounds and values; links in
  `components.responses` are checked for missing `operationId`s; AsyncAPI `$ref` entries in
  `components.securitySchemes` are checked and counted as uses; OpenAPI 3.2 security requirement
  URIs verify that targets are security schemes; `x-webhooks` `responses.default` references count
  as uses; and schemas combining `allOf` with `oneOf`/`anyOf` show both in their type summary.

## [0.1.3] - 2026-12-04

### Changed

- Narrowed the default-open suffix/filename patterns to `openapi`, `swagger` and `asyncapi` across
  `.yaml`, `.yml` and `.json` (keeping `.yaml`, `.yml`, `.json` and `.jsonc` in the view toggle for
  Arazzo, Overlay and `*.oas.*` documents) to trim the combined `contributes[].detail` catalog
  summary under 300 characters.

## [0.1.2] - 2026-11-25

### Fixed

- Split the custom editor registration into disjoint YAML, YML, JSON and JSONC entries so each
  generated catalog contribution summary stays within Orca's 160-character `detail` limit and the
  plugin appears in Orca's Plugin Store and on `orca.dev/plugins`.

## [0.1.1] - 2026-11-16

### Fixed

- A title whose first sentence ends inside a closing quote or bracket, such as GitHub's
  'see "About teams."' webhooks, no longer gets a stray "…".
- An operation page no longer prints its summary a second time under the title when the title
  only dropped Markdown marks or joined lines.

## [0.1.0] - 2026-11-15

### Added

- An API reference view for OpenAPI 3.0, 3.1 and 3.2, Swagger 2.0, AsyncAPI 2.x and 3.x,
  Arazzo 1.0 and Overlay 1.0 documents in YAML, JSON and JSON with comments.
- Opens `openapi`, `swagger`, `asyncapi` and `arazzo` `.yaml`/`.yml`/`.json` files and the
  `.openapi.*`, `.swagger.*`, `.oas.*`, `.oas3.*`, `.asyncapi.*`, `.arazzo.*` and `.overlay.*`
  suffixes by default, and is offered in the view toggle of every other YAML and JSON file.
- A page for files that are not API descriptions, saying what they look like instead.
- Overview, sidebar by tag with method badges, filter, back and forward, and full search
  (⌘F / Ctrl+F).
- Operation pages with parameters, request bodies, responses, headers, links, callbacks,
  security and server overrides.
- A schema tree with constraints, `allOf` merging, `oneOf`/`anyOf` tabs with the discriminator
  mapping, and recursion shown as links.
- Given and generated examples, and offline code samples for curl, `fetch`, Python `requests`
  and HTTPie with copy buttons. Parameters are written as their `style`, `explode` or
  `collectionFormat` says, OpenAPI 3.2 `querystring` parameters as their media type says, and
  urlencoded and multipart bodies as their Encoding Object says. Values are quoted for the shell
  and never read local files; a method that is not a valid HTTP method name gets no samples, and
  values a shell command cannot carry safely (NUL, carriage return) leave out the curl and HTTPie
  samples. GET and HEAD keep their method with a body, and headers the HTTP client sets itself
  (Content-Length, Host and the like) are left out. Whatever a client cannot send as written is
  left out of that sample, or sent as it can be, with a note saying so.
- Component pages list where each component is used.
- Lazy `$ref` and `$dynamicRef` resolution as JSON Schema 2020-12 says (`$id` and `$anchor` by
  URI against OpenAPI 3.2's `$self`, `$dynamicRef` in its dynamic scope, and from OpenAPI 3.1 on
  a reference's siblings applied), with cycle detection and a report for chains longer than 128
  references; external references shown as such, and other files can be added by hand for the
  session. References inside `x-` extensions and AsyncAPI bindings count as uses.
- AsyncAPI traits merged into messages and operations, security schemes written inline shown as
  cards, and replies without messages showing their channel's; payloads in a `schemaFormat` that
  is not JSON Schema (Avro, Protobuf, RAML…) shown as source, also through a `$ref` to a
  component; webhooks listed by name with their
  summary beside it, and OpenAPI 3.0 `x-webhooks` shown as webhooks; OpenAPI 3.2 `itemSchema`
  labelled per item.
- A problems panel with structural checks per version and lint rules, each with its line,
  column and JSON pointer, and a source view that marks them, scrolls sideways and says how much
  of a long line it leaves out.
- Files with YAML or JSON errors still show what could be read, with a banner that points at
  the first error.
- YAML anchors and aliases resolved once, with a warning for an alias inside its own node and an
  error past a million values; the first document of a multi-document YAML file, with a note.
- Search that lists the best 200 matches and counts all of them.
- Live redraw on changes that keeps the page, scroll position and open parts.
- English and Russian interface, light and dark themes, plugin and tab icons.
