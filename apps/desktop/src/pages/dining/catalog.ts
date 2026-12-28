import snapshot from './menu.json' with { type: 'json' }

type Counter = {
  code: string
  hall: string
  level: number
  station: string
  periods: string[]
  basis: string
  date: string
}
type Dish = {
  uid: string
  rawGroup?: string
  name: string
  spec?: string
  unit: string
  cents: number
  date?: string
  note?: string
}
export type Food = Counter & Dish & { id: string; rawGroup: string }
type Hours = { hall: string; level: number; slot: string; startMin: number; endMin: number; basis: string }
export const modes = ['自动', '早餐', '午餐', '晚餐', '夜宵', '全部'] as const
export type Mode = (typeof modes)[number]

// 同一菜单在多个窗口供应时，每个位置都有独立的收藏键。
const groups: (Counter & { items: Dish[] })[] = snapshot.groups
const hours: Hours[] = snapshot.hours
export const menu: Food[] = groups.flatMap(({ items, ...place }) =>
  items.map(item => ({ ...place, rawGroup: place.station, ...item, id: item.uid + '@' + place.code })),
)
export const byId = new Map(menu.map(item => [item.id, item]))
export const dates = [...new Set(menu.map(i => i.date).filter(Boolean))].sort()
export const halls = groupHalls(menu)
export const units = [...new Set(menu.map(i => i.unit))].filter(Boolean)

export const yuan = (c: number) =>
  '¥' +
  (c / 100)
    .toFixed(2)
    .replace(/\.00$/, '')
    .replace(/(\.\d)0$/, '$1')
export function price(i: Food) {
  return i.cents === 0 ? '免费' : yuan(i.cents) + (i.unit ? '/' + i.unit : '')
}
export const fullName = (i: Food) => i.name + (i.spec ? ' · ' + i.spec : '')
export const normal = (s: string) =>
  s
    .toLowerCase()
    .normalize('NFKC')
    .replace(/西红柿/g, '番茄')
    .replace(/番茄炒鸡蛋/g, '番茄炒蛋')
    .replace(/[\s·、]/g, '')
export const floorText = (l: number) => (l === -1 ? '负一层' : '〇一二三四'[l] + '层')
export const floorLabel = (h: string, n: number) =>
  floorText(n) + (h === '澜园' ? (n === 2 ? ' 自选餐厅' : ' 风味餐厅') : '')
export function floorSummary(h: (typeof halls)[number]) {
  const levels = h.floors.map((f) => f.level)
  return levels.length === 1
    ? floorText(levels[0]!)
    : floorText(levels[0]!).slice(0, -1) + '至' + floorText(levels.at(-1)!)
}
export function searchTerm(s: string) {
  return normal(s)
    .replace(/(?:b1|(?:地下|负|-)[一1])(?:层|楼|f)?/g, '负一层')
    .replace(/([一二三四1-4])(?:楼|层|f)/g, (_, n: string) => (Number(n) ? floorText(Number(n)) : n + '层'))
}
function searchText(i: Food, withStation = true) {
  const place = floorText(i.level)
  const fields = withStation && i.station ? [i.name, i.station, i.rawGroup] : [i.name]
  const terms = [i.hall, i.spec ?? '', ...i.periods, place, ...fields]
  for (const h of [i.hall, i.hall.replace(/园$/, '')])
    for (const field of fields) {
      terms.push(h + place + field, h + field)
    }
  return terms.map(normal).join('|')
}
const words = new Map(menu.map(i => [i, { all: searchText(i), dish: searchText(i, false) }]))
export function matches(i: Food, terms: string[]) {
  return terms.every((s) => words.get(i)!.all.includes(s))
}
// 同一块屏可能同时写着饮料和饺子。能命中具体菜名时，不把整块屏都列入结果。
export function findDishes(pool: Food[], query: string) {
  const terms = query.trim().split(/\s+/).filter(Boolean).map(searchTerm)
  if (!terms.length) return pool
  const all = pool.filter(row => matches(row, terms))
  const direct = all.filter(row => {
    const { dish } = words.get(row)!
    return terms.every(term => dish.includes(term))
  })
  return direct.length ? direct : all
}
export const campusTime = (date = new Date()) =>
  new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Shanghai',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(date)
const clock = (n: number) =>
  String(Math.floor(n / 60)).padStart(2, '0') + ':' + String(n % 60).padStart(2, '0')
function applies(r: Hours, i: Food) {
  return (
    r.hall === i.hall && i.level === r.level && (r.slot === '连续营业' || i.periods.includes(r.slot))
  )
}
export function schedule(i: Food, label = (slot: string) => slot) {
  return hours
    .filter((r) => applies(r, i))
    .map((r) => label(r.slot) + ' ' + clock(r.startMin) + '–' + clock(r.endMin) + '（' + r.basis + '）')
    .join('、')
}
// 校级与食堂级按原菜单去重，进入某一层或某窗口时保留具体供应。
export function unique(rows: Food[]) {
  const seen = new Set<string>()
  return rows.filter((i) => {
    const k = i.uid + '|' + i.cents
    if (seen.has(k)) return false
    seen.add(k)
    return true
  })
}
export function groupHalls(rows: Food[]) {
  return [...new Set(rows.map((r) => r.hall))]
    .map((name) => {
      const here = rows.filter((r) => r.hall === name)
      const floors = [...new Set(here.map((r) => r.level))]
        .sort((a, b) => a - b)
        .map((level) => {
          const list = here.filter((r) => r.level === level)
          return { level, count: unique(list).length, stations: [...new Set(list.map(i => i.station).filter(Boolean))] }
        })
      return { name, count: unique(here).length, floors }
    })
    .sort((a, b) => b.count - a.count)
}
export function selectionFor(mode: Mode, time: string) {
  const t = Number(time.slice(0, 2)) * 60 + Number(time.slice(3))
  const now = hours.filter((r) => r.startMin <= t && t < r.endMin)
  const rows = mode === '全部' ? menu : menu.filter(i =>
    mode === '自动' ? now.some(r => applies(r, i)) : i.periods.includes(mode),
  )
  const fallback = mode === '自动' && !rows.length
  const list = fallback ? menu : rows
  const label =
    mode !== '自动' ? mode : fallback ? '全部' : (now.find((r) => r.slot !== '连续营业')?.slot ?? '连续营业')
  return { rows: list, halls: list === menu ? halls : groupHalls(list), fallback, label }
}
