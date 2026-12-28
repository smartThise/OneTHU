import { typedT as t } from '../../i18n/index.js'
import { amount, levelName, levels, meal, meals, placeName } from './labels.js'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Btn, SearchField } from '@onethu/gui'
import {
  dates,
  unique,
  fullName,
  matches,
  units,
  campusTime,
  modes,
  selectionFor,
  type Mode,
  findDishes,
  searchTerm,
  type Food,
} from './catalog.js'
import { Bowl, Mark } from './Art.js'
import './dining.css'
import { useOverlayBack } from '../../state/navStack.js'
import { readStars, saveKey } from './storage.js'
import { DishDetail } from './DishDetail.js'
import { Dot, Floors, hallmark } from './Locations.js'

const samples = ['牛肉面', '西红柿炒鸡蛋', '水煮肉片', '炒饭', '肉夹馍', '煲仔饭']
type View = 'home' | 'all' | 'saved'
type Destination = { hall?: string; query?: string; view?: View; level?: number; station?: string }

export default function DiningTab({ active }: { active: boolean }) {
  const [year, month] = dates.at(-1)!.split('-')
  const [mode, setMode] = useState<Mode>('全部')
  const [time, setTime] = useState(() => campusTime())
  useEffect(() => {
    if (!active || mode !== '自动') return
    const refresh = () => setTime(campusTime())
    refresh()
    const timer = window.setInterval(refresh, 15000)
    document.addEventListener('visibilitychange', refresh)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [active, mode])
  const scope = useMemo(() => selectionFor(mode, time), [mode, time])
  const breakfast = scope.label === '早餐'
  const shortcuts = breakfast
    ? ['包子', '鸡蛋', '豆浆', '油条', '小米粥']
    : scope.label === '夜宵'
      ? ['烤冷面', '饺子', '牛肉堡', '热狗', '脊骨汤']
      : scope.label === '连续营业'
        ? ['鸡腿堡', '薯条', '三明治', '热狗']
        : samples
  const [query, setQuery] = useState('')
  const [hall, setHall] = useState('')
  const [floor, setFloor] = useState(0)
  const [counter, setCounter] = useState('')
  const [view, setView] = useState<View>('home')
  const saved = view === 'saved'
  const [stars, setStars] = useState(readStars)
  const [temp, setTemp] = useState(false)
  const [detail, setDetail] = useState<Food>()
  const [order, setOrder] = useState(0)
  const [limit, setLimit] = useState(28)
  const [filter, setFilter] = useState(false)
  const [cap, setCap] = useState(0)
  const [unit, setUnit] = useState('')
  const anchor = useRef<HTMLDivElement>(null)
  const resultsBox = useRef<HTMLDivElement>(null)
  const current = scope.halls.find((h) => h.name === hall)
  const main = !hall && view === 'home' && !query.trim()
  const activeFloor = current?.floors.some((f) => f.level === floor)
    ? floor
    : current?.floors.length === 1
      ? current.floors[0]!.level
      : 0
  const counterFloors = current?.floors.filter(f =>
    (!activeFloor || f.level === activeFloor) && f.stations.length > 0,
  ) ?? []
  const station = counterFloors.some(f => f.level === activeFloor && f.stations.includes(counter))
    ? counter
    : ''
  // A hidden Life tab keeps its filters but should never intercept the Back gesture.
  useOverlayBack('dining-list', active && !main, () => go())
  useOverlayBack('dining-detail', active && !!detail, () => setDetail(undefined))
  useEffect(() => {
    if (!active) setDetail(undefined)
  }, [active])

  const result = useMemo(() => {
    if (main) return []
    const pool = scope.rows.filter(
      (i) =>
        (!saved || stars.includes(i.id)) &&
        (!hall || i.hall === hall) &&
        (!activeFloor || i.level === activeFloor) &&
        (!station || i.station === station) &&
        (!unit || i.unit === unit),
    )
    const rows = findDishes(pool, query).filter(i => !cap || i.cents <= cap * 100)
    if (order) rows.sort((a, b) => order * (a.cents - b.cents))
    else if (hall && !activeFloor) rows.sort((a, b) => a.level - b.level)
    return saved || activeFloor ? rows : unique(rows)
  }, [main, query, hall, activeFloor, saved, stars, station, order, cap, unit, scope])
  useEffect(() => {
    setLimit(28)
    if (resultsBox.current) resultsBox.current.scrollTop = 0
  }, [query, hall, activeFloor, saved, station, order, cap, unit, mode, scope.label])
  useEffect(() => {
    function sync(e: StorageEvent) {
      if (e.key === saveKey) setStars(readStars())
    }
    window.addEventListener('storage', sync)
    return () => window.removeEventListener('storage', sync)
  }, [])
  function top() {
    if (anchor.current && anchor.current.getBoundingClientRect().top < 0)
      anchor.current.scrollIntoView({ block: 'start' })
  }
  function go({ hall = '', query = '', view = 'home', level = 0, station = '' }: Destination = {}) {
    setHall(hall)
    setFloor(level)
    setQuery(query)
    setView(view)
    setCounter(station)
    setCap(0)
    setUnit('')
    setOrder(0)
    setFilter(false)
    setDetail(undefined)
    top()
  }
  function selectPlace(level: number, station = '') {
    setFloor(level)
    setCounter(station)
    top()
  }
  function changeMode(next: Mode) {
    if (next === mode) return
    const now = next === '自动' ? campusTime() : time
    if (next === '自动') setTime(now)
    const updated = hall && activeFloor ? selectionFor(next, now).halls.find(h => h.name === hall) : undefined
    setMode(next)
    setCounter('')
    if (!updated?.floors.some((f) => f.level === activeFloor)) setFloor(0)
    else setFloor(activeFloor)
    setLimit(28)
    top()
  }
  function star(i: Food, wide = false) {
    const on = stars.includes(i.id)
    return (
      <button
        type="button"
        className={'fd-star' + (wide ? ' fd-wide' : '')}
        aria-label={on ? t('dining.remove', { name: fullName(i) }) : t('dining.add', { name: fullName(i) })}
        aria-pressed={on}
        onClick={() => {
          const next = on ? stars.filter((id) => id !== i.id) : [i.id, ...stars]
          setStars(next)
          try {
            localStorage.setItem(saveKey, JSON.stringify(next))
          } catch {
            setTemp(true)
          }
        }}
      >
        <Mark name="star" on={on} size={20} />
        {wide && (on ? t('dining.saved') : t('dining.save'))}
      </button>
    )
  }
  function row(item: Food) {
    return (
      <div className="fd-line" key={item.id}>
        <button className="fd-open" type="button" onClick={() => setDetail(item)}>
          <span>
            <b>{item.name}</b>
            {item.spec && <em>{item.spec}</em>}
            <small>
              <Dot hall={item.hall} level={item.level} />
              {placeName(item, hall, activeFloor)}
              {item.station && !hall && scope.label === '全部' && ' · ' + meals(item)}
            </small>
          </span>
          <strong>{amount(item)}</strong>
        </button>
        {star(item)}
      </div>
    )
  }

  return (
    <div className="fd" ref={anchor}>
      <div className="fd-tools">
        {!main && (
          <button className="fd-back" type="button" aria-label={t('dining.back')} onClick={() => go()}>
            <Mark name="back" />
          </button>
        )}
        <SearchField
          className="fd-search"
          value={query}
          onChange={(v) => {
            setQuery(v)
            if (!v && !hall && view === 'home') go()
          }}
          placeholder={
            current ? t('dining.searchHall', { hall: current.name }) : saved ? t('dining.searchSaved') : t('dining.searchAll')
          }
          aria-label={t('dining.search')}
        />
        <Btn
          variant={saved ? 'solid' : 'outline'}
          onClick={() => go({ view: saved ? 'home' : 'saved' })}
          icon={<Mark name="star" on={saved} />}
        >
          {t('dining.favorite')}{stars.length ? ' ' + stars.length : ''}
        </Btn>
      </div>
      <div className="fd-period-bar">
        <nav className="fd-periods" aria-label={t('dining.period')}>
          {modes.map((m) => (
            <button key={m} type="button" aria-pressed={m === mode} onClick={() => changeMode(m)}>
              {meal(m)}
            </button>
          ))}
        </nav>
        <small role="status">
          {mode === '自动'
            ? time +
              ' · ' +
              (scope.fallback
                ? t('dining.fallback')
                : meal(scope.label) + ' · ' + (scope.label === '连续营业' ? '清青快餐' : t('dining.estimate')))
            : breakfast
              ? t('dining.onlyBreakfast')
              : mode === '夜宵'
                ? t('dining.nightLocations')
                : mode === '全部'
                  ? t('dining.allRecorded')
                  : t('dining.fromBoards')}
        </small>
        {main && (
          <div className="fd-samples">
            {shortcuts.filter(name => scope.rows.some(i => matches(i, [searchTerm(name)]))).slice(0, 3).map(name => (
              <button key={name} onClick={() => go({ query: name })}>{name}</button>
            ))}
          </div>
        )}
      </div>
      {temp && <small role="status">{t('dining.temporary')}</small>}
      {main ? (
        <div className="fd-home">
          <aside>
            <div className="fd-hero">
              <Bowl />
              <div className="fd-copy">
                <h2>
                  {breakfast ? t('dining.whatMorning') : scope.label === '夜宵' ? t('dining.whatLate') : t('dining.what')}
                </h2>
                <p>{t('dining.intro')}</p>
              </div>
              <Btn
                variant="solid"
                className="fd-browse"
                iconRight={<Mark name="go" />}
                onClick={() => go({ view: 'all' })}
              >
                {t('dining.browse', { meal: scope.label === '连续营业' ? '' : meal(scope.label) })}
              </Btn>
            </div>
          </aside>
          <section className="fd-halls">
            <div className="fd-h">
              <h3>{t('dining.halls')}</h3>
              <small>
                {t('dining.summary', { halls: scope.halls.length, count: unique(scope.rows).length.toLocaleString('en-US') })}
              </small>
            </div>
            <div className="fd-grid">
              {scope.halls.map((h) => (
                <button className="fd-hall" key={h.name} onClick={() => go({ hall: h.name })}>
                  {hallmark(h.name)}
                  <span>
                    <b>{h.name}</b>
                    <small>
                      {levels(h)} · {t('dining.count', { count: h.count })}
                    </small>
                  </span>
                  <Mark name="next" size={16} />
                </button>
              ))}
              {scope.label === '夜宵' && (
                <div className="fd-hours">
                  <b>{t('dining.lateHours')}</b>
                  <p>玉树园 {levelName(2)}　19:30–22:30</p>
                  <p>清青快餐　　10:30–22:30</p>
                  <small>{t('dining.nightNote')}</small>
                </div>
              )}
              <small className="fd-date">
                {breakfast
                  ? t('dining.otherBreakfast')
                  : scope.label === '连续营业'
                    ? '清芬园 ' + levelName(-1) + ' · 清青快餐 10:30–22:30'
                    : scope.label === '夜宵'
                      ? t('dining.otherLate')
                      : t('dining.survey', { year: year!, month: month! })}
              </small>
            </div>
          </section>
        </div>
      ) : (
        <>
          <div className="fd-h fd-controls">
            <h3>
              {saved ? t('dining.favorites') : hall || (query.trim() ? t('dining.results') : t('dining.allMenus'))} <small>{t('dining.count', { count: result.length })}</small>
            </h3>
            <div>
              <Btn
                size="sm"
                variant={order ? 'tonal' : 'ghost'}
                onClick={() => setOrder(order === 0 ? 1 : order === 1 ? -1 : 0)}
              >
                {t('dining.price')} {order === 1 ? '↑' : order === -1 ? '↓' : '↕'}
              </Btn>
              <Btn
                size="sm"
                variant={filter || cap || unit ? 'tonal' : 'ghost'}
                onClick={() => setFilter(!filter)}
              >
                {t('dining.filter')}{cap || unit ? ' •' : ''}
              </Btn>
            </div>
          </div>
          {filter && (
            <div className="fd-filter">
              <label>
                {t('dining.posted')}
                <select value={cap} onChange={(e) => setCap(+e.target.value)}>
                  <option value={0}>{t('dining.any')}</option>
                  {[5, 10, 15, 20, 25].map((n) => (
                    <option value={n} key={n}>
                      {t('dining.upTo', { n })}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                {t('dining.unit')}
                <select value={unit} onChange={(e) => setUnit(e.target.value)}>
                  <option value="">{t('dining.all')}</option>
                  {units.map((u) => (
                    <option key={u}>{u}</option>
                  ))}
                </select>
              </label>
              <Btn
                variant="ghost"
                size="sm"
                onClick={() => {
                  setCap(0)
                  setUnit('')
                  setOrder(0)
                }}
              >
                {t('dining.reset')}
              </Btn>
              <small>{t('dining.hint')}</small>
            </div>
          )}
          {current && <Floors hall={current} level={activeFloor} choose={selectPlace} />}
          {hall === '清芬园' && activeFloor === -1 && (
            <small className="fd-hours-note">{t('dining.openAllDay')}</small>
          )}
          {hall === '玉树园' && scope.label === '夜宵' && (
            <small className="fd-hours-note">{t('dining.openLate')}</small>
          )}
          <div className={counterFloors.length ? 'fd-panes' + (hall === '紫荆园' ? ' fd-zj' + activeFloor : '') : ''}>
            {counterFloors.length > 0 && (
              <nav className="fd-counters" aria-label={t('dining.counter')} key={hall + activeFloor}>
                <button aria-pressed={!station} onClick={() => selectPlace(activeFloor)}>
                  {t('dining.counters')}
                </button>
                {counterFloors.map(({ level, stations }) => (
                  <div className="fd-zone" key={level}>
                    {!activeFloor && (
                      <small>
                        <Dot hall={hall} level={level} />
                        {levelName(level, hall)}
                      </small>
                    )}
                    {stations.map((c) => (
                      <button
                        key={c}
                        aria-pressed={station === c && activeFloor === level}
                        onClick={() => selectPlace(level, c)}
                      >
                        {c}
                      </button>
                    ))}
                  </div>
                ))}
              </nav>
            )}
            <div className="fd-rows" ref={resultsBox}>
              {result.slice(0, limit).map((item) => row(item))}
              {!result.length && (
                <div className="fd-empty">
                  {saved && !stars.length
                    ? t('dining.noSaved')
                    : hall && !current
                      ? t('dining.noPeriod', { hall })
                      : t('dining.noDishes')}
                  {mode !== '全部' && (
                    <Btn onClick={() => changeMode('全部')} variant="outline">
                      {t('dining.seeAll')}
                    </Btn>
                  )}
                  <Btn onClick={() => go()} variant="outline">
                    {t('dining.home')}
                  </Btn>
                </div>
              )}
              {result.length > limit && (
                <Btn variant="ghost" block onClick={() => setLimit((n) => n + 40)}>
                  {t('dining.more', { n: result.length - limit })}
                </Btn>
              )}
            </div>
          </div>
        </>
      )}
      {active && detail && (
        <DishDetail
          detail={detail}
          close={() => setDetail(undefined)}
          open={setDetail}
          visit={r => go({ hall: r.hall, level: r.level, station: r.station })}
          search={query => { setMode('全部'); go({ query }) }}
          star={star}
        />
      )}
    </div>
  )
}
