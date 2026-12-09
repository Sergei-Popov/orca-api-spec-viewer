// Offline TypeScript and Zod code generator from OpenAPI / AsyncAPI schemas and operations.
// Follows local `$ref`s into clean named declarations (with cycle guards and budgets), so
// generated code is immediately usable by developers and coding agents.

import type { OpenApiModel, Operation } from './openapi'
import { operationDetails } from './operation'
import { isObject, own, str, toPointer } from './pointer'
import { locKey, refOf, type Loc, type Refs } from './refs'
import { refName, schemaTypes } from './schema'

export type CodegenTarget = 'ts' | 'zod'

export interface CodegenOptions {
  /** Include `import { z } from 'zod'` header for Zod output (default true). */
  includeImport?: boolean
  /** Include JSDoc comments from `description` / `deprecated` (default true). */
  comments?: boolean
  /** Max transitively referenced component schemas to emit (default 40). */
  maxRefs?: number
  /** Max schema recursion depth (default 10). */
  maxDepth?: number
}

const RESERVED = new Set([
  'break', 'case', 'catch', 'class', 'const', 'continue', 'debugger', 'default', 'delete', 'do',
  'else', 'enum', 'export', 'extends', 'false', 'finally', 'for', 'function', 'if', 'import', 'in',
  'instanceof', 'new', 'null', 'return', 'super', 'switch', 'this', 'throw', 'true', 'try', 'typeof',
  'var', 'void', 'while', 'with', 'as', 'implements', 'interface', 'let', 'package', 'private',
  'protected', 'public', 'static', 'yield', 'any', 'boolean', 'number', 'string', 'symbol', 'type',
  'unknown', 'never', 'object', 'undefined', 'Record', 'Array', 'Promise', 'Default'
])

/** Turns a schema name, operationId or route into a clean PascalCase TypeScript identifier. */
export function toTypeName(raw: string, fallback = 'Schema'): string {
  const parts = raw
    .replace(/\{([^}]+)\}/g, ' By $1 ')
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
  if (parts.length === 0) return fallback
  const joined = parts
    .map((p) => (p.length > 0 ? p[0].toUpperCase() + p.slice(1) : ''))
    .join('')
  const safe = /^[0-9]/.test(joined) ? `_${joined}` : joined
  return RESERVED.has(safe) ? `${safe}Model` : safe
}

function propKey(name: string): string {
  return /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(name) ? name : JSON.stringify(name)
}

function childLoc(loc: Loc, ...segments: string[]): Loc {
  return { ...loc, path: [...loc.path, ...segments] }
}

interface RefItem {
  key: string
  name: string
  loc: Loc
  raw: unknown
}

class Generator {
  readonly queued = new Map<string, RefItem>()
  readonly queueOrder: string[] = []
  readonly emitted = new Set<string>()
  readonly active = new Set<string>()
  readonly usedNames = new Map<string, string>() // typeName -> locKey
  readonly comments: boolean
  readonly maxRefs: number
  readonly maxDepth: number
  truncatedRefs = false

  constructor(
    readonly refs: Refs,
    readonly target: CodegenTarget,
    options: CodegenOptions
  ) {
    this.comments = options.comments ?? true
    this.maxRefs = options.maxRefs ?? 40
    this.maxDepth = options.maxDepth ?? 10
  }

  /** Allocates a unique TypeScript type name for a local schema location. */
  nameFor(key: string, preferred: string): string {
    const existing = this.queued.get(key)
    if (existing) return existing.name
    const base = toTypeName(preferred, 'Model')
    let candidate = base
    let n = 2
    while (this.usedNames.has(candidate) && this.usedNames.get(candidate) !== key) {
      candidate = `${base}${n++}`
    }
    this.usedNames.set(candidate, key)
    return candidate
  }

