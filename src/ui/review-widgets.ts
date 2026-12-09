// Agent & Bug-Review widgets: TypeScript/Zod codegen box, interactive example builder & offline
// payload validator, live contract diff page, and the "Brief for AI agent" modal dialog.

import { diffChangeMessage, format, payloadIssueMessage } from '../i18n'
import { buildBugReportBrief, buildDiffBrief } from '../spec/agent-brief'
import { codegenFilename, generateSchemaCode, type CodegenTarget } from '../spec/codegen'
import type { DiffChange, DiffSeverity, SpecDiff } from '../spec/diff'
import { exampleFromSchema, prettyJson, schemaVariants, type ExampleStrategy } from '../spec/example'
import { validatePayloadText, type PayloadValidationResult } from '../spec/body-check'
import type { Loc } from '../spec/refs'
import { banner, chip, codeBlock, copyButton, methodBadge, pageLink, saveButton, tabs, type PageCtx } from './context'
import { append, button, clickable, h, svg, type Child } from './dom'
import { icons } from './icons'

// Generated Types & Zod Box -------------------------------------------------------------------

export function typesBox(
  ctx: PageCtx,
  id: string,
  baseName: string,
  generate: (target: CodegenTarget) => string
): HTMLElement {
  const box = h('div', { className: 'box' })
  const body = h('div')
  let currentTarget: CodegenTarget = (ctx.tab(id + '#lang', 'ts') === 'zod' ? 'zod' : 'ts')
  let currentCode = ''
  const draw = (lang: string) => {
    currentTarget = lang === 'zod' ? 'zod' : 'ts'
    currentCode = generate(currentTarget)
    body.replaceChildren(codeBlock(currentCode, 'js'))
  }
  const head = h(
    'div',
    { className: 'boxhead' },
    h('b', null, ctx.t.typesTitle),
    h('span', { className: 'grow' }),
    tabs(
      ctx,
      id + '#lang',
      [
        { value: 'ts', label: 'TypeScript' },
        { value: 'zod', label: 'Zod' }
      ],
      currentTarget,
      draw
    ),
    saveButton(ctx, () => codegenFilename(baseName, currentTarget), 'text/typescript', () => currentCode, ctx.t.saveTs),
    copyButton(ctx, () => currentCode, ctx.t.copyCode)
  )
  box.append(head, body)
  draw(currentTarget)
  return box
}

// Interactive Example Builder & Offline Payload Validator -------------------------------------

export interface PayloadTarget {
  value: string
  label: string
  mode: 'request' | 'response'
  schema: unknown
  loc: Loc
  pointer?: string
  line?: number | null
  docExample?: string
}

/** Remembered user payload drafts per target id while the tab stays open. */
const drafts = new Map<string, string>()

