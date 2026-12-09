import { assert, test } from 'orca/testing'
import { analyze } from '../analyze'
import { exampleFromSchema, schemaVariants } from './example'
import { getAt } from './pointer'
import { formatPayloadIssueEn, validatePayload, validatePayloadText } from './body-check'

const SPEC = `openapi: 3.1.0
info: { title: Books, version: '1.0' }
paths: {}
components:
  schemas:
    Book:
      type: object
      additionalProperties: false
      required: [id, title, isbn, copies]
      properties:
        id: { type: string, format: uuid, readOnly: true }
        secret: { type: string, writeOnly: true }
        title: { type: string, minLength: 2, maxLength: 50 }
        isbn: { type: string, pattern: '^[0-9-]+$' }
        copies: { type: integer, minimum: 1, maximum: 99 }
        status: { type: string, enum: [available, loaned, lost] }
        published: { type: [string, 'null'], format: date }
        tags: { type: array, items: { type: string }, uniqueItems: true, minItems: 1 }
    Cat:
      type: object
      required: [kind, meow]
      properties:
        kind: { const: cat }
        meow: { type: boolean }
    Dog:
      type: object
      required: [kind, bark]
      properties:
        kind: { const: dog }
        bark: { type: integer }
    Pet:
      discriminator:
        propertyName: kind
        mapping:
          cat: '#/components/schemas/Cat'
          dog: '#/components/schemas/Dog'
      oneOf:
        - { $ref: '#/components/schemas/Cat' }
        - { $ref: '#/components/schemas/Dog' }
`

test('validatePayload catches type, required, pattern, bounds, format, enum, additionalProperties and readOnly/writeOnly', () => {
  const a = analyze(SPEC)
  const path = ['components', 'schemas', 'Book']
  const schema = getAt(a.parsed.value, path)
  const loc = { doc: '', path }

  const ok = validatePayload(a.refs, schema, loc, {
    title: 'Dune',
    isbn: '978-0441172719',
    copies: 3,
    status: 'available',
    published: '1965-08-01',
    tags: ['sci-fi']
  }, { mode: 'request' })
  assert.equal(ok.valid, true)
  assert.deepEqual(ok.issues, [])

  const bad = validatePayload(a.refs, schema, loc, {
    id: 'not-a-uuid',
    title: 'A',
    isbn: 'abc',
    copies: 0,
    status: 'burned',
    published: '2024-02-31',
    tags: ['a', 'a'],
    extra: 1
  }, { mode: 'request' })
  assert.equal(bad.valid, false)
  const keys = bad.issues.map((i) => `${i.severity}:${i.kind}@${i.path}`)
  assert.ok(keys.includes('warning:read-only@$.id'))
  assert.ok(keys.includes('error:format@$.id'))
  assert.ok(keys.includes('error:min-length@$.title'))
  assert.ok(keys.includes('error:pattern@$.isbn'))
  assert.ok(keys.includes('error:minimum@$.copies'))
  assert.ok(keys.includes('error:enum@$.status'))
  assert.ok(keys.includes('error:format@$.published'))
  assert.ok(keys.includes('error:unique-items@$.tags'))
  assert.ok(keys.includes('error:additional-property@$.extra'))
  assert.ok(formatPayloadIssueEn(bad.issues[0]).length > 5)

  // Missing required id is fine in request (readOnly) but fails in response!
  const missingInResponse = validatePayload(a.refs, schema, loc, {
    title: 'Dune',
    isbn: '978-0',
    copies: 1,
    secret: 'shh'
  }, { mode: 'response' })
  assert.equal(missingInResponse.valid, false)
  const rKeys = missingInResponse.issues.map((i) => `${i.severity}:${i.kind}@${i.path}`)
  assert.ok(rKeys.includes('error:required@$.id'))
  assert.ok(rKeys.includes('warning:write-only@$.secret'))
})

test('validatePayload uses discriminator for targeted oneOf errors and handles JSONC text', () => {
  const a = analyze(SPEC)
  const path = ['components', 'schemas', 'Pet']
  const schema = getAt(a.parsed.value, path)
  const loc = { doc: '', path }

  const res = validatePayloadText(a.refs, schema, loc, '{\n  // a cat with wrong field type\n  "kind": "cat",\n  "meow": "loud"\n}')
  assert.equal(res.valid, false)
  assert.equal(res.issues.length, 1)
  assert.equal(res.issues[0].kind, 'type')
  assert.equal(res.issues[0].path, '$.meow')

  const badJson = validatePayloadText(a.refs, schema, loc, '{ broken')
  assert.equal(badJson.valid, false)
  assert.equal(badJson.issues[0].kind, 'syntax')
})

test('interactive example strategies produce minimal, full, edge and variant examples', () => {
  const a = analyze(SPEC)
  const bookLoc = { doc: '', path: ['components', 'schemas', 'Book'] }
  const book = getAt(a.parsed.value, bookLoc.path)

  const minimal = exampleFromSchema(a.refs, book, bookLoc, { mode: 'request', strategy: 'minimal' }) as Record<string, unknown>
  assert.deepEqual(Object.keys(minimal).sort(), ['copies', 'isbn', 'title'])

  const full = exampleFromSchema(a.refs, book, bookLoc, { mode: 'response', strategy: 'full' }) as Record<string, unknown>
  assert.ok('id' in full && 'status' in full && 'published' in full && !('secret' in full))

  const edge = exampleFromSchema(a.refs, book, bookLoc, { mode: 'request', strategy: 'edge' }) as Record<string, unknown>
  assert.equal(edge.published, null)
  assert.equal(edge.status, 'lost')
  assert.equal(edge.title, 'aa')

  const petLoc = { doc: '', path: ['components', 'schemas', 'Pet'] }
  const pet = getAt(a.parsed.value, petLoc.path)
  assert.deepEqual(schemaVariants(a.refs, pet, petLoc), [
    { index: 0, label: 'cat' },
    { index: 1, label: 'dog' }
  ])
  const dog = exampleFromSchema(a.refs, pet, petLoc, { mode: 'request', variantIndex: 1 }) as Record<string, unknown>
  assert.equal(dog.kind, 'dog')
  assert.ok('bark' in dog)
})
