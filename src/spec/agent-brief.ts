// Compact, self-contained Markdown briefs for AI coding agents (Orca): single or multi-operation
// contracts with deduplicated TypeScript types, component briefs, lint-fix lists, breaking-change
// diff reviews and payload-validation bug reports. Always in English, bounded in size.

import type { Analysis } from '../analyze'
import { problemMessage, stringsFor } from '../i18n'
import type { Problem } from '../lint/index'
import { messagePayload, type AsyncOperation } from './asyncapi'
import { generateSchemaCode, generateSharedTypes, toTypeName } from './codegen'
import { familyLabel } from './detect'
import { formatDiffChangeEn, type SpecDiff } from './diff'
import { exampleFromSchema, prettyJson } from './example'
import { operationSecurity, operationServers, requirementScheme, type OpenApiModel, type Operation } from './openapi'
import { operationDetails } from './operation'
import { formatPayloadIssueEn, type PayloadIssue } from './body-check'
import { isObject, own, str, toPointer } from './pointer'
import type { Loc } from './refs'
import { buildRequest, renderSample, sampleLanguages } from './samples'
import { constraints, formatValue, schemaTypes } from './schema'

export interface BriefOptions {
  includeTypes?: boolean
  includeSamples?: boolean
  includeProblems?: boolean
  maxChars?: number
  title?: string
}

const DEFAULT_MAX_CHARS = 40_000
const enStrings = stringsFor('en')

