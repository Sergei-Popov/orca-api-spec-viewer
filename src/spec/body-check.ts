// Offline payload validator against an OpenAPI / AsyncAPI JSON Schema. Parses JSON or JSONC
// text and reports path-level contract mismatches (type, required, additionalProperties, enum,
// bounds, pattern, format, allOf/oneOf/anyOf/not/if-then-else, readOnly/writeOnly). Bounded in
// depth, nodes and issue count so adversarial inputs never freeze the tab.

import { parseText } from '../parse/index'
import { duplicateIndexes, jsonText, sameJson } from './json-text'
import { isObject, own } from './pointer'
import { locKey, refOf, type Loc, type Refs } from './refs'
import { refName, schemaTypes } from './schema'

export type PayloadIssueKind =
  | 'syntax'
  | 'type'
  | 'const'
  | 'enum'
  | 'required'
  | 'additional-property'
  | 'min-properties'
  | 'max-properties'
  | 'dependent-required'
  | 'min-items'
  | 'max-items'
  | 'unique-items'
  | 'contains'
  | 'minimum'
  | 'maximum'
  | 'exclusive-minimum'
  | 'exclusive-maximum'
  | 'multiple-of'
  | 'min-length'
  | 'max-length'
  | 'pattern'
  | 'format'
  | 'one-of'
  | 'any-of'
  | 'not'
  | 'false-schema'
  | 'read-only'
  | 'write-only'

export interface PayloadIssue {
  /** JSONPath to the offending value, e.g. `$`, `$.book.isbn`, `$.items[0]`. */
  path: string
  severity: 'error' | 'warning'
  kind: PayloadIssueKind
  expected?: string
  actual?: string
  detail?: string
  line?: number
  column?: number
}

export interface PayloadValidationOptions {
  /** In `request` mode, `readOnly` fields trigger a warning; in `response`, `writeOnly` ones do. */
  mode?: 'request' | 'response'
  maxIssues?: number
  maxDepth?: number
  maxSteps?: number
}

export interface PayloadValidationResult {
  valid: boolean
  value?: unknown
  issues: PayloadIssue[]
  truncated: boolean
}

interface State {
  mode: 'request' | 'response'
  maxIssues: number
  maxDepth: number
  steps: number
  maxSteps: number
  issues: PayloadIssue[]
  truncated: boolean
}

export function validatePayloadText(
  refs: Refs,
  schema: unknown,
  loc: Loc,
  rawText: string,
  options: PayloadValidationOptions = {}
): PayloadValidationResult {
  const trimmed = rawText.trim()
  if (!trimmed) {
    return {
      valid: false,
      issues: [{ path: '$', severity: 'error', kind: 'syntax', detail: 'Empty input', line: 1, column: 1 }],
      truncated: false
    }
  }
  const parsed = parseText(rawText)
  const syntax = parsed.issues.find((i) => i.severity === 'error')
  if (syntax) {
    const pos = syntax.offset !== undefined ? parsed.lines.position(syntax.offset) : { line: 1, column: 1 }
    return {
      valid: false,
      issues: [{ path: '$', severity: 'error', kind: 'syntax', detail: syntax.message, line: pos.line, column: pos.column }],
      truncated: false
    }
  }
  const result = validatePayload(refs, schema, loc, parsed.value, options)
  return { ...result, value: parsed.value }
}

export function validatePayload(
  refs: Refs,
  schema: unknown,
  loc: Loc,
  value: unknown,
  options: PayloadValidationOptions = {}
): PayloadValidationResult {
  const state: State = {
    mode: options.mode ?? 'request',
    maxIssues: options.maxIssues ?? 100,
    maxDepth: options.maxDepth ?? 32,
    steps: 0,
    maxSteps: options.maxSteps ?? 20_000,
    issues: [],
    truncated: false
  }
  check(refs, schema, loc, value, '$', state, 0, new Set())
  return {
    valid: !state.issues.some((i) => i.severity === 'error'),
    value,
    issues: state.issues,
    truncated: state.truncated
  }
}

