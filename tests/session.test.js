const test = require('node:test')
const assert = require('node:assert/strict')
const api = require('../lib/api')
const auth = require('../lib/session')
const { connect } = require('../lib/stream')

function session(t) {
  const state = { calls: [], saved: null, route: '' }
  global.wx = {
    request(o) { state.calls.push(o) },
    setStorageSync(k, v) { state.saved = v },
    removeStorageSync() { state.saved = null },
    reLaunch(o) { state.route = o.url; o.complete() }
  }
  auth.pendingDevice = ''
  auth.pendingEvent = ''
  auth.start({ token: 'a', user: { id: 1 }, expires_at_ms: Date.now() + 60000 })
  t.after(() => { auth.logout(); delete global.wx })
  return state
}

let appDefinition
function app() {
  if (!appDefinition) {
    global.App = definition => { appDefinition = definition }
    try { require('../app') } finally { delete global.App }
  }
  return appDefinition
}

test('logout clears local state, protected requests cannot be made anonymously', async t => {
  const state = session(t)
  auth.logout()
  await assert.rejects(api.devices(), /登录/)
  assert.equal(state.calls.length, 0)
  assert.equal(state.saved, null)
  assert.equal(state.route, '/pages/login/login')
})

test('unauthorized responses clear only the login they belong to', async t => {
  const state = session(t)
  const old = api.devices()
  assert.equal(state.calls[0].header.Authorization, 'Bearer a')
  auth.start({ token: 'b', user: { id: 2 }, expires_at_ms: Date.now() + 60000 })
  state.calls[0].success({ statusCode: 401 })
  await assert.rejects(old)
  assert.equal(auth.get().token, 'b')
  const current = api.devices()
  state.calls[1].success({ statusCode: 401 })
  await assert.rejects(current)
  assert.equal(auth.get(), null)
  assert.match(state.route, /expired=1/)
})

test('notification opens the intended device, inaccessible targets never silently select another', t => {
  session(t)
  const list = [{ id: 'a', online: false }, { id: 'b', online: true }]
  assert.equal(api.selection(list).device.id, 'b')
  auth.pendingDevice = 'a'
  assert.equal(api.selection(list).device.id, 'a')
  auth.pendingDevice = 'missing'
  assert.throws(() => api.selection(list), /未共享/)
  assert.equal(auth.get().deviceId, 'a')
})

test('closed sockets cannot inject old data or log out the next screen', t => {
  session(t)
  let message, close
  wx.connectSocket = () => ({
    onMessage(cb) { message = cb }, onClose(cb) { close = cb }, onError() {}, close() {}
  })
  const received = []
  const stop = connect('a', m => received.push(m), assert.fail)
  message({ data: '{"type":"snapshot"}' })
  stop()
  message({ data: '{"type":"ecg"}' })
  close({ code: 4401 })
  assert.deepEqual(received, [{ type: 'snapshot' }])
  assert.ok(auth.get())
})

test('subscription enabling uses a fresh login code and disabling needs no authorization prompt', async t => {
  const state = session(t)
  let codes = 0
  wx.login = o => o.success({ code: 'test-' + ++codes })
  wx.request = o => { state.calls.push(o); o.success({ statusCode: 200, data: {} }) }
  await api.push(true)
  await api.push(false)
  assert.equal(state.calls[0].method, 'PUT')
  assert.deepEqual(state.calls[0].data, { push_enabled: true, code: 'test-1' })
  assert.deepEqual(state.calls[1].data, { push_enabled: false })
  assert.equal(codes, 1)
})

test('notification pages resolve the target device and event before switching to the monitor', t => {
  session(t)
  const switched = []
  global.getCurrentPages = () => [{ route: 'pages/history/history' }]
  wx.switchTab = o => switched.push(o.url)
  t.after(() => { delete global.getCurrentPages })

  app().onShow({ query: { device_id: 'dev-1', event_id: '42' } })
  assert.equal(auth.pendingDevice, 'dev-1')
  assert.equal(auth.pendingEvent, '42')
  assert.deepEqual(switched, ['/pages/index/index'])

  // Already on the monitor: App.onShow must not switch tabs again.
  global.getCurrentPages = () => [{ route: 'pages/index/index' }]
  app().onShow({ query: { device_id: 'dev-1', event_id: '42' } })
  assert.deepEqual(switched, ['/pages/index/index'])

  // A plain device notification drops the previous event target.
  app().onShow({ query: { device_id: 'dev-2' } })
  assert.equal(auth.pendingDevice, 'dev-2')
  assert.equal(auth.pendingEvent, '')

  // Coming back to the foreground without parameters leaves targets intact.
  app().onShow({})
  assert.equal(auth.pendingDevice, 'dev-2')
  assert.equal(auth.pendingEvent, '')
})

test('invalid event ids are ignored, and the login screen keeps a valid target', t => {
  session(t)
  let switched = 0
  global.getCurrentPages = () => [{ route: 'pages/history/history' }]
  wx.switchTab = () => switched++
  t.after(() => { delete global.getCurrentPages })

  for (const event of ['0', '-1', '007', '1.5', 'abc', '9007199254740992']) {
    auth.pendingEvent = 'stale'
    app().onShow({ query: { device_id: 'dev-1', event_id: event } })
    assert.equal(auth.pendingEvent, '')
  }
  assert.equal(auth.pendingDevice, 'dev-1')
  assert.equal(switched, 6)

  global.getCurrentPages = () => [{ route: 'pages/login/login' }]
  app().onShow({ query: { device_id: 'dev-1', event_id: '77' } })
  assert.equal(auth.pendingEvent, '77')
  assert.equal(switched, 6)
})

test('expired logout keeps the event target for the next login while active logout clears it', t => {
  const state = session(t)
  auth.pendingDevice = 'dev-1'
  auth.pendingEvent = '42'
  auth.logout(true)
  assert.match(state.route, /expired=1/)
  assert.equal(auth.get(), null)
  assert.equal(auth.pendingDevice, 'dev-1')
  assert.equal(auth.pendingEvent, '42')
  auth.start({ user: { id: 2 }, token: 'b', expires_at_ms: Date.now() + 60000 })
  assert.equal(auth.pendingEvent, '42')
  auth.logout()
  assert.match(state.route, /login$/)
  assert.equal(auth.pendingDevice, '')
  assert.equal(auth.pendingEvent, '')
})