/** Code fence longer than any run of backticks inside `text`. */
function fence(text: string, lang: string): string {
  let longest = 2
  for (const run of text.match(/`+/g) ?? []) longest = Math.max(longest, run.length)
  const marks = '`'.repeat(longest + 1)
  return `${marks}${lang}\n${text.trimEnd()}\n${marks}`
}

function capOutput(text: string, maxChars = DEFAULT_MAX_CHARS): string {
  if (text.length <= maxChars) return text
  const omitted = text.length - maxChars
  return `${text.slice(0, maxChars).trimEnd()}\n\n… (truncated ${omitted.toLocaleString('en')} characters to stay within agent budget)\n`
}

function apiHeader(analysis: Analysis): { title: string; version: string; spec: string } {
  const info = analysis.model && 'info' in analysis.model.model ? (analysis.model.model.info as Record<string, unknown>) : {}
  const title = str(own(info, 'title')) ?? 'API'
  const version = own(info, 'version') !== undefined ? String(own(info, 'version')) : ''
  const spec = analysis.detection.spec ? `${familyLabel(analysis.detection.family)} (${analysis.detection.version})` : 'Document'
  return { title, version, spec }
}

function lineOf(analysis: Analysis, loc: Loc): number | null {
  return loc.doc === '' ? (analysis.parsed.position(loc.path)?.line ?? null) : null
}

function oneLine(text: string | undefined, max = 220): string {
  if (!text) return ''
  const clean = text.replace(/\s+/g, ' ').trim()
  return clean.length > max ? clean.slice(0, max - 1) + '…' : clean
}

function problemsUnder(analysis: Analysis, prefix: readonly string[]): Problem[] {
  return analysis.problems.filter((p) => {
    if (p.path.length < prefix.length) return false
    for (let i = 0; i < prefix.length; i++) if (p.path[i] !== prefix[i]) return false
    return true
  })
}

function describeSecurity(model: OpenApiModel, analysis: Analysis, op: Operation): string {
  const sec = operationSecurity(model, op)
  if (!sec || sec.requirements.length === 0) return 'None'
  const alts = sec.requirements.map((req) => {
    const names = Object.keys(req)
    if (names.length === 0) return 'None (optional)'
    return names
      .map((name) => {
        const scopes = Array.isArray(req[name]) ? (req[name] as unknown[]).map(String) : []
        const found = requirementScheme(model, analysis.refs, name)
        let extra = ''
        if (found.kind === 'local' && isObject(found.value)) {
          const t = str(own(found.value, 'type'))
          const scheme = str(own(found.value, 'scheme'))
          const where = str(own(found.value, 'in'))
          const keyName = str(own(found.value, 'name'))
          if (t === 'http' && scheme) extra = ` (http ${scheme})`
          else if (t === 'apiKey' && where && keyName) extra = ` (apiKey in ${where}: ${keyName})`
          else if (t) extra = ` (${t})`
        }
        return `${name}${extra}${scopes.length ? ` [${scopes.join(', ')}]` : ''}`
      })
      .join(' + ')
  })
  return alts.join(' OR ')
}

export function buildOperationsBrief(analysis: Analysis, ops: Operation[], options: BriefOptions = {}): string {
  if (analysis.model?.kind !== 'openapi') return ''
  const model = analysis.model.model
  const includeTypes = options.includeTypes ?? true
  const includeSamples = options.includeSamples ?? true
  const includeProblems = options.includeProblems ?? true
  const hdr = apiHeader(analysis)
  const heading = options.title ?? (ops.length === 1 ? `${ops[0].method.toUpperCase()} ${ops[0].route}` : `${ops.length} operations`)
  const lines: string[] = [`# API Contract Brief: ${heading}`, '']
  lines.push(`- API: **${hdr.title}**${hdr.version ? ` v${hdr.version}` : ''} · ${hdr.spec}`)
  if (model.servers.length > 0) {
    lines.push(`- Base server: \`${model.servers[0].resolved}\`${model.servers.length > 1 ? ` (+${model.servers.length - 1} more)` : ''}`)
  }
  lines.push('')

  // Collect all schemas across the selected operations so referenced component types are emitted ONCE.
  const schemaEntries: { name: string; raw: unknown; loc: Loc; mode?: 'request' | 'response' }[] = []
  const opMeta = ops.map((op, opIdx) => {
    const details = operationDetails(model, analysis.refs, op)
    const reqMedia = details.body?.media.find((m) => /json/i.test(m.type)) ?? details.body?.media[0]
    let reqKey: string | null = null
    if (includeTypes && reqMedia?.schema && !reqMedia.schema.stop) {
      reqKey = `op${opIdx}:req`
      schemaEntries.push({ name: reqKey, raw: reqMedia.schema.value, loc: reqMedia.schema.loc, mode: 'request' })
    }
    const resKeys = new Map<string, string>()
    if (includeTypes) {
      for (const r of details.responses) {
        const m = r.media.find((x) => /json/i.test(x.type)) ?? r.media[0]
        const s = m?.itemSchema ?? m?.schema
        if (m && s && !s.stop) {
          const rk = `op${opIdx}:res:${r.status}`
          resKeys.set(r.status, rk)
          schemaEntries.push({ name: rk, raw: s.value, loc: s.loc, mode: 'response' })
        }
      }
    }
    return { op, details, reqMedia, reqKey, resKeys }
  })

  const typed = includeTypes ? generateSharedTypes(analysis.refs, schemaEntries, { maxRefs: 50 }) : { inline: new Map<string, string>(), shared: [] }

  for (const { op, details, reqMedia, reqKey, resKeys } of opMeta) {
    const ln = lineOf(analysis, op.loc)
    const ptr = '#' + toPointer(op.declared.path)
    lines.push(`## ${op.method.toUpperCase()} \`${op.route}\`${op.deprecated ? ' [DEPRECATED]' : ''}`)
    lines.push('')
    const facts: string[] = []
    if (op.operationId) facts.push(`operationId: \`${op.operationId}\``)
    if (op.tags.length > 0) facts.push(`tags: ${op.tags.join(', ')}`)
    facts.push(`location: \`${ptr}\`${ln ? ` (line ${ln})` : ''}`)
    lines.push(`- ${facts.join(' · ')}`)
    if (op.summary) lines.push(`- Summary: ${oneLine(op.summary)}`)
    const desc = oneLine(str(own(op.op, 'description')), 400)
    if (desc && desc !== oneLine(op.summary)) lines.push(`- Description: ${desc}`)
    const servers = operationServers(model, op)
    if (servers.level !== 'root' && servers.servers.length > 0) {
      lines.push(`- Server override: \`${servers.servers[0].resolved}\``)
    }
    lines.push(`- Auth: ${describeSecurity(model, analysis, op)}`)
    lines.push('')

    // Parameters.
    if (details.params.length > 0) {
      lines.push('### Parameters', '')
      for (const p of details.params) {
        const s = p.schema && !p.schema.stop && isObject(p.schema.value) ? p.schema.value : null
        const t = s ? schemaTypes(s).join(' | ') || 'any' : 'string'
        const fmt = s && str(own(s, 'format')) ? ` (${str(own(s, 'format'))})` : ''
        const cons = s ? constraints(s).map((c) => `${c.kind}=${c.value}`) : []
        const en = s && Array.isArray(own(s, 'enum')) ? `enum: [${(own(s, 'enum') as unknown[]).slice(0, 8).map(formatValue).join(', ')}]` : ''
        const meta = [p.in, p.required ? 'required' : 'optional', `${t}${fmt}`, en, ...cons].filter(Boolean).join(', ')
        const d = oneLine(p.description, 160)
        lines.push(`- \`${p.name}\` (${meta})${d ? ` — ${d}` : ''}`)
      }
      lines.push('')
    }

    // Request body.
    if (details.body) {
      lines.push(`### Request Body (${details.body.required ? 'required' : 'optional'})`, '')
      if (details.body.formFields.length > 0) {
        for (const f of details.body.formFields) {
          lines.push(`- \`${f.name}\` (formData, ${f.required ? 'required' : 'optional'})${f.description ? ` — ${oneLine(f.description, 140)}` : ''}`)
        }
        lines.push('')
      } else if (reqMedia) {
        lines.push(`Content-Type: \`${reqMedia.type}\``)
        const ts = reqKey ? typed.inline.get(reqKey) : undefined
        if (ts) {
          lines.push('', fence(ts.includes('\n') ? `type RequestBody = ${ts}` : `type RequestBody = ${ts}`, 'ts'))
        }
        lines.push('')
      }
    }

    // Responses.
    if (details.responses.length > 0) {
      lines.push('### Responses', '')
      for (const r of details.responses) {
        const descLine = oneLine(r.summary ?? r.description, 160)
        const m = r.media.find((x) => /json/i.test(x.type)) ?? r.media[0]
        const rk = resKeys.get(r.status)
        const ts = rk ? typed.inline.get(rk) : undefined
        lines.push(`- **${r.status}**${m ? ` (\`${m.type}\`)` : ''}${descLine ? ` — ${descLine}` : ''}`)
        if (r.headers.length > 0) {
          lines.push(`  - Headers: ${r.headers.map((h) => `\`${h.name}\`${h.required ? ' (required)' : ''}`).join(', ')}`)
        }
        if (ts) {
          if (!ts.includes('\n')) lines.push(`  - Type: \`${ts}\``)
          else lines.push('', fence(`type Response${toTypeName(r.status)} = ${ts}`, 'ts'), '')
        }
      }
      lines.push('')
    }

    // Curl sample.
    if (includeSamples && op.scope === 'path') {
      const req = buildRequest(model, analysis.refs, op, details)
      const langs = sampleLanguages(req)
      if (langs.includes('curl')) {
        lines.push('### Sample Request', '', fence(renderSample('curl', req), 'bash'), '')
      }
    }

    // Problems on this operation.
    if (includeProblems) {
      const opProblems = problemsUnder(analysis, op.declared.path)
      if (opProblems.length > 0) {
        lines.push(`### Spec Problems Here (${opProblems.length})`, '')
        for (const p of opProblems.slice(0, 20)) {
          const pos = analysis.parsed.position(p.path)
          const locTxt = pos ? `Ln ${pos.line}:${pos.column}` : ''
          lines.push(`- [${p.severity.toUpperCase()}] \`${p.rule}\`${locTxt ? ` (${locTxt})` : ''}: ${problemMessage(enStrings, p)}`)
        }
        lines.push('')
      }
    }
  }

  if (typed.shared.length > 0) {
    lines.push('## Referenced Types', '', fence(typed.shared.join('\n\n'), 'ts'), '')
  }

  return capOutput(lines.join('\n').trimEnd() + '\n', options.maxChars)
}

export function buildAsyncOperationBrief(analysis: Analysis, op: AsyncOperation, options: BriefOptions = {}): string {
  if (analysis.model?.kind !== 'asyncapi') return ''
  const model = analysis.model.model
  const hdr = apiHeader(analysis)
  const ln = lineOf(analysis, op.loc)
  const ptr = '#' + toPointer(op.loc.path)
  const lines: string[] = [
    `# AsyncAPI Operation Brief: ${op.action.toUpperCase()} ${op.id}`,
    '',
    `- API: **${hdr.title}**${hdr.version ? ` v${hdr.version}` : ''} · ${hdr.spec}`,
    `- Action: \`${op.action}\` · Channel: \`${op.channel?.address ?? op.channel?.id ?? op.channelRef ?? '—'}\``,
    `- Location: \`${ptr}\`${ln ? ` (line ${ln})` : ''}`,
    ''
  ]
  if (op.summary) lines.push(`- Summary: ${oneLine(op.summary)}`)
  const desc = oneLine(str(own(op.op, 'description')), 400)
  if (desc) lines.push(`- Description: ${desc}`)
  lines.push('')

  const entries: { name: string; raw: unknown; loc: Loc }[] = []
  op.messages.forEach((m, i) => {
    const p = messagePayload(m.value, m.loc, model.family, analysis.refs)
    if (p && !p.source) entries.push({ name: `msg:${i}`, raw: p.value, loc: p.loc })
  })
  const typed = generateSharedTypes(analysis.refs, entries, { maxRefs: 40 })

  if (op.messages.length > 0) {
    lines.push('## Messages', '')
    op.messages.forEach((m, i) => {
      const title = str(own(m.value, 'title')) ?? m.name
      lines.push(`### ${title}`, '')
      const ts = typed.inline.get(`msg:${i}`)
      if (ts) lines.push(fence(`type ${toTypeName(title, 'Payload')} = ${ts}`, 'ts'), '')
    })
  }
  if (typed.shared.length > 0) {
    lines.push('## Referenced Types', '', fence(typed.shared.join('\n\n'), 'ts'), '')
  }
  return capOutput(lines.join('\n').trimEnd() + '\n', options.maxChars)
}

export function buildComponentBrief(
  analysis: Analysis,
  section: string,
  name: string,
  loc: Loc,
  raw: unknown,
  usedByLabels: string[],
  options: BriefOptions = {}
): string {
  const hdr = apiHeader(analysis)
  const ln = lineOf(analysis, loc)
  const ptr = '#' + toPointer(loc.path)
  const lines: string[] = [
    `# API Component Brief: ${name}`,
    '',
    `- API: **${hdr.title}**${hdr.version ? ` v${hdr.version}` : ''} · ${hdr.spec}`,
    `- Section: \`${section}\` · Location: \`${ptr}\`${ln ? ` (line ${ln})` : ''}`,
    ''
  ]
  if (section === 'schemas') {
    const code = generateSchemaCode(analysis.refs, name, raw, loc, 'ts', { comments: true })
    lines.push('## TypeScript Contract', '', fence(code, 'ts'), '')
    if (options.includeSamples ?? true) {
      const ex = exampleFromSchema(analysis.refs, raw, loc, { mode: 'response' })
      if (ex !== undefined) {
        lines.push('## Sample Payload', '', fence(prettyJson(ex, 8000).text, 'json'), '')
      }
    }
  } else {
    const followed = analysis.refs.follow(raw, loc)
    lines.push('## Definition', '', fence(prettyJson(followed.value, 12_000).text, 'json'), '')
  }
  if (usedByLabels.length > 0) {
    lines.push(`## Used By (${usedByLabels.length})`, '')
    for (const u of usedByLabels.slice(0, 30)) lines.push(`- ${u}`)
    if (usedByLabels.length > 30) lines.push(`- … +${usedByLabels.length - 30} more`)
    lines.push('')
  }
  return capOutput(lines.join('\n').trimEnd() + '\n', options.maxChars)
}

export function buildOverviewBrief(analysis: Analysis, options: BriefOptions = {}): string {
  const hdr = apiHeader(analysis)
  const lines: string[] = [
    `# API Overview: ${hdr.title}${hdr.version ? ` v${hdr.version}` : ''}`,
    '',
    `- Specification: ${hdr.spec}`
  ]
  if (analysis.model?.kind === 'openapi') {
    const m = analysis.model.model
    lines.push(`- Operations: ${m.operations.length} · Webhooks: ${m.webhooks.length} · Schemas: ${m.components.get('schemas')?.length ?? 0}`)
    if (m.servers.length > 0) lines.push(`- Servers: ${m.servers.slice(0, 5).map((s) => `\`${s.resolved}\``).join(', ')}`)
    const schemes = m.components.get('securitySchemes') ?? []
    if (schemes.length > 0) lines.push(`- Security schemes: ${schemes.map((s) => `\`${s.name}\``).join(', ')}`)
    lines.push('')
    if (m.operations.length > 0) {
      lines.push('## Endpoints', '')
      for (const op of m.operations.slice(0, 120)) {
        const id = op.operationId ? ` (\`${op.operationId}\`)` : ''
        const sum = op.summary ? ` — ${oneLine(op.summary, 100)}` : ''
        lines.push(`- \`${op.method.toUpperCase()} ${op.route}\`${id}${op.deprecated ? ' [DEPRECATED]' : ''}${sum}`)
      }
      if (m.operations.length > 120) lines.push(`- … +${m.operations.length - 120} more operations`)
      lines.push('')
    }
  } else if (analysis.model?.kind === 'asyncapi') {
    const m = analysis.model.model
    lines.push(`- Operations: ${m.operations.length} · Channels: ${m.channels.length}`)
    lines.push('')
    if (m.operations.length > 0) {
      lines.push('## Operations', '')
      for (const op of m.operations.slice(0, 120)) {
        lines.push(`- \`${op.action.toUpperCase()}\` \`${op.channel?.address ?? op.channel?.id ?? ''}\` (${op.id})${op.summary ? ` — ${oneLine(op.summary, 100)}` : ''}`)
      }
      lines.push('')
    }
  }
  if (analysis.problems.length > 0) {
    const errs = analysis.problems.filter((p) => p.severity === 'error').length
    const warns = analysis.problems.filter((p) => p.severity === 'warning').length
    lines.push(`- Validation: ${errs} errors, ${warns} warnings`, '')
  }
  return capOutput(lines.join('\n').trimEnd() + '\n', options.maxChars)
}

