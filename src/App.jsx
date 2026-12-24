import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import Stepper from './components/Stepper'
import StepConnect from './components/StepConnect'
import StepMap from './components/StepMap'
import StepReview from './components/StepReview'
import StepCommit from './components/StepCommit'
import { fetchAllRows } from './lib/baserow'
import { previewCommit, runActions } from './lib/commit'
import { connectTables, mappingIssues, mergeRoles } from './lib/mapping'
import { normalizeRoster } from './lib/normalize'
import { DEFAULT_SETTINGS, lastProfileName, loadProfile, rememberProfile } from './lib/profiles'
import { TABLE_LABELS, TABLE_ORDER, applyChoices, buildAllDiffs, enabledTableKeys, selectionTotals } from './lib/sync'

function emptyTable(name) {
  return {
    name,
    enabled: true,
    tableId: '',
    fields: [],
    linkedTableInfo: {},
    slots: {},
    autoCreate: { unit: true, position: true, contact: false },
    connected: false,
  }
}

function planFromProfile(profile) {
  return {
    tables: Object.fromEntries(
      TABLE_ORDER.map((k) => {
        const saved = profile?.tables?.[k] || {}
        const base = emptyTable(TABLE_LABELS[k])
        return [k, { ...base, ...saved, autoCreate: { ...base.autoCreate, ...saved.autoCreate } }]
      }),
    ),
  }
}

const NO_CSV = { fileName: '', headers: [], rows: [] }