function pushIssue(state: State, issue: PayloadIssue): void {
  if (state.issues.length >= state.maxIssues) {
    state.truncated = true
    return
  }
  state.issues.push(issue)
}

function childLoc(loc: Loc, ...segments: string[]): Loc {
  return { ...loc, path: [...loc.path, ...segments] }
}

function propPath(base: string, key: string): string {
  return /^[A-Za-z_$][\w$]*$/.test(key) ? `${base}.${key}` : `${base}[${JSON.stringify(key)}]`
}

function valueType(value: unknown): string {
  if (value === null) return 'null'
  if (Array.isArray(value)) return 'array'
  if (Number.isInteger(value)) return 'integer'
  return typeof value
}

function preview(value: unknown): string {
  const { text, cut } = jsonText(value, { maxLength: 60 })
  return cut ? text.slice(0, 59) + '…' : text
}

function matchesType(value: unknown, types: string[], nullable: boolean): boolean {
  if (value === null && nullable) return true
  if (types.length === 0) return true
  return types.some((t) => {
    switch (t) {
      case 'null':
        return value === null
      case 'string':
        return typeof value === 'string'
      case 'integer':
        return Number.isInteger(value)
      case 'number':
        return typeof value === 'number'
      case 'boolean':
        return typeof value === 'boolean'
      case 'array':
        return Array.isArray(value)
      case 'object':
        return isObject(value)
      default:
        return true
    }
  })
}

