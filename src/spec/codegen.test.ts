import { assert, test } from 'orca/testing'
import { analyze } from '../analyze'
import { codegenFilename, generateOperationCode, generateSchemaCode, toTypeName } from './codegen'
import type { OpenApiModel } from './openapi'
import { getAt } from './pointer'

const SPEC = `openapi: 3.1.0
info: { title: Shop, version: '1.0' }
paths:
  /books/{bookId}:
    post:
      operationId: createBook
      parameters:
        - name: bookId
          in: path
          required: true
          schema: { type: string, format: uuid }
        - name: dryRun
          in: query
          schema: { type: boolean }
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
        '400':
          description: Error
          content:
            application/json:
              schema: { $ref: '#/components/schemas/Error' }
components:
  schemas:
    Author:
      type: object
      required: [name]
      properties:
        name: { type: string, minLength: 1 }
    Book:
      type: object
      description: A book record
      required: [id, title, author]
      properties:
        id: { type: string, format: uuid, readOnly: true }
        title: { type: string, minLength: 2, maxLength: 100 }
        status: { type: string, enum: [draft, published] }
        author: { $ref: '#/components/schemas/Author' }
        related: { type: array, items: { $ref: '#/components/schemas/Book' } }
    Error:
      type: object
      required: [message]
      properties:
        message: { type: string }
`

test('generateSchemaCode builds TypeScript and Zod with transitive refs and recursion guard', () => {
  const a = analyze(SPEC)
  const loc = { doc: '', path: ['components', 'schemas', 'Book'] }
  const schema = getAt(a.parsed.value, loc.path)

  const ts = generateSchemaCode(a.refs, 'Book', schema, loc, 'ts')
  assert.ok(ts.includes('export interface Author'))
  assert.ok(ts.includes('export interface Book'))
  assert.ok(ts.includes('readonly id: string'))
  assert.ok(ts.includes('status?: "draft" | "published"'))
  assert.ok(ts.includes('author: Author'))
  assert.ok(ts.includes('related?: Book[]'))

  const zod = generateSchemaCode(a.refs, 'Book', schema, loc, 'zod')
  assert.ok(zod.includes("import { z } from 'zod'"))
  assert.ok(zod.includes('export const AuthorSchema = z.object('))
  assert.ok(zod.includes('z.string().uuid()'))
  assert.ok(zod.includes('z.enum(["draft", "published"]).optional()'))
  assert.ok(zod.includes('z.lazy(() => BookSchema)'))
})

test('generateOperationCode emits params, request body (skipping readOnly), responses and union', () => {
  const a = analyze(SPEC)
  const model = (a.model as { model: OpenApiModel }).model
  const op = model.operations[0]

  const ts = generateOperationCode(model, a.refs, op, 'ts')
  assert.ok(ts.includes('export interface CreateBookPathParams'))
  assert.ok(ts.includes('bookId: string'))
  assert.ok(ts.includes('export interface CreateBookQueryParams'))
  assert.ok(ts.includes('dryRun?: boolean'))
  assert.ok(ts.includes('export interface CreateBookRequestBody'))
  assert.ok(ts.includes('export interface CreateBookResponse201'))
  assert.ok(ts.includes('export type CreateBookResponse = CreateBookResponse201 | CreateBookResponse400'))
  assert.ok(ts.includes('export interface Author'))
  assert.ok(ts.includes('export interface CreateBookResponse400'))

  const zod = generateOperationCode(model, a.refs, op, 'zod')
  assert.ok(zod.includes('export const CreateBookRequestBodySchema'))
  assert.ok(zod.includes('export const CreateBookResponseSchema = z.union'))
})

test('toTypeName and codegenFilename handle routes and reserved words', () => {
  assert.equal(toTypeName('get_/pets/{petId}'), 'GetPetsByPetId')
  assert.equal(toTypeName('default'), 'DefaultModel')
  assert.equal(codegenFilename('Book', 'ts'), 'Book.types.ts')
  assert.equal(codegenFilename('Book', 'zod'), 'Book.zod.ts')
})
