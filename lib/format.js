const pad = n => String(n).padStart(2, '0')
function clock(ms, seconds = false) {
  const d = new Date(ms)
  return pad(d.getHours()) + ':' + pad(d.getMinutes()) + (seconds ? ':' + pad(d.getSeconds()) : '')
}
function stamp(ms) {
  if (!ms) return '—'
  const d = new Date(ms)
  return pad(d.getMonth() + 1) + '/' + pad(d.getDate()) + '  ' + clock(ms, true)
}
function eventRow(e) {
  const active = e.state === 'on' && !e.t_end_ms
  return {
    id: e.id, title: e.label || e.title || e.kind, time: stamp(e.t_start_ms),
    tone: active ? e.severity : 'neutral', active, ack: !!e.ack_at_ms,
    status: e.kind === 'symptom' ? '已记录' : active ? '进行中' : '已结束'
  }
}
function measure(value, digits = 0) {
  return Number.isFinite(value) ? value.toFixed(digits) : '—'
}
function openEvent(e) {
  wx.navigateTo({ url: '/pages/event/event?id=' + e.currentTarget.dataset.id })
}
function pair() {
  wx.navigateTo({ url: '/pages/pair/pair' })
}
function confirm(title, content, confirmText) {
  return new Promise(resolve => wx.showModal({
    title, content, confirmText, confirmColor: '#23796d',
    success: res => resolve(res.confirm), fail: () => resolve(false)
  }))
}
module.exports = { clock, stamp, eventRow, measure, openEvent, pair, confirm }
