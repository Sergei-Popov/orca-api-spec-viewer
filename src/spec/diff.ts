// Semantic diff between two API descriptions (OpenAPI 3.x / Swagger 2.0 and AsyncAPI 2/3),
// classifying every change as `breaking`, `non-breaking` or `info` depending on request vs
// response direction. Bounded in depth, visited pairs and change count so huge specs stay fast.

import type { Analysis } from '../analyze'
import type { AsyncApiModel } from './asyncapi'
import { messagePayload } from './asyncapi'
import { sameJson } from './json-text'
import { operationSecurity, type OpenApiModel, type Operation } from './openapi'
import { operationDetails } from './operation'
import { isObject, own } from './pointer'
import { locKey, type Loc, type Refs } from './refs'
import { schemaTypes } from './schema'

export type DiffSeverity = 'breaking' | 'non-breaking' | 'info'

export type DiffChangeKind =
  | 'op-removed'
  | 'op-added'
  | 'op-deprecated'
  | 'op-undeprecated'
  | 'op-id-changed'
  | 'security-added'
  | 'security-tightened'
  | 'security-relaxed'
  | 'param-added-required'
  | 'param-added-optional'
  | 'param-removed'
  | 'param-became-required'
  | 'param-became-optional'
  | 'body-became-required'
  | 'body-became-optional'
  | 'body-removed'
  | 'body-added'
  | 'media-removed'
  | 'media-added'
  | 'response-removed'
  | 'response-added'
  | 'header-removed'
  | 'header-added'
  | 'schema-type-changed'
  | 'schema-prop-removed'
  | 'schema-prop-added'
  | 'schema-prop-required'
  | 'schema-prop-optional'
  | 'schema-nullable-changed'
  | 'schema-enum-removed'
  | 'schema-enum-added'
  | 'schema-bound-tightened'
  | 'schema-bound-relaxed'
  | 'schema-pattern-changed'
  | 'schema-format-changed'
  | 'schema-additional-closed'
  | 'component-removed'
  | 'component-added'
  | 'channel-removed'
  | 'channel-added'
  | 'channel-address-changed'
  | 'action-changed'
  | 'message-removed'
  | 'message-added'

export interface DiffChange {
  severity: DiffSeverity
  scope: 'operation' | 'webhook' | 'component' | 'channel'
  subject: string
  method?: string
  /** Page key in the current (`after`) document when it still exists. */
  pageKey?: string
  line?: number
  /** Context inside the subject, e.g. `requestBody (application/json) · $.isbn`. */
  where?: string
  kind: DiffChangeKind
  params: Record<string, string>
}

export interface PageDiffSummary {
  status: 'added' | 'modified'
  breaking: number
  nonBreaking: number
  info: number
}

export interface SpecDiff {
  comparable: boolean
  changes: DiffChange[]
  counts: { breaking: number; nonBreaking: number; info: number }
  byPageKey: Map<string, PageDiffSummary>
  truncated: boolean
}

const MAX_CHANGES = 1000
const MAX_DEPTH = 10

interface DiffCtx {
  before: Analysis
  after: Analysis
  changes: DiffChange[]
  truncated: boolean
}

function addChange(ctx: DiffCtx, change: DiffChange): void {
  if (ctx.changes.length >= MAX_CHANGES) {
    ctx.truncated = true
    return
  }
  ctx.changes.push(change)
}

function lineIn(a: Analysis, loc: Loc | undefined): number | undefined {
  if (!loc || loc.doc !== '') return undefined
  return a.parsed.position(loc.path)?.line
}

