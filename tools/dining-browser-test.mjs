// From the repository root with the development server running.
// Pass ONETHU_PLAYWRIGHT_PATH if Playwright is installed outside this workspace.
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const { chromium } = await import(process.env.ONETHU_PLAYWRIGHT_PATH
  ? pathToFileURL(process.env.ONETHU_PLAYWRIGHT_PATH).href : 'playwright')
const origin = new URL(process.env.ONETHU_TEST_URL || 'http://127.0.0.1:15383')
if (!['localhost', '127.0.0.1'].includes(origin.hostname)) throw Error('Local development only')
const url = new URL('/?explorer-preview=page&page=life', origin)
url.searchParams.set('params', JSON.stringify({ lifeTab: 'dining' }))
const browser = await chromium.launch({
  headless: true,
  executablePath: process.env.CHROME_BIN,
})

try {
  // Match OneTHU's public UI tests. The disposable context uses no account or optional services.
  const context = await browser.newContext({
    viewport: {width: 1360, height: 850},
    locale: 'zh-CN',
    serviceWorkers: 'block',
  })
  await context.route('**/*', r =>
    new URL(r.request().url()).origin === origin.origin ? r.continue() : r.abort())
  await context.routeWebSocket(u => u.host !== origin.host, r => r.close())
  await context.addInitScript(base => {
    if (location.origin !== base) return
    localStorage.setItem('onethu.privacy.v1', JSON.stringify({acknowledged:true, cloud:false, oh:false}))
    localStorage.setItem('onethu.experience.v1', 'practical')
    localStorage.setItem('onethu.onboarded.flow4', '1')
    localStorage.setItem('onethu.overlay.closed', '1')
    localStorage.setItem('onethu.chatdock.open', '0')
  }, origin.origin)
  const page = await context.newPage()
  const errors = []
  page.on('pageerror', e => { errors.push(e.message); console.error(e.message) })
  page.on('response', r => {if (r.status() >= 400 && r.url().startsWith(origin.origin)) console.error(r.status(),r.url())})
  const dining = page.locator('.fd').first()
  const click = name => page.getByText(name, {exact:true}).first().click()
  const back = () => page.getByLabel('返回食堂首页').click()
  const search = page.locator('.fd-search input')
  const rows = dining.locator('.fd-rows .fd-line')
  const open = async (phone = false) => {
    await page.goto(url.href + (phone ? '&phone=1' : ''), {waitUntil: 'commit', timeout: 75000})
    console.log('Loading OneTHU', phone ? 'mobile' : 'desktop')
    await page.locator('.fd-hall').first().waitFor({timeout: 240000})
    console.log('Dining ready')
    assert.equal(await page.locator('.fd-hall').count(), 9)
  }
  await open()
  async function capture(name) {
    if (!process.env.ONETHU_TEST_OUT) return
    await page.waitForTimeout(640)
    await page.screenshot({path:join(process.env.ONETHU_TEST_OUT, name+'.png')})
    console.log('Captured', name)
  }
  await capture('01-home')
  await click('浏览全部菜单')
  await rows.first().waitFor()
  assert.equal(await rows.count(), 28)
  await page.locator('.fd-rows').getByText(/加载更多/).click()
  assert.equal(await rows.count(), 68)
  await back()
  await search.fill('澜园三层 水煮肉片')
  await click('筛选')
  assert.equal(await rows.count(), 2)
  await page.locator('.fd-filter select').first().selectOption('20')
  await rows.first().getByText('¥18', {exact:true}).waitFor()
  assert.equal(await rows.count(), 1)
  await rows.first().locator('.fd-open').click()
  const detail = page.locator('.fd-detail')
  await detail.waitFor()
  assert.match(await detail.innerText(), /采集日期/)
  assert.match(await detail.innerText(), /风味餐厅·米线窗口/)
  await detail.getByText('看同窗口菜单', {exact:true}).waitFor()
  await click('收藏这道菜')
  await capture('02-detail')
  await page.keyboard.press('Escape')
  await detail.waitFor({state:'hidden'})
  assert.equal(await search.inputValue(), '澜园三层 水煮肉片')
  await open()
  await click('收藏 1')
  await rows.first().waitFor()
  assert.equal(await rows.count(), 1)
  await rows.first().locator('.fd-star').click()
  await page.locator('.fd-empty').waitFor()
  await back()
  await click('早餐')
  await page.locator('.fd-hall').filter({hasText:'听涛园'}).waitFor()
  assert.equal(await page.locator('.fd-hall').count(), 1)
  await click('夜宵')
  await search.fill('玉树园 饺子')
  await rows.first().waitFor()
  assert.equal(await rows.count(), 4)
  assert.doesNotMatch(await dining.innerText(), /单位未标|单位未读到|价格未录|待核对/)
  assert.deepEqual(await rows.locator('small').allTextContents(), Array(4).fill('玉树园 · 二层'))
  await capture('03-night')
  await rows.first().locator('.fd-open').click()
  await detail.waitFor()
  assert.doesNotMatch(await detail.innerText(), /未注明|单位未标|计价单位|价格未录|窗口|位置|饺子和粉面/)
  await capture('08-floor-detail')
  await click('看本层菜单')
  await detail.waitFor({state:'hidden'})
  await page.locator('.fd-counters > button[aria-pressed="true"]').waitFor()
  assert.doesNotMatch(await page.locator('.fd-counters').innerText(), /饺子和粉面/)
  await back()
  await click('全部')
  await click('荷园')
  await rows.first().waitFor()
  assert.equal(await page.locator('.fd-counters').count(), 0)
  assert.ok((await rows.locator('small').allTextContents()).every(s => s === '荷园 · 一层'))
  await back()
  await click('紫荆园')
  await click('三层')
  await page.locator('.fd-zone button').first().click()
  await capture('04-counter')
  await page.setViewportSize({width:390, height:844})
  await open(true)
  await capture('05-phone')
  await click('夜宵')
  await search.fill('玉树园 饺子')
  await rows.first().waitFor()
  await capture('09-phone-night')
  await back()
  await click('全部')
  await click('紫荆园')
  await click('三层')
  await page.locator('.fd-zone button').first().click()
  await capture('06-phone-counter')
  await page.getByRole('tab',{name:'卫生成绩'}).click()
  await page.getByRole('tab',{name:'食堂'}).click()
  assert.equal(await page.getByRole('button',{name:'三层',exact:true}).getAttribute('aria-pressed'),'true')
  await back()
  for (const [width,height] of [[320,740],[360,800],[390,844],[430,932],[844,390]]) {
    await page.setViewportSize({width, height})
    await page.waitForTimeout(300)
    assert.ok(await dining.evaluate(el=>el.scrollWidth <= el.clientWidth + 2), 'overflow at ' + width)
  }
  await page.evaluate(() => localStorage.setItem('onethu.locale', 'en-US'))
  await page.setViewportSize({width:390,height:844})
  await open(true)
  await page.getByRole('button', {name:'Breakfast', exact:true}).click()
  assert.equal(await page.locator('.fd-hall').count(), 1)
  await page.getByRole('button', {name:'All', exact:true}).click()
  await capture('07-english')
  assert.ok(await dining.evaluate(el=>el.scrollWidth <= el.clientWidth + 2))
  assert.deepEqual(errors, [])
  console.log('Dining browser tests passed')
} finally {
  await browser.close()
}
