// Saved sync profiles — the non-secret config that's tedious to re-enter for a
// recurring sync: which tables map to which roles, the column→role and
// slot→field mappings, the auto-create toggles and the roster options. The API token is NEVER
// persisted; it stays in component state and must be re-entered each session.

import { TABLE_ORDER } from './sync'

const KEY = 'mergerow.profiles'
const LAST_KEY = 'mergerow.lastProfile'

export const DEFAULT_SETTINGS = { mergeByEmail: true, fullExport: false }

function readAll() {
  try {
    return JSON.parse(localStorage.getItem(KEY)) || {}
  } catch {
    return {}
  }
}

function writeAll(all) {
  try {
    localStorage.setItem(KEY, JSON.stringify(all))
  } catch {
    /* storage unavailable / quota — non-fatal */
  }
}

export function listProfileNames() {
  return Object.keys(readAll()).sort()
}

// Snapshot the current plan + role mapping into a token-free profile.
export function snapshotProfile(plan, roleByHeader, settings) {
  const tables = {}
  for (const k of TABLE_ORDER) {
    const t = plan.tables[k]
    tables[k] = {
      enabled: t.enabled,
      tableId: t.tableId,
      slots: t.slots || {},
      autoCreate: t.autoCreate || {},
    }
  }
  return { tables, roleByHeader: roleByHeader || {}, settings: { ...DEFAULT_SETTINGS, ...settings } }
}

export function saveProfile(name, plan, roleByHeader, settings) {
  const all = readAll()
  all[name] = snapshotProfile(plan, roleByHeader, settings)
  writeAll(all)
}

export function loadProfile(name) {
  return readAll()[name] || null
}

export function deleteProfile(name) {
  const all = readAll()
  delete all[name]
  writeAll(all)
}

// Remembered so the next visit starts from the profile used last.
export function lastProfileName() {
  try {
    const name = localStorage.getItem(LAST_KEY) || ''
    return listProfileNames().includes(name) ? name : ''
  } catch {
    return ''
  }
}

export function rememberProfile(name) {
  try {
    localStorage.setItem(LAST_KEY, name)
  } catch {
    /* non-fatal */
  }
}
