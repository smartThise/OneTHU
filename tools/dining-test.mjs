// node --import ./tools/ts-resolve-register.mjs tools/dining-test.mjs
import assert from 'node:assert/strict'
import {
  byId, findDishes, halls, menu, price, schedule, selectionFor, unique,
} from '../apps/desktop/src/pages/dining/catalog.ts'
import { readStars, saveKey } from '../apps/desktop/src/pages/dining/storage.ts'

// These counts describe the December snapshot. Check the diff on every update.
assert.equal(halls.length, 9)
assert.equal(halls.flatMap(h => h.floors).length, 16)
assert.equal(menu.length, 2347)
assert.equal(unique(menu).length, 2244)
assert.equal(byId.size, menu.length)
for (const item of menu) {
  assert.equal(byId.get(item.uid + '@' + item.code), item)
  assert.ok(Number.isSafeInteger(item.cents) && item.cents >= 0, item.id)
  assert.ok(item.periods.length && item.hall && Number.isInteger(item.level) && item.code)
  assert.equal(price(item).includes('/'), Boolean(item.cents && item.unit))
}
assert.equal(menu.filter(i => !i.station).length, 990)
assert.ok(menu.every(i => i.station || !i.rawGroup))
assert.ok(halls.flatMap(h => h.floors).every(f => f.stations.every(Boolean)))
assert.deepEqual(halls.find(h => h.name === '荷园').floors[0].stations, [])
assert.equal(findDishes(menu, '玉树园 饮品、饺子和粉面').length, 0)
assert.ok(menu.some(i => i.cents === 0 && price(i) === '免费'))
assert.ok(!menu.some(i => i.name === '滑县水煎包' && i.code === 'DX002'))

const at = time => selectionFor('自动', time)
assert.equal(at('03:00').fallback, true)
assert.deepEqual(selectionFor('早餐', '07:00').halls.map(h => h.name), ['听涛园'])
const dumplings = time => findDishes(at(time).rows, '玉树园 饺子').filter(i => i.periods.includes('夜宵'))
assert.equal(dumplings('19:29').length, 0)
assert.equal(dumplings('19:30').length, 4)
assert.ok(dumplings('20:00').every(i => i.level === 2 && !i.station && schedule(i).includes('19:30–22:30')))
assert.deepEqual(dumplings('20:00').map(price).sort(), ['¥18', '¥20', '¥20', '¥20'])
assert.equal(at('22:30').fallback, true)
assert.ok(findDishes(menu, '清芬B1').length)
assert.deepEqual(findDishes(menu, '清芬B1'), findDishes(menu, '清芬园负一层'))
assert.deepEqual(findDishes(menu, '西红柿炒鸡蛋'), findDishes(menu, '番茄炒蛋'))
assert.ok(findDishes(menu, '澜园三层 水煮肉片').every(i => i.station === '风味餐厅·米线窗口'))
assert.deepEqual(findDishes(menu, '澜园三层 水煮肉片').filter(i => i.cents <= 2000).map(i => i.cents), [1800])

// A favorite points to one specific counter. Ignore stale and malformed entries.
const first = menu.find(item => menu.some(r => r.uid === item.uid && r.code !== item.code))
assert.ok(first)
let saved = JSON.stringify([first.id, first.id, 'removed', {}, null])
Object.defineProperty(globalThis, 'localStorage', {
  configurable: true,
  value: { getItem: key => key === saveKey ? saved : null },
})
assert.deepEqual(readStars(), [first.id])
saved = 'invalid JSON'
assert.deepEqual(readStars(), [])
console.log('Dining checks passed:', halls.length, 'halls,', menu.length, 'listings')