export function diffAnalyses(before: Analysis, after: Analysis): SpecDiff {
  const empty = (comparable: boolean): SpecDiff => ({
    comparable,
    changes: [],
    counts: { breaking: 0, nonBreaking: 0, info: 0 },
    byPageKey: new Map(),
    truncated: false
  })
  if (!before.model || !after.model) return empty(false)
  if (before.model.kind !== after.model.kind) return empty(false)
  if (before.model.kind !== 'openapi' && before.model.kind !== 'asyncapi') return empty(false)

  const ctx: DiffCtx = { before, after, changes: [], truncated: false }
  if (before.model.kind === 'openapi' && after.model.kind === 'openapi') {
    diffOpenApi(ctx, before.model.model, after.model.model)
  } else if (before.model.kind === 'asyncapi' && after.model.kind === 'asyncapi') {
    diffAsyncApi(ctx, before.model.model, after.model.model)
  }

  // Sort breaking first, then non-breaking, then info, preserving discovery order inside each group.
  const rank: Record<DiffSeverity, number> = { breaking: 0, 'non-breaking': 1, info: 2 }
  ctx.changes.sort((a, b) => rank[a.severity] - rank[b.severity])

  const counts = { breaking: 0, nonBreaking: 0, info: 0 }
  const byPageKey = new Map<string, PageDiffSummary>()
  for (const c of ctx.changes) {
    if (c.severity === 'breaking') counts.breaking++
    else if (c.severity === 'non-breaking') counts.nonBreaking++
    else counts.info++
    if (!c.pageKey) continue
    let entry = byPageKey.get(c.pageKey)
    if (!entry) {
      const isAdded = c.kind === 'op-added' || c.kind === 'component-added' || c.kind === 'channel-added'
      entry = { status: isAdded ? 'added' : 'modified', breaking: 0, nonBreaking: 0, info: 0 }
      byPageKey.set(c.pageKey, entry)
    }
    if (c.severity === 'breaking') entry.breaking++
    else if (c.severity === 'non-breaking') entry.nonBreaking++
    else entry.info++
  }

  return { comparable: true, changes: ctx.changes, counts, byPageKey, truncated: ctx.truncated }
}

// OpenAPI diff --------------------------------------------------------------------------------

function opIdKey(op: Operation): string {
  return `${op.scope}:${op.method.toLowerCase()} ${op.route}`
}

function diffOpenApi(ctx: DiffCtx, before: OpenApiModel, after: OpenApiModel): void {
  const compareOpList = (bOps: Operation[], aOps: Operation[], scope: 'operation' | 'webhook') => {
    const bMap = new Map(bOps.map((op) => [opIdKey(op), op]))
    const aMap = new Map(aOps.map((op) => [opIdKey(op), op]))
    for (const [key, bOp] of bMap) {
      if (ctx.truncated) return
      const aOp = aMap.get(key)
      const subject = `${bOp.method.toUpperCase()} ${bOp.route}`
      if (!aOp) {
        addChange(ctx, { severity: 'breaking', scope, subject, method: bOp.method, kind: 'op-removed', params: { target: subject } })
        continue
      }
      diffOperation(ctx, before, after, bOp, aOp, scope)
    }
    for (const [key, aOp] of aMap) {
      if (ctx.truncated) return
      if (!bMap.has(key)) {
        const subject = `${aOp.method.toUpperCase()} ${aOp.route}`
        addChange(ctx, {
          severity: 'non-breaking',
          scope,
          subject,
          method: aOp.method,
          pageKey: aOp.key,
          line: lineIn(ctx.after, aOp.loc),
          kind: 'op-added',
          params: { target: subject }
        })
      }
    }
  }

  compareOpList(before.operations, after.operations, 'operation')
  compareOpList(before.webhooks, after.webhooks, 'webhook')

  // Component schemas.
  const bSchemas = new Map((before.components.get('schemas') ?? []).map((e) => [e.name, e]))
  const aSchemas = new Map((after.components.get('schemas') ?? []).map((e) => [e.name, e]))
  for (const [name, bEntry] of bSchemas) {
    if (ctx.truncated) return
    const aEntry = aSchemas.get(name)
    if (!aEntry) {
      addChange(ctx, { severity: 'breaking', scope: 'component', subject: name, kind: 'component-removed', params: { name } })
      continue
    }
    diffSchemas(
      ctx,
      bEntry.value,
      bEntry.loc,
      aEntry.value,
      aEntry.loc,
      'response',
      { scope: 'component', subject: name, pageKey: aEntry.key, line: lineIn(ctx.after, aEntry.loc), where: 'schema' },
      '$',
      0,
      new Set()
    )
  }
  for (const [name, aEntry] of aSchemas) {
    if (ctx.truncated) return
    if (!bSchemas.has(name)) {
      addChange(ctx, {
        severity: 'non-breaking',
        scope: 'component',
        subject: name,
        pageKey: aEntry.key,
        line: lineIn(ctx.after, aEntry.loc),
        kind: 'component-added',
        params: { name }
      })
    }
  }
}

