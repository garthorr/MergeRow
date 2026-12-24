import { useState } from 'react'
import Papa from 'papaparse'

// CSV picker that also accepts a dropped file. Parsing stays in the browser.
export default function RosterFile({ csv, onCsv }) {
  const [error, setError] = useState('')
  const [over, setOver] = useState(false)

  const read = (file) => {
    if (!file) return
    setError('')
    Papa.parse(file, {
      header: true,
      skipEmptyLines: true,
      complete: ({ meta, data }) => {
        const headers = (meta.fields || []).filter(Boolean)
        if (!headers.length || !data.length) setError(`No rows found in ${file.name}. Is it a CSV with a header row?`)
        else onCsv({ fileName: file.name, headers, rows: data })
      },
      error: (err) => setError(err.message),
    })
  }

  return (
    <div>
      <p className="mb-1 text-sm font-medium text-gray-700">Roster CSV</p>
      <label
        onDragOver={(e) => {
          e.preventDefault()
          setOver(true)
        }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => {
          e.preventDefault()
          setOver(false)
          read(e.dataTransfer.files?.[0])
        }}
        className={`flex cursor-pointer items-center justify-between gap-3 rounded-md border-2 border-dashed px-4 py-3 text-sm focus-within:ring-2 focus-within:ring-blue-500 ${
          over ? 'border-blue-500 bg-blue-50' : 'border-gray-300 hover:border-gray-400'
        }`}
      >
        <span className={csv.fileName ? 'text-gray-800' : 'text-gray-500'}>
          {csv.fileName ? (
            <>
              <span className="font-medium">{csv.fileName}</span> · {csv.rows.length} rows
            </>
          ) : (
            'Drop the roster here, or click to choose it'
          )}
        </span>
        <span className="shrink-0 font-medium text-blue-700">{csv.fileName ? 'Replace' : 'Choose file'}</span>
        <input
          type="file"
          accept=".csv,text/csv"
          className="sr-only"
          onChange={(e) => {
            read(e.target.files?.[0])
            e.target.value = '' // so re-exporting to the same name reloads it
          }}
        />
      </label>
      {error && <p className="mt-2 rounded-md border border-red-200 bg-red-50 px-4 py-2 text-sm text-red-700">{error}</p>}
    </div>
  )
}