  enqueue(loc: Loc, raw: unknown, preferred: string): string {
    const key = locKey(loc)
    const existing = this.queued.get(key)
    if (existing) return existing.name
    const name = this.nameFor(key, preferred)
    if (this.queueOrder.length >= this.maxRefs) {
      this.truncatedRefs = true
      return name
    }
    this.queued.set(key, { key, name, loc, raw })
    this.queueOrder.push(key)
    return name
  }

  /** Emits a top-level declaration for a named schema. */
  emitDeclaration(name: string, raw: unknown, loc: Loc, mode?: 'request' | 'response'): string {
    const key = locKey(loc)
    this.active.add(key)
    const followed = this.refs.follow(raw, loc)
    const doc = this.comments && isObject(followed.value) ? jsdoc(followed.value, '') : ''
    let decl: string
    if (this.target === 'ts') {
      const expr = this.tsExpr(raw, loc, 0, true, mode)
      if (expr.startsWith('{')) decl = `${doc}export interface ${name} ${expr}`
      else decl = `${doc}export type ${name} = ${expr}`
    } else {
      const expr = this.zodExpr(raw, loc, 0, true, mode)
      const schemaName = `${name}Schema`
      decl = `${doc}export const ${schemaName} = ${expr}\nexport type ${name} = z.infer<typeof ${schemaName}>`
    }
    this.active.delete(key)
    return decl
  }

  /** Emits all queued referenced component schemas (transitively). */
  drainQueue(): string[] {
    const out: string[] = []
    for (let i = 0; i < this.queueOrder.length; i++) {
      const key = this.queueOrder[i]
      if (this.emitted.has(key)) continue
      this.emitted.add(key)
      const item = this.queued.get(key)!
      out.push(this.emitDeclaration(item.name, item.raw, item.loc))
    }
    if (this.truncatedRefs) {
      out.push(`// … more referenced schemas omitted (limit: ${this.maxRefs})`)
    }
    return out
  }

  /** Checks if `raw` is a direct `$ref` to a named local component schema without modifying siblings. */
  private refTarget(raw: unknown, loc: Loc): { name: string; loc: Loc; value: unknown; hasModifyingSiblings: boolean } | null {
    const r = refOf(raw)
    if (!r) return null
    const res = this.refs.resolve(r.ref, loc.doc, r.dynamic, loc.path, loc.scope)
    if (res.kind !== 'local' || res.loc.doc !== '') return null
    const modifying = isObject(raw) && Object.keys(raw).some((k) => !['$ref', '$dynamicRef', 'description', 'summary', 'title', 'example', 'examples', 'default', 'deprecated', 'readOnly', 'writeOnly'].includes(k) && !k.startsWith('x-'))
    const preferred = refName(r.ref)
    const name = this.enqueue(res.loc, res.value, preferred)
    return { name, loc: res.loc, value: res.value, hasModifyingSiblings: modifying }
  }

  tsExpr(raw: unknown, loc: Loc, depth: number, inlineRoot = false, mode?: 'request' | 'response'): string {
    if (depth > this.maxDepth) return 'unknown'
    if (!inlineRoot) {
      const ref = this.refTarget(raw, loc)
      if (ref && !ref.hasModifyingSiblings) return ref.name
    }
    const followed = this.refs.follow(raw, loc)
    if (followed.stop || followed.cycle) return 'unknown'
    const schema = followed.value
    if (schema === true) return 'unknown'
    if (schema === false) return 'never'
    if (!isObject(schema)) return 'unknown'
    const at = followed.loc
    const key = locKey(at)
    if (!inlineRoot && this.active.has(key)) {
      return this.queued.get(key)?.name ?? 'unknown'
    }
    this.active.add(key)
    try {
      const nullable = own(schema, 'nullable') === true
      const rawType = this.tsBody(schema, at, depth, mode)
      if (nullable && !rawType.includes('null')) {
        return rawType.includes('&') ? `(${rawType}) | null` : `${rawType} | null`
      }
      return rawType
    } finally {
      this.active.delete(key)
    }
  }

