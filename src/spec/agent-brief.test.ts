import { assert, test } from 'orca/testing'
import { analyze } from '../analyze'
import {
  buildBugReportBrief,
  buildComponentBrief,
  buildDiffBrief,
  buildOperationsBrief,
  buildOverviewBrief,
  buildProblemsBrief
} from './agent-brief'
import { diffAnalyses } from './diff'
import type { OpenApiModel } from './openapi'
import { validatePayload } from './body-check'
import { getAt, toPointer } from './pointer'

const SPEC = `openapi: 3.1.0
info: { title: Bookshelf, version: '1.2.0' }
servers:
  - url: https://api.bookshelf.test/v1
paths:
  /books:
    get:
      operationId: listBooks
      tags: [books]
      summary: List books
      parameters:
        - name: limit
          in: query
          schema: { type: integer, minimum: 1, maximum: 50 }
      responses:
        '200':
          description: Book list
          content:
            application/json:
              schema: { type: array, items: { $ref: '#/components/schemas/Book' } }
    post:
      operationId: createBook
      tags: [books]
      summary: Create a book
      security: [{ bearer: [] }]
      requestBody:
        required: true
        content:
          application/json:
            schema: { $ref: '#/components/schemas/Book' }
      responses:
        '201':
          description: Created
          content:
            application/json:
              schema: { $ref: '#/components/schemas/Book' }
components:
  securitySchemes:
    bearer: { type: http, scheme: bearer }
  schemas:
    Book:
      type: object
      required: [id, title]
      properties:
        id: { type: string, format: uuid, readOnly: true }
        title: { type: string, minLength: 1 }
`

test('buildOperationsBrief creates a deduplicated Markdown contract slice with curl and types', () => {
  const a = analyze(SPEC)
  const model = (a.model as { model: OpenApiModel }).model
  const md = buildOperationsBrief(a, model.operations)
  assert.ok(md.includes('# API Contract Brief: 2 operations'))
  assert.ok(md.includes('## GET `/books`'))
  assert.ok(md.includes('## POST `/books`'))
  assert.ok(md.includes('bearer (http bearer)'))
  assert.ok(md.includes('## Referenced Types'))
  // Shared type Book appears once despite both operations referencing it.
  assert.equal(md.match(/export interface Book/g)?.length, 1)
  assert.ok(md.includes('curl'))
})

test('buildComponentBrief, buildOverviewBrief, buildProblemsBrief, buildDiffBrief and buildBugReportBrief output actionable Markdown', () => {
  const a = analyze(SPEC)
  const bookLoc = { doc: '', path: ['components', 'schemas', 'Book'] }
  const book = getAt(a.parsed.value, bookLoc.path)

  const comp = buildComponentBrief(a, 'schemas', 'Book', bookLoc, book, ['GET /books', 'POST /books'])
  assert.ok(comp.includes('# API Component Brief: Book'))
  assert.ok(comp.includes('export interface Book'))
  assert.ok(comp.includes('## Used By (2)'))

  const overview = buildOverviewBrief(a)
  assert.ok(overview.includes('# API Overview: Bookshelf v1.2.0'))
  assert.ok(overview.includes('`GET /books`'))

  const broken = analyze(`openapi: 3.1.0
info: { title: Broken, version: '1' }
paths:
  /x/{id}:
    get: { responses: { '200': { description: ok } } }
`)
  const rows = broken.problems.map((problem) => {
    const pos = broken.parsed.position(problem.path)
    return { problem, line: pos?.line ?? 0, column: pos?.column ?? 0, pointer: problem.path.length ? '#' + toPointer(problem.path) : '' }
  })
  const probMd = buildProblemsBrief(broken, rows)
  assert.ok(probMd.includes('# API Spec Problems to Fix: Broken'))
  assert.ok(probMd.includes('path-param-undeclared'))
  assert.ok(probMd.includes('Ln '))

  const diff = diffAnalyses(a, broken)
  const diffMd = buildDiffBrief(diff, 'v1.2.0', 'Broken')
  assert.ok(diffMd.includes('## Breaking Changes'))
  assert.ok(diffMd.includes('GET /books'))

  const res = validatePayload(a.refs, book, bookLoc, { title: '' }, { mode: 'request' })
  const bugMd = buildBugReportBrief({
    apiTitle: 'Bookshelf',
    subject: 'POST /books',
    targetLabel: 'Request body (application/json)',
    mode: 'request',
    pointer: '#/paths/~1books/post/requestBody',
    payloadText: '{ "title": "" }',
    issues: res.issues,
    expectedTs: 'export interface Book { title: string }'
  })
  assert.ok(bugMd.includes('# API Contract Bug Report: POST /books'))
  assert.ok(bugMd.includes('$.title'))
  assert.ok(bugMd.includes('## Observed Payload'))
  assert.ok(bugMd.includes('## Expected TypeScript Contract'))
})