function check(
  refs: Refs,
  rawSchema: unknown,
  loc: Loc,
  value: unknown,
  jpath: string,
  state: State,
  depth: number,
  active: Set<string>
): void {
  if (++state.steps > state.maxSteps || depth > state.maxDepth) {
    state.truncated = true
    return
  }
  if (state.issues.length >= state.maxIssues) {
    state.truncated = true
    return
  }
  const followed = refs.follow(rawSchema, loc)
  if (followed.stop || followed.cycle) return
  const schema = followed.value
  if (schema === true || schema === undefined) return
  if (schema === false) {
    pushIssue(state, { path: jpath, severity: 'error', kind: 'false-schema', actual: valueType(value) })
    return
  }
  if (!isObject(schema)) return

  // Guard against validating the same schema node against the same path in a cycle.
  const visitKey = `${jpath}\u0000${locKey(followed.loc)}`
  if (active.has(visitKey)) return
  const nextActive = new Set(active)
  nextActive.add(visitKey)
  const at = followed.loc

  // ReadOnly / writeOnly checks (warnings, since APIs sometimes echo fields back).
  if (state.mode === 'request' && own(schema, 'readOnly') === true && value !== undefined) {
    pushIssue(state, { path: jpath, severity: 'warning', kind: 'read-only' })
  }
  if (state.mode === 'response' && own(schema, 'writeOnly') === true && value !== undefined) {
    pushIssue(state, { path: jpath, severity: 'warning', kind: 'write-only' })
  }

  // Type check.
  const explicitType = own(schema, 'type')
  const types = schemaTypes(schema)
  const nullable = types.includes('null') || own(schema, 'nullable') === true
  if ((explicitType !== undefined || types.length > 0) && !matchesType(value, types, nullable)) {
    const allowed = nullable && !types.includes('null') ? [...types, 'null'] : types
    pushIssue(state, { path: jpath, severity: 'error', kind: 'type', expected: allowed.join(' | '), actual: valueType(value) })
    // Skip keyword checks for wrong primitive type, still check compositions if any.
    checkCompositions(refs, schema, at, value, jpath, state, depth, nextActive)
    return
  }

  // Const & enum.
  if (Object.prototype.hasOwnProperty.call(schema, 'const')) {
    const c = own(schema, 'const')
    if (!sameJson(value, c)) {
      pushIssue(state, { path: jpath, severity: 'error', kind: 'const', expected: preview(c), actual: preview(value) })
    }
  }
  const enumVals = own(schema, 'enum')
  if (Array.isArray(enumVals) && !(value === null && nullable)) {
    if (!enumVals.some((v) => sameJson(v, value))) {
      const shown = enumVals.slice(0, 8).map(preview).join(', ') + (enumVals.length > 8 ? ', …' : '')
      pushIssue(state, { path: jpath, severity: 'error', kind: 'enum', expected: shown, actual: preview(value) })
    }
  }

  // Numbers.
  if (typeof value === 'number') {
    const min = own(schema, 'minimum')
    const exMin = own(schema, 'exclusiveMinimum')
    if (typeof min === 'number') {
      if (exMin === true ? value <= min : value < min) {
        pushIssue(state, { path: jpath, severity: 'error', kind: exMin === true ? 'exclusive-minimum' : 'minimum', expected: String(min), actual: String(value) })
      }
    }
    if (typeof exMin === 'number' && value <= exMin) {
      pushIssue(state, { path: jpath, severity: 'error', kind: 'exclusive-minimum', expected: String(exMin), actual: String(value) })
    }
    const max = own(schema, 'maximum')
    const exMax = own(schema, 'exclusiveMaximum')
    if (typeof max === 'number') {
      if (exMax === true ? value >= max : value > max) {
        pushIssue(state, { path: jpath, severity: 'error', kind: exMax === true ? 'exclusive-maximum' : 'maximum', expected: String(max), actual: String(value) })
      }
    }
    if (typeof exMax === 'number' && value >= exMax) {
      pushIssue(state, { path: jpath, severity: 'error', kind: 'exclusive-maximum', expected: String(exMax), actual: String(value) })
    }
    const mult = own(schema, 'multipleOf')
    if (typeof mult === 'number' && mult > 0) {
      const q = value / mult
      if (Math.abs(q - Math.round(q)) > 1e-9) {
        pushIssue(state, { path: jpath, severity: 'error', kind: 'multiple-of', expected: String(mult), actual: String(value) })
      }
    }
    const fmt = own(schema, 'format')
    if (fmt === 'int32' && (!Number.isInteger(value) || value < -2147483648 || value > 2147483647)) {
      pushIssue(state, { path: jpath, severity: 'error', kind: 'format', expected: 'int32', actual: String(value) })
    } else if (fmt === 'int64' && !Number.isSafeInteger(value)) {
      pushIssue(state, { path: jpath, severity: 'error', kind: 'format', expected: 'int64', actual: String(value) })
    }
  }

  // Strings.
  if (typeof value === 'string') {
    const len = [...value].length
    const minLen = own(schema, 'minLength')
    if (typeof minLen === 'number' && minLen >= 0 && len < minLen) {
      pushIssue(state, { path: jpath, severity: 'error', kind: 'min-length', expected: String(minLen), actual: String(len) })
    }
    const maxLen = own(schema, 'maxLength')
    if (typeof maxLen === 'number' && maxLen >= 0 && len > maxLen) {
      pushIssue(state, { path: jpath, severity: 'error', kind: 'max-length', expected: String(maxLen), actual: String(len) })
    }
    const pattern = own(schema, 'pattern')
    if (typeof pattern === 'string' && value.length <= 4000) {
      const ok = testPattern(pattern, value)
      if (ok === false) {
        pushIssue(state, { path: jpath, severity: 'error', kind: 'pattern', expected: pattern, actual: preview(value) })
      }
    }
    const fmt = own(schema, 'format')
    if (typeof fmt === 'string' && !validFormat(fmt, value)) {
      pushIssue(state, { path: jpath, severity: 'error', kind: 'format', expected: fmt, actual: preview(value) })
    }
  }

  // Arrays.
  if (Array.isArray(value)) {
    const minItems = own(schema, 'minItems')
    if (typeof minItems === 'number' && minItems >= 0 && value.length < minItems) {
      pushIssue(state, { path: jpath, severity: 'error', kind: 'min-items', expected: String(minItems), actual: String(value.length) })
    }
    const maxItems = own(schema, 'maxItems')
    if (typeof maxItems === 'number' && maxItems >= 0 && value.length > maxItems) {
      pushIssue(state, { path: jpath, severity: 'error', kind: 'max-items', expected: String(maxItems), actual: String(value.length) })
    }
    if (own(schema, 'uniqueItems') === true && duplicateIndexes(value).length > 0) {
      pushIssue(state, { path: jpath, severity: 'error', kind: 'unique-items' })
    }
    const prefix = own(schema, 'prefixItems')
    const items = own(schema, 'items')
    let prefixLen = 0
    if (Array.isArray(prefix)) {
      prefixLen = prefix.length
      for (let i = 0; i < Math.min(value.length, prefix.length); i++) {
        check(refs, prefix[i], childLoc(at, 'prefixItems', String(i)), value[i], `${jpath}[${i}]`, state, depth + 1, nextActive)
      }
    } else if (Array.isArray(items)) {
      prefixLen = items.length
      for (let i = 0; i < Math.min(value.length, items.length); i++) {
        check(refs, items[i], childLoc(at, 'items', String(i)), value[i], `${jpath}[${i}]`, state, depth + 1, nextActive)
      }
    }
    if (items !== undefined && !Array.isArray(items)) {
      for (let i = prefixLen; i < value.length; i++) {
        check(refs, items, childLoc(at, 'items'), value[i], `${jpath}[${i}]`, state, depth + 1, nextActive)
      }
    }
    const contains = own(schema, 'contains')
    if (contains !== undefined) {
      let matched = 0
      for (let i = 0; i < value.length; i++) {
        if (matchesSilently(refs, contains, childLoc(at, 'contains'), value[i], state, depth + 1)) matched++
      }
      const minC = typeof own(schema, 'minContains') === 'number' ? (own(schema, 'minContains') as number) : 1
      const maxC = typeof own(schema, 'maxContains') === 'number' ? (own(schema, 'maxContains') as number) : Infinity
      if (matched < minC || matched > maxC) {
        pushIssue(state, { path: jpath, severity: 'error', kind: 'contains', expected: maxC === Infinity ? `≥ ${minC}` : `${minC}..${maxC}`, actual: String(matched) })
      }
    }
  }

  // Objects.
  if (isObject(value)) {
    const keys = Object.keys(value)
    const minProps = own(schema, 'minProperties')
    if (typeof minProps === 'number' && minProps >= 0 && keys.length < minProps) {
      pushIssue(state, { path: jpath, severity: 'error', kind: 'min-properties', expected: String(minProps), actual: String(keys.length) })
    }
    const maxProps = own(schema, 'maxProperties')
    if (typeof maxProps === 'number' && maxProps >= 0 && keys.length > maxProps) {
      pushIssue(state, { path: jpath, severity: 'error', kind: 'max-properties', expected: String(maxProps), actual: String(keys.length) })
    }
    const props = own(schema, 'properties')
    const req = own(schema, 'required')
    if (Array.isArray(req)) {
      for (const name of req) {
        if (typeof name !== 'string') continue
        if (!Object.prototype.hasOwnProperty.call(value, name)) {
          // A readOnly required property is not required in a request; writeOnly not required in response.
          const propSchema = isObject(props) && Object.prototype.hasOwnProperty.call(props, name)
            ? refs.follow(props[name], childLoc(at, 'properties', name)).value
            : undefined
          if (isObject(propSchema)) {
            if (state.mode === 'request' && own(propSchema, 'readOnly') === true) continue
            if (state.mode === 'response' && own(propSchema, 'writeOnly') === true) continue
          }
          pushIssue(state, { path: propPath(jpath, name), severity: 'error', kind: 'required', detail: name })
        }
      }
    }
    const depReq = own(schema, 'dependentRequired')
    if (isObject(depReq)) {
      for (const trigger of Object.keys(depReq)) {
        if (!Object.prototype.hasOwnProperty.call(value, trigger)) continue
        const needed = depReq[trigger]
        if (!Array.isArray(needed)) continue
        for (const reqName of needed) {
          if (typeof reqName === 'string' && !Object.prototype.hasOwnProperty.call(value, reqName)) {
            pushIssue(state, { path: propPath(jpath, reqName), severity: 'error', kind: 'dependent-required', detail: reqName, expected: trigger })
          }
        }
      }
    }
    const patProps = own(schema, 'patternProperties')
    const addProps = own(schema, 'additionalProperties')
    for (const key of keys) {
      let matched = false
      if (isObject(props) && Object.prototype.hasOwnProperty.call(props, key)) {
        matched = true
        check(refs, props[key], childLoc(at, 'properties', key), value[key], propPath(jpath, key), state, depth + 1, nextActive)
      }
      if (isObject(patProps)) {
        for (const pat of Object.keys(patProps)) {
          if (testPattern(pat, key) === true) {
            matched = true
            check(refs, patProps[pat], childLoc(at, 'patternProperties', pat), value[key], propPath(jpath, key), state, depth + 1, nextActive)
          }
        }
      }
      if (!matched && addProps !== undefined && addProps !== true) {
        if (addProps === false) {
          pushIssue(state, { path: propPath(jpath, key), severity: 'error', kind: 'additional-property', detail: key })
        } else {
          check(refs, addProps, childLoc(at, 'additionalProperties'), value[key], propPath(jpath, key), state, depth + 1, nextActive)
        }
      }
    }
  }

  checkCompositions(refs, schema, at, value, jpath, state, depth, nextActive)
}

