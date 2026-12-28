// Generate the public catalog from an exported menu. Never copy account data or local paths.
import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'

const input = process.argv[2]
if (!input) throw Error('Usage: node tools/dining-menu.mjs path/to/snapshot.json [--check]')
const { rows, hours } = JSON.parse(await readFile(input, 'utf8'))
const groups = new Map()
const keys = new Set()
// An explicit amount is usable without a unit. Hold uncertain signs and suggested prices for review.
const accepted = new Set(['已录入', '牌面未标单位', '单位未读到'])
let pending = 0

for (const row of rows) {
  if (row.active === 0 || row.dishActive === 0) continue
  const { code, hall, levels, basis, periods } = row
  // Keep the group code for favorites. Only confirmed counters are public or searchable.
  const station = row.certainty === '按实拍整理' ? row.station.trim() : ''
  const { uid, name, cents, unit, status, rawGroup, date } = row
  const key = uid + '@' + code
  assert.ok(uid && code && name && !keys.has(key), 'Invalid or duplicate supply: ' + key)
  keys.add(key)
  assert.ok(levels.length === 1 && Number.isInteger(levels[0]), 'Split supplies by floor: ' + key)
  if (cents == null || !accepted.has(status)) {
    pending++
    continue
  }
  assert.ok(Number.isSafeInteger(cents) && cents >= 0, 'Invalid price: ' + key)
  const place = { code, hall, level: levels[0], station, basis, periods }
  if (!groups.has(code)) groups.set(code, { place, date, items: [] })
  const group = groups.get(code)
  assert.deepEqual(group.place, place, 'Inconsistent counter: ' + code)
  const item = { uid, name, cents, unit }
  // Keep exceptions, including explicitly undated supplements.
  if (date !== group.date) item.date = date
  if (station && rawGroup && rawGroup !== station) item.rawGroup = rawGroup
  if (row.spec) item.spec = row.spec
  // Keep serving notes. Photo references and transcription comments stay in the survey.
  if (row.note && !/价签|抄录|反光|照片|模糊|第\d+张|辨认|按菜单|单位被挡|同屏|同一行标价|分开保留|合并记录|价牌/.test(row.note)) {
    item.note = row.note.replace('烤冷面加料，不单独用于配餐。', '烤冷面加料')
  }
  group.items.push(item)
}
assert.ok(groups.size && hours.length, 'Empty snapshot')

// Keep each dish on its own line so price updates stay reviewable in git.
const lines = list => list.map(row => '    ' + JSON.stringify(row)).join(',\n')
const blocks = Array.from(groups.values(), ({ place, date, items }) =>
  '  ' + JSON.stringify({ ...place, date }).slice(0, -1) + ',"items":[\n' + lines(items) + '\n  ]}')
const times = hours.map(({ hall, level, slot, startMin, endMin, basis }) =>
  ({ hall, level, slot, startMin, endMin, basis }))
const text = '{\n"groups":[\n' + blocks.join(',\n') + '\n],\n"hours":[\n' + lines(times) + '\n]\n}\n'
const target = new URL('../apps/desktop/src/pages/dining/menu.json', import.meta.url)
if (process.argv.includes('--check')) {
  assert.ok((await readFile(target, 'utf8')).replaceAll('\r\n', '\n') === text, 'Menu is stale')
} else {
  await writeFile(target, text)
}
console.log(groups.size, 'menu groups,', keys.size - pending, 'supplies,', pending, 'held for review,', Buffer.byteLength(text), 'bytes')