export function payloadCheckerBox(
  ctx: PageCtx,
  id: string,
  targets: PayloadTarget[],
  subject: string,
  apiTitle: string
): HTMLElement | null {
  if (targets.length === 0) return null
  const box = h('div', { className: 'box' })
  const controls = h('div', { className: 'pcheck-bar' })
  const textarea = h('textarea', {
    className: 'payload-input mono',
    rows: '6',
    spellcheck: 'false',
    placeholder: ctx.t.validatorPlaceholder,
    'aria-label': ctx.t.validatorTitle
  })
  const resultEl = h('div', { className: 'pcheck-result' })

  let activeTarget = targets.find((t) => t.value === ctx.tab(id + '#target', targets[0].value)) ?? targets[0]
  let variantIndex = 0
  let timer = 0

  const draftKey = () => `${id}::${activeTarget.value}`

  const generateWith = (strategy: ExampleStrategy) => {
    const val = exampleFromSchema(ctx.refs, activeTarget.schema, activeTarget.loc, {
      mode: activeTarget.mode,
      strategy,
      variantIndex
    })
    const text = val === undefined ? '{}' : prettyJson(val, 100_000).text
    textarea.value = text
    drafts.set(draftKey(), text)
    runCheck()
  }

  const runCheck = () => {
    const raw = textarea.value
    drafts.set(draftKey(), raw)
    if (!raw.trim()) {
      resultEl.replaceChildren()
      return
    }
    const res = validatePayloadText(ctx.refs, activeTarget.schema, activeTarget.loc, raw, { mode: activeTarget.mode })
    renderValidation(res)
  }

  const buildBugReport = (res: PayloadValidationResult): string => {
    const expectedTs = generateSchemaCode(ctx.refs, 'ExpectedPayload', activeTarget.schema, activeTarget.loc, 'ts', { comments: false, maxRefs: 15 })
    return buildBugReportBrief({
      apiTitle,
      subject,
      targetLabel: activeTarget.label,
      mode: activeTarget.mode,
      line: activeTarget.line,
      pointer: activeTarget.pointer,
      payloadText: textarea.value,
      issues: res.issues,
      expectedTs
    })
  }

  const renderValidation = (res: PayloadValidationResult) => {
    resultEl.replaceChildren()
    const errs = res.issues.filter((i) => i.severity === 'error')
    const warns = res.issues.filter((i) => i.severity === 'warning')
    if (res.valid && warns.length === 0) {
      resultEl.append(h('div', { className: 'pcheck-status ok' }, svg(icons.ok), h('span', null, ctx.t.validatorValid)))
      return
    }
    const summaryText = res.valid
      ? format(ctx.t.validatorValidWithWarnings, { warnings: ctx.t.warnings(warns.length) })
      : format(ctx.t.validatorInvalid, { errors: ctx.t.errors(errs.length) })
    const headRow = h(
      'div',
      { className: `pcheck-status ${res.valid ? 'warn' : 'err'}` },
      svg(res.valid ? icons.warning : icons.error),
      h('b', { className: 'grow' }, summaryText),
      button('tool pcheck-bugbtn', [svg(icons.spark), ctx.t.validatorCopyBug], ctx.t.validatorCopyBug, () => ctx.copy(buildBugReport(res))),
      saveButton(ctx, 'api-bug-report.md', 'text/markdown', () => buildBugReport(res), ctx.t.validatorSaveBug)
    )
    const list = h('div', { className: 'pcheck-issues' })
    for (const issue of res.issues.slice(0, 30)) {
      list.append(
        h(
          'div',
          { className: `pcheck-issue ${issue.severity}` },
          svg(issue.severity === 'error' ? icons.error : icons.warning),
          h('code', { className: 'pcheck-path' }, issue.path),
          h('span', { className: 'pcheck-msg' }, payloadIssueMessage(ctx.t, issue))
        )
      )
    }
    resultEl.append(headRow, list)
  }

  const drawTargetControls = () => {
    controls.replaceChildren()
    variantIndex = 0
    const variants = schemaVariants(ctx.refs, activeTarget.schema, activeTarget.loc)
    append(
      controls,
      button('pchip', ctx.t.validatorMinimal, undefined, () => generateWith('minimal')),
      button('pchip', ctx.t.validatorFull, undefined, () => generateWith('full')),
      button('pchip', ctx.t.validatorEdge, undefined, () => generateWith('edge')),
      activeTarget.docExample
        ? button('pchip', ctx.t.validatorDocExample, undefined, () => {
            textarea.value = activeTarget.docExample!
            drafts.set(draftKey(), textarea.value)
            runCheck()
          })
        : null
    )
    if (variants.length > 1) {
      const sel = h('select', { className: 'pselect', 'aria-label': ctx.t.validatorVariant, title: ctx.t.validatorVariant })
      for (const v of variants) sel.append(h('option', { value: String(v.index) }, v.label))
      sel.addEventListener('change', () => {
        variantIndex = Number(sel.value) || 0
        generateWith('full')
      })
      controls.append(sel)
    }
    controls.append(
      h('span', { className: 'grow' }),
      button('pchip', ctx.t.validatorFormat, undefined, () => {
        const res = validatePayloadText(ctx.refs, activeTarget.schema, activeTarget.loc, textarea.value, { mode: activeTarget.mode })
        if (res.value !== undefined) {
          textarea.value = prettyJson(res.value, 100_000).text
          drafts.set(draftKey(), textarea.value)
          renderValidation(res)
        } else renderValidation(res)
      })
    )
    const saved = drafts.get(draftKey())
    if (saved !== undefined) {
      textarea.value = saved
      runCheck()
    } else if (activeTarget.docExample) {
      textarea.value = activeTarget.docExample
      drafts.set(draftKey(), textarea.value)
      runCheck()
    } else {
      generateWith('standard')
    }
  }

  textarea.addEventListener('input', () => {
    clearTimeout(timer)
    timer = window.setTimeout(runCheck, 120)
  })

  const head = h(
    'div',
    { className: 'boxhead' },
    svg(icons.check),
    h('b', null, ctx.t.validatorTitle),
    h('span', { className: 'grow' }),
    targets.length === 1 ? h('span', { className: 'sub mono' }, targets[0].label) : null,
    copyButton(ctx, () => textarea.value, ctx.t.copy)
  )
  box.append(head)
  if (targets.length > 1) {
    box.append(
      h(
        'div',
        { className: 'boxtabs' },
        tabs(
          ctx,
          id + '#target',
          targets.map((t) => ({ value: t.value, label: t.label, mono: true })),
          activeTarget.value,
          (val) => {
            activeTarget = targets.find((t) => t.value === val) ?? targets[0]
            drawTargetControls()
          }
        )
      )
    )
  }
  box.append(controls, h('div', { className: 'pcheck-body' }, textarea), resultEl)
  drawTargetControls()
  return box
}