function checkCompositions(
  refs: Refs,
  schema: Record<string, unknown>,
  at: Loc,
  value: unknown,
  jpath: string,
  state: State,
  depth: number,
  active: Set<string>
): void {
  const allOf = own(schema, 'allOf')
  if (Array.isArray(allOf)) {
    allOf.forEach((part, index) => {
      check(refs, part, childLoc(at, 'allOf', String(index)), value, jpath, state, depth + 1, active)
    })
  }
  const notSchema = own(schema, 'not')
  if (notSchema !== undefined && matchesSilently(refs, notSchema, childLoc(at, 'not'), value, state, depth + 1)) {
    pushIssue(state, { path: jpath, severity: 'error', kind: 'not' })
  }
  const ifSchema = own(schema, 'if')
  if (ifSchema !== undefined) {
    const cond = matchesSilently(refs, ifSchema, childLoc(at, 'if'), value, state, depth + 1)
    if (cond && own(schema, 'then') !== undefined) {
      check(refs, own(schema, 'then'), childLoc(at, 'then'), value, jpath, state, depth + 1, active)
    } else if (!cond && own(schema, 'else') !== undefined) {
      check(refs, own(schema, 'else'), childLoc(at, 'else'), value, jpath, state, depth + 1, active)
    }
  }
  for (const key of ['oneOf', 'anyOf'] as const) {
    const list = own(schema, key)
    if (!Array.isArray(list) || list.length === 0) continue
    // Discriminator-guided check: gives direct field-level errors on the matching variant.
    const discIdx = matchDiscriminator(schema, list, value)
    if (discIdx !== null) {
      check(refs, list[discIdx], childLoc(at, key, String(discIdx)), value, jpath, state, depth + 1, active)
      continue
    }
    const branchErrors: PayloadIssue[][] = []
    let passed = 0
    for (let i = 0; i < list.length; i++) {
      const subState: State = {
        mode: state.mode,
        maxIssues: 25,
        maxDepth: state.maxDepth,
        steps: state.steps,
        maxSteps: state.maxSteps,
        issues: [],
        truncated: false
      }
      check(refs, list[i], childLoc(at, key, String(i)), value, jpath, subState, depth + 1, active)
      state.steps = subState.steps
      const errs = subState.issues.filter((e) => e.severity === 'error')
      branchErrors.push(errs)
      if (errs.length === 0) passed++
    }
    if (key === 'oneOf' && passed !== 1) {
      pushIssue(state, { path: jpath, severity: 'error', kind: 'one-of', expected: '1', actual: String(passed), detail: variantSummary(list) })
      if (passed === 0) {
        const best = closestBranch(branchErrors)
        for (const err of best.slice(0, 3)) pushIssue(state, err)
      }
    } else if (key === 'anyOf' && passed === 0) {
      pushIssue(state, { path: jpath, severity: 'error', kind: 'any-of', expected: '≥ 1', actual: '0', detail: variantSummary(list) })
      const best = closestBranch(branchErrors)
      for (const err of best.slice(0, 3)) pushIssue(state, err)
    }
  }
}

