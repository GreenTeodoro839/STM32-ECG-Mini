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
// On-device AI screens every beat and reports frequent PVC episodes as
// kind="arrhythmia" with meta.source="ai"; R-R screening omits that marker.
const isAiPvc = e => !!e && e.kind === 'arrhythmia' && !!e.meta && e.meta.source === 'ai'
const numeric = value => value !== null && value !== undefined && value !== '' && Number.isFinite(Number(value))
  ? Number(value) : null
function eventMeta(e) {
  const m = e && e.meta && typeof e.meta === 'object' ? e.meta : {}
  const rows = []
  if (!e || e.kind !== 'arrhythmia') return rows
  const prev = numeric(m.rr_prev_ms)
  if (isAiPvc(e)) {
    rows.push({ label: '判定方式', value: '端侧 AI 单拍分类' })
    if (m.ai_class) rows.push({ label: '分类结果', value: m.ai_class === 'V' ? '室性早搏（V）' : String(m.ai_class) })
    const confidence = numeric(m.confidence)
    if (confidence !== null) rows.push({ label: '置信度', value: Math.round(confidence * 100) + ' %' })
    const ectopic = numeric(m.ectopic_beats)
    const window = numeric(m.window_beats)
    if (ectopic !== null && window !== null) rows.push({ label: '近窗室早', value: ectopic + ' / ' + window + ' 拍' })
    if (prev !== null) rows.push({ label: '前一拍 R-R', value: prev + ' ms' })
    const next = numeric(m.rr_next_ms)
    if (next !== null) rows.push({ label: '后一拍 R-R', value: next + ' ms' })
    const infer = numeric(m.infer_ms)
    if (infer !== null) rows.push({ label: '单拍推理耗时', value: infer.toFixed(1) + ' ms' })
    if (m.ai_model) rows.push({ label: '模型', value: String(m.ai_model) })
  } else {
    const current = numeric(m.rr_curr_ms)
    if (prev !== null && current !== null) {
      rows.push({ label: '初筛方式', value: 'R-R 间期突变' })
      rows.push({ label: 'R-R 间期', value: prev + ' → ' + current + ' ms' })
      const delta = numeric(m.delta_pct)
      if (delta !== null) rows.push({ label: '变化率', value: delta.toFixed(1) + ' %' })
    }
  }
  return rows
}
function eventRow(e) {
  const active = e.state === 'on' && !e.t_end_ms
  return {
    id: e.id, title: e.title || e.label || e.kind, time: stamp(e.t_start_ms),
    tone: active ? e.severity : 'neutral', active, ack: !!e.ack_at_ms,
    status: e.kind === 'symptom' ? '已记录' : active ? '进行中' : '已结束',
    ai: isAiPvc(e)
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
module.exports = { clock, stamp, eventRow, eventMeta, isAiPvc, measure, openEvent, pair, confirm }