export interface ProblemBriefRow {
  problem: Problem
  line: number
  column: number
  pointer: string
}

export function buildProblemsBrief(
  analysis: Analysis,
  rows: ProblemBriefRow[],
  options: { maxItems?: number; maxChars?: number } = {}
): string {
  const hdr = apiHeader(analysis)
  const maxItems = options.maxItems ?? 150
  const errs = rows.filter((r) => r.problem.severity === 'error').length
  const warns = rows.filter((r) => r.problem.severity === 'warning').length
  const infos = rows.length - errs - warns
  const lines: string[] = [
    `# API Spec Problems to Fix: ${hdr.title}`,
    '',
    `- Specification: ${hdr.spec}`,
    `- Summary: ${errs} errors, ${warns} warnings, ${infos} notes (${rows.length} shown)`,
    ''
  ]
  if (rows.length === 0) {
    lines.push('No problems found.')
    return lines.join('\n') + '\n'
  }
  rows.slice(0, maxItems).forEach((row, idx) => {
    const sev = row.problem.severity.toUpperCase()
    const pos = row.line > 0 ? `Ln ${row.line}:${row.column}` : 'root'
    const ptr = row.pointer || '#/'
    const msg = problemMessage(enStrings, row.problem)
    lines.push(`${idx + 1}. **[${sev}]** \`${row.problem.rule}\` · ${pos} · \`${ptr}\``)
    lines.push(`   ${msg}`)
    if (row.line > 0 && row.line <= analysis.parsed.lines.lineCount) {
      const src = analysis.parsed.lines.slice(row.line, 0, 180).trim()
      if (src) lines.push(`   > \`${src.replace(/`/g, "'")}\``)
    }
  })
  if (rows.length > maxItems) {
    lines.push('', `… and ${rows.length - maxItems} more problems omitted.`)
  }
  return capOutput(lines.join('\n').trimEnd() + '\n', options.maxChars)
}

