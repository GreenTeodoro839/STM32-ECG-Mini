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
const indexPage = pageDefinition('index')

function login(t) {
  global.wx = {
    setStorageSync() {}, removeStorageSync() {}, stopPullDownRefresh() {},
    enableAlertBeforeUnload() {}, disableAlertBeforeUnload() {},
    reLaunch(o) { if (o.complete) o.complete() }
  }
  auth.pendingDevice = ''
  auth.pendingEvent = ''
  auth.start({ user: { id: 1 }, token: 'test', expires_at_ms: Date.now() + 60000 })
  t.after(() => { auth.logout(); delete global.wx })
}

function monitor(t) {
  login(t)
  const nav = []
  wx.navigateTo = o => nav.push(o.url)
  wx.pageScrollTo = () => {}
  wx.connectSocket = () => ({
    onMessage() {}, onClose() {}, onError() {}, close() {}
  })
  const page = indexPage()
  page.mount = () => {}
  t.after(() => page.stop())
  return { page, nav }
}

async function beepMonitor(t, role = 'owner') {
  const { page } = monitor(t)
  const devices = [
    { device_id: 'room #1', online: true, my_role: role },
    { device_id: 'other', online: true, my_role: 'manager' }
  ]
  wx.request = opts => opts.success({ statusCode: 200, data: { devices } })
  await page.refresh()
  const report = overrides => page.receive({
    type: 'telemetry',
    device: { ...devices[page.data.selected], vitals: {}, link: {}, imu: {}, env: {}, ...overrides }
  })
  report()
  if (page.data.values.canManage) page.toggleBeep()
  const submit = (duration, tts) => page.sendBeep({ detail: { value: { duration, tts } } })
  const update = (cmd_id, status, extra) => page.receive({
    type: 'cmd_update', cmd: { device_id: 'room #1', op: 'beep', cmd_id, status, ...extra }
  })
  return { page, report, submit, update }
}

test('remote beep uses the selected device, firmware durations and optional plain text', async t => {
  const { page, submit } = await beepMonitor(t, 'manager')
  const calls = []
  wx.request = opts => {
    calls.push(opts)
    opts.success({ statusCode: 200, data: { cmd_id: calls.length, status: 'acked' } })
  }
  for (const value of ['-1', '1', '19', '20.5', '3001', '60000', 'abc']) {
    await submit(value)
    assert.match(page.data.beepError, /20–3000/)
  }
  await submit('1000', '字'.repeat(201))
  assert.match(page.data.beepError, /200/)
  assert.equal(calls.length, 0)
  await submit('', '   ')
  for (const [pattern, duration] of [['alert', '0'], ['short', '20'], ['page', '3000']]) {
    page.chooseBeep({ currentTarget: { dataset: { pattern } } })
    await submit(duration, pattern === 'page' ? '  请按时服药  ' : '')
  }
  for (const call of calls) {
    assert.equal(new URL(call.url).pathname, '/api/devices/room%20%231/cmd')
    assert.equal(call.method, 'POST')
    assert.equal(call.header.Authorization, 'Bearer test')
    assert.equal(call.data.op, 'beep')
  }
  assert.deepEqual(calls.map(c => c.data.params), [
    { pattern: 'short', duration_ms: 1000 }, { pattern: 'alert', duration_ms: 0 },
    { pattern: 'short', duration_ms: 20 }, { pattern: 'page', duration_ms: 3000, tts: '请按时服药' }
  ])
})

test('only an online owner or manager can send, even as live permissions change', async t => {
  const { page, report, submit } = await beepMonitor(t, 'viewer')
  const send = t.mock.method(api, 'beep', async () => ({ status: 'offline' }))
  assert.equal(page.data.values.canManage, false)
  page.toggleBeep()
  await submit('1000')
  report({ online: false, my_role: 'owner' })
  assert.equal(page.data.values.canManage, true)
  await submit('1000')
  assert.equal(send.mock.callCount(), 0)
  report({ my_role: 'owner' })
  await submit('1000')
  assert.match(page.data.beepError, /离线/)
  report({ my_role: 'viewer' })
  assert.equal(page.data.beepOpen, false)
  await submit('1000')
  assert.equal(send.mock.callCount(), 1)
})

