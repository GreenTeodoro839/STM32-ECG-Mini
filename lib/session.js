const STORAGE = 'xinji.session'
const LOGIN = '/pages/login/login'
let current = null
let redirecting = false

function valid(session) {
  return !!(session && session.user && session.token && session.expires_at_ms > Date.now())
}

function save() {
  try {
    wx.setStorageSync(STORAGE, current)
  } catch (e) {
    wx.removeStorageSync(STORAGE)
  }
}

function restore() {
  const saved = wx.getStorageSync(STORAGE)
  if (valid(saved)) current = saved
  else if (saved) wx.removeStorageSync(STORAGE)
}

function start({ user, token, expires_at_ms }) {
  const next = { user, token, expires_at_ms, deviceId: '' }
  if (!valid(next)) throw new Error('登录信息无效，请重新登录')
  current = next
  save()
}

function logout(expired = false) {
  if (redirecting) return
  redirecting = true
  current = null
  wx.removeStorageSync(STORAGE)
  // An expired login keeps the notification target so the next login can use it.
  if (!expired) {
    module.exports.pendingDevice = ''
    module.exports.pendingEvent = ''
  }
  wx.reLaunch({
    url: LOGIN + (expired ? '?expired=1' : ''),
    complete() { redirecting = false }
  })
}

function guard() {
  if (valid(current)) return true
  logout(!!current)
  return false
}

function select(deviceId) {
  if (!current || current.deviceId === deviceId) return
  current.deviceId = deviceId
  save()
}

module.exports = {
  restore, start, get: () => current, guard, logout, select,
  pendingDevice: '', pendingEvent: ''
}