export function buildDiffBrief(
  diff: SpecDiff,
  beforeLabel: string,
  afterTitle: string,
  options: { maxChars?: number } = {}
): string {
  const lines: string[] = [
    `# API Contract Diff Review: ${afterTitle}`,
    '',
    `- Baseline: ${beforeLabel}`,
    `- Summary: **${diff.counts.breaking} breaking**, ${diff.counts.nonBreaking} non-breaking, ${diff.counts.info} notes`,
    ''
  ]
  if (diff.changes.length === 0) {
    lines.push('No contract changes detected compared to baseline.')
    return lines.join('\n') + '\n'
  }
  const sections: [string, DiffSeverityFilter][] = [
    ['## Breaking Changes', 'breaking'],
    ['## Non-Breaking Changes', 'non-breaking'],
    ['## Notes', 'info']
  ]
  for (const [heading, sev] of sections) {
    const list = diff.changes.filter((c) => c.severity === sev)
    if (list.length === 0) continue
    lines.push(heading, '')
    for (const c of list) {
      const loc = c.where ? ` (${c.where})` : ''
      const ln = c.line ? ` · Ln ${c.line}` : ''
      lines.push(`- **${c.subject}**${loc}${ln}: ${formatDiffChangeEn(c)}`)
    }
    lines.push('')
  }
  if (diff.truncated) lines.push('… (additional changes omitted)')
  return capOutput(lines.join('\n').trimEnd() + '\n', options.maxChars)
}

