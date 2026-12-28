import { typedT as t } from '../../i18n/index.js'
import { amount, levelName, meals, meal, placeName } from './labels.js'
import { Btn, Sheet } from '@onethu/gui'
import { menu, schedule, type Food } from './catalog.js'

export function DishDetail({detail, close, open, visit, search, star}: {
  detail: Food
  close: () => void
  open: (r: Food) => void
  visit: (r: Food) => void
  search: (name: string) => void
  star: (r: Food, wide: boolean) => React.ReactNode
}) {
  const others = menu.filter(r => r.uid === detail.uid && r.id !== detail.id)
  return (
    <Sheet open onClose={close} title={detail.name} className="fd-sheet">
      <div className="fd fd-detail">
        <div className="fd-h">
          <strong>{amount(detail)}</strong>
          {star(detail, true)}
        </div>
        <dl>
          {[
            [t('dining.hall'), detail.hall],
            [t('dining.floor'), levelName(detail.level)],
            [t('dining.counter'), detail.station],
            [t('dining.spec'), detail.spec],
            [t('dining.meals'), meals(detail)],
            [t('dining.hours'), schedule(detail, meal)],
            [t('dining.unit'), detail.unit],
            [t('dining.basis'), detail.basis],
            [t('dining.date'), detail.date || t('dining.missingDate')],
            [t('dining.notes'), detail.note],
          ]
            .filter((pair) => !!pair[1])
            .map(([k, v]) => (
              <div key={k}>
                <dt>{k}</dt>
                <dd>{v}</dd>
              </div>
            ))}
        </dl>
        {others.length > 0 && (
          <div>
            {t('dining.also')}
            {others.map((r) => (
                <button key={r.id} className="fd-related" onClick={() => open(r)}>
                  {placeName(r)} · {meals(r)} · {amount(r)}
                </button>
              ))}
          </div>
        )}
        <div className="fd-detail-actions">
          <Btn
            variant="outline"
            onClick={() => visit(detail)}
          >
            {detail.station ? t('dining.sameCounter') : t('dining.sameFloor')}
          </Btn>
          <Btn
            variant="solid"
            onClick={() => {
              search(detail.name)
            }}
          >
            {t('dining.school')}
          </Btn>
        </div>
      </div>
    </Sheet>
  )
}