test('beep waits for a matching device reply and prevents duplicate submissions', async t => {
  const { page, submit, update } = await beepMonitor(t)
  const send = t.mock.method(api, 'beep', async () => ({ cmd_id: 42, status: 'pending' }))
  await submit('1000', '早上好')
  assert.match(page.data.beepNotice, /等待/)
  await submit('1000')
  assert.equal(send.mock.callCount(), 1)
  update(41, 'acked')
  update(42, 'acked', { device_id: 'other' })
  update(42, 'acked', { op: 'set_cfg' })
  assert.equal(page.data.beepBusy, true)
  update(42, 'acked', { message: 'beep queued, tts skipped' })
  assert.equal(page.data.beepBusy, false)
  assert.match(page.data.beepNotice, /跳过语音/)
  await submit('1000')
  update(42, 'timeout')
  assert.match(page.data.beepError, /超时/)
  assert.equal(page.data.beepBusy, false)
})

test('a fast beep ACK survives a late POST and device changes discard stale responses', async t => {
  const { page, report, submit, update } = await beepMonitor(t)
  let resolve
  t.mock.method(api, 'beep', () => new Promise(done => { resolve = done }))
  const first = submit('1000')
  update(1, 'acked')
  update(2, 'failed')
  resolve({ cmd_id: 1, status: 'pending' })
  await first
  assert.match(page.data.beepNotice, /已接收/)
  assert.equal(page.data.beepBusy, false)
  const second = submit('1000')
  page.choose({ detail: { value: '1' } })
  report()
  resolve({ cmd_id: 3, status: 'pending' })
  await second
  update(3, 'acked')
  assert.equal(page.data.beepBusy, false)
  assert.equal(page.data.beepOpen, false)
  assert.equal(page.data.beepNotice, '')
  assert.equal(page.data.beepError, '')
})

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

test('event notifications select their device and open the replay exactly once', async t => {
  const { page, nav } = monitor(t)
  t.mock.method(api, 'devices', async () => [
    { id: 'a', online: false }, { id: 'b', online: true }
  ])
  auth.pendingDevice = 'a'
  auth.pendingEvent = '42'

  await page.refresh()
  assert.equal(page.data.selected, 0)
  assert.equal(page.data.device.id, 'a')
  assert.deepEqual(nav, ['/pages/event/event?id=42'])
  assert.equal(auth.pendingEvent, '')

  // The next refresh keeps the device but never opens the event again.
  await page.refresh()
  assert.equal(page.data.device.id, 'a')
  assert.deepEqual(nav, ['/pages/event/event?id=42'])
})

test('event notifications for unshared devices clear without navigating', async t => {
  const { page, nav } = monitor(t)
  t.mock.method(api, 'devices', async () => [{ id: 'b', online: true }])
  auth.pendingDevice = 'moved'
  auth.pendingEvent = '99'

  await page.refresh()
  assert.match(page.data.error, /未共享/)
  assert.equal(page.data.device, null)
  assert.deepEqual(nav, [])
  assert.equal(auth.pendingEvent, '')
})

test('a failed device request also drops the stale event target', async t => {
  const { page, nav } = monitor(t)
  t.mock.method(api, 'devices', async () => { throw new Error('网络错误') })
  auth.pendingEvent = '5'

  await page.refresh()
  assert.equal(page.data.error, '网络错误')
  assert.deepEqual(nav, [])
  assert.equal(auth.pendingEvent, '')
})

test('notifications without an event stay on the monitor', async t => {
  const { page, nav } = monitor(t)
  t.mock.method(api, 'devices', async () => [
    { id: 'a', online: false }, { id: 'b', online: true }
  ])
  auth.pendingDevice = 'b'

  await page.refresh()
  assert.equal(page.data.device.id, 'b')
  assert.deepEqual(nav, [])

  // A test message without any query parameters must not navigate either.
  await page.refresh()
  assert.equal(page.data.device.id, 'b')
  assert.deepEqual(nav, [])
  assert.equal(auth.pendingEvent, '')
})