function diffOperation(ctx: DiffCtx, bModel: OpenApiModel, aModel: OpenApiModel, bOp: Operation, aOp: Operation, scope: 'operation' | 'webhook'): void {
  const subject = `${aOp.method.toUpperCase()} ${aOp.route}`
  const base = { scope, subject, method: aOp.method, pageKey: aOp.key, line: lineIn(ctx.after, aOp.loc) }

  if (bOp.operationId && aOp.operationId && bOp.operationId !== aOp.operationId) {
    addChange(ctx, { ...base, severity: 'breaking', kind: 'op-id-changed', params: { before: bOp.operationId, after: aOp.operationId } })
  }
  if (!bOp.deprecated && aOp.deprecated) {
    addChange(ctx, { ...base, severity: 'info', kind: 'op-deprecated', params: {} })
  } else if (bOp.deprecated && !aOp.deprecated) {
    addChange(ctx, { ...base, severity: 'info', kind: 'op-undeprecated', params: {} })
  }

  // Security.
  diffSecurity(ctx, bModel, aModel, bOp, aOp, base)

  const bDet = operationDetails(bModel, ctx.before.refs, bOp)
  const aDet = operationDetails(aModel, ctx.after.refs, aOp)

  // Parameters.
  const bParams = new Map(bDet.params.map((p) => [`${p.in}:${p.name}`, p]))
  const aParams = new Map(aDet.params.map((p) => [`${p.in}:${p.name}`, p]))
  for (const [key, bp] of bParams) {
    const ap = aParams.get(key)
    const label = `${bp.in} "${bp.name}"`
    if (!ap) {
      addChange(ctx, { ...base, severity: 'breaking', where: label, kind: 'param-removed', params: { name: bp.name, in: bp.in } })
      continue
    }
    if (!bp.required && ap.required) {
      addChange(ctx, { ...base, severity: 'breaking', where: label, kind: 'param-became-required', params: { name: ap.name, in: ap.in } })
    } else if (bp.required && !ap.required) {
      addChange(ctx, { ...base, severity: 'non-breaking', where: label, kind: 'param-became-optional', params: { name: ap.name, in: ap.in } })
    }
    if (bp.schema && ap.schema && !bp.schema.stop && !ap.schema.stop) {
      diffSchemas(ctx, bp.schema.value, bp.schema.loc, ap.schema.value, ap.schema.loc, 'request', { ...base, where: label }, '$', 0, new Set())
    }
  }
  for (const [key, ap] of aParams) {
    if (!bParams.has(key)) {
      const label = `${ap.in} "${ap.name}"`
      addChange(ctx, {
        ...base,
        severity: ap.required ? 'breaking' : 'non-breaking',
        where: label,
        kind: ap.required ? 'param-added-required' : 'param-added-optional',
        params: { name: ap.name, in: ap.in }
      })
    }
  }

  // Request body.
  if (bDet.body && !aDet.body) {
    addChange(ctx, { ...base, severity: 'breaking', where: 'requestBody', kind: 'body-removed', params: {} })
  } else if (!bDet.body && aDet.body) {
    addChange(ctx, { ...base, severity: aDet.body.required ? 'breaking' : 'non-breaking', where: 'requestBody', kind: 'body-added', params: { required: String(aDet.body.required) } })
  } else if (bDet.body && aDet.body) {
    if (!bDet.body.required && aDet.body.required) {
      addChange(ctx, { ...base, severity: 'breaking', where: 'requestBody', kind: 'body-became-required', params: {} })
    } else if (bDet.body.required && !aDet.body.required) {
      addChange(ctx, { ...base, severity: 'non-breaking', where: 'requestBody', kind: 'body-became-optional', params: {} })
    }
    diffMediaLists(ctx, bDet.body.media, aDet.body.media, 'request', base, 'requestBody')
  }

  // Responses.
  const bRes = new Map(bDet.responses.map((r) => [r.status, r]))
  const aRes = new Map(aDet.responses.map((r) => [r.status, r]))
  for (const [status, br] of bRes) {
    const ar = aRes.get(status)
    const where = `response ${status}`
    if (!ar) {
      const isSuccess = /^2/.test(status) || status === 'default'
      addChange(ctx, { ...base, severity: isSuccess ? 'breaking' : 'non-breaking', where, kind: 'response-removed', params: { status } })
      continue
    }
    // Response headers.
    const bH = new Set(br.headers.map((h) => h.name.toLowerCase()))
    const aH = new Set(ar.headers.map((h) => h.name.toLowerCase()))
    for (const h of br.headers) {
      if (!aH.has(h.name.toLowerCase())) {
        addChange(ctx, { ...base, severity: 'breaking', where, kind: 'header-removed', params: { name: h.name, status } })
      }
    }
    for (const h of ar.headers) {
      if (!bH.has(h.name.toLowerCase())) {
        addChange(ctx, { ...base, severity: 'non-breaking', where, kind: 'header-added', params: { name: h.name, status } })
      }
    }
    diffMediaLists(ctx, br.media, ar.media, 'response', base, where)
  }
  for (const [status] of aRes) {
    if (!bRes.has(status)) {
      addChange(ctx, { ...base, severity: 'non-breaking', where: `response ${status}`, kind: 'response-added', params: { status } })
    }
  }
}

