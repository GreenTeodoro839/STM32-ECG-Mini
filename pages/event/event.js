const api = require('../../lib/api')
const auth = require('../../lib/session')
const { stamp, eventRow, eventMeta, confirm } = require('../../lib/format')
const { surface, drawWave } = require('../../lib/chart')

Page({
  data: {
    loading: true, error: '', event: null, canAck: false, busy: false,
    hasWave: false, offset: 0, limit: 0, chartError: false, notice: '', metaRows: []
  },
  onLoad(options) {
    this.version = 0
    this.id = Number(options.id)
  },
  onShow() { this.refresh() },
  onPullDownRefresh() { this.refresh() },
  onHide() { this.version++ },
  onUnload() { this.version++ },
  async refresh() {
    if (!auth.guard()) return
    const version = ++this.version
    this.setData({ loading: true, error: '', chartError: false })
    try {
      if (!(Number.isSafeInteger(this.id) && this.id > 0)) throw new Error('无效的事件编号')
      const res = await api.replay(this.id)
      if (this.version !== version) return
      if (!res.event) throw new Error('请先更新服务端的事件回放接口')
      const duration = res.samples.length / res.fs
      this.packet = { t0: 0, end: duration, fs: res.fs, samples: res.samples }
      const limit = Math.max(0, Math.round((duration - 4) * 10))
      const offset = Math.round(limit / 2)
      this.setData({
        loading: false, name: res.bed_name || res.device_id, event: this.details(res.event),
        metaRows: eventMeta(res.event),
        canAck: ['owner', 'manager'].includes(res.my_role), hasWave: duration > 0,
        fs: res.fs, offset, limit, windowLabel: this.label(offset)
      }, () => {
        if (duration && this.version === version) this.mount()
      })
    } catch (e) {
      if (this.version === version) this.setData({ loading: false, error: e.message })
    } finally { wx.stopPullDownRefresh() }
  },
  details(e) {
    return {
      ...eventRow(e), kind: e.kind, hr: e.hr_trigger > 0 ? e.hr_trigger + ' bpm' : '—',
      end: e.t_end_ms ? stamp(e.t_end_ms) : '', by: e.ack_by, at: stamp(e.ack_at_ms),
      note: e.ack_note
    }
  },
  mount() {
    const version = this.version
    surface(this, 'replay', canvas => {
      if (this.version !== version) return
      if (!canvas) return this.setData({ chartError: true })
      this.chart = canvas
      this.paint(this.data.offset)
    })
  },
  onResize() { if (this.data.hasWave) this.mount() },
  label(offset) {
    return (offset / 10).toFixed(1) + ' – ' + Math.min(offset / 10 + 4, this.packet.end).toFixed(1) + ' 秒'
  },
  paint(offset) {
    if (this.chart) drawWave(this.chart, [this.packet], offset / 10, Math.min(4, this.packet.end))
  },
  scrub(e) {
    this.paint(e.detail.value)
    this.setData({ windowLabel: this.label(e.detail.value) })
  },
  seek(e) {
    this.scrub(e)
    this.setData({ offset: e.detail.value })
  },
  async acknowledge() {
    const { event, busy, canAck } = this.data
    if (busy || !canAck || event.ack) return
    const sos = event.active && event.kind === 'sos'
    const yes = await confirm('确认已查看此事件？', sos
      ? '系统将记录你的响应，并尝试向设备发送 SOS 安抚指令。'
      : '系统将记录你的账号和确认时间。', '确认')
    if (!yes || this.data.busy) return
    this.setData({ busy: true, notice: '' })
    try {
      const result = await api.ack(this.id)
      let notice = ''
      if (sos) {
        const cmd = result.cmd
        if (cmd && cmd.status === 'offline') notice = '设备离线，安抚指令未送达。'
        else if (cmd && ['sent', 'pending', 'acked'].includes(cmd.status)) {
          notice = cmd.status === 'acked' ? '设备已应答安抚指令。' : '安抚指令已发送，尚未确认送达。'
        } else notice = '未能确认安抚指令送达，请核实设备状态。'
      }
      this.setData({ event: this.details(result.event), notice })
    } catch (e) {
      this.setData({ notice: e.message })
    } finally {
      this.setData({ busy: false })
    }
  }
})