test('a cancelled refresh keeps the event target for the next valid one', async t => {
  const { page, nav } = monitor(t)
  const pending = []
  t.mock.method(api, 'devices', () => new Promise(resolve => pending.push(resolve)))

  const first = page.refresh()
  page.stop()
  auth.pendingEvent = '77'
  pending[0]([{ id: 'a', online: true }])
  await first
  assert.equal(auth.pendingEvent, '77')
  assert.deepEqual(nav, [])

  const second = page.refresh()
  pending[1]([{ id: 'a', online: true }])
  await second
  assert.equal(page.data.device.id, 'a')
  assert.deepEqual(nav, ['/pages/event/event?id=77'])
  assert.equal(auth.pendingEvent, '')
})

test('AI PVC events override the generic rhythm badge and keep the firmware title', async t => {
  const { page } = monitor(t)
  const aiMeta = { source: 'ai', ai_class: 'V', confidence: 0.87, ectopic_beats: 3, window_beats: 30, rr_prev_ms: 520, rr_next_ms: 980 }
  const aiEvent = {
    id: 7, device_id: 'd1', kind: 'arrhythmia', severity: 'warn', label: '室性早搏（AI）',
    title: '端侧 AI：频发室性早搏（PVC）', state: 'on', t_end_ms: null, t_start_ms: 1000, meta: aiMeta
  }
  const rrEvent = {
    id: 8, device_id: 'd1', kind: 'arrhythmia', severity: 'warn', label: '心律不齐',
    title: '端侧初筛心律不齐', state: 'on', t_end_ms: null, t_start_ms: 1000,
    meta: { rr_prev_ms: 800, rr_curr_ms: 560, delta_pct: 30 }
  }
  wx.request = opts => opts.success({ statusCode: 200, data: { devices: [{ device_id: 'd1', online: true, my_role: 'owner' }] } })
  await page.refresh()
  page.fresh = true
  page.snapshot = {
    device_id: 'd1', online: true, fs: 250, boot_id: 'b1', my_role: 'owner',
    link: { last_frame_ms: 1000 }, imu: { posture: 'supine', posture_label: '平躺' },
    env: { temp_c: 25, humi_pct: 50, lux: 100 }, mute_active: false,
    vitals: { hr: 88, rr_ms: 700, sqi: 95, rhythm_code: 4, rhythm_label: '心律不齐 / 疑似早搏' }
  }
  page.showEvents([aiEvent])
  page.updateMetrics()
  assert.equal(page.data.rows[0].title, '端侧 AI：频发室性早搏（PVC）')
  assert.equal(page.data.values.rhythm, '频发室性早搏（AI）')

  page.showEvents([rrEvent])
  page.updateMetrics()
  assert.equal(page.data.rows[0].title, '端侧初筛心律不齐')
  assert.equal(page.data.values.rhythm, '心律不齐 / 疑似早搏')
})

test('event detail page renders AI PVC evidence separately from R-R screening', async t => {
  login(t)
  let definition
  global.Page = p => { definition = p }
  try { require('../pages/event/event') } finally { delete global.Page }
  const page = {
    ...definition,
    data: structuredClone(definition.data),
    setData(patch, callback) {
      Object.assign(this.data, patch)
      if (callback) callback()
    }
  }
  page.onLoad({ id: '7' })
  const event = {
    id: 7, kind: 'arrhythmia', severity: 'warn', state: 'off', t_end_ms: 2000, t_start_ms: 1000,
    title: '端侧 AI：频发室性早搏（PVC）', label: '室性早搏（AI）', hr_trigger: 88, ack_at_ms: null,
    meta: {
      source: 'ai', ai_class: 'V', confidence: 0.87, ectopic_beats: 3, window_beats: 30,
      rr_prev_ms: 520, rr_next_ms: 980, infer_ms: 12.4, ai_model: 'ecg_beat_1dcnn_int8'
    }
  }
  t.mock.method(api, 'replay', async () => ({
    event, samples: [], fs: 250, my_role: 'viewer', bed_name: '1 床', device_id: 'd1'
  }))
  await page.refresh()
  assert.equal(page.data.loading, false)
  assert.equal(page.data.event.title, '端侧 AI：频发室性早搏（PVC）')
  const rows = Object.fromEntries(page.data.metaRows.map(row => [row.label, row.value]))
  assert.equal(rows['判定方式'], '端侧 AI 单拍分类')
  assert.equal(rows['分类结果'], '室性早搏（V）')
  assert.equal(rows['置信度'], '87 %')
  assert.equal(rows['近窗室早'], '3 / 30 拍')
})
