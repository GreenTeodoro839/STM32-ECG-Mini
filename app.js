const auth = require('./lib/session')

App({
  onLaunch() {
    auth.restore()
  },
  onShow(options) {
    const key = (options.query || {}).device_id
    if (key) auth.pendingDevice = key
    const pages = getCurrentPages()
    if (!pages.length || pages[pages.length - 1].route === 'pages/login/login') return
    if (auth.guard() && key && pages[pages.length - 1].route !== 'pages/index/index') {
      wx.switchTab({ url: '/pages/index/index' })
    }
  }
})
