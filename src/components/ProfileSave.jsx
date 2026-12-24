import { useEffect, useState } from 'react'
import { loadProfile, saveProfile, snapshotProfile } from '../lib/profiles'

// Names and saves the current tables, mappings and options.
export default function ProfileSave({ profileName, plan, roleByHeader, settings, onSaved }) {
  const [name, setName] = useState(profileName)
  useEffect(() => setName(profileName), [profileName])

  const target = name.trim()
  const saved = target && loadProfile(target)
  const upToDate = saved && JSON.stringify(saved) === JSON.stringify(snapshotProfile(plan, roleByHeader, settings))

  return (
    <div className="flex flex-wrap items-center gap-2 text-sm">
      <input
        type="text"
        value={name}
        onChange={(e) => setName(e.target.value)}
        aria-label="Profile name"
        placeholder="Profile name"
        className="w-44 rounded-md border border-gray-300 px-2 py-1 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
      />
      <button
        type="button"
        disabled={!target || upToDate}
        onClick={() => {
          saveProfile(target, plan, roleByHeader, settings)
          onSaved(target)
        }}
        className="rounded border border-gray-300 px-2 py-1 text-xs font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50"
      >
        {upToDate ? 'Saved' : saved ? 'Save changes' : 'Save as profile'}
      </button>
    </div>
  )
}