  private tsBody(schema: Record<string, unknown>, at: Loc, depth: number, mode?: 'request' | 'response'): string {
    if (Object.prototype.hasOwnProperty.call(schema, 'const')) return literalTs(own(schema, 'const'))
    const enumVals = own(schema, 'enum')
    if (Array.isArray(enumVals) && enumVals.length > 0) {
      return enumVals.slice(0, 60).map(literalTs).join(' | ') + (enumVals.length > 60 ? ' | string' : '')
    }

    const parts: string[] = []
    const allOf = own(schema, 'allOf')
    if (Array.isArray(allOf) && allOf.length > 0) {
      const items = allOf.map((p, i) => this.tsExpr(p, childLoc(at, 'allOf', String(i)), depth + 1, false, mode))
      parts.push(...items.map((x) => (x.includes(' | ') && !x.startsWith('{') ? `(${x})` : x)))
    }
    for (const comp of ['oneOf', 'anyOf'] as const) {
      const list = own(schema, comp)
      if (Array.isArray(list) && list.length > 0) {
        const variants = list.map((v, i) => this.tsExpr(v, childLoc(at, comp, String(i)), depth + 1, false, mode))
        const joined = [...new Set(variants)].join(' | ')
        parts.push(parts.length > 0 ? `(${joined})` : joined)
      }
    }

    const types = schemaTypes(schema)
    const hasOwnProps = isObject(own(schema, 'properties')) || own(schema, 'additionalProperties') !== undefined
    if (types.length > 0 || hasOwnProps) {
      const mapped = (types.length > 0 ? types : ['object']).map((t) => this.tsForType(t, schema, at, depth, mode))
      const ownType = [...new Set(mapped)].join(' | ')
      if (parts.length === 0) return ownType
      if (hasOwnProps || types.some((t) => t !== 'object')) parts.push(ownType)
    }
    if (parts.length > 0) return parts.join(' & ')
    return 'unknown'
  }

  private tsForType(type: string, schema: Record<string, unknown>, at: Loc, depth: number, mode?: 'request' | 'response'): string {
    switch (type) {
      case 'string':
        return 'string'
      case 'number':
      case 'integer':
        return 'number'
      case 'boolean':
        return 'boolean'
      case 'null':
        return 'null'
      case 'file':
        return 'Blob | File'
      case 'array': {
        const prefix = own(schema, 'prefixItems')
        const items = own(schema, 'items')
        if (Array.isArray(prefix) && items === false) {
          const els = prefix.map((p, i) => this.tsExpr(p, childLoc(at, 'prefixItems', String(i)), depth + 1, false, mode))
          return `[${els.join(', ')}]`
        }
        if (items !== undefined && !Array.isArray(items) && items !== false) {
          const inner = this.tsExpr(items, childLoc(at, 'items'), depth + 1, false, mode)
          return inner.includes(' | ') || inner.includes(' & ') ? `Array<${inner}>` : `${inner}[]`
        }
        return 'unknown[]'
      }
      case 'object': {
        const props = own(schema, 'properties')
        const propMap = isObject(props) ? props : null
        const add = own(schema, 'additionalProperties')
        const req = new Set(Array.isArray(own(schema, 'required')) ? (own(schema, 'required') as unknown[]).filter((r): r is string => typeof r === 'string') : [])
        const propNames = propMap ? Object.keys(propMap) : []
        if (propNames.length === 0 || !propMap) {
          if (isObject(add)) {
            const valType = this.tsExpr(add, childLoc(at, 'additionalProperties'), depth + 1, false, mode)
            return `Record<string, ${valType}>`
          }
          return 'Record<string, unknown>'
        }
        const pad = '  '.repeat(depth + 1)
        const closePad = '  '.repeat(depth)
        const lines: string[] = ['{']
        for (const name of propNames) {
          const pLoc = childLoc(at, 'properties', name)
          const pFollowed = this.refs.follow(propMap[name], pLoc)
          const pObj = isObject(pFollowed.value) ? pFollowed.value : null
          if (pObj) {
            if (mode === 'request' && own(pObj, 'readOnly') === true) continue
            if (mode === 'response' && own(pObj, 'writeOnly') === true) continue
          }
          if (this.comments && pObj) {
            const doc = jsdoc(pObj, pad)
            if (doc) lines.push(doc.trimEnd())
          }
          const isReadOnly = pObj && own(pObj, 'readOnly') === true ? 'readonly ' : ''
          const opt = req.has(name) ? '' : '?'
          const pType = this.tsExpr(propMap[name], pLoc, depth + 1, false, mode)
          lines.push(`${pad}${isReadOnly}${propKey(name)}${opt}: ${pType}`)
        }
        if (isObject(add)) {
          const valType = this.tsExpr(add, childLoc(at, 'additionalProperties'), depth + 1, false, mode)
          lines.push(`${pad}[key: string]: ${valType}`)
        }
        lines.push(`${closePad}}`)
        return lines.join('\n')
      }
      default:
        return 'unknown'
    }
  }