// Diff & Breaking Changes Page ----------------------------------------------------------------

export interface DiffPageCallbacks {
  onCompareFile(): void
  onResetBaseline(): void
}

export function diffPage(
  ctx: PageCtx,
  diff: SpecDiff,
  baselineLabel: string,
  apiTitle: string,
  callbacks: DiffPageCallbacks
): HTMLElement {
  const page = h('div', { className: 'page' })
  const headActions = h(
    'div',
    { className: 'diff-actions' },
    button('tool on', [svg(icons.upload), ctx.t.diffCompareFile], ctx.t.diffCompareFile, () => callbacks.onCompareFile()),
    button('tool', [svg(icons.loop), ctx.t.diffResetBaseline], ctx.t.diffResetBaseline, () => callbacks.onResetBaseline()),
    button('tool', [svg(icons.spark), ctx.t.diffCopyReview], ctx.t.diffCopyReview, () => ctx.copy(buildDiffBrief(diff, baselineLabel, apiTitle))),
    saveButton(ctx, 'api-diff-review.md', 'text/markdown', () => buildDiffBrief(diff, baselineLabel, apiTitle), ctx.t.agentSave)
  )
  page.append(
    h('div', { className: 'crumbs' }, chip(format(ctx.t.diffBaseline, { name: baselineLabel }))),
    h('div', { className: 'diff-top' }, h('h1', { className: 'h', style: 'margin:0' }, ctx.t.diffTitle), headActions)
  )

  if (!diff.comparable) {
    page.append(banner('info', ctx.t.diffNotComparable))
    return page
  }

  if (diff.changes.length === 0) {
    page.append(banner('plain', ctx.t.diffNoChanges))
    return page
  }

  const listWrap = h('div', { className: 'box list', style: 'margin-top:12px' })
  const renderList = (filter: 'all' | DiffSeverity) => {
    listWrap.replaceChildren()
    const visible = filter === 'all' ? diff.changes : diff.changes.filter((c) => c.severity === filter)
    if (visible.length === 0) {
      listWrap.append(h('div', { className: 'empty-note' }, ctx.t.noContent))
      return
    }
    for (const change of visible) listWrap.append(diffRow(ctx, change))
  }

  const total = diff.changes.length
  const filterTabs = tabs(
    ctx,
    'diff#filter',
    [
      { value: 'all', label: `${ctx.t.diffAll} (${total})` },
      { value: 'breaking', label: `${ctx.t.diffBreaking} (${diff.counts.breaking})` },
      { value: 'non-breaking', label: `${ctx.t.diffNonBreaking} (${diff.counts.nonBreaking})` },
      { value: 'info', label: `${ctx.t.diffInfo} (${diff.counts.info})` }
    ],
    'all',
    (v) => renderList(v as 'all' | DiffSeverity)
  )
  page.append(h('div', { className: 'diff-filters' }, filterTabs))
  if (diff.truncated) page.append(banner('info', ctx.t.diffTruncated))
  page.append(listWrap)
  renderList((ctx.tab('diff#filter', 'all') as 'all' | DiffSeverity) || 'all')
  return page
}

function diffRow(ctx: PageCtx, c: DiffChange): HTMLElement {
  const sevLabel = c.severity === 'breaking' ? ctx.t.diffSevBreaking : c.severity === 'non-breaking' ? ctx.t.diffSevNonBreaking : ctx.t.diffSevInfo
  const badge = h('span', { className: `diff-sev ${c.severity}` }, sevLabel)
  const subject: Child = c.pageKey
    ? pageLink(ctx, c.pageKey, c.subject, 'link mono')
    : h('span', { className: 'mono' }, c.subject)
  const head = h(
    'div',
    { className: 'diff-row-head' },
    badge,
    c.method ? methodBadge(c.method) : null,
    subject,
    c.where ? h('span', { className: 'sub mono diff-where' }, c.where) : null,
    h('span', { className: 'grow' }),
    c.line ? clickable(h('a', { className: 'link mono', style: 'font-size:11.5px' }, format(ctx.t.line, { n: c.line })), () => ctx.showLine(c.line!)) : null
  )
  return h('div', { className: 'diff-row' }, head, h('div', { className: 'diff-row-msg' }, diffChangeMessage(ctx.t, c)))
}

// Agent Brief Modal Dialog --------------------------------------------------------------------

