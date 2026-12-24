import { useState } from 'react'
import { fetchAllTables } from '../lib/baserow'
import { suggestTables } from '../lib/mapping'
import { deleteProfile, listProfileNames } from '../lib/profiles'
import { TABLE_ORDER, TABLE_LABELS } from '../lib/sync'
import ProfileSave from './ProfileSave'
import RosterFile from './RosterFile'
import RosterOptions from './RosterOptions'

const TABLE_HINTS = {
  contacts: 'One row per person. Key: Email.',
  units: 'One row per unit (e.g. "Pack 0070"). Key: Unit name.',
  positions: 'Catalog of role types. Key: Position name.',
  assignments: 'The join — one row per roster line. Links: Contact, Unit, Position.',
}

export default function StepConnect({
  token,
  setToken,
  plan,
  updateTable,
  availableTables,
  setAvailableTables,
  csv,
  onCsv,
  settings,
  setSettings,
  onSubmit,
  error,
  profile,
}) {
  const [loadingTables, setLoadingTables] = useState(false)
  const [tablesError, setTablesError] = useState('')
  const profiles = listProfileNames()

  const loadTables = async () => {
    setTablesError('')
    if (!token) return setTablesError('Enter an API token first.')
    setLoadingTables(true)
    try {
      const tables = await fetchAllTables(token)
      setAvailableTables(tables)
      const current = Object.fromEntries(TABLE_ORDER.map((k) => [k, plan.tables[k].tableId]))
      for (const [k, tableId] of Object.entries(suggestTables(tables, current))) {
        if (tableId !== current[k]) setTableId(k, tableId)
      }
    } catch (err) {
      setTablesError(err.message)
    } finally {
      setLoadingTables(false)
    }
  }

  // Field IDs belong to one table, so a different table starts unmapped.
  const setTableId = (tableKey, tableId) => updateTable(tableKey, { tableId, slots: {}, fields: [], connected: false })

  const tableSelect = (tableKey) => {
    const t = plan.tables[tableKey]
    if (availableTables.length === 0) {
      return (
        <input
          type="text"
          value={t.tableId}
          disabled={!t.enabled}
          aria-label={`${TABLE_LABELS[tableKey]} table ID`}
          onChange={(e) => setTableId(tableKey, e.target.value.trim())}
          placeholder="Table ID"
          className="w-40 rounded-md border border-gray-300 px-3 py-1.5 text-sm disabled:bg-gray-50 focus:outline-none focus:ring-2 focus:ring-blue-500"
        />
      )
    }
    return (
      <select
        value={t.tableId}
        disabled={!t.enabled}
        aria-label={`${TABLE_LABELS[tableKey]} table`}
        onChange={(e) => setTableId(tableKey, e.target.value)}
        className="w-64 rounded-md border border-gray-300 px-2 py-1.5 text-sm disabled:bg-gray-50 focus:outline-none focus:ring-2 focus:ring-blue-500"
      >
        <option value="">— choose a table —</option>
        {availableTables.map((tbl) => (
          <option key={tbl.id} value={String(tbl.id)}>
            {tbl.name} (#{tbl.id})
          </option>
        ))}
      </select>
    )
  }

  const chosen = TABLE_ORDER.filter((k) => plan.tables[k].enabled && plan.tables[k].tableId)

  return (
    <div className="space-y-6">
      {profiles.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 rounded-md border border-gray-200 px-3 py-2 text-sm">
          <label className="flex items-center gap-2 font-medium text-gray-700">
            Profile
            <select
              value={profiles.includes(profile.profileName) ? profile.profileName : ''}
              onChange={(e) => e.target.value && profile.onApply(e.target.value)}
              className="rounded-md border border-gray-300 px-2 py-1 text-sm font-normal focus:outline-none focus:ring-2 focus:ring-blue-500"
            >
              <option value="">— none —</option>
              {profiles.map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </select>
          </label>
          {profiles.includes(profile.profileName) && (
            <button
              type="button"
              onClick={() => {
                deleteProfile(profile.profileName)
                profile.onDeleted()
              }}
              className="rounded border border-red-200 px-2 py-1 text-xs font-medium text-red-600 hover:bg-red-50"
            >
              Delete
            </button>
          )}
          <span className="text-xs text-gray-500">
            Add the token and roster, and you'll go straight to the review if everything still fits.
          </span>
        </div>
      )}

      <form
        onSubmit={(e) => {
          e.preventDefault()
          onSubmit()
        }}
      >
        <label htmlFor="token" className="block text-sm font-medium text-gray-700 mb-1">
          Baserow API token
        </label>
        <input
          id="token"
          type="password"
          autoComplete="off"
          value={token}
          onChange={(e) => setToken(e.target.value)}
          placeholder="Paste your Baserow database token"
          className="w-full rounded-md border border-gray-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
        />
        <p className="mt-1 text-xs text-gray-500">Kept in memory only — never stored.</p>
      </form>

      <div className="space-y-2">
        <RosterFile csv={csv} onCsv={onCsv} />
        <RosterOptions settings={settings} setSettings={setSettings} />
      </div>

      <details open={!profile.profileName || chosen.length === 0} className="rounded-md border border-gray-200 p-3">
        <summary className="cursor-pointer text-sm font-medium text-gray-700">
          Baserow tables <span className="font-normal text-gray-500">({chosen.length} of 4 set)</span>
        </summary>
        <div className="mt-3 space-y-3">
          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={loadTables}
              disabled={loadingTables}
              className="rounded-md border border-gray-300 px-3 py-1.5 text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50"
            >
              {loadingTables ? 'Loading…' : 'Load tables'}
            </button>
            <span className="text-xs text-gray-500">Load them to pick by name, or type table IDs. Untick any to skip.</span>
          </div>
          {tablesError && <p className="text-sm text-red-700">{tablesError}</p>}
          {TABLE_ORDER.map((tableKey) => (
            <div key={tableKey} className="flex flex-wrap items-center gap-3 border-t border-gray-100 pt-3">
              <input
                type="checkbox"
                aria-label={`Sync ${TABLE_LABELS[tableKey]}`}
                checked={plan.tables[tableKey].enabled}
                onChange={(e) => updateTable(tableKey, { enabled: e.target.checked })}
              />
              <div className="w-72">
                <p className="text-sm font-semibold text-gray-800">{TABLE_LABELS[tableKey]}</p>
                <p className="text-xs text-gray-500">{TABLE_HINTS[tableKey]}</p>
              </div>
              {tableSelect(tableKey)}
            </div>
          ))}
        </div>
      </details>

      {chosen.length > 0 && <ProfileSave {...profile} />}

      {error && (
        <div className="rounded-md bg-red-50 border border-red-200 px-4 py-3 text-sm text-red-700">{error}</div>
      )}
    </div>
  )
}