  zodExpr(raw: unknown, loc: Loc, depth: number, inlineRoot = false, mode?: 'request' | 'response'): string {
    if (depth > this.maxDepth) return 'z.unknown()'
    if (!inlineRoot) {
      const ref = this.refTarget(raw, loc)
      if (ref && !ref.hasModifyingSiblings) {
        const refKey = locKey(ref.loc)
        return this.active.has(refKey) ? `z.lazy(() => ${ref.name}Schema)` : `${ref.name}Schema`
      }
    }
    const followed = this.refs.follow(raw, loc)
    if (followed.stop || followed.cycle) return 'z.unknown()'
    const schema = followed.value
    if (schema === true) return 'z.unknown()'
    if (schema === false) return 'z.never()'
    if (!isObject(schema)) return 'z.unknown()'
    const at = followed.loc
    const key = locKey(at)
    if (!inlineRoot && this.active.has(key)) {
      const name = this.queued.get(key)?.name
      return name ? `z.lazy(() => ${name}Schema)` : 'z.unknown()'
    }
    this.active.add(key)
    try {
      const nullable = own(schema, 'nullable') === true
      let out = this.zodBody(schema, at, depth, mode)
      if (nullable && !out.endsWith('.nullable()')) out += '.nullable()'
      return out
    } finally {
      this.active.delete(key)
    }
  }

  private zodBody(schema: Record<string, unknown>, at: Loc, depth: number, mode?: 'request' | 'response'): string {
    if (Object.prototype.hasOwnProperty.call(schema, 'const')) return `z.literal(${JSON.stringify(own(schema, 'const'))})`
    const enumVals = own(schema, 'enum')
    if (Array.isArray(enumVals) && enumVals.length > 0) {
      if (enumVals.every((v): v is string => typeof v === 'string')) {
        return `z.enum([${enumVals.slice(0, 60).map((s) => JSON.stringify(s)).join(', ')}])`
      }
      const lits = enumVals.slice(0, 40).map((v) => `z.literal(${JSON.stringify(v)})`)
      return lits.length === 1 ? lits[0] : `z.union([${lits.join(', ')}])`
    }

    const parts: string[] = []
    const allOf = own(schema, 'allOf')
    if (Array.isArray(allOf) && allOf.length > 0) {
      for (let i = 0; i < allOf.length; i++) parts.push(this.zodExpr(allOf[i], childLoc(at, 'allOf', String(i)), depth + 1, false, mode))
    }
    for (const comp of ['oneOf', 'anyOf'] as const) {
      const list = own(schema, comp)
      if (Array.isArray(list) && list.length > 0) {
        const variants = list.map((v, i) => this.zodExpr(v, childLoc(at, comp, String(i)), depth + 1, false, mode))
        parts.push(variants.length === 1 ? variants[0] : `z.union([${variants.join(', ')}])`)
      }
    }

    const types = schemaTypes(schema)
    const hasOwnProps = isObject(own(schema, 'properties')) || own(schema, 'additionalProperties') !== undefined
    if (types.length > 0 || hasOwnProps) {
      const nonNull = types.filter((t) => t !== 'null')
      const hasNull = types.includes('null')
      const baseList = (nonNull.length > 0 ? nonNull : hasOwnProps ? ['object'] : ['null']).map((t) => this.zodForType(t, schema, at, depth, mode))
      let ownExpr = baseList.length === 1 ? baseList[0] : `z.union([${baseList.join(', ')}])`
      if (hasNull && nonNull.length > 0) ownExpr += '.nullable()'
      if (parts.length === 0) return ownExpr
      if (hasOwnProps || nonNull.some((t) => t !== 'object')) parts.push(ownExpr)
    }
    if (parts.length === 1) return parts[0]
    if (parts.length > 1) return parts.reduce((acc, cur) => `${acc}.and(${cur})`)
    return 'z.unknown()'
  }

