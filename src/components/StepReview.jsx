import { useDeferredValue, useMemo, useRef, useState } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import { findDuplicateBaserowKeys } from '../lib/diff'
import { assignmentDisplay, choiceId, makeBaserowKeyOf, personNames, rowGroup, rowTitle } from '../lib/sync'
import RosterOptions from './RosterOptions'

const CATS = {
  roles: { label: 'Role change', style: 'bg-blue-100 text-blue-700' },
  new: { label: 'New', style: 'bg-emerald-100 text-emerald-700' },
  changed: { label: 'Changed', style: 'bg-amber-100 text-amber-700' },
  missing: { label: 'Missing', style: 'bg-red-100 text-red-700' },
  unchanged: { label: 'Unchanged', style: 'bg-gray-100 text-gray-500' },
}
const catOf = (row) => (row.pairedWith ? 'roles' : row.category)

const Badge = ({ cat }) => (
  <span className={`mt-0.5 shrink-0 rounded px-1.5 py-0.5 text-[11px] font-semibold ${CATS[cat].style}`}>{CATS[cat].label}</span>
)

function ChangeList({ table, changes }) {
  return (
    <ul className="mt-0.5 space-y-0.5">
      {Object.entries(changes).map(([fid, { oldValue, newValue }]) => (
        <li key={fid} className="text-xs">
          <span className="font-medium">{table.fields.find((f) => String(f.id) === fid)?.name || fid}:</span>{' '}
          <span className="text-red-600 line-through">{oldValue || '∅'}</span> →{' '}
          <span className="text-emerald-700">{newValue || '∅'}</span>
        </li>
      ))}
    </ul>
  )
}

// One diff row with its single control. `title` may be a role-change story.
function Row({ tableKey, table, row, title, choose, children }) {
  const removing = row.category === 'missing'
  return (
    <li className="flex items-start justify-between gap-3 py-0.5 text-sm">
      <div className="flex min-w-0 items-start gap-2">
        <Badge cat={catOf(row)} />
        <div className={row.category === 'unchanged' || (removing && !row.deletable) ? 'text-gray-400' : 'text-gray-700'}>
          {title || rowTitle(tableKey, table, row)}
          {row.category === 'changed' && <ChangeList table={table} changes={row.changes} />}
        </div>
      </div>
      {children ||
        (removing && !row.deletable ? (
          <span className="shrink-0 text-[11px] text-gray-400">protected</span>
        ) : row.category === 'unchanged' ? null : (
          <label className={`flex shrink-0 items-center gap-1.5 text-xs ${removing ? 'text-red-700' : 'text-gray-600'}`}>
            {removing ? 'Remove' : row.category === 'new' ? 'Add' : 'Update'}
            <input
              type="checkbox"
              checked={removing ? row.markDelete : row.include}
              onChange={(e) => choose([[choiceId(tableKey, row), e.target.checked]])}
            />
          </label>
        ))}
    </li>
  )
}

function RoleChange({ table, row, old, choose }) {
  const to = assignmentDisplay(table, row)
  const set = (add, remove) => choose([[choiceId('assignments', row), add], [choiceId('assignments', old), remove]])
  return (
    <Row
      row={row}
      title={
        <>
          <span className="text-red-600 line-through">{assignmentDisplay(table, old).position}</span>{' '}
          <span className="text-gray-400">→</span> <span className="font-medium text-emerald-700">{to.position}</span>
          <span className="text-gray-500"> · {to.unit}</span>
        </>
      }
    >
      <div className="flex shrink-0 items-center gap-3 text-xs text-gray-600">
        {row.include && (
          <label className="flex items-center gap-1.5">
            keep old role too
            <input type="checkbox" checked={!old.markDelete} onChange={(e) => set(true, !e.target.checked)} />
          </label>
        )}
        <label className="flex items-center gap-1.5 font-medium text-blue-700">
          Change role
          <input type="checkbox" checked={row.include} onChange={(e) => set(e.target.checked, e.target.checked)} />
        </label>
      </div>
    </Row>
  )
}

