const api = require('../../lib/api')
const auth = require('../../lib/session')
const { surface, trend } = require('../../lib/chart')
const { measure, eventRow, openEvent, pair } = require('../../lib/format')
const EVENT_BATCH = 40

Page({
  data: {
    loading: true, error: '', device: null, list: [], selected: 0,
    ranges: [1, 6, 24], hours: 1, summary: null, graphError: false,
    trendLoading: false, trendError: '', rows: [], eventCount: 0, eventsLoading: false, eventsError: ''
  },
  onLoad() {
    this.version = 0
    this.trendVersion = 0
  },
  onShow() { this.refresh() },
  onPullDownRefresh() { this.refresh() },
  onHide() { this.dispose() },
  onUnload() { this.dispose() },
  dispose() {
    this.version++
    this.trendVersion++
    this.chart = null
    this.series = null
  },
  async refresh() {
    if (!auth.guard()) return
    this.dispose()
    const version = this.version
    this.setData({ loading: true, error: '', device: null })
    try {
      const list = await api.devices()
      if (version !== this.version) return
      const result = api.selection(list)
      this.setData({ ...result, loading: false })
      if (result.device) await this.loadDevice()
    } catch (e) {
      if (version === this.version) this.setData({ loading: false, error: e.message, device: null })
    } finally { wx.stopPullDownRefresh() }
  },
  choose(e) {
    const selected = Number(e.detail.value)
    const device = this.data.list[selected]
    if (!device || selected === this.data.selected) return
    this.dispose()
    auth.select(device.id)
    this.setData({ selected, device })
    return this.loadDevice()
  },
  loadDevice() {
    return Promise.all([this.loadTrend(this.data.hours), this.loadEvents()])
  },
  async loadEvents() {
    const version = this.version
    this.events = []
    this.setData({ eventsLoading: true, eventsError: '', rows: [], eventCount: 0 })
    try {
      const rows = await api.recentEvents(this.data.device.id)
      if (version !== this.version) return
      this.events = rows.map(eventRow)
      this.setData({ eventsLoading: false, eventCount: rows.length, rows: this.events.slice(0, EVENT_BATCH) })
    } catch (e) {
      if (version === this.version) this.setData({ eventsLoading: false, eventsError: e.message })
    }
  },
  onReachBottom() {
    const start = this.data.rows.length
    if (start >= this.data.eventCount) return
    const patch = {}
    this.events.slice(start, start + EVENT_BATCH).forEach((row, index) => {
      patch['rows[' + (start + index) + ']'] = row
    })
    this.setData(patch)
  },
  range(e) {
    const hours = Number(e.currentTarget.dataset.hours)
    if (hours !== this.data.hours) return this.loadTrend(hours)
  },
  retryTrend() { return this.loadTrend(this.data.hours) },
  async loadTrend(hours) {
    const version = ++this.trendVersion
    this.chart = null
    this.series = null
    this.setData({ trendLoading: true, hours, trendError: '', summary: null, graphError: false })
    try {
      const result = await api.history(this.data.device.id, hours)
      if (version !== this.trendVersion) return
      this.series = result
      const summary = result.mean == null ? null : {
        mean: measure(result.mean, 1), min: result.min, max: result.max,
        step: result.step_ms < 60000 ? '30 秒' : result.step_ms / 60000 + ' 分钟'
      }
      this.setData({ trendLoading: false, summary }, () => {
        if (summary && version === this.trendVersion) this.draw()
      })
    } catch (e) {
      if (version === this.trendVersion) this.setData({ trendLoading: false, trendError: e.message })
    }
  },
  draw() {
    const version = this.trendVersion
    surface(this, 'trend', canvas => {
      if (version !== this.trendVersion) return
      if (!canvas) return this.setData({ graphError: true })
      this.chart = canvas
      trend(canvas, this.series)
    })
  },
  onResize() { if (this.chart) this.draw() },
  inspect(e) {
    const finger = e.touches[0]
    if (!this.chart || !finger) return
    if (e.type === 'touchmove' && Date.now() - this.drawnAt < 32) return
    this.drawnAt = Date.now()
    trend(this.chart, this.series, finger.x)
  },
  openEvent, pair
})
