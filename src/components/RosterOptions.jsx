// The two choices about how to read the roster. Saved with the profile.
export default function RosterOptions({ settings, setSettings }) {
  const box = (key, label, hint) => (
    <label className="flex items-start gap-1.5 text-sm text-gray-700" title={hint}>
      <input
        type="checkbox"
        className="mt-1"
        checked={settings[key]}
        onChange={(e) => setSettings((s) => ({ ...s, [key]: e.target.checked }))}
      />
      {label}
    </label>
  )
  return (
    <div className="flex flex-wrap gap-x-6 gap-y-1">
      {box(
        'fullExport',
        'This roster is the full list',
        'Off: only assignments in units the roster covers can be removed. On: anything in Baserow that is missing from the roster can be removed.',
      )}
      {box('mergeByEmail', 'Merge contacts sharing an email', 'Off: people who share an email are kept as separate contacts.')}
    </div>
  )
}