function PersonCard({ person, plan, choose, conflictLabel }) {
  const { contacts, assignments } = plan.tables
  return (
    <div className="rounded-md border border-gray-200 p-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-sm font-semibold text-gray-900">{person.name || person.email || '(no email)'}</span>
        {person.name && <span className="text-xs text-gray-500">{person.email}</span>}
        {conflictLabel && (
          <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[11px] font-semibold text-amber-700">{conflictLabel}</span>
        )}
      </div>
      <ul className="mt-1">
        {person.contacts.map((row) => (
          <Row
            key={row.key + row.category}
            tableKey="contacts"
            table={contacts}
            row={row}
            title={person.contacts.length > 1 ? `Contact: ${rowTitle('contacts', contacts, row)}` : 'Contact'}
            choose={choose}
          />
        ))}
        {person.assignments.map(({ row, old }) =>
          old ? (
            <RoleChange key={row.key} table={assignments} row={row} old={old} choose={choose} />
          ) : (
            <Row key={row.key + row.category} tableKey="assignments" table={assignments} row={row} choose={choose} />
          ),
        )}
      </ul>
    </div>
  )
}

function People({ people, ...card }) {
  const scroller = useRef(null)
  const { conflicts, conflictLabel, ...rest } = card
  const virtual = useVirtualizer({
    count: people.length,
    getScrollElement: () => scroller.current,
    getItemKey: (i) => people[i].email,
    estimateSize: () => 84,
    overscan: 6,
  })
  return (
    <div ref={scroller} className="max-h-[70vh] overflow-auto pr-1" data-testid="people">
      <div className="relative w-full" style={{ height: virtual.getTotalSize() }}>
        {virtual.getVirtualItems().map((v) => (
          <div
            key={v.key}
            data-index={v.index}
            ref={virtual.measureElement}
            className="absolute left-0 top-0 w-full pb-2"
            style={{ transform: `translateY(${v.start}px)` }}
          >
            <PersonCard {...rest} person={people[v.index]} conflictLabel={conflicts.has(people[v.index].email) && conflictLabel} />
          </div>
        ))}
      </div>
    </div>
  )
}

