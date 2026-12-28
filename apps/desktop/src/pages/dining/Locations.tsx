import { typedT as t } from '../../i18n/index.js'
import { levelName } from './labels.js'
import { halls } from './catalog.js'
import { Mark } from './Art.js'

export function hallmark(name: string) {
  return (
    <span className={'fd-flower fd-c' + halls.findIndex((h) => h.name === name)}>
      <Mark size={24} name={name} />
    </span>
  )
}

export function Dot({ hall, level }: { hall: string; level: number }) {
  return hall === '紫荆园' ? <i aria-hidden="true" className={'fd-dot fd-zj' + level} /> : null
}

export function Floors({
  hall,
  level,
  choose,
}: {
  hall: (typeof halls)[number]
  level: number
  choose: (n: number) => void
}) {
  if (hall.floors.length === 1) {
    const only = hall.floors[0]!
    return <div className="fd-lone">
      {levelName(only.level)}{only.stations.length > 0 && ' · ' + t('dining.floorList')}
    </div>
  }
  return (
    <nav className="fd-floors" aria-label={t('dining.floor')}>
      <button type="button" aria-pressed={!level} onClick={() => choose(0)}>
        {t('dining.all')}
      </button>
      {hall.floors.map(({ level: n, count }) => (
        <button
          type="button"
          key={n}
          className={hall.name === '紫荆园' ? 'fd-zj' + n : ''}
          aria-pressed={level === n}
          title={levelName(n, hall.name) + ' · ' + t('dining.count', { count })}
          onClick={() => choose(n)}
        >
          <Dot hall={hall.name} level={n} />
          {levelName(n, hall.name)}
        </button>
      ))}
    </nav>
  )
}