function diffSecurity(
  ctx: DiffCtx,
  bModel: OpenApiModel,
  aModel: OpenApiModel,
  bOp: Operation,
  aOp: Operation,
  base: Omit<DiffChange, 'severity' | 'kind' | 'params'>
): void {
  const bSec = operationSecurity(bModel, bOp)?.requirements ?? []
  const aSec = operationSecurity(aModel, aOp)?.requirements ?? []
  const bOpen = bSec.length === 0 || bSec.some((r) => Object.keys(r).length === 0)
  const aOpen = aSec.length === 0 || aSec.some((r) => Object.keys(r).length === 0)
  if (bOpen && !aOpen) {
    addChange(ctx, { ...base, severity: 'breaking', where: 'security', kind: 'security-added', params: { schemes: secNames(aSec) } })
    return
  }
  if (!bOpen && aOpen) {
    addChange(ctx, { ...base, severity: 'non-breaking', where: 'security', kind: 'security-relaxed', params: {} })
    return
  }
  if (bOpen && aOpen) return
  const bSet = new Set(bSec.map(reqSig))
  const aSet = new Set(aSec.map(reqSig))
  const removed = [...bSet].filter((s) => !aSet.has(s))
  const added = [...aSet].filter((s) => !bSet.has(s))
  if (removed.length > 0) {
    addChange(ctx, { ...base, severity: 'breaking', where: 'security', kind: 'security-tightened', params: { removed: removed.join(', ') } })
  } else if (added.length > 0) {
    addChange(ctx, { ...base, severity: 'non-breaking', where: 'security', kind: 'security-relaxed', params: { added: added.join(', ') } })
  }
}

function reqSig(req: Record<string, unknown>): string {
  return Object.keys(req)
    .sort()
    .map((k) => {
      const scopes = Array.isArray(req[k]) ? (req[k] as unknown[]).map(String).sort().join(' ') : ''
      return scopes ? `${k}(${scopes})` : k
    })
    .join(' + ')
}

function secNames(reqs: Record<string, unknown>[]): string {
  return [...new Set(reqs.flatMap((r) => Object.keys(r)))].join(', ')
}

function diffMediaLists(
  ctx: DiffCtx,
  bMedia: { type: string; schema?: { value: unknown; loc: Loc; stop?: unknown } }[],
  aMedia: { type: string; schema?: { value: unknown; loc: Loc; stop?: unknown } }[],
  direction: 'request' | 'response',
  base: Omit<DiffChange, 'severity' | 'kind' | 'params'>,
  prefix: string
): void {
  const bMap = new Map(bMedia.map((m) => [m.type, m]))
  const aMap = new Map(aMedia.map((m) => [m.type, m]))
  for (const [type, bm] of bMap) {
    const am = aMap.get(type)
    if (!am) {
      addChange(ctx, { ...base, severity: 'breaking', where: `${prefix} (${type})`, kind: 'media-removed', params: { type } })
      continue
    }
    if (bm.schema && am.schema && !bm.schema.stop && !am.schema.stop) {
      diffSchemas(ctx, bm.schema.value, bm.schema.loc, am.schema.value, am.schema.loc, direction, { ...base, where: `${prefix} (${type})` }, '$', 0, new Set())
    }
  }
  for (const [type] of aMap) {
    if (!bMap.has(type)) {
      addChange(ctx, { ...base, severity: 'non-breaking', where: `${prefix} (${type})`, kind: 'media-added', params: { type } })
    }
  }
}

// AsyncAPI diff -------------------------------------------------------------------------------