export type AgentBriefScope = 'current' | 'pinned' | 'changed' | 'problems'

export interface AgentBriefDialogOptions {
  initialScope: AgentBriefScope
  pinnedCount: number
  changedCount: number
  problemsCount: number
  build: (scope: AgentBriefScope, opts: { includeTypes: boolean; includeSamples: boolean; includeProblems: boolean }) => string
  onClearPinned: () => void
  onClose: () => void
}

export function agentBriefDialog(ctx: PageCtx, options: AgentBriefDialogOptions): HTMLElement {
  const t = ctx.t
  let scope: AgentBriefScope = options.initialScope
  if (scope === 'pinned' && options.pinnedCount === 0) scope = 'current'
  if (scope === 'changed' && options.changedCount === 0) scope = 'current'
  if (scope === 'problems' && options.problemsCount === 0) scope = 'current'
  let includeTypes = true
  let includeSamples = true
  let includeProblems = true
  let markdown = ''

  const body = h('div', { className: 'brief-body' })
  const preview = h('textarea', { className: 'brief-preview mono', readonly: true, spellcheck: 'false', 'aria-label': 'Markdown' })
  const countEl = h('span', { className: 'sub' })

  const refresh = () => {
    markdown = options.build(scope, { includeTypes, includeSamples, includeProblems })
    preview.value = markdown
    countEl.textContent = t.agentChars(markdown.length)
  }

  const scopes: { value: AgentBriefScope; label: string; disabled: boolean }[] = [
    { value: 'current', label: t.agentScopeCurrent, disabled: false },
    { value: 'pinned', label: format(t.agentScopePinned, { n: options.pinnedCount }), disabled: options.pinnedCount === 0 },
    { value: 'changed', label: format(t.agentScopeChanged, { n: options.changedCount }), disabled: options.changedCount === 0 },
    { value: 'problems', label: format(t.agentScopeProblems, { n: options.problemsCount }), disabled: options.problemsCount === 0 }
  ]

  const radioRow = h('div', { className: 'brief-radios' })
  for (const s of scopes) {
    const input = h('input', { type: 'radio', name: 'agent-scope', value: s.value, disabled: s.disabled })
    input.checked = s.value === scope
    input.addEventListener('change', () => {
      scope = s.value
      checksRow.hidden = scope === 'problems' || scope === 'changed'
      refresh()
    })
    radioRow.append(h('label', { className: `brief-opt${s.disabled ? ' dis' : ''}` }, input, s.label))
  }
  if (options.pinnedCount > 0) {
    radioRow.append(
      button('pchip', t.clearPinned, undefined, () => {
        options.onClearPinned()
        if (scope === 'pinned') scope = 'current'
        options.onClose()
      })
    )
  }

  const makeCheck = (label: string, checked: boolean, onChange: (val: boolean) => void) => {
    const input = h('input', { type: 'checkbox' })
    input.checked = checked
    input.addEventListener('change', () => {
      onChange(input.checked)
      refresh()
    })
    return h('label', { className: 'brief-opt' }, input, label)
  }

  const checksRow = h(
    'div',
    { className: 'brief-checks' },
    makeCheck(t.agentIncludeTypes, includeTypes, (v) => (includeTypes = v)),
    makeCheck(t.agentIncludeSamples, includeSamples, (v) => (includeSamples = v)),
    makeCheck(t.agentIncludeProblems, includeProblems, (v) => (includeProblems = v))
  )
  checksRow.hidden = scope === 'problems' || scope === 'changed'

  const copyBtn = button('tool primary-btn', [svg(icons.copy), t.agentCopy], t.agentCopy, () => ctx.copy(markdown))
  const saveBtn = ctx.saveAs
    ? button('tool on', [svg(icons.save), t.agentSave], t.agentSave, () => {
        ctx.saveAs?.({ suggestedName: `api-agent-brief-${scope}.md`, mimeType: 'text/markdown', data: markdown })
      })
    : null

  const foot = h('div', { className: 'brief-foot' }, countEl, h('span', { className: 'grow' }), saveBtn, copyBtn)
  body.append(radioRow, checksRow, preview, foot)

  const dialog = h(
    'div',
    { className: 'palette brief-dialog', role: 'dialog', 'aria-label': t.agentBriefTitle },
    h('div', { className: 'boxhead' }, svg(icons.spark), h('b', null, t.agentBriefTitle), h('span', { className: 'grow' }), button('tool', svg(icons.close), t.closePanel, () => options.onClose())),
    body
  )
  const overlay = h('div', { className: 'overlay' }, dialog)
  overlay.addEventListener('mousedown', (event) => {
    if (event.target === overlay) options.onClose()
  })
  refresh()
  return overlay
}
