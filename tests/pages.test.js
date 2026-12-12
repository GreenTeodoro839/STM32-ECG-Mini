const test = require('node:test')
const assert = require('node:assert/strict')
const api = require('../lib/api')
const auth = require('../lib/session')

function pageDefinition(name) {
  let definition
  global.Page = p => { definition = p }
  try { require('../pages/' + name + '/' + name) }
  finally { delete global.Page }
  return () => {
    const page = {
      ...definition,
      data: structuredClone(definition.data),
      setData(patch, callback) {
        for (const [key, value] of Object.entries(patch)) {
          const row = /^rows\[(\d+)\]$/.exec(key)
          if (row) this.data.rows[Number(row[1])] = value
          else this.data[key] = value
        }
        if (callback) callback()
      }
    }
    if (page.onLoad) page.onLoad()
    return page
  }
}

const pairPage = pageDefinition('pair')
const historyPage = pageDefinition('history')

function login(t) {
  global.wx = {
    setStorageSync() {}, removeStorageSync() {}, stopPullDownRefresh() {},
    enableAlertBeforeUnload() {}, disableAlertBeforeUnload() {},
    reLaunch(o) { if (o.complete) o.complete() }
  }
  auth.start({ user: { id: 1 }, token: 'test', expires_at_ms: Date.now() + 60000 })
  t.after(() => { auth.logout(); delete global.wx })
}

function scan(page, result, errMsg) {
  wx.scanCode = opts => {
    assert.deepEqual(opts.scanType, ['qrCode'])
    if (errMsg) opts.fail({ errMsg })
    else opts.success({ result })
    opts.complete()
  }
  page.scan()
  assert.equal(page.data.scanning, false)
}

test('scan fills exactly six digits including leading zeroes, then allows manual edits before pairing', async t => {
  login(t)
  const page = pairPage()
  const calls = []
  t.mock.method(api, 'request', async (...args) => {
    calls.push(args)
    return { device: { device_id: 'paired' } }
  })
  scan(page, 'ECG-PAIR:123456')
  assert.equal(page.data.code, '123456')
  scan(page, 'ECG-PAIR:001234')
  assert.equal(page.data.code, '001234')
  assert.equal(calls.length, 0)
  page.editCode({ detail: { value: '000876' } })
  await page.submit({ detail: { value: { code: page.data.code, name: '客厅' } } })
  assert.deepEqual(calls, [['/devices', 'POST', { pair_code: '000876', bed_name: '客厅' }]])
})

test('cancel, invalid QR content and camera errors never overwrite the entered code', t => {
  login(t)
  const page = pairPage()
  page.editCode({ detail: { value: '012345' } })
  scan(page, null, 'scanCode:fail cancel')
  assert.equal(page.data.error, '')
  for (const input of ['123456', 'ECG-PAIR:01234', 'ECG-PAIR:0123456', 'ECG-PAIR:12345a',
    'ecg-pair:123456', 'https://example.invalid/ECG-PAIR:123456', 'ECG-PAIR:123456?x']) {
    scan(page, input)
    assert.match(page.data.error, /二维码/)
    assert.equal(page.data.code, '012345')
  }
  scan(page, null, 'scanCode:fail permission denied')
  assert.match(page.data.error, /手动/)
  assert.equal(page.data.code, '012345')
})

test('event list uses the Web 24-hour query and renders beyond 50 rows on scroll', async t => {
  login(t)
  const page = historyPage()
  page.data.device = { id: 'd1' }
  const rows = Array.from({ length: 93 }, (_, i) => ({ id: 93 - i, kind: 'fall' }))
  let url
  wx.request = opts => {
    url = opts.url
    opts.success({ statusCode: 200, data: rows })
  }
  await page.loadEvents()
  assert.equal(new URL(url).pathname, '/api/devices/d1/events')
  assert.equal(new URL(url).search, '?limit=1000')
  assert.equal(page.data.eventCount, rows.length)
  assert.equal(page.data.rows.length, 40)
  page.onReachBottom()
  page.onReachBottom()
  page.onReachBottom()
  assert.deepEqual(page.data.rows.map(row => row.id), rows.map(row => row.id))
})

test('range changes refresh only the trend, even when the first event request is pending', async t => {
  login(t)
  const page = historyPage()
  const devices = [{ id: 'd1', online: true }, { id: 'd2', online: false }]
  t.mock.method(api, 'devices', async () => devices)
  let resolveEvents
  const events = t.mock.method(api, 'recentEvents', () => new Promise(resolve => { resolveEvents = resolve }))
  const requests = {}
  t.mock.method(api, 'history', (id, hours) => new Promise(resolve => { requests[hours] = resolve }))
  const first = page.refresh()
  await Promise.resolve()
  const select = hours => page.range({ currentTarget: { dataset: { hours } } })
  const six = select(6)
  requests[6]({ mean: null, events: [] })
  await six
  resolveEvents([{ id: 42, kind: 'sos', state: 'on' }])
  requests[1]({ mean: null })
  await first
  assert.equal(page.data.hours, 6)
  assert.equal(page.data.rows[0].id, 42)
  const day = select(24)
  assert.equal(page.data.rows[0].id, 42)
  requests[24]({ mean: null })
  await day
  assert.equal(events.mock.callCount(), 1)
  assert.equal(page.data.rows[0].id, 42)
  const other = page.choose({ detail: { value: '1' } })
  assert.equal(page.data.rows.length, 0)
  assert.deepEqual(events.mock.calls[1].arguments, ['d2'])
  resolveEvents([])
  requests[24]({ mean: null })
  await other
  assert.equal(page.data.eventsLoading, false)
})