function diffAsyncApi(ctx: DiffCtx, before: AsyncApiModel, after: AsyncApiModel): void {
  const bOps = new Map(before.operations.map((o) => [o.id, o]))
  const aOps = new Map(after.operations.map((o) => [o.id, o]))
  for (const [id, bo] of bOps) {
    const ao = aOps.get(id)
    if (!ao) {
      addChange(ctx, { severity: 'breaking', scope: 'operation', subject: id, method: bo.action, kind: 'op-removed', params: { target: id } })
      continue
    }
    const base = { scope: 'operation' as const, subject: id, method: ao.action, pageKey: ao.key, line: lineIn(ctx.after, ao.loc) }
    if (bo.action !== ao.action) {
      addChange(ctx, { ...base, severity: 'breaking', kind: 'action-changed', params: { before: bo.action, after: ao.action } })
    }
    const direction = ao.action === 'receive' || ao.action === 'publish' ? 'request' : 'response'
    const bMsgs = new Map(bo.messages.map((m) => [m.name, m]))
    const aMsgs = new Map(ao.messages.map((m) => [m.name, m]))
    for (const [mName, bm] of bMsgs) {
      const am = aMsgs.get(mName)
      if (!am) {
        addChange(ctx, { ...base, severity: 'breaking', where: `message "${mName}"`, kind: 'message-removed', params: { name: mName } })
        continue
      }
      const bp = messagePayload(bm.value, bm.loc, before.family, ctx.before.refs)
      const ap = messagePayload(am.value, am.loc, after.family, ctx.after.refs)
      if (bp && ap && !bp.source && !ap.source) {
        diffSchemas(ctx, bp.value, bp.loc, ap.value, ap.loc, direction, { ...base, where: `message "${mName}"` }, '$', 0, new Set())
      }
    }
    for (const [mName] of aMsgs) {
      if (!bMsgs.has(mName)) {
        addChange(ctx, { ...base, severity: 'non-breaking', where: `message "${mName}"`, kind: 'message-added', params: { name: mName } })
      }
    }
  }
  for (const [id, ao] of aOps) {
    if (!bOps.has(id)) {
      addChange(ctx, { severity: 'non-breaking', scope: 'operation', subject: id, method: ao.action, pageKey: ao.key, line: lineIn(ctx.after, ao.loc), kind: 'op-added', params: { target: id } })
    }
  }

  const bChs = new Map(before.channels.map((c) => [c.id, c]))
  const aChs = new Map(after.channels.map((c) => [c.id, c]))
  for (const [id, bc] of bChs) {
    const ac = aChs.get(id)
    if (!ac) {
      addChange(ctx, { severity: 'breaking', scope: 'channel', subject: id, kind: 'channel-removed', params: { name: id } })
    } else if (bc.address !== ac.address) {
      addChange(ctx, {
        severity: 'breaking',
        scope: 'channel',
        subject: id,
        pageKey: ac.key,
        line: lineIn(ctx.after, ac.loc),
        kind: 'channel-address-changed',
        params: { before: bc.address ?? '', after: ac.address ?? '' }
      })
    }
  }
  for (const [id, ac] of aChs) {
    if (!bChs.has(id)) {
      addChange(ctx, { severity: 'non-breaking', scope: 'channel', subject: id, pageKey: ac.key, line: lineIn(ctx.after, ac.loc), kind: 'channel-added', params: { name: id } })
    }
  }
}

// Recursive schema diff -----------------------------------------------------------------------

function childLoc(loc: Loc, ...segments: string[]): Loc {
  return { ...loc, path: [...loc.path, ...segments] }
}

function propPath(base: string, key: string): string {
  return /^[A-Za-z_$][\w$]*$/.test(key) ? `${base}.${key}` : `${base}[${JSON.stringify(key)}]`
}

function flattenObject(refs: Refs, raw: unknown, loc: Loc, depth = 0, seen = new Set<string>()): { props: Map<string, { value: unknown; loc: Loc }>; required: Set<string>; additional: unknown } {
  const props = new Map<string, { value: unknown; loc: Loc }>()
  const required = new Set<string>()
  let additional: unknown = undefined
  const f = refs.follow(raw, loc)
  if (f.stop || f.cycle || !isObject(f.value)) return { props, required, additional }
  const key = locKey(f.loc)
  if (seen.has(key) || depth > 6) return { props, required, additional }
  seen.add(key)
  const s = f.value
  const allOf = own(s, 'allOf')
  if (Array.isArray(allOf)) {
    allOf.forEach((part, idx) => {
      const inner = flattenObject(refs, part, childLoc(f.loc, 'allOf', String(idx)), depth + 1, seen)
      for (const [k, v] of inner.props) props.set(k, v)
      for (const r of inner.required) required.add(r)
      if (inner.additional !== undefined) additional = inner.additional
    })
  }
  const ownProps = own(s, 'properties')
  if (isObject(ownProps)) {
    for (const k of Object.keys(ownProps)) props.set(k, { value: ownProps[k], loc: childLoc(f.loc, 'properties', k) })
  }
  const req = own(s, 'required')
  if (Array.isArray(req)) for (const r of req) if (typeof r === 'string') required.add(r)
  if (own(s, 'additionalProperties') !== undefined) additional = own(s, 'additionalProperties')
  return { props, required, additional }
}