  private zodForType(type: string, schema: Record<string, unknown>, at: Loc, depth: number, mode?: 'request' | 'response'): string {
    switch (type) {
      case 'string': {
        let s = 'z.string()'
        const fmt = str(own(schema, 'format'))
        if (fmt === 'email' || fmt === 'idn-email') s += '.email()'
        else if (fmt === 'uuid') s += '.uuid()'
        else if (fmt === 'uri' || fmt === 'url') s += '.url()'
        else if (fmt === 'date-time') s += '.datetime()'
        else if (fmt === 'date') s += '.date()'
        const minLen = own(schema, 'minLength')
        if (typeof minLen === 'number' && minLen >= 0) s += `.min(${minLen})`
        const maxLen = own(schema, 'maxLength')
        if (typeof maxLen === 'number' && maxLen >= 0) s += `.max(${maxLen})`
        const pattern = str(own(schema, 'pattern'))
        if (pattern) s += `.regex(new RegExp(${JSON.stringify(pattern)}))`
        return s
      }
      case 'integer':
      case 'number': {
        let s = type === 'integer' ? 'z.number().int()' : 'z.number()'
        const min = own(schema, 'minimum')
        const exMin = own(schema, 'exclusiveMinimum')
        if (typeof min === 'number') s += exMin === true ? `.gt(${min})` : `.min(${min})`
        if (typeof exMin === 'number') s += `.gt(${exMin})`
        const max = own(schema, 'maximum')
        const exMax = own(schema, 'exclusiveMaximum')
        if (typeof max === 'number') s += exMax === true ? `.lt(${max})` : `.max(${max})`
        if (typeof exMax === 'number') s += `.lt(${exMax})`
        const mult = own(schema, 'multipleOf')
        if (typeof mult === 'number' && mult > 0) s += `.multipleOf(${mult})`
        return s
      }
      case 'boolean':
        return 'z.boolean()'
      case 'null':
        return 'z.null()'
      case 'array': {
        const prefix = own(schema, 'prefixItems')
        const items = own(schema, 'items')
        if (Array.isArray(prefix) && items === false) {
          const els = prefix.map((p, i) => this.zodExpr(p, childLoc(at, 'prefixItems', String(i)), depth + 1, false, mode))
          return `z.tuple([${els.join(', ')}])`
        }
        const inner = items !== undefined && !Array.isArray(items) && items !== false
          ? this.zodExpr(items, childLoc(at, 'items'), depth + 1, false, mode)
          : 'z.unknown()'
        let s = `z.array(${inner})`
        const minI = own(schema, 'minItems')
        if (typeof minI === 'number' && minI >= 0) s += `.min(${minI})`
        const maxI = own(schema, 'maxItems')
        if (typeof maxI === 'number' && maxI >= 0) s += `.max(${maxI})`
        return s
      }
      case 'object': {
        const props = own(schema, 'properties')
        const propMap = isObject(props) ? props : null
        const add = own(schema, 'additionalProperties')
        const req = new Set(Array.isArray(own(schema, 'required')) ? (own(schema, 'required') as unknown[]).filter((r): r is string => typeof r === 'string') : [])
        const propNames = propMap ? Object.keys(propMap) : []
        if (propNames.length === 0 || !propMap) {
          if (isObject(add)) {
            return `z.record(z.string(), ${this.zodExpr(add, childLoc(at, 'additionalProperties'), depth + 1, false, mode)})`
          }
          return 'z.record(z.string(), z.unknown())'
        }
        const pad = '  '.repeat(depth + 1)
        const closePad = '  '.repeat(depth)
        const lines: string[] = ['z.object({']
        for (const name of propNames) {
          const pLoc = childLoc(at, 'properties', name)
          const pFollowed = this.refs.follow(propMap[name], pLoc)
          const pObj = isObject(pFollowed.value) ? pFollowed.value : null
          if (pObj) {
            if (mode === 'request' && own(pObj, 'readOnly') === true) continue
            if (mode === 'response' && own(pObj, 'writeOnly') === true) continue
          }
          let expr = this.zodExpr(propMap[name], pLoc, depth + 1, false, mode)
          if (!req.has(name)) expr += '.optional()'
          lines.push(`${pad}${propKey(name)}: ${expr},`)
        }
        let tail = `${closePad}})`
        if (add === false) tail += '.strict()'
        else if (isObject(add)) tail += `.catchall(${this.zodExpr(add, childLoc(at, 'additionalProperties'), depth + 1, false, mode)})`
        lines.push(tail)
        return lines.join('\n')
      }
      default:
        return 'z.unknown()'
    }
  }
}

