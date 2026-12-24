import { useMemo, useState } from 'react'
import { reportTable, toCsv, undoTable } from '../lib/commit'

const STATUS_STYLES = { running: 'text-blue-600', success: 'text-emerald-600', error: 'text-red-600' }
const DELETE_CONFIRM_THRESHOLD = 25

function downloadCsv(name, rows) {
  const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')
  const url = URL.createObjectURL(new Blob([toCsv(rows)], { type: 'text/csv;charset=utf-8' }))
  const a = document.createElement('a')
  a.href = url
  a.download = `mergerow-${name}-${stamp}.csv`
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`

export default function StepCommit({ plan, preview, run, onCommit, onRetry, onStartNext }) {
  const [dryRun, setDryRun] = useState(false)
  const [confirmDeletes, setConfirmDeletes] = useState(false)
  const [saveUndo, setSaveUndo] = useState(true)

  const actions = useMemo(() => preview.map((p) => p.action), [preview])
  const counts = { create: 0, update: 0, delete: 0 }
  for (const a of actions) counts[a.type] += 1
  const willFail = preview.filter((p) => p.status === 'fail').length
  const willAutoCreate = preview.filter((p) => p.status === 'ok' && p.notes.length > 0).length

  const results = run?.results || {}
  const running = Boolean(run?.running)
  const finished = Boolean(run) && !running
  const statuses = Object.values(results).map((r) => r.status)
  const succeeded = statuses.filter((s) => s === 'success').length
  const failed = statuses.filter((s) => s === 'error').length
  const remaining = actions.length - succeeded

  const hasUndo = counts.update + counts.delete > 0
  const needsDeleteConfirm = counts.delete >= DELETE_CONFIRM_THRESHOLD
  const downloadUndo = () => downloadCsv('undo', undoTable(plan, actions))

  // Once a run ends, whatever wasn't saved goes to the top of the list.
  const order = preview.map((_, i) => i)
  if (finished) order.sort((a, b) => (results[a]?.status === 'success') - (results[b]?.status === 'success'))

  const outline = 'rounded-md border border-gray-300 px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50'
  const primary = 'rounded-md bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-50'

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-3 gap-4 text-center">
        <div className="rounded-md bg-emerald-50 border border-emerald-200 px-4 py-3">
          <p className="text-2xl font-semibold text-emerald-700">{counts.create}</p>
          <p className="text-xs text-emerald-600">Creates</p>
        </div>
        <div className="rounded-md bg-amber-50 border border-amber-200 px-4 py-3">
          <p className="text-2xl font-semibold text-amber-700">{counts.update}</p>
          <p className="text-xs text-amber-600">Updates</p>
        </div>
        <div className="rounded-md bg-red-50 border border-red-200 px-4 py-3">
          <p className="text-2xl font-semibold text-red-700">{counts.delete}</p>
          <p className="text-xs text-red-600">Deletes</p>
        </div>
      </div>

      {!run && (
        <>
          {willFail > 0 && (
            <div className="rounded-md bg-red-50 border border-red-200 px-4 py-2 text-sm text-red-700">
              {plural(willFail, 'assignment')} will fail because the linked record doesn't exist and auto-create is off
              for it. The dry run shows which.
            </div>
          )}
          {willAutoCreate > 0 && (
            <div className="rounded-md bg-amber-50 border border-amber-200 px-4 py-2 text-sm text-amber-800">
              {plural(willAutoCreate, 'assignment')} will also create a missing linked record.
            </div>
          )}
          {hasUndo && (
            <label className="flex items-start gap-2 text-sm text-gray-700">
              <input type="checkbox" className="mt-1" checked={saveUndo} onChange={(e) => setSaveUndo(e.target.checked)} />
              <span>
                Download an undo file first
                <span className="block text-xs text-gray-500">
                  A CSV of every value this commit changes or deletes, in case you need to put something back. It
                  contains personal details from your tables.
                </span>
              </span>
            </label>
          )}
          {needsDeleteConfirm && (
            <label className="flex items-start gap-2 rounded-md bg-red-50 border border-red-200 px-4 py-2 text-sm text-red-800">
              <input
                type="checkbox"
                className="mt-1"
                checked={confirmDeletes}
                onChange={(e) => setConfirmDeletes(e.target.checked)}
              />
              <span>
                This commit deletes <span className="font-semibold">{counts.delete}</span> rows. I've reviewed them and
                want to proceed.
              </span>
            </label>
          )}
        </>
      )}

      <div className="flex flex-wrap items-center gap-3">
        {!run && (
          <>
            <button onClick={() => setDryRun(true)} className={outline}>
              Dry run (no writes)
            </button>
            <button
              onClick={() => {
                if (hasUndo && saveUndo) downloadUndo()
                onCommit()
              }}
              disabled={!actions.length || (needsDeleteConfirm && !confirmDeletes)}
              className={primary}
            >
              Commit {plural(actions.length, 'change')}
            </button>
          </>
        )}
        {running && (
          <button disabled className={primary}>
            Committing… ({succeeded + failed}/{actions.length})
          </button>
        )}
        {finished && remaining > 0 && (
          <button onClick={onRetry} className={primary}>
            Retry {plural(remaining, 'failed change')}
          </button>
        )}
        {finished && (
          <button onClick={onStartNext} className={remaining > 0 ? outline : primary}>
            Start next sync
          </button>
        )}
        {(finished || dryRun) && !running && (
          <button
            onClick={() => downloadCsv(run ? 'commit' : 'dryrun', reportTable(preview, results))}
            className={outline}
          >
            Download report
          </button>
        )}
        {finished && hasUndo && (
          <button onClick={downloadUndo} className={outline}>
            Download undo file
          </button>
        )}
      </div>

      {run && (
        <div className="h-2 w-full overflow-hidden rounded-full bg-gray-200">
          <div
            className="h-2 rounded-full bg-blue-600 transition-all"
            style={{ width: `${((succeeded + failed) / Math.max(1, actions.length)) * 100}%` }}
          />
        </div>
      )}

      {finished && (
        <div
          role="status"
          className={`rounded-md border px-4 py-3 text-sm ${
            remaining > 0 ? 'bg-amber-50 border-amber-200 text-amber-800' : 'bg-emerald-50 border-emerald-200 text-emerald-700'
          }`}
        >
          {remaining > 0
            ? `${succeeded} saved, ${remaining} not saved. The list below says why. Retry sends only the ones that failed.`
            : `Sync complete: ${plural(succeeded, 'change')} saved.`}
          {run.error && ` ${run.error}`}
        </div>
      )}

      {dryRun && !run && (
        <p className="text-xs text-gray-500">
          Dry run: nothing has been written.{willFail === 0 ? ' No rows are expected to fail.' : ''}
        </p>
      )}

      {(dryRun || run) && (
        <ul className="divide-y divide-gray-100 rounded-md border border-gray-200 max-h-96 overflow-auto">
          {order.map((i) => {
            const { action, status, notes } = preview[i]
            const r = results[i]
            return (
              <li key={i} className="flex items-start justify-between gap-3 px-3 py-2 text-sm">
                <div className="min-w-0">
                  {action.label}
                  {!r && notes.length > 0 && (
                    <span className={`ml-2 text-xs ${status === 'fail' ? 'text-red-600' : 'text-amber-700'}`}>
                      {notes.join('; ')}
                    </span>
                  )}
                  {r?.id && <span className="ml-2 text-xs text-gray-400">row {r.id}</span>}
                  {r?.error && <span className="block text-xs text-red-600">{r.error}</span>}
                </div>
                <span
                  className={`shrink-0 text-xs font-medium ${
                    r ? STATUS_STYLES[r.status] : status === 'fail' ? 'text-red-600' : 'text-gray-400'
                  }`}
                >
                  {r ? { running: 'saving…', success: 'saved', error: 'failed' }[r.status] : status === 'fail' ? 'will fail' : `will ${action.type}`}
                </span>
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}