function matchDiscriminator(schema: Record<string, unknown>, list: unknown[], value: unknown): number | null {
  if (!isObject(value)) return null
  const disc = own(schema, 'discriminator')
  if (!isObject(disc) || typeof disc.propertyName !== 'string') return null
  const rawVal = own(value, disc.propertyName)
  if (typeof rawVal !== 'string') return null
  const mapping = isObject(disc.mapping) ? disc.mapping : {}
  const mappedRef = typeof mapping[rawVal] === 'string' ? (mapping[rawVal] as string) : null
  for (let i = 0; i < list.length; i++) {
    const r = refOf(list[i])
    if (!r) continue
    if (mappedRef && (r.ref === mappedRef || refName(r.ref) === refName(mappedRef))) return i
    if (!mappedRef && refName(r.ref) === rawVal) return i
  }
  return null
}

function variantSummary(list: unknown[]): string {
  return list
    .slice(0, 4)
    .map((item, i) => {
      const r = refOf(item)
      if (r) return refName(r.ref)
      if (isObject(item) && typeof item.type === 'string') return item.type
      return `#${i + 1}`
    })
    .join(' | ') + (list.length > 4 ? ' | …' : '')
}

function closestBranch(branches: PayloadIssue[][]): PayloadIssue[] {
  let best = branches[0] ?? []
  for (const list of branches) {
    if (list.length > 0 && list.length < best.length) best = list
  }
  return best
}

