// Baserow's row-write API resolves a link_row field's text values against the
// linked table's primary field, but it does so with an exact (case-sensitive)
// match and errors out the whole write if a value doesn't match any row —
// it never creates the missing row. For a recurring CSV sync where the
// linked table (e.g. a Units or Positions catalog) can legitimately grow a
// new entry between imports, that's too strict: this resolves link_row
// values client-side instead, matching case/whitespace-insensitively and
// creating the linked row when nothing matches, before substituting real
// row IDs in place of the original name strings.

import { fetchTableFields, fetchAllRows, fieldKey, isLinkRowField, writeRows } from './baserow'
import { norm } from './diff'

// `payloads` is a list of `{ [fieldId]: value }`, link fields holding arrays of
// names. Resolves to one `{ payload, error }` per input; the inputs are left
// untouched so a failed row can be resolved afresh on retry.
//
// `autoCreateByFieldId` (keyed by field id, default true) controls whether a
// name with no match gets created as a new linked row or fails. Disabling it
// is for fields like a Contact link, where a typo'd reference should be
// surfaced as an error rather than silently spawning a near-duplicate
// contact. Only the payloads referencing an unresolved name get an `error`.
export async function resolveLinks(token, fields, payloads, autoCreateByFieldId = {}) {
  const linkFields = new Map(fields.filter(isLinkRowField).map((f) => [String(f.id), f]))
  const out = payloads.map((payload) => ({ payload: { ...payload }, error: '' }))

  // Multiple link_row fields can point at the same linked table, so group by
  // table rather than resolving (and possibly re-creating) names per field.
  const fieldIdsByTable = new Map()
  for (const payload of payloads) {
    for (const [fid, names] of Object.entries(payload)) {
      const field = linkFields.get(fid)
      if (!field || !names.length) continue
      const tableId = field.link_row_table_id
      if (!fieldIdsByTable.has(tableId)) fieldIdsByTable.set(tableId, new Set())
      fieldIdsByTable.get(tableId).add(fid)
    }
  }

  await Promise.all(
    [...fieldIdsByTable].map(async ([tableId, fieldIds]) => {
      const [linkedFields, linkedRows] = await Promise.all([
        fetchTableFields(token, tableId),
        fetchAllRows(token, tableId),
      ])
      const primary = linkedFields.find((f) => f.primary)
      if (!primary) throw new Error(`Linked table ${tableId} has no primary field.`)

      const idByName = new Map()
      for (const row of linkedRows) idByName.set(norm(row[fieldKey(primary.id)]), row.id)

      // Each missing name is created once, however many rows reference it.
      const missing = new Map()
      for (const payload of payloads) {
        for (const fid of fieldIds) {
          if (autoCreateByFieldId[fid] === false) continue
          for (const name of payload[fid] || []) {
            if (norm(name) && !idByName.has(norm(name))) missing.set(norm(name), String(name).trim())
          }
        }
      }
      const failed = new Map()
      const keys = [...missing.keys()]
      const created = await writeRows(
        token,
        tableId,
        'create',
        [...missing.values()].map((name) => ({ [primary.id]: name })),
      )
      created.forEach((r, i) => (r.ok ? idByName.set(keys[i], r.id) : failed.set(keys[i], r.error)))

      payloads.forEach((payload, i) => {
        for (const fid of fieldIds) {
          if (!payload[fid]) continue
          const names = payload[fid].filter((n) => norm(n))
          const unmatched = names.filter((n) => !idByName.has(norm(n)))
          if (unmatched.length) {
            const why = failed.get(norm(unmatched[0]))
            out[i].error = why
              ? `Couldn't create "${unmatched[0]}" for "${linkFields.get(fid).name}": ${why}`
              : `"${unmatched.join('", "')}" not found in the table linked by "${linkFields.get(fid).name}", and auto-create is off for it.`
          }
          out[i].payload[fid] = names.map((n) => idByName.get(norm(n)))
        }
      })
    }),
  )
  return out
}
