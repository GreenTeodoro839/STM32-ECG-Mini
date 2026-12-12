const api = require('../../lib/api')
const auth = require('../../lib/session')
const { pair, stamp, confirm } = require('../../lib/format')

Page({
  data: {
    user: null, list: [], current: '', status: null, loading: true,
    devicesError: '', statusError: '', busy: '', notice: ''
  },
  onLoad() { this.version = 0 },
  onShow() {
    if (!this.data.busy) this.refresh()
  },
  onPullDownRefresh() { this.refresh() },
  onUnload() { this.version++ },
  async refresh() {
    if (!auth.guard() || this.data.busy) return wx.stopPullDownRefresh()
    const version = ++this.version
    this.setData({ user: auth.get().user, loading: true, devicesError: '', statusError: '', notice: '' })
    const devices = api.devices().then(list => {
      if (this.version === version) this.setData({ list, current: auth.get().deviceId })
    }).catch(e => {
      if (this.version === version) this.setData({ devicesError: e.message, list: [] })
    })
    const wechat = api.request('/auth/wechat/status').then(status => {
      if (this.version === version) this.setStatus(status)
    }).catch(e => {
      if (this.version === version) this.setData({ statusError: e.message, status: null })
    })
    await Promise.all([devices, wechat])
    if (this.version === version) this.setData({ loading: false })
    wx.stopPullDownRefresh()
  },
  setStatus(status) {
    let last = ''
    if (status.last_push_at_ms) {
      const result = status.last_push_ok ? '发送成功' :
        status.last_push_errcode === 43101 ? '授权不足，请重新订阅' : '发送失败'
      last = stamp(status.last_push_at_ms) + '  ' + result
    }
    this.setData({ status, last })
  },
  choose(e) {
    auth.select(e.currentTarget.dataset.id)
    wx.switchTab({ url: '/pages/index/index' })
  },
  pair,
  async act(name, action) {
    if (this.data.busy || this.data.loading) return
    this.setData({ busy: name, notice: '' })
    try { await action() }
    catch (e) { this.setData({ notice: e.message }) }
    finally { this.setData({ busy: '' }) }
  },
  bind() {
    this.act('bind', async () => {
      if (!await confirm('绑定当前微信？', '绑定后，可通过此微信快捷登录账号 ' + this.data.user.username + '。', '绑定')) return
      try {
        this.setStatus(await api.bind())
      } catch (e) {
        if (e.status === 409) throw new Error('此微信已绑定其他账号，请先在原账号中解绑。')
        throw e
      }
    })
  },
  unbind() {
    this.act('unbind', async () => {
      if (!await confirm('解除微信绑定？', '快捷登录和微信通知将停用。请确保你记得账号密码。', '解绑')) return
      await api.request('/auth/wechat/bind', 'DELETE')
      this.setStatus({ ...this.data.status, bound: false, push_enabled: false, last_push_at_ms: null })
    })
  },
  subscribe() {
    // Must open the native authorization prompt directly from the tap.
    this.act('subscribe', async () => {
      const id = this.data.status.template_id
      const accepted = await new Promise((resolve, reject) => {
        wx.requestSubscribeMessage({
          tmplIds: [id],
          success: res => resolve(res[id] === 'accept'),
          fail: () => reject(new Error('无法请求订阅，请检查微信通知设置或稍后重试。'))
        })
      })
      if (!accepted) throw new Error('未获订阅授权，可在小程序设置中检查通知权限。')
      const status = await api.push(true)
      this.setStatus(status)
      this.setData({ notice: '本次已授权一条消息。收到后如需继续，请再次订阅。' })
    })
  },
  disablePush() {
    this.act('disable', async () => {
      if (!await confirm('暂停微信推送？', '所有设备将暂停向你的微信推送，重新订阅后恢复。', '暂停')) return
      this.setStatus(await api.push(false))
    })
  },
  async logout() {
    if (await confirm('退出当前账号？', '下次使用需要重新登录。', '退出')) auth.logout()
  }
})