function effectiveTypes(s: Record<string, unknown>): { types: string[]; nullable: boolean } {
  const types = schemaTypes(s)
  const nullable = types.includes('null') || own(s, 'nullable') === true
  return { types: types.filter((t) => t !== 'null').sort(), nullable }
}

function diffSchemas(
  ctx: DiffCtx,
  bRaw: unknown,
  bLoc: Loc,
  aRaw: unknown,
  aLoc: Loc,
  direction: 'request' | 'response',
  base: Omit<DiffChange, 'severity' | 'kind' | 'params'>,
  jpath: string,
  depth: number,
  seen: Set<string>
): void {
  if (ctx.truncated || depth > MAX_DEPTH) return
  const bf = ctx.before.refs.follow(bRaw, bLoc)
  const af = ctx.after.refs.follow(aRaw, aLoc)
  if (bf.stop || af.stop || bf.cycle || af.cycle) return
  if (!isObject(bf.value) || !isObject(af.value)) return

  const pairKey = `${locKey(bf.loc)}\u0000${locKey(af.loc)}`
  if (seen.has(pairKey)) return
  const nextSeen = new Set(seen)
  nextSeen.add(pairKey)

  const bs = bf.value
  const as = af.value
  const where = base.where ? `${base.where} · ${jpath}` : jpath

  // Type & nullability.
  const bt = effectiveTypes(bs)
  const at = effectiveTypes(as)
  if (bt.types.join('|') !== at.types.join('|') && (bt.types.length > 0 || at.types.length > 0)) {
    const widened = bt.types.every((t) => at.types.includes(t) || (t === 'integer' && at.types.includes('number')))
    const narrowed = at.types.every((t) => bt.types.includes(t) || (t === 'integer' && bt.types.includes('number')))
    let severity: DiffSeverity = 'breaking'
    if (direction === 'request' && widened) severity = 'non-breaking'
    else if (direction === 'response' && narrowed) severity = 'non-breaking'
    addChange(ctx, {
      ...base,
      where,
      severity,
      kind: 'schema-type-changed',
      params: { before: bt.types.join(' | ') || 'any', after: at.types.join(' | ') || 'any' }
    })
    return
  }
  if (bt.nullable !== at.nullable) {
    // Request: nullable true→false breaks callers sending null. Response: false→true breaks callers expecting non-null.
    const breaking = direction === 'request' ? bt.nullable && !at.nullable : !bt.nullable && at.nullable
    addChange(ctx, {
      ...base,
      where,
      severity: breaking ? 'breaking' : 'non-breaking',
      kind: 'schema-nullable-changed',
      params: { before: String(bt.nullable), after: String(at.nullable) }
    })
  }

  // Enum.
  const bEnum = own(bs, 'enum')
  const aEnum = own(as, 'enum')
  if (Array.isArray(bEnum) && Array.isArray(aEnum)) {
    const removed = bEnum.filter((v) => !aEnum.some((u) => sameJson(v, u)))
    const added = aEnum.filter((v) => !bEnum.some((u) => sameJson(v, u)))
    if (removed.length > 0) {
      addChange(ctx, {
        ...base,
        where,
        severity: direction === 'request' ? 'breaking' : 'non-breaking',
        kind: 'schema-enum-removed',
        params: { values: removed.slice(0, 5).map(String).join(', ') }
      })
    }
    if (added.length > 0) {
      addChange(ctx, {
        ...base,
        where,
        severity: direction === 'response' ? 'breaking' : 'non-breaking',
        kind: 'schema-enum-added',
        params: { values: added.slice(0, 5).map(String).join(', ') }
      })
    }
  }

  // Bounds & format & pattern.
  diffNumericBound(ctx, bs, as, 'minimum', 'lower', direction, { ...base, where })
  diffNumericBound(ctx, bs, as, 'maximum', 'upper', direction, { ...base, where })
  diffNumericBound(ctx, bs, as, 'minLength', 'lower', direction, { ...base, where })
  diffNumericBound(ctx, bs, as, 'maxLength', 'upper', direction, { ...base, where })
  diffNumericBound(ctx, bs, as, 'minItems', 'lower', direction, { ...base, where })
  diffNumericBound(ctx, bs, as, 'maxItems', 'upper', direction, { ...base, where })

  const bPat = typeof own(bs, 'pattern') === 'string' ? (own(bs, 'pattern') as string) : undefined
  const aPat = typeof own(as, 'pattern') === 'string' ? (own(as, 'pattern') as string) : undefined
  if (bPat !== aPat && (bPat !== undefined || aPat !== undefined)) {
    const breaking = direction === 'request' ? aPat !== undefined : bPat !== undefined && aPat === undefined
    addChange(ctx, { ...base, where, severity: breaking ? 'breaking' : 'non-breaking', kind: 'schema-pattern-changed', params: { before: bPat ?? '—', after: aPat ?? '—' } })
  }

  const bFmt = typeof own(bs, 'format') === 'string' ? (own(bs, 'format') as string) : undefined
  const aFmt = typeof own(as, 'format') === 'string' ? (own(as, 'format') as string) : undefined
  if (bFmt !== aFmt && (bFmt !== undefined || aFmt !== undefined)) {
    const breaking = direction === 'request' ? aFmt !== undefined : bFmt !== undefined
    addChange(ctx, { ...base, where, severity: breaking ? 'breaking' : 'info', kind: 'schema-format-changed', params: { before: bFmt ?? '—', after: aFmt ?? '—' } })
  }

  // Object properties (including allOf).
  const bObj = flattenObject(ctx.before.refs, bs, bf.loc)
  const aObj = flattenObject(ctx.after.refs, as, af.loc)
  if (bObj.props.size > 0 || aObj.props.size > 0) {
    if (bObj.additional !== false && aObj.additional === false && direction === 'request') {
      addChange(ctx, { ...base, where, severity: 'breaking', kind: 'schema-additional-closed', params: {} })
    }
    for (const [name, bProp] of bObj.props) {
      const aProp = aObj.props.get(name)
      const childPath = propPath(jpath, name)
      const childWhere = base.where ? `${base.where} · ${childPath}` : childPath
      if (!aProp) {
        const breaking = direction === 'response' || aObj.additional === false
        addChange(ctx, { ...base, where: childWhere, severity: breaking ? 'breaking' : 'info', kind: 'schema-prop-removed', params: { name } })
        continue
      }
      const wasReq = bObj.required.has(name)
      const isReq = aObj.required.has(name)
      if (!wasReq && isReq) {
        addChange(ctx, { ...base, where: childWhere, severity: direction === 'request' ? 'breaking' : 'non-breaking', kind: 'schema-prop-required', params: { name } })
      } else if (wasReq && !isReq) {
        addChange(ctx, { ...base, where: childWhere, severity: direction === 'response' ? 'breaking' : 'non-breaking', kind: 'schema-prop-optional', params: { name } })
      }
      diffSchemas(ctx, bProp.value, bProp.loc, aProp.value, aProp.loc, direction, base, childPath, depth + 1, nextSeen)
    }
    for (const [name] of aObj.props) {
      if (!bObj.props.has(name)) {
        const isReq = aObj.required.has(name)
        const childPath = propPath(jpath, name)
        const childWhere = base.where ? `${base.where} · ${childPath}` : childPath
        const breaking = direction === 'request' && isReq
        addChange(ctx, {
          ...base,
          where: childWhere,
          severity: breaking ? 'breaking' : 'non-breaking',
          kind: breaking ? 'schema-prop-required' : 'schema-prop-added',
          params: { name }
        })
      }
    }
  }

  // Array items.
  const bItems = own(bs, 'items')
  const aItems = own(as, 'items')
  if (bItems !== undefined && aItems !== undefined && !Array.isArray(bItems) && !Array.isArray(aItems)) {
    diffSchemas(ctx, bItems, childLoc(bf.loc, 'items'), aItems, childLoc(af.loc, 'items'), direction, base, `${jpath}[]`, depth + 1, nextSeen)
  }
}

