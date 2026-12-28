import { byId } from './catalog.js'

export const saveKey = 'onethu.dining.favorites.v2'

export function readStars(): string[] {
  try {
    const ids: unknown = JSON.parse(localStorage.getItem(saveKey) ?? '[]')
    if (!Array.isArray(ids)) return []
    return [...new Set(ids.filter(id => typeof id === 'string' && byId.has(id)))]
  } catch {
    return []
  }
}
