const auth = require('../../lib/session')
const api = require('../../lib/api')

Page({
  data: { code: '', error: '', scanning: false, busy: false, ready: false },
  onShow() { this.setData({ ready: auth.guard() }) },
  editCode(e) {
    this.setData({ code: e.detail.value, error: '' })
  },
  scan() {
    if (this.data.busy || this.data.scanning || !auth.guard()) return
    this.setData({ scanning: true })
    wx.scanCode({
      scanType: ['qrCode'],
      success: ({ result }) => {
        const match = /^ECG-PAIR:([0-9]{6})$/.exec(result)
        if (!match) return this.setData({ error: '请扫描设备屏幕上的配对二维码。' })
        this.setData({ code: match[1], error: '' })
      },
      fail: ({ errMsg }) => {
        if (!/cancel/i.test(errMsg)) this.setData({ error: '扫码失败，请重试或手动输入配对码。' })
      },
      complete: () => this.setData({ scanning: false })
    })
  },
  async submit(e) {
    if (this.data.busy || this.data.scanning || !auth.guard()) return
    const pair_code = e.detail.value.code.trim()
    const bed_name = e.detail.value.name.trim()
    if (!/^[0-9]{6}$/.test(pair_code)) return this.setData({ error: '请输入设备屏幕显示的 6 位数字' })
    if (!bed_name) return this.setData({ error: '请输入设备名称' })
    this.setData({ busy: true, error: '' })
    wx.enableAlertBeforeUnload({ message: '设备正在配对，请等待设备应答。' })
    try {
      const result = await api.request('/devices', 'POST', { pair_code, bed_name })
      auth.select(result.device.device_id)
      wx.disableAlertBeforeUnload()
      wx.reLaunch({ url: '/pages/index/index' })
    } catch (e) {
      wx.disableAlertBeforeUnload()
      this.setData({ busy: false, error: e.message })
    }
  }
})