function diffNumericBound(
  ctx: DiffCtx,
  bs: Record<string, unknown>,
  as: Record<string, unknown>,
  key: string,
  side: 'lower' | 'upper',
  direction: 'request' | 'response',
  base: Omit<DiffChange, 'severity' | 'kind' | 'params'>
): void {
  const bv = typeof own(bs, key) === 'number' ? (own(bs, key) as number) : undefined
  const av = typeof own(as, key) === 'number' ? (own(as, key) as number) : undefined
  if (bv === av) return
  const tightened =
    side === 'lower'
      ? av !== undefined && (bv === undefined || av > bv)
      : av !== undefined && (bv === undefined || av < bv)
  const breaking = direction === 'request' ? tightened : !tightened
  addChange(ctx, {
    ...base,
    severity: breaking ? 'breaking' : 'non-breaking',
    kind: tightened ? 'schema-bound-tightened' : 'schema-bound-relaxed',
    params: { keyword: key, before: bv === undefined ? 'none' : String(bv), after: av === undefined ? 'none' : String(av) }
  })
}

/** Crisp English text for a DiffChange (used in Agent Diff Reviews). */
export function formatDiffChangeEn(c: DiffChange): string {
  const p = c.params
  switch (c.kind) {
    case 'op-removed':
      return `Removed operation ${p.target}`
    case 'op-added':
      return `Added operation ${p.target}`
    case 'op-deprecated':
      return 'Marked as deprecated'
    case 'op-undeprecated':
      return 'No longer deprecated'
    case 'op-id-changed':
      return `operationId changed from "${p.before}" to "${p.after}"`
    case 'security-added':
      return `Authentication is now required (${p.schemes})`
    case 'security-tightened':
      return `Security option removed: ${p.removed}`
    case 'security-relaxed':
      return p.added ? `Added security option: ${p.added}` : 'Authentication requirement removed'
    case 'param-added-required':
      return `Added required ${p.in} parameter "${p.name}"`
    case 'param-added-optional':
      return `Added optional ${p.in} parameter "${p.name}"`
    case 'param-removed':
      return `Removed ${p.in} parameter "${p.name}"`
    case 'param-became-required':
      return `Parameter "${p.name}" (${p.in}) became required`
    case 'param-became-optional':
      return `Parameter "${p.name}" (${p.in}) became optional`
    case 'body-became-required':
      return 'Request body became required'
    case 'body-became-optional':
      return 'Request body became optional'
    case 'body-removed':
      return 'Request body removed'
    case 'body-added':
      return p.required === 'true' ? 'Added required request body' : 'Added optional request body'
    case 'media-removed':
      return `Removed media type ${p.type}`
    case 'media-added':
      return `Added media type ${p.type}`
    case 'response-removed':
      return `Removed response ${p.status}`
    case 'response-added':
      return `Added response ${p.status}`
    case 'header-removed':
      return `Removed response header "${p.name}" on ${p.status}`
    case 'header-added':
      return `Added response header "${p.name}" on ${p.status}`
    case 'schema-type-changed':
      return `Type changed from ${p.before} to ${p.after}`
    case 'schema-prop-removed':
      return `Removed property "${p.name}"`
    case 'schema-prop-added':
      return `Added property "${p.name}"`
    case 'schema-prop-required':
      return `Property "${p.name}" is now required`
    case 'schema-prop-optional':
      return `Property "${p.name}" is no longer required`
    case 'schema-nullable-changed':
      return p.after === 'true' ? 'Became nullable' : 'No longer nullable'
    case 'schema-enum-removed':
      return `Removed enum value(s): ${p.values}`
    case 'schema-enum-added':
      return `Added enum value(s): ${p.values}`
    case 'schema-bound-tightened':
      return `Tightened ${p.keyword}: ${p.before} → ${p.after}`
    case 'schema-bound-relaxed':
      return `Relaxed ${p.keyword}: ${p.before} → ${p.after}`
    case 'schema-pattern-changed':
      return `Pattern changed: ${p.before} → ${p.after}`
    case 'schema-format-changed':
      return `Format changed: ${p.before} → ${p.after}`
    case 'schema-additional-closed':
      return 'Disallowed additional properties (additionalProperties: false)'
    case 'component-removed':
      return `Removed component schema "${p.name}"`
    case 'component-added':
      return `Added component schema "${p.name}"`
    case 'channel-removed':
      return `Removed channel "${p.name}"`
    case 'channel-added':
      return `Added channel "${p.name}"`
    case 'channel-address-changed':
      return `Channel address changed from "${p.before}" to "${p.after}"`
    case 'action-changed':
      return `Operation action changed from ${p.before} to ${p.after}`
    case 'message-removed':
      return `Removed message "${p.name}"`
    case 'message-added':
      return `Added message "${p.name}"`
  }
}