function matchesSilently(refs: Refs, schema: unknown, loc: Loc, value: unknown, parent: State, depth: number): boolean {
  const sub: State = {
    mode: parent.mode,
    maxIssues: 1,
    maxDepth: parent.maxDepth,
    steps: parent.steps,
    maxSteps: parent.maxSteps,
    issues: [],
    truncated: false
  }
  check(refs, schema, loc, value, '$', sub, depth, new Set())
  parent.steps = sub.steps
  return !sub.issues.some((i) => i.severity === 'error')
}

function testPattern(pattern: string, value: string): boolean | null {
  try {
    return new RegExp(pattern, 'u').test(value)
  } catch {
    try {
      return new RegExp(pattern).test(value)
    } catch {
      return null
    }
  }
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:[Zz]|[+-](?:[01]\d|2[0-3]):[0-5]\d)?$/
const DATETIME_RE = /^(\d{4})-(\d{2})-(\d{2})[Tt]([01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:[Zz]|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/
const IPV4_RE = /^(?:0|[1-9]\d?|[12]\d\d)(?:\.(?:0|[1-9]\d?|[12]\d\d)){3}$/

function validCalendarDate(y: number, m: number, d: number): boolean {
  if (m < 1 || m > 12 || d < 1 || d > 31) return false
  const dt = new Date(Date.UTC(y, m - 1, d))
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d
}

function validFormat(format: string, value: string): boolean {
  switch (format) {
    case 'uuid':
      return UUID_RE.test(value)
    case 'email':
    case 'idn-email':
      return value.length <= 320 && EMAIL_RE.test(value)
    case 'date': {
      const m = DATE_RE.exec(value)
      return !!m && validCalendarDate(Number(m[1]), Number(m[2]), Number(m[3]))
    }
    case 'time':
      return TIME_RE.test(value)
    case 'date-time': {
      const m = DATETIME_RE.exec(value)
      return !!m && validCalendarDate(Number(m[1]), Number(m[2]), Number(m[3]))
    }
    case 'uri':
    case 'url':
      try {
        const u = new URL(value)
        return u.protocol.length > 1
      } catch {
        return false
      }
    case 'ipv4':
      return IPV4_RE.test(value) && value.split('.').every((part) => Number(part) <= 255)
    case 'ipv6':
      return /^[0-9a-fA-F:]+$/.test(value) && value.includes(':') && value.split('::').length <= 2 && value.split(':').every((g) => g.length <= 4)
    default:
      return true
  }
}

/** Crisp English text for a PayloadIssue (used in Agent Bug Reports and logs). */
export function formatPayloadIssueEn(issue: PayloadIssue): string {
  switch (issue.kind) {
    case 'syntax':
      return `Invalid JSON (${issue.line ?? 1}:${issue.column ?? 1}): ${issue.detail ?? 'syntax error'}`
    case 'type':
      return `Expected type ${issue.expected}, got ${issue.actual}`
    case 'const':
      return `Expected constant ${issue.expected}, got ${issue.actual}`
    case 'enum':
      return `Value ${issue.actual} is not in enum [${issue.expected}]`
    case 'required':
      return `Missing required property "${issue.detail}"`
    case 'additional-property':
      return `Unexpected additional property "${issue.detail}" (additionalProperties: false)`
    case 'min-properties':
      return `Object has ${issue.actual} properties; minimum is ${issue.expected}`
    case 'max-properties':
      return `Object has ${issue.actual} properties; maximum is ${issue.expected}`
    case 'dependent-required':
      return `Property "${issue.detail}" is required when "${issue.expected}" is present`
    case 'min-items':
      return `Array has ${issue.actual} items; minimum is ${issue.expected}`
    case 'max-items':
      return `Array has ${issue.actual} items; maximum is ${issue.expected}`
    case 'unique-items':
      return 'Array items must be unique'
    case 'contains':
      return `Array has ${issue.actual} matching items for contains; expected ${issue.expected}`
    case 'minimum':
      return `Value ${issue.actual} is below minimum ${issue.expected}`
    case 'maximum':
      return `Value ${issue.actual} exceeds maximum ${issue.expected}`
    case 'exclusive-minimum':
      return `Value ${issue.actual} must be > ${issue.expected}`
    case 'exclusive-maximum':
      return `Value ${issue.actual} must be < ${issue.expected}`
    case 'multiple-of':
      return `Value ${issue.actual} is not a multiple of ${issue.expected}`
    case 'min-length':
      return `String length ${issue.actual} is below minLength ${issue.expected}`
    case 'max-length':
      return `String length ${issue.actual} exceeds maxLength ${issue.expected}`
    case 'pattern':
      return `String ${issue.actual} does not match /${issue.expected}/`
    case 'format':
      return `Value ${issue.actual} is not a valid ${issue.expected}`
    case 'one-of':
      return `Must match exactly 1 schema in oneOf (${issue.detail}), matched ${issue.actual}`
    case 'any-of':
      return `Must match at least 1 schema in anyOf (${issue.detail})`
    case 'not':
      return 'Value matches forbidden "not" schema'
    case 'false-schema':
      return 'No value is allowed here (schema: false)'
    case 'read-only':
      return 'readOnly property sent in request payload'
    case 'write-only':
      return 'writeOnly property present in response payload'
  }
}
