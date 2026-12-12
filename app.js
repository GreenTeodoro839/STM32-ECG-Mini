const auth = require('./lib/session')

App({
  onLaunch() {
    auth.restore()
  },
  onShow(options) {
    const query = (options && options.query) || {}
    const key = query.device_id
    const rawEvent = query.event_id
    const validEventId = typeof rawEvent === 'string' && /^[1-9]\d*$/.test(rawEvent) &&
      Number.isSafeInteger(Number(rawEvent))
    if (key) auth.pendingDevice = String(key)
    if (validEventId) auth.pendingEvent = String(rawEvent)
    else if (key) auth.pendingEvent = ''
    const pages = getCurrentPages()
    if (!pages.length || pages[pages.length - 1].route === 'pages/login/login') return
    if (auth.guard() && (key || validEventId) &&
        pages[pages.length - 1].route !== 'pages/index/index') {
      wx.switchTab({ url: '/pages/index/index' })
    }
  }
})
