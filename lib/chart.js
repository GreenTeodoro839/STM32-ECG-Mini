const { clock } = require('./format')

function surface(page, id, callback) {
  wx.createSelectorQuery().in(page).select('#' + id)
    .fields({ node: true, size: true }).exec(result => {
      const box = result && result[0]
      if (!box || !box.node || !box.width || !box.height) return callback(null)
      const { node, width, height } = box
      const ratio = Math.min(wx.getWindowInfo().pixelRatio || 1, 3)
      node.width = Math.round(width * ratio)
      node.height = Math.round(height * ratio)
      const ctx = node.getContext('2d')
      ctx.scale(ratio, ratio)
      callback({ node, ctx, width, height, ratio })
    })
}

// Redraw the strip once per incoming packet. Between packets, the visible
// canvas only moves a cropped window at the platform's native frame rate.
function createStrip(canvas) {
  if (!wx.createOffscreenCanvas) return null
  const { ratio, height } = canvas
  const width = canvas.width * 1.5
  try {
    const node = wx.createOffscreenCanvas({
      type: '2d', width: Math.round(width * ratio), height: Math.round(height * ratio)
    })
    const ctx = node.getContext('2d')
    ctx.scale(ratio, ratio)
    return { node, ctx, width, height, latest: null }
  } catch (e) {
    return null
  }
}

// Device time is in seconds. Keep incoming arrays outside the render bridge.
class Wave {
  constructor() {
    this.reset()
  }
  reset() {
    this.packets = []
    this.latest = null
    this.head = null
    this.speed = 1
    this.paused = false
    this.stop()
    if (this.layer) this.layer.latest = null
    if (this.canvas) this.clear()
  }
  mount(canvas) {
    this.stop()
    this.canvas = canvas
    this.layer = canvas ? createStrip(canvas) : null
    if (canvas) this.run()
  }
  clear() {
    const { ctx, width, height } = this.canvas
    ctx.clearRect(0, 0, width, height)
  }
  push({ t0, fs, samples }) {
    if (!Number.isFinite(t0) || !(fs > 0 && fs <= 1000) || !Array.isArray(samples) || !samples.length) return false
    const end = t0 + (samples.length - 1) / fs
    if (this.latest !== null && end <= this.latest) return false
    this.packets.push({ t0, fs, samples, end })
    this.latest = end
    while (this.packets.length && this.packets[0].end < end - 6) this.packets.shift()
    this.run()
    return true
  }
  pause(value) {
    this.paused = value
    if (value) this.stop()
    else {
      this.head = null
      this.run()
    }
  }
  stop() {
    if (this.frame != null && this.canvas) this.canvas.node.cancelAnimationFrame(this.frame)
    this.frame = null
  }
  render() {
    const { width, height, ctx } = this.canvas
    const strip = this.layer
    if (strip) {
      try {
        // Align the cache to the device clock, so the same peak keeps the
        // same subpixel shape when a new packet extends the right edge.
        const scale = width / 4
        if (strip.latest !== this.latest) {
          strip.start = (Math.ceil(this.latest * scale) + 2) / scale - 6
          drawWave(strip, this.packets, strip.start, 6)
          strip.latest = this.latest
        }
        ctx.clearRect(0, 0, width, height)
        const offset = (strip.start - this.head + 4) * scale
        ctx.drawImage(strip.node, offset, 0, strip.width, height)
        return
      } catch (e) {
        // Some clients support 2D canvas but cannot blit an offscreen canvas.
        this.layer = null
      }
    }
    drawWave(this.canvas, this.packets, this.head - 4, 4)
  }
  run() {
    if (!this.canvas || this.paused || this.latest === null || this.frame != null) return
    this.frame = this.canvas.node.requestAnimationFrame(() => {
      this.frame = null
      const now = Date.now()
      // Keep a small playout buffer for the 200 ms packets. Follow the
      // display clock, correcting drift gently instead of jumping on arrival.
      const buffer = 0.36
      if (this.head === null || this.latest - this.head > 1.5) {
        this.head = this.latest - buffer
        this.speed = 1
      } else {
        const elapsed = Math.max(0, (now - this.drawnAt) / 1000)
        this.head = Math.min(this.latest, this.head + elapsed * this.speed)
        if (this.latest !== this.previousEnd) {
          const drift = this.latest - this.head - buffer
          this.speed = 1 + Math.max(-0.03, Math.min(0.03, drift * 0.25))
        }
      }
      this.previousEnd = this.latest
      this.drawnAt = now
      this.render()
      if (this.head < this.latest) this.run()
    })
  }
}

