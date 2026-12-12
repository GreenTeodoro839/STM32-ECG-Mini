const api = require('../../lib/api')
const auth = require('../../lib/session')
const home = () => wx.reLaunch({ url: '/pages/index/index' })

Page({
  data: {
    restoring: true, register: false, allowRegister: false, wechat: true,
    busy: '', error: '', offline: false
  },
  onLoad(options) {
    if (options.expired) this.setData({ error: '登录已过期，请重新登录' })
    this.init()
  },
  async init() {
    this.setData({ offline: false })
    if (auth.get()) {
      try {
        await api.request('/auth/me')
        return home()
      } catch (error) {
        if (auth.get()) this.setData({ offline: true, error: error.message })
        return
      }
    }
    this.setData({ restoring: false })
    try {
      const settings = await api.config()
      this.setData({ allowRegister: settings.allow_register, wechat: settings.wechat_configured !== false })
    } catch (error) {
      this.setData({ error: error.message })
    }
  },
  signOut() { auth.logout() },
  toggle() {
    if (!this.data.busy) this.setData({ register: !this.data.register, error: '' })
  },
  submit(e) {
    const { username, password } = e.detail.value
    const name = username.trim()
    if (!name || !password) return this.setData({ error: '请输入用户名和密码' })
    if (this.data.register && (!/^[a-zA-Z0-9_]{3,32}$/.test(name) || password.length < 6)) {
      return this.setData({ error: '用户名为 3 至 32 位字母、数字或下划线，密码至少 6 位' })
    }
    this.enter('account', () => api.signIn({ username: name, password }, this.data.register))
  },
  quickLogin() { this.enter('wechat', api.quickLogin) },
  async enter(method, action) {
    if (this.data.busy) return
    this.setData({ busy: method, error: '' })
    try {
      auth.start(await action())
      home()
    } catch (error) {
      const unbound = method === 'wechat' && error.status === 404
      this.setData({ busy: '', error: unbound ? '请先用账号密码登录，再到「我的」绑定微信。' : error.message })
    }
  }
})