export default function App() {
  const [step, setStep] = useState(1)
  const [token, setToken] = useState('')
  const [profileName, setProfileName] = useState(lastProfileName)
  const [initialProfile] = useState(() => (profileName ? loadProfile(profileName) : null))
  const [plan, setPlan] = useState(() => planFromProfile(initialProfile))
  const [settings, setSettings] = useState({ ...DEFAULT_SETTINGS, ...initialProfile?.settings })
  const [savedRoles, setSavedRoles] = useState(initialProfile?.roleByHeader || {})
  const [availableTables, setAvailableTables] = useState([])

  const [csv, setCsv] = useState(NO_CSV)
  const [roleByHeader, setRoleByHeader] = useState({})

  const [connecting, setConnecting] = useState(false)
  const [connectError, setConnectError] = useState('')
  const [mappingNotes, setMappingNotes] = useState([])

  // Baserow rows as last read, tagged with what they were read for. The diff
  // is always derived from these plus the current CSV, mapping and options, so
  // it can't go stale; the user's ticks live separately in `choices`.
  const [baserow, setBaserow] = useState(null)
  const [reading, setReading] = useState(false)
  const [readError, setReadError] = useState('')
  const [choices, setChoices] = useState({})
  const [run, setRun] = useState(null)
  const running = Boolean(run?.running)

  const updateTable = (tableKey, changes) =>
    setPlan((prev) => ({
      ...prev,
      tables: { ...prev.tables, [tableKey]: { ...prev.tables[tableKey], ...changes } },
    }))

  const applyProfile = (name) => {
    const p = loadProfile(name)
    if (!p) return
    setProfileName(name)
    rememberProfile(name)
    setPlan(planFromProfile(p))
    setSettings({ ...DEFAULT_SETTINGS, ...p.settings })
    setSavedRoles(p.roleByHeader || {})
    setRoleByHeader(mergeRoles(csv.headers, p.roleByHeader))
    setMappingNotes([])
  }

  const onProfileSaved = (name) => {
    setProfileName(name)
    rememberProfile(name)
    if (csv.headers.length) setSavedRoles(roleByHeader)
    setMappingNotes([])
  }

  const onCsv = ({ fileName, headers, rows }) => {
    setCsv({ fileName, headers, rows })
    setRoleByHeader(mergeRoles(headers, { ...savedRoles, ...roleByHeader }))
    setChoices({})
  }

  const issues = useMemo(
    () => (csv.headers.length ? mappingIssues({ plan, headers: csv.headers, roleByHeader, savedRoles, notes: mappingNotes }) : []),
    [plan, csv.headers, roleByHeader, savedRoles, mappingNotes],
  )
  const blocked = issues.some((i) => i.blocking)

  // Step 1's one button: read the schemas, then go straight to the review when
  // a saved profile and this CSV fit together, or to Map when something needs
  // a look (always the case the first time).
  const handleConnect = async () => {
    setConnectError('')
    if (!token) return setConnectError('An API token is required.')
    if (!enabledTableKeys(plan).length) return setConnectError('Choose a table for at least one role.')
    setConnecting(true)
    try {
      const { tables, updates, notes } = await connectTables(token, plan, availableTables)
      setAvailableTables(tables)
      const next = {
        ...plan,
        tables: Object.fromEntries(TABLE_ORDER.map((k) => [k, { ...plan.tables[k], ...updates[k] }])),
      }
      setPlan(next)
      setMappingNotes(notes)
      const ready =
        profileName &&
        csv.headers.length > 0 &&
        mappingIssues({ plan: next, headers: csv.headers, roleByHeader, savedRoles, notes }).length === 0
      setStep(ready ? 3 : 2)
    } catch (err) {
      setConnectError(err.message)
    } finally {
      setConnecting(false)
    }
  }

  const activeKeys = enabledTableKeys(plan).filter((k) => plan.tables[k].connected)
  const source = JSON.stringify([token, activeKeys.map((k) => [k, plan.tables[k].tableId])])
  const current = baserow?.source === source ? baserow : null

  const readId = useRef(0)
  const readBaserow = async () => {
    const id = (readId.current += 1)
    setReading(true)
    setReadError('')
    try {
      const rows = Object.fromEntries(
        await Promise.all(activeKeys.map(async (k) => [k, await fetchAllRows(token, plan.tables[k].tableId)])),
      )
      if (id === readId.current) setBaserow({ source, rows, at: new Date() })
    } catch (err) {
      if (id === readId.current) setReadError(err.message)
    } finally {
      if (id === readId.current) setReading(false)
    }
  }
  useEffect(() => {
    if (step === 3 && !current) readBaserow()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step, source])

  const entities = useMemo(
    () => normalizeRoster(csv.rows, roleByHeader, { mergeByEmail: settings.mergeByEmail }),
    [csv.rows, roleByHeader, settings.mergeByEmail],
  )
  const baseDiffs = useMemo(
    () =>
      current && csv.headers.length && !blocked
        ? buildAllDiffs({
            entities,
            plan,
            baserowRowsByTable: current.rows,
            mergeByEmail: settings.mergeByEmail,
            roleByHeader,
          })
        : null,
    [current, csv.headers, blocked, entities, plan, settings.mergeByEmail, roleByHeader],
  )
  const diffs = useMemo(
    () => baseDiffs && applyChoices(baseDiffs, choices, { fullExport: settings.fullExport }),
    [baseDiffs, choices, settings.fullExport],
  )
  const totals = useMemo(() => (diffs ? selectionTotals(diffs) : null), [diffs])
  const selected = totals ? totals.edits[0] + totals.roles[0] + totals.removals[0] : 0

  const choose = useCallback((entries) => setChoices((prev) => ({ ...prev, ...Object.fromEntries(entries) })), [])

  const preview = useMemo(() => (step === 4 && diffs ? previewCommit(plan, diffs) : null), [step, diffs, plan])

  // The action list is frozen when a commit starts, and the Baserow rows it
  // was based on are discarded: from then on the only ways forward are
  // retrying what failed or reviewing against a fresh read.
  const lock = useRef(false)
  const commit = async (retry) => {
    if (lock.current) return
    lock.current = true
    const frozen = retry ? run.preview : preview
    const actions = frozen.map((p) => p.action)
    const before = retry ? run.results : {}
    const indices = actions.map((_, i) => i).filter((i) => before[i]?.status !== 'success')
    setRun({ preview: frozen, results: before, running: true })
    setBaserow(null)
    try {
      await runActions({
        token,
        plan,
        actions,
        indices,
        results: before,
        mergeByEmail: settings.mergeByEmail,
        onProgress: (patch) => setRun((r) => ({ ...r, results: { ...r.results, ...patch } })),
      })
      setRun((r) => ({ ...r, running: false }))
    } catch (err) {
      setRun((r) => ({ ...r, running: false, error: err.message }))
    } finally {
      lock.current = false
    }
  }

  useEffect(() => {
    if (!running) return undefined
    const warn = (e) => e.preventDefault()
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [running])

  const startNext = () => {
    setRun(null)
    setBaserow(null)
    setCsv(NO_CSV)
    setRoleByHeader({})
    setChoices({})
    setStep(1)
  }

  const goBack = () => {
    if (step === 4) setRun(null)
    setStep((s) => Math.max(1, s - 1))
  }

  const next = {
    1: { label: connecting ? 'Connecting…' : 'Connect & continue', onClick: handleConnect, disabled: connecting },
    2: { label: 'Review changes', onClick: () => setStep(3), disabled: !csv.headers.length || blocked || !activeKeys.length },
    3: {
      label: selected ? `Continue with ${selected} change${selected === 1 ? '' : 's'}` : 'Nothing selected',
      onClick: () => setStep(4),
      disabled: !selected || reading,
    },
  }[step]

  const profileProps = { profileName, plan, roleByHeader: csv.headers.length ? roleByHeader : savedRoles, settings }

  return (
    <div className="min-h-screen bg-gray-50 py-10 px-4">
      <div className="mx-auto max-w-5xl">
        <h1 className="text-2xl font-bold text-gray-900 mb-1">MergeRow</h1>
        <p className="text-sm text-gray-500 mb-6">
          Reconcile one denormalized roster CSV into your Baserow Contacts, Units, Positions and
          Assignments.
        </p>

        <div className="rounded-lg bg-white shadow-sm border border-gray-200 p-6">
          <Stepper currentStep={step} />

          {step === 1 && (
            <StepConnect
              token={token}
              setToken={setToken}
              plan={plan}
              updateTable={updateTable}
              availableTables={availableTables}
              setAvailableTables={setAvailableTables}
              csv={csv}
              onCsv={onCsv}
              settings={settings}
              setSettings={setSettings}
              onSubmit={handleConnect}
              error={connectError}
              profile={{ ...profileProps, onApply: applyProfile, onSaved: onProfileSaved, onDeleted: () => setProfileName('') }}
            />
          )}

          {step === 2 && (
            <StepMap
              plan={plan}
              updateTable={updateTable}
              csv={csv}
              onCsv={onCsv}
              roleByHeader={roleByHeader}
              setRoleByHeader={setRoleByHeader}
              issues={issues}
              profile={{ ...profileProps, onSaved: onProfileSaved }}
            />
          )}

          {step === 3 && (
            <StepReview
              plan={plan}
              diffs={diffs}
              totals={totals}
              warnings={entities.warnings}
              unitCount={entities.units.length}
              baserow={current}
              reading={reading}
              readError={readError}
              onRefresh={readBaserow}
              settings={settings}
              setSettings={setSettings}
              choose={choose}
            />
          )}

          {step === 4 && (run || preview) && (
            <StepCommit
              plan={plan}
              preview={run ? run.preview : preview}
              run={run}
              onCommit={() => commit(false)}
              onRetry={() => commit(true)}
              onStartNext={startNext}
            />
          )}

          <div className="mt-8 flex justify-between border-t border-gray-100 pt-4">
            <button
              onClick={goBack}
              disabled={step === 1 || running}
              className="rounded-md px-4 py-2 text-sm font-medium text-gray-600 hover:bg-gray-100 disabled:opacity-40"
            >
              {run ? 'Back to a fresh review' : 'Back'}
            </button>
            {next && (
              <button
                onClick={next.onClick}
                disabled={next.disabled}
                className="rounded-md bg-gray-900 px-4 py-2 text-sm font-semibold text-white hover:bg-gray-800 disabled:opacity-40"
              >
                {next.label}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