type DiffSeverityFilter = 'breaking' | 'non-breaking' | 'info'

export interface BugReportInput {
  apiTitle: string
  subject: string
  targetLabel: string
  mode: 'request' | 'response'
  line?: number | null
  pointer?: string
  payloadText: string
  issues: PayloadIssue[]
  expectedTs?: string
  maxChars?: number
}

export function buildBugReportBrief(input: BugReportInput): string {
  const errCount = input.issues.filter((i) => i.severity === 'error').length
  const warnCount = input.issues.length - errCount
  const lines: string[] = [
    `# API Contract Bug Report: ${input.subject}`,
    '',
    `- API: **${input.apiTitle}**`,
    `- Target: ${input.targetLabel} (${input.mode})`,
    ...(input.pointer ? [`- Spec location: \`${input.pointer}\`${input.line ? ` (line ${input.line})` : ''}`] : []),
    `- Validation result: **${errCount} error(s)**${warnCount ? `, ${warnCount} warning(s)` : ''}`,
    ''
  ]
  if (input.issues.length > 0) {
    lines.push('## Contract Violations', '')
    input.issues.forEach((issue, idx) => {
      lines.push(`${idx + 1}. **[${issue.severity.toUpperCase()}]** \`${issue.path}\` — ${formatPayloadIssueEn(issue)}`)
    })
    lines.push('')
  }
  const snippet = input.payloadText.length > 6000 ? input.payloadText.slice(0, 6000) + '\n// … truncated' : input.payloadText
  lines.push('## Observed Payload', '', fence(snippet, 'json'), '')
  if (input.expectedTs) {
    const ts = input.expectedTs.length > 8000 ? input.expectedTs.slice(0, 8000) + '\n// … truncated' : input.expectedTs
    lines.push('## Expected TypeScript Contract', '', fence(ts, 'ts'), '')
  }
  return capOutput(lines.join('\n').trimEnd() + '\n', input.maxChars)
}
