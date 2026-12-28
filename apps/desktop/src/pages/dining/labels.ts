import { getLocale, typedT as t } from '../../i18n/index.js'
import { floorLabel, floorSummary, floorText, price, type Food } from './catalog.js'

// Keep the terms used for searching and filtering independent of the UI language.
export function meal(slot: string) {
  switch (slot) {
    case '自动': return t('dining.auto')
    case '早餐': return t('dining.breakfast')
    case '午餐': return t('dining.lunch')
    case '晚餐': return t('dining.dinner')
    case '夜宵': return t('dining.late')
    case '全部': return t('dining.all')
    case '连续营业': return t('dining.continuous')
    default: return slot
  }
}
export const meals = (item: Food) => item.periods.map(meal).join(' / ')
export const amount = (item: Food) => item.cents === 0 ? t('dining.free') : price(item)
export function levelName(level: number, hall?: string) {
  if (getLocale() === 'en-US') return level < 0 ? 'B' + -level : level + 'F'
  return hall ? floorLabel(hall, level) : floorText(level)
}
// If the counter is unknown, always show the complete hall and floor, even inside a hall.
export function placeName(item: Food, hall = '', floor = 0) {
  if (!item.station) return item.hall + ' · ' + levelName(item.level)
  return [!hall && item.hall, !floor && levelName(item.level), item.station].filter(Boolean).join(' · ')
}
export function levels(hall: Parameters<typeof floorSummary>[0]) {
  if (getLocale() !== 'en-US') return floorSummary(hall)
  const { floors } = hall
  const first = levelName(floors[0]!.level)
  return floors.length === 1 ? first : first + '–' + levelName(floors.at(-1)!.level)
}