function Warnings({ warnings, duplicateKeys, merged }) {
  const lines = warnings.map((w) => {
    if (w.type === 'email-name-conflict') {
      return `${w.email} is used by ${w.names.join(' / ')}. ${
        merged
          ? 'They are merged into one contact.'
          : 'They are kept as separate contacts, but their assignments still link by email and may attach to either.'
      }`
    }
    if (w.type === 'duplicate-assignments') {
      return `${w.count} roster row${w.count === 1 ? ' repeats' : 's repeat'} the same person, unit and position, and ${w.count === 1 ? 'was' : 'were'} combined.`
    }
    return `${w.count} row${w.count === 1 ? '' : 's'} skipped for a blank email (${w.sample.join(', ')}${w.count > w.sample.length ? ', …' : ''}).`
  })
  if (duplicateKeys) {
    lines.push(`Baserow already holds ${duplicateKeys} duplicate assignment${duplicateKeys === 1 ? '' : 's'}. Only one row of each is compared.`)
  }
  if (!lines.length) return null
  return (
    <details className="rounded-md border border-amber-300 bg-amber-50 px-4 py-2 text-sm text-amber-900">
      <summary className="cursor-pointer font-semibold">
        {lines.length} thing{lines.length === 1 ? '' : 's'} to know about this data
      </summary>
      <ul className="mt-1 list-disc space-y-0.5 pl-5">
        {lines.map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
    </details>
  )
}

const BULK = [
  ['edits', 'Adds & updates'],
  ['roles', 'Role changes'],
  ['removals', 'Removals'],
]

export default function StepReview({
  plan,
  diffs,
  totals,
  warnings,
  unitCount,
  baserow,
  reading,
  readError,
  onRefresh,
  settings,
  setSettings,
  choose,
}) {
  const [show, setShow] = useState({ roles: true, new: true, changed: true, missing: true, unchanged: false })
  const [showProtected, setShowProtected] = useState(false)
  const [query, setQuery] = useState('')
  const q = useDeferredValue(query).trim().toLowerCase()

  // Everything on screen, derived in one pass: rows that pass the chips and
  // the protected filter, grouped by person, then matched against the text.
  const view = useMemo(() => {
    if (!diffs) return null
    const names = personNames(plan, diffs)
    const visible = (row) => show[catOf(row)] && (showProtected || row.category !== 'missing' || row.deletable)
    const everyone = new Map()
    const personFor = (row) => {
      const email = row.key.split('|')[0]
      if (!everyone.has(email)) everyone.set(email, { email, name: names.get(email) || '', contacts: [], assignments: [] })
      return everyone.get(email)
    }
    for (const row of diffs.contacts || []) {
      const p = personFor(row)
      if (visible(row)) p.contacts.push(row)
    }
    const old = new Map((diffs.assignments || []).filter((r) => r.pairedWith && r.category === 'missing').map((r) => [r.key, r]))
    for (const row of diffs.assignments || []) {
      const p = personFor(row)
      if (!visible(row) || old.has(row.key)) continue // the old half shows with its replacement
      p.assignments.push({ row, old: row.pairedWith && old.get(row.pairedWith) })
    }
    const text = (p) =>
      [p.name, p.email, ...p.assignments.flatMap((a) => [a.row, a.old].filter(Boolean).map((r) => rowTitle('assignments', plan.tables.assignments, r)))]
        .join('\n')
        .toLowerCase()
    const people = [...everyone.values()]
      .filter((p) => (p.contacts.length || p.assignments.length) && (!q || text(p).includes(q)))
      .sort((a, b) => (a.name || a.email).localeCompare(b.name || b.email))
    const catalog = Object.fromEntries(
      ['units', 'positions'].map((k) => [
        k,
        (diffs[k] || []).filter((r) => visible(r) && (!q || rowTitle(k, plan.tables[k], r).toLowerCase().includes(q))),
      ]),
    )
    const hidden = Object.values(diffs).reduce((n, rows) => n + rows.filter((r) => r.category === 'missing' && !r.deletable).length, 0)
    return { people, peopleTotal: everyone.size, catalog, hidden }
  }, [diffs, plan, show, showProtected, q])

  const duplicateKeys = useMemo(() => {
    const rows = baserow?.rows.assignments
    return rows ? findDuplicateBaserowKeys(rows, makeBaserowKeyOf('assignments', plan.tables.assignments.slots)).length : 0
  }, [baserow, plan])

  const conflicts = useMemo(
    () => new Set(warnings.filter((w) => w.type === 'email-name-conflict').map((w) => w.email.toLowerCase())),
    [warnings],
  )

  if (!diffs) {
    return readError ? (
      <div className="space-y-3 rounded-md bg-red-50 border border-red-200 px-4 py-3 text-sm text-red-700">
        <p>{readError}</p>
        <button onClick={onRefresh} disabled={reading} className="rounded-md border border-red-300 px-3 py-1.5 font-medium hover:bg-red-100">
          {reading ? 'Reading…' : 'Try again'}
        </button>
      </div>
    ) : (
      <p className="text-sm text-gray-500">Reading Baserow and comparing…</p>
    )
  }

  // Bulk buttons act on what the filters currently show.
  const bulk = (group, value) => {
    const entries = []
    const add = (tableKey, row) => rowGroup(row) === group && entries.push([choiceId(tableKey, row), value])
    for (const p of view.people) {
      p.contacts.forEach((r) => add('contacts', r))
      for (const { row, old } of p.assignments) {
        add('assignments', row)
        if (old) add('assignments', old)
      }
    }
    for (const [k, rows] of Object.entries(view.catalog)) rows.forEach((r) => add(k, r))
    choose(entries)
  }

  const undecided = totals.roles[1] - totals.roles[0]
  const filtered = Boolean(q) || Object.entries(show).some(([c, on]) => !on && c !== 'unchanged')

  return (
    <div className="space-y-5">
      <Warnings warnings={warnings} duplicateKeys={duplicateKeys} merged={settings.mergeByEmail} />

      <div className="space-y-1">
        <RosterOptions settings={settings} setSettings={setSettings} />
        <p className="text-xs text-gray-500">
          {settings.fullExport
            ? 'Anything in Baserow that is missing from this roster can be removed. Nothing is ticked for you.'
            : `Only assignments in the ${unitCount} unit${unitCount === 1 ? '' : 's'} this roster covers can be removed.`}
        </p>
      </div>

      <div className="sticky top-0 z-10 -mx-6 space-y-2 border-y border-gray-200 bg-white px-6 py-3 shadow-sm">
        <div className="flex flex-wrap items-center gap-3">
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            aria-label="Filter the review"
            placeholder="Filter by name, email, unit or position…"
            className="min-w-[14rem] flex-1 rounded-md border border-gray-300 px-3 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
          />
          <span className="text-xs text-gray-500">{baserow && `Read at ${baserow.at.toLocaleTimeString()}`}</span>
          <button
            onClick={onRefresh}
            disabled={reading}
            title="Re-read Baserow. Your ticks are kept."
            className="shrink-0 rounded-md border border-gray-300 px-3 py-1.5 text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50"
          >
            {reading ? 'Refreshing…' : '↻ Refresh'}
          </button>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className="text-gray-500">Show:</span>
          {Object.entries(CATS).map(([c, { label, style }]) => (
            <button
              key={c}
              aria-pressed={show[c]}
              onClick={() => setShow((s) => ({ ...s, [c]: !s[c] }))}
              className={`rounded-full border px-2.5 py-0.5 font-medium ${
                show[c] ? `${style} border-transparent` : 'border-gray-200 bg-white text-gray-400'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-x-5 gap-y-1 text-xs text-gray-600">
          {BULK.map(([group, label]) => (
            <span key={group} className="flex items-center gap-1.5">
              <span>
                {label}: <span className="font-semibold text-gray-900">{totals[group][0]}</span> of {totals[group][1]}
              </span>
              {[['All', true], ['None', false]].map(([text, value]) => (
                <button
                  key={text}
                  disabled={!totals[group][1]}
                  aria-label={`${label}: select ${text.toLowerCase()}`}
                  onClick={() => bulk(group, value)}
                  className="rounded border border-gray-300 px-1.5 py-0.5 hover:bg-gray-100 disabled:opacity-40"
                >
                  {text}
                </button>
              ))}
            </span>
          ))}
          {filtered && <span className="text-gray-500">Buttons affect only the rows shown.</span>}
        </div>
        {readError && <p className="text-xs text-red-700">Refresh failed, so these are the earlier rows. {readError}</p>}
      </div>

      {undecided > 0 && (
        <p className="rounded-md border border-blue-200 bg-blue-50 px-4 py-2 text-sm text-blue-800">
          {undecided} role change{undecided === 1 ? '' : 's'} not ticked. Nothing happens to {undecided === 1 ? 'it' : 'them'} until
          you tick “Change role”, because that removes the old role.
        </p>
      )}

      {view.hidden > 0 && (
        <p className="text-xs text-gray-500">
          {view.hidden} Baserow row{view.hidden === 1 ? '' : 's'} not covered by this roster{' '}
          {view.hidden === 1 ? 'is' : 'are'} protected from removal{showProtected ? '' : ' and hidden'}.{' '}
          <button onClick={() => setShowProtected((v) => !v)} className="font-medium text-blue-700 underline">
            {showProtected ? 'Hide' : 'Show'}
          </button>
        </p>
      )}

      {(diffs.contacts || diffs.assignments) && (
        <section className="space-y-2">
          <h3 className="text-sm font-semibold text-gray-700">
            People <span className="text-xs font-normal text-gray-500">({view.people.length} of {view.peopleTotal})</span>
          </h3>
          {view.people.length ? (
            <People
              people={view.people}
              plan={plan}
              choose={choose}
              conflicts={conflicts}
              conflictLabel={settings.mergeByEmail ? 'merged' : 'shared email'}
            />
          ) : (
            <p className="text-sm text-gray-500">{filtered ? 'No people match the filters.' : 'No differences for people.'}</p>
          )}
        </section>
      )}

      {['units', 'positions'].map(
        (k) =>
          view.catalog[k].length > 0 && (
            <section key={k} className="space-y-2">
              <h3 className="text-sm font-semibold text-gray-700">
                {plan.tables[k].name} <span className="text-xs font-normal text-gray-500">({view.catalog[k].length})</span>
              </h3>
              <ul className="max-h-96 divide-y divide-gray-100 overflow-auto rounded-md border border-gray-200 px-3 py-1">
                {view.catalog[k].map((row) => (
                  <Row key={row.key + row.category} tableKey={k} table={plan.tables[k]} row={row} choose={choose} />
                ))}
              </ul>
            </section>
          ),
      )}
    </div>
  )
}