function literalTs(value: unknown): string {
  if (value === null) return 'null'
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return JSON.stringify(value)
  return 'unknown'
}

function jsdoc(schema: Record<string, unknown>, pad: string): string {
  const desc = str(own(schema, 'description'))?.trim()
  const dep = own(schema, 'deprecated') === true
  if (!desc && !dep) return ''
  const firstLine = desc ? desc.split(/\r?\n/)[0].replace(/\*\//g, '* /').slice(0, 140) : ''
  const parts: string[] = []
  if (firstLine) parts.push(firstLine)
  if (dep) parts.push('@deprecated')
  if (parts.length === 1) return `${pad}/** ${parts[0]} */\n`
  return `${pad}/**\n${parts.map((p) => `${pad} * ${p}`).join('\n')}\n${pad} */\n`
}

/** Generates TypeScript or Zod declarations for a single schema plus its transitively referenced components. */
export function generateSchemaCode(
  refs: Refs,
  name: string,
  raw: unknown,
  loc: Loc,
  target: CodegenTarget,
  options: CodegenOptions = {}
): string {
  const gen = new Generator(refs, target, options)
  const safeName = gen.nameFor(locKey(loc), name)
  gen.emitted.add(locKey(loc))
  const main = gen.emitDeclaration(safeName, raw, loc)
  const deps = gen.drainQueue()
  const blocks: string[] = []
  if (target === 'zod' && (options.includeImport ?? true)) blocks.push("import { z } from 'zod'")
  blocks.push(...deps, main)
  return blocks.join('\n\n')
}

/** Generates TypeScript or Zod declarations for an operation's params, request body, responses and referenced schemas. */
export function generateOperationCode(
  model: OpenApiModel,
  refs: Refs,
  op: Operation,
  target: CodegenTarget,
  options: CodegenOptions = {}
): string {
  const gen = new Generator(refs, target, options)
  const details = operationDetails(model, refs, op)
  const base = toTypeName(op.operationId ?? `${op.method}_${op.route}`, 'Operation')
  const blocks: string[] = []

  // Parameters grouped into one Params type if any exist.
  if (details.params.length > 0) {
    const paramDecls: string[] = []
    for (const locKind of ['path', 'query', 'header', 'cookie'] as const) {
      const list = details.params.filter((p) => p.in === locKind)
      if (list.length === 0) continue
      const synthetic: Record<string, unknown> = {
        type: 'object',
        required: list.filter((p) => p.required).map((p) => p.name),
        properties: Object.fromEntries(list.map((p) => [p.name, p.schema ? p.schema.value : { type: 'string' }]))
      }
      const typeName = `${base}${toTypeName(locKind)}Params`
      paramDecls.push(gen.emitDeclaration(typeName, synthetic, { doc: '', path: [...op.loc.path, 'parameters', locKind] }, 'request'))
    }
    blocks.push(...paramDecls)
  }

  // Request body.
  const reqMedia = details.body?.media.find((m) => /json/i.test(m.type)) ?? details.body?.media[0]
  if (reqMedia?.schema && !reqMedia.schema.stop) {
    blocks.push(gen.emitDeclaration(`${base}RequestBody`, reqMedia.schema.value, reqMedia.schema.loc, 'request'))
  }

  // Responses.
  const responseNames: string[] = []
  for (const r of details.responses) {
    const m = r.media.find((x) => /json/i.test(x.type)) ?? r.media[0]
    if (!m) continue
    const schema = m.itemSchema ?? m.schema
    if (!schema || schema.stop) continue
    const suffix = /^[0-9]/.test(r.status) ? r.status.replace(/[^A-Za-z0-9]/g, '') : toTypeName(r.status)
    const rName = `${base}Response${suffix}`
    responseNames.push(rName)
    blocks.push(gen.emitDeclaration(rName, schema.value, schema.loc, 'response'))
  }
  if (responseNames.length > 1) {
    if (target === 'ts') blocks.push(`export type ${base}Response = ${responseNames.join(' | ')}`)
    else blocks.push(`export const ${base}ResponseSchema = z.union([${responseNames.map((n) => `${n}Schema`).join(', ')}])\nexport type ${base}Response = z.infer<typeof ${base}ResponseSchema>`)
  }

  const deps = gen.drainQueue()
  const out: string[] = []
  if (target === 'zod' && (options.includeImport ?? true)) out.push("import { z } from 'zod'")
  out.push(...deps, ...blocks)
  if (out.length === 0 || (target === 'zod' && out.length === 1 && (options.includeImport ?? true))) {
    return target === 'ts' ? `// ${op.method.toUpperCase()} ${op.route} has no typed parameters or bodies.` : `// ${op.method.toUpperCase()} ${op.route} has no typed parameters or bodies.`
  }
  return out.join('\n\n')
}

/**
 * Generates compact TypeScript definitions for a batch of schemas (deduplicating shared component
 * references once), used by Agent Briefs.
 */
export function generateSharedTypes(
  refs: Refs,
  entries: { name: string; raw: unknown; loc: Loc; mode?: 'request' | 'response' }[],
  options: CodegenOptions = {}
): { inline: Map<string, string>; shared: string[] } {
  const gen = new Generator(refs, 'ts', { ...options, comments: options.comments ?? false })
  const inline = new Map<string, string>()
  for (const entry of entries) {
    inline.set(entry.name, gen.tsExpr(entry.raw, entry.loc, 0, false, entry.mode))
  }
  const shared = gen.drainQueue()
  return { inline, shared }
}

/** Suggested filename for saving generated code (`Pet.ts`, `createBook.zod.ts`). */
export function codegenFilename(base: string, target: CodegenTarget): string {
  const clean = toTypeName(base, 'api-types')
  return target === 'zod' ? `${clean}.zod.ts` : `${clean}.types.ts`
}

/** Pointer label helper for comments. */
export function schemaPointer(loc: Loc): string {
  return loc.path.length ? '#' + toPointer(loc.path) : '#'
}
