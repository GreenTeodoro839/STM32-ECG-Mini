const api = require('../../lib/api')
const auth = require('../../lib/session')
const { connect } = require('../../lib/stream')
const { surface, Wave } = require('../../lib/chart')
const { pair, measure, eventRow, stamp, openEvent } = require('../../lib/format')

const empty = {
  hr: '—', rr: '—', quality: '—', posture: '—', rhythm: '', rhythmTone: '',
  temp: '—', humidity: '—', lux: '—', fs: null, muted: false, hasWave: false
}

Page({
  data: {
    loading: true, list: [], selected: 0, device: null, error: '',
    status: '连接中', tone: 'neutral', hint: '', values: empty,
    rows: [], paused: false, chartError: false
  },
  onLoad() {
    this.wave = new Wave()
    this.version = 0
  },
  onShow() { this.refresh() },
  onPullDownRefresh() { this.refresh() },
  onHide() { this.stop() },
  onUnload() { this.stop() },
  stop() {
    this.version++
    this.clearWave()
    if (this.disconnect) this.disconnect()
    this.disconnect = null
    this.wave.mount(null)
  },
  async refresh() {
    if (!auth.guard()) return
    this.stop()
    const version = this.version
    this.setData({ loading: true, error: '', status: '连接中', tone: 'neutral',
      values: empty, hint: '正在连接…', rows: [], paused: false })
    try {
      const list = await api.devices()
      if (version !== this.version) return
      const result = api.selection(list)
      this.setData({ ...result, loading: false })
      if (result.device) this.watch(result.device)
      // Only a live refresh consumes the notification targets. watch() bumps
      // the version, so the cancellation check stays before it.
      const eventId = auth.pendingEvent
      auth.pendingEvent = ''
      if (/^[1-9]\d*$/.test(eventId) && Number.isSafeInteger(Number(eventId))) {
        wx.navigateTo({ url: '/pages/event/event?id=' + encodeURIComponent(eventId) })
      }
    } catch (error) {
      if (version === this.version) {
        auth.pendingEvent = ''
        this.setData({ error: error.message, device: null, loading: false })
      }
    } finally { wx.stopPullDownRefresh() }
  },
  choose(e) {
    const selected = Number(e.detail.value)
    const device = this.data.list[selected]
    if (!device || selected === this.data.selected) return
    auth.select(device.id)
    this.setData({ device, selected })
    this.watch(device)
  },
  watch(device) {
    this.stop()
    const version = this.version
    this.snapshot = null
    this.events = []
    this.setData({ values: empty, status: '连接中', tone: 'neutral', hint: '正在连接…',
      rows: [], paused: false, chartError: false }, () => this.mount(version))
    this.disconnect = connect(device.id, m => this.receive(m), state => {
      this.clearWave()
      this.snapshot = null
      if (state === 'forbidden') {
        this.setData({ device: null, error: '设备已移除或无权访问', loading: false })
      } else {
        this.setData({ values: empty, status: '重连中', tone: 'warn',
          rows: [], hint: '连接中断，正在重试…' })
      }
    })
  },
  mount(version) {
    if (version !== this.version) return
    surface(this, 'ecg', canvas => {
      if (version !== this.version) return
      this.wave.mount(canvas)
      this.setData({ chartError: !canvas })
    })
  },
  onResize() {
    if (this.disconnect) {
      if (this.data.paused) this.toggleWave()
      this.mount(this.version)
    }
  },
  clearWave() {
    clearTimeout(this.staleTimer)
    this.fresh = false
    this.backlog = []
    this.wave.reset()
    if (this.data.paused) this.setData({ paused: false })
  },
  receive(message) {
    const { type, device, event } = message
    if (type === 'snapshot' || type === 'telemetry') {
      const previous = this.snapshot
      if (type === 'snapshot' || !previous || previous.boot_id !== device.boot_id ||
          previous.online !== device.online || previous.fs !== device.fs) this.clearWave()
      this.snapshot = device
      if (type === 'snapshot') {
        this.showEvents(message.active_events || [])
        // A snapshot alone may contain old samples. Wait for a live packet.
        if (device.online) this.backlog = message.backlog || []
      }
      this.updateMetrics()
    } else if (type === 'ecg' && this.snapshot && this.snapshot.online) {
      if (this.backlog.length) {
        this.backlog.forEach(p => {
          if (p.t0 < message.t0 && p.t0 >= message.t0 - 5) this.wave.push(p)
        })
        this.backlog = []
      }
      if (!this.wave.push(message)) return
      if (!this.fresh) {
        this.fresh = true
        Object.assign(this.snapshot.vitals, {
          hr: message.hr, rr_ms: message.rr_ms, sqi: message.sqi
        })
        this.updateMetrics()
      }
      clearTimeout(this.staleTimer)
      this.staleTimer = setTimeout(() => {
        this.clearWave()
        this.updateMetrics()
      }, 5000)
    } else if (type === 'event' && event) {
      const active = this.events.filter(item => item.id !== event.id)
      if (event.state === 'on' && !event.t_end_ms) active.unshift(event)
      this.showEvents(active)
    }
  },
  showEvents(events) {
    const rank = { critical: 4, high: 3, warn: 2, info: 1 }
    this.events = events.sort((a,b) => rank[b.severity] - rank[a.severity] || b.t_start_ms - a.t_start_ms)
    this.setData({ rows: this.events.map(eventRow) })
  },
  updateMetrics() {
    const d = this.snapshot
    if (!d) return
    const v = d.vitals
    const available = d.online && this.fresh
    const signal = available && v.rhythm_code !== 5
    const values = {
      hr: signal && v.hr > 0 ? v.hr : '—', rr: signal && v.rr_ms > 0 ? v.rr_ms : '—',
      quality: available ? measure(v.sqi) : '—',
      posture: d.online ? d.imu.posture_label : '—',
      rhythm: available && v.rhythm_code ? v.rhythm_label : '',
      rhythmTone: v.rhythm_code === 1 ? '' : 'warn',
      temp: d.online ? measure(d.env.temp_c, 1) : '—',
      humidity: d.online ? measure(d.env.humi_pct) : '—',
      lux: d.online ? measure(d.env.lux) : '—',
      fs: available ? d.fs : null, muted: d.online && d.mute_active, hasWave: available
    }
    const status = d.online ? '在线' : '离线'
    const last = d.link.last_frame_ms
    const hint = d.online ? (available ? '' : '等待心电数据') :
      (last ? '上次连接  ' + stamp(last) : '设备离线，等待连接')
    const patch = {}
    if (this.data.device.online !== d.online) {
      const item = { ...this.data.device, online: d.online,
        label: this.data.device.name + ' · ' + status }
      patch.device = item
      patch['list[' + this.data.selected + ']'] = item
    }
    if (this.data.status !== status) {
      patch.status = status
      patch.tone = d.online ? '' : 'neutral'
    }
    if (this.data.hint !== hint) patch.hint = hint
    if (JSON.stringify(values) !== JSON.stringify(this.data.values)) patch.values = values
    if (Object.keys(patch).length) this.setData(patch)
  },
  toggleWave() {
    if (!this.data.values.hasWave) return
    const paused = !this.data.paused
    this.wave.pause(paused)
    this.setData({ paused })
  },
  history() { wx.switchTab({ url: '/pages/history/history' }) },
  openEvent, pair
})