// Convert each column to an ordered pair of extrema so short peaks survive
// on a phone. Invalid ADC values and packet gaps break the path.
function drawWave({ ctx, width, height }, packets, start, duration) {
  const scale = width / duration
  const y = v => 3 + (1 - v / 4095) * (height - 6)
  ctx.clearRect(0, 0, width, height)
  ctx.strokeStyle = '#217b70'
  ctx.lineWidth = 1.45
  ctx.lineJoin = 'round'
  ctx.lineCap = 'round'
  ctx.beginPath()
  let last = null, x = null, low, high, lowFirst, drawing = false
  function flush() {
    if (x === null) return
    const first = y(lowFirst ? low : high)
    if (drawing) ctx.lineTo(x, first)
    else ctx.moveTo(x, first)
    if (low !== high) ctx.lineTo(x, y(lowFirst ? high : low))
    drawing = true
    x = null
  }
  for (const p of packets) {
    if (p.end < start || p.t0 > start + duration) continue
    const first = Math.max(0, Math.ceil((start - p.t0) * p.fs))
    const limit = Math.min(p.samples.length, Math.floor((start + duration - p.t0) * p.fs) + 1)
    for (let i = first; i < limit; i++) {
      const t = p.t0 + i / p.fs
      const v = p.samples[i]
      if (last !== null && t <= last) continue
      const invalid = !Number.isFinite(v) || v < 0 || v > 4095
      if (invalid || (last !== null && t - last > 1.6 / p.fs)) {
        flush()
        drawing = false
      }
      last = t
      if (invalid) continue
      const column = Math.round((t - start) * scale * 2) / 2
      if (column !== x) {
        flush()
        x = column
        low = high = v
        lowFirst = true
      } else if (v > high) {
        high = v
        lowFirst = true
      } else if (v < low) {
        low = v
        lowFirst = false
      }
    }
  }
  flush()
  ctx.stroke()
}

function trend(canvas, data, touchX) {
  const { width, height, ctx } = canvas
  const { points, from_ms: start, to_ms: end, step_ms: step } = data
  const top = 22, bottom = height - 24, left = 30, right = width - 8
  const low = Math.floor((data.min - 3) / 5) * 5
  const high = Math.ceil((data.max + 3) / 5) * 5
  const x = i => left + (i + 0.5) * (right - left) / points.length
  const y = v => top + (high - v) * (bottom - top) / (high - low)
  ctx.clearRect(0, 0, width, height)
  ctx.font = '11px sans-serif'
  ctx.fillStyle = '#738582'
  ctx.textAlign = 'left'
  ctx.textBaseline = 'middle'
  ctx.strokeStyle = '#e5ecea'
  ctx.lineWidth = 1
  for (let i = 0; i <= 2; i++) {
    const v = Math.round(low + (high - low) * i / 2)
    ctx.fillText(String(v), 0, y(v))
    ctx.beginPath()
    ctx.moveTo(left, y(v))
    ctx.lineTo(right, y(v))
    ctx.stroke()
    ctx.textAlign = ['left', 'center', 'right'][i]
    ctx.fillText(clock(start + (end - start) * i / 2), left + (right - left) * i / 2, height - 6)
    ctx.textAlign = 'left'
  }
  const fill = ctx.createLinearGradient(0, top, 0, bottom)
  fill.addColorStop(0, 'rgba(43,139,117,0.20)')
  fill.addColorStop(1, 'rgba(43,139,117,0.01)')
  ctx.lineWidth = 1.8
  ctx.strokeStyle = '#23796d'
  ctx.lineJoin = 'round'
  for (let i = 0; i < points.length; i++) {
    if (points[i] === null) continue
    const first = i
    ctx.beginPath()
    ctx.moveTo(x(i), y(points[i]))
    while (i + 1 < points.length && points[i + 1] != null) {
      i++
      ctx.lineTo(x(i), y(points[i]))
    }
    ctx.stroke()
    if (first === i) {
      ctx.fillStyle = '#23796d'
      ctx.beginPath()
      ctx.arc(x(i), y(points[i]), 2.4, 0, 2 * Math.PI)
    } else {
      ctx.fillStyle = fill
      ctx.lineTo(x(i), bottom)
      ctx.lineTo(x(first), bottom)
    }
    ctx.fill()
  }
  if (!Number.isFinite(touchX)) return
  const idx = Math.max(0, Math.min(points.length - 1, Math.floor((touchX - left) / (right - left) * points.length)))
  const value = points[idx]
  ctx.beginPath()
  ctx.moveTo(x(idx), top)
  ctx.lineTo(x(idx), bottom)
  ctx.lineWidth = 1
  ctx.stroke()
  ctx.fillStyle = '#185f55'
  if (value !== null) {
    ctx.beginPath()
    ctx.arc(x(idx), y(value), 3.5, 0, 2 * Math.PI)
    ctx.fill()
  }
  ctx.textAlign = 'center'
  const label = clock(start + idx * step, true) + ' · ' + (value === null ? '无数据' : value + ' bpm')
  ctx.fillText(label, Math.min(right - 66, Math.max(left + 66, x(idx))), 8)
}

module.exports = { surface, Wave, drawWave, trend }
