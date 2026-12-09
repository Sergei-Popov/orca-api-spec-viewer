import { assert, test } from 'orca/testing'
import { analyze } from '../analyze'
import { diffAnalyses, formatDiffChangeEn } from './diff'

const V1 = `openapi: 3.1.0
info: { title: Books, version: '1.0' }
paths:
  /books:
    get:
      operationId: listBooks
      parameters:
        - name: limit
          in: query
          schema: { type: integer, minimum: 1, maximum: 100 }
      responses:
        '200':
          description: ok
          content:
            application/json:
              schema: { $ref: '#/components/schemas/Book' }
    post:
      operationId: createBook
      requestBody:
        required: false
        content:
          application/json:
            schema:
              type: object
              required: [title]
              properties:
                title: { type: string, minLength: 1 }
                status: { type: string, enum: [draft, published] }
      responses:
        '201': { description: created }
  /legacy:
    get:
      responses: { '200': { description: ok } }
components:
  schemas:
    Book:
      type: object
      required: [id, title]
      properties:
        id: { type: string }
        title: { type: string }
        status: { type: string, enum: [available, loaned] }
`

const V2 = `openapi: 3.1.0
info: { title: Books, version: '2.0' }
paths:
  /books:
    get:
      operationId: listBooks
      deprecated: true
      parameters:
        - name: limit
          in: query
          required: true
          schema: { type: integer, minimum: 10, maximum: 100 }
        - name: cursor
          in: query
          schema: { type: string }
      responses:
        '200':
          description: ok
          content:
            application/json:
              schema: { $ref: '#/components/schemas/Book' }
    post:
      operationId: createBook
      requestBody:
        required: true
        content:
          application/json:
            schema:
              type: object
              required: [title, isbn]
              properties:
                title: { type: string, minLength: 3 }
                isbn: { type: string }
                status: { type: string, enum: [published] }
      responses:
        '201': { description: created }
  /authors:
    get:
      responses: { '200': { description: ok } }
components:
  schemas:
    Book:
      type: object
      required: [id]
      properties:
        id: { type: integer }
        status: { type: string, enum: [available, loaned, archived] }
        subtitle: { type: string }
`

test('diffAnalyses classifies breaking, non-breaking and info changes accurately across request and response directions', () => {
  const diff = diffAnalyses(analyze(V1), analyze(V2))
  assert.equal(diff.comparable, true)
  assert.ok(diff.counts.breaking >= 8)
  assert.ok(diff.counts.nonBreaking >= 3)
  assert.ok(diff.counts.info >= 1)

  const tags = diff.changes.map((c) => `${c.severity}:${c.kind}:${c.subject}`)
  // Removed /legacy endpoint -> breaking
  assert.ok(tags.includes('breaking:op-removed:GET /legacy'))
  // Added /authors endpoint -> non-breaking
  assert.ok(tags.includes('non-breaking:op-added:GET /authors'))
  // Deprecated GET /books -> info
  assert.ok(tags.includes('info:op-deprecated:GET /books'))
  // Query param limit became required & min tightened -> breaking
  assert.ok(tags.includes('breaking:param-became-required:GET /books'))
  assert.ok(tags.includes('breaking:schema-bound-tightened:GET /books'))
  // Optional query param cursor added -> non-breaking
  assert.ok(tags.includes('non-breaking:param-added-optional:GET /books'))
  // Request body became required, new required field isbn, enum value removed -> breaking
  assert.ok(tags.includes('breaking:body-became-required:POST /books'))
  assert.ok(tags.includes('breaking:schema-prop-required:POST /books'))
  assert.ok(tags.includes('breaking:schema-enum-removed:POST /books'))
  // Response Book: id type changed, title removed, new enum value added in response -> breaking
  assert.ok(tags.includes('breaking:schema-type-changed:GET /books'))
  assert.ok(tags.includes('breaking:schema-prop-removed:GET /books'))
  assert.ok(tags.includes('breaking:schema-enum-added:GET /books'))
  // Response Book: subtitle added -> non-breaking
  assert.ok(tags.includes('non-breaking:schema-prop-added:GET /books'))

  // Page index summary tracks breaking changes per page.
  assert.ok((diff.byPageKey.get('op:/paths/~1books/get')?.breaking ?? 0) > 0)
  assert.equal(diff.byPageKey.get('op:/paths/~1authors/get')?.status, 'added')
  assert.ok(formatDiffChangeEn(diff.changes[0]).length > 5)
})

test('diffAnalyses supports AsyncAPI specs', () => {
  const a1 = analyze(`asyncapi: 3.0.0
info: { title: Events, version: '1.0' }
channels:
  orders: { address: orders.v1 }
operations:
  onOrder: { action: receive, channel: { $ref: '#/channels/orders' } }
`)
  const a2 = analyze(`asyncapi: 3.0.0
info: { title: Events, version: '2.0' }
channels:
  orders: { address: orders.v2 }
operations:
  onOrder: { action: send, channel: { $ref: '#/channels/orders' } }
`)
  const diff = diffAnalyses(a1, a2)
  assert.equal(diff.comparable, true)
  const kinds = diff.changes.map((c) => `${c.severity}:${c.kind}`)
  assert.ok(kinds.includes('breaking:channel-address-changed'))
  assert.ok(kinds.includes('breaking:action-changed'))
})
