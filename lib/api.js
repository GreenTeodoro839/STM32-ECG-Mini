const config = require('./config')
const auth = require('./session')

function request(path, method = 'GET', data, publicRoute = false) {
  return new Promise((resolve, reject) => {
    const session = auth.get()
    if (!publicRoute && !auth.guard()) return reject(new Error('请先登录'))
    const header = { 'content-type': 'application/json' }
    if (!publicRoute) header.Authorization = 'Bearer ' + session.token
    wx.request({
      url: config.api + path, method, header, data, timeout: 20000,
      success({ statusCode, data: body }) {
        if (!publicRoute && session !== auth.get()) return reject(new Error('登录已变更'))
        if (statusCode === 401 && !publicRoute) auth.logout(true)
        if (statusCode >= 200 && statusCode < 300 && body && typeof body === 'object') {
          return resolve(body)
        }
        const detail = body && body.detail
        const fallback = statusCode === 422 ? '请检查输入内容' : '服务暂时不可用，请稍后重试'
        const error = new Error(typeof detail === 'string' ? detail : fallback)
        error.status = statusCode
        reject(error)
      },
      fail() { reject(new Error('无法连接服务器，请检查网络后重试')) }
    })
  })
}

function wechatCode() {
  return new Promise((resolve, reject) => {
    const fail = () => reject(new Error('微信授权失败，请稍后再试'))
    wx.login({ timeout: 10000, success: res => res.code ? resolve(res.code) : fail(), fail })
  })
}

async function devices() {
  const result = await request('/devices?compact=true')
  return result.devices.map(d => ({
    id: d.device_id, name: d.bed_name || d.device_id, online: d.online,
    role: { owner: '拥有者', manager: '协作管理', viewer: '只读查看' }[d.my_role],
    label: (d.bed_name || d.device_id) + (d.online ? ' · 在线' : ' · 离线')
  }))
}

function selection(list) {
  const requested = auth.pendingDevice
  auth.pendingDevice = ''
  const preferred = requested || auth.get().deviceId
  let selected = list.findIndex(d => d.id === preferred)
  if (selected < 0 && requested) {
    throw new Error('通知中的设备已移除或未共享给当前账号。重新加载可查看你的设备。')
  }
  if (selected < 0) selected = Math.max(0, list.findIndex(d => d.online))
  auth.select(list.length ? list[selected].id : '')
  return { list, selected, device: list[selected] || null }
}

module.exports = {
  request, devices, selection,
  config: () => request('/auth/config', 'GET', undefined, true),
  signIn: (fields, register) => request('/auth/' + (register ? 'register' : 'login'), 'POST', fields, true),
  quickLogin: async () => request('/auth/wechat/login', 'POST', { code: await wechatCode() }, true),
  bind: async () => request('/auth/wechat/bind', 'POST', { code: await wechatCode(), push_enabled: false }),
  push: async enabled => request('/auth/wechat/push', 'PUT',
    enabled ? { push_enabled: true, code: await wechatCode() } : { push_enabled: false }),
  history: (id, hours) => request('/devices/' + encodeURIComponent(id) + '/history?hours=' + hours + '&include_events=false'),
  // Match Web's rolling 24-hour window, using the server's clock.
  recentEvents: id => request('/devices/' + encodeURIComponent(id) + '/events?limit=1000'),
  beep: (id, params) => request('/devices/' + encodeURIComponent(id) + '/cmd', 'POST', { op: 'beep', params }),
  replay: id => request('/events/' + id + '/replay'),
  ack: id => request('/events/' + id + '/ack', 'POST', {})
}
