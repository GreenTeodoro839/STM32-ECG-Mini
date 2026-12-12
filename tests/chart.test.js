const test = require('node:test')
const assert = require('node:assert/strict')
const { Wave, drawWave } = require('../lib/chart')

function counters() {
  return {
    moves: 0, strokes: 0, images: 0, ys: [],
    scale() {}, clearRect() {}, beginPath() {},
    moveTo(x, y) { this.moves++; this.ys.push(y) },
    lineTo(x, y) { this.ys.push(y) },
    stroke() { this.strokes++ },
    drawImage() { this.images++ }
  }
}

function setup(t) {
  let pending = null
  const ctx = counters(), strip = counters()
  const node = {
    requestAnimationFrame(fn) {
      assert.equal(pending, null)
      pending = fn
      return 1
    },
    cancelAnimationFrame() { pending = null }
  }
  global.wx = { createOffscreenCanvas: () => ({ getContext: () => strip }) }
  const wave = new Wave()
  wave.mount({ width: 320, height: 150, ratio: 3, node, ctx })
  const clock = t.mock.method(Date, 'now', () => 0)
  t.after(() => { wave.reset(); delete global.wx })
  return {
    wave, ctx, strip, queued: () => !!pending,
    tick(ms) {
      assert.ok(pending)
      clock.mock.mockImplementation(() => ms)
      const fn = pending
      pending = null
      fn()
    }
  }
}

function packet(i, fs = 250) {
  return { t0: i / 5, fs, samples: Array(fs / 5).fill(2048) }
}

for (const fps of [60, 90, 120]) {
  test('advance on every ' + fps + ' Hz display callback and reuse the strip between packets', t => {
    const { wave, ctx, strip, tick } = setup(t)
    let next = 0, count = 0
    const intervals = [200, 330, 70, 270, 130]
    for (let i = 0; i < fps * 10; i++) {
      const ms = Math.round(1000 * i / fps)
      if (ms >= next) {
        wave.push(packet(count, 1000))
        next += intervals[count++ % intervals.length]
      }
      tick(ms)
      assert.ok(wave.head <= wave.latest)
    }
    assert.equal(ctx.images, fps * 10)
    assert.equal(strip.strokes, count)
    assert.ok(wave.packets.length <= 32)
  })
}

test('pause keeps the last image, resume follows current data, and reset releases callbacks', t => {
  const { wave, tick, queued, ctx } = setup(t)
  wave.push(packet(0))
  tick(0)
  wave.pause(true)
  for (let i = 1; i <= 50; i++) wave.push(packet(i))
  assert.equal(queued(), false)
  assert.equal(ctx.images, 1)
  wave.pause(false)
  tick(10000)
  assert.ok(wave.latest - wave.head < 0.5)
  assert.equal(wave.push(packet(48)), false)
  wave.reset()
  assert.equal(queued(), false)
  assert.equal(wave.packets.length, 0)
})

test('missing offscreen support falls back to a direct trace and stops at the last sample', t => {
  const { wave, tick, queued, ctx } = setup(t)
  ctx.drawImage = () => { throw Error('unsupported') }
  wave.push(packet(0))
  wave.push(packet(1))
  tick(0)
  tick(400)
  assert.equal(wave.layer, null)
  assert.equal(ctx.strokes, 2)
  assert.equal(queued(), false)
})

test('a lost packet and an invalid reading break the trace, preserving both extrema', () => {
  const ctx = counters()
  drawWave({ ctx, width: 100, height: 100 }, [
    { ...packet(0), samples: [2048, 4095, 0, null, 2048, 2000] }, packet(2)
  ], 0, 4)
  assert.equal(ctx.moves, 3)
  assert.ok(ctx.ys.includes(3) && ctx.ys.includes(97))
})
