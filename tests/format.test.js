const test = require('node:test')
const assert = require('node:assert/strict')
const { eventRow, eventMeta, isAiPvc } = require('../lib/format')

const ai = {
  id: 7, kind: 'arrhythmia', severity: 'warn', state: 'on', t_end_ms: null, t_start_ms: 1700000000000,
  label: '室性早搏（AI）', title: '端侧 AI：频发室性早搏（PVC）',
  meta: {
    source: 'ai', ai_model: 'ecg_beat_1dcnn_int8', ai_class: 'V', confidence: 0.87,
    infer_ms: 12.4, rr_prev_ms: 520, rr_next_ms: 980, ectopic_beats: 3, window_beats: 30
  }
}
const rr = {
  id: 8, kind: 'arrhythmia', severity: 'warn', state: 'off', t_end_ms: 1700000010000, t_start_ms: 1700000000000,
  label: '心律不齐', title: '端侧初筛心律不齐',
  meta: { rr_prev_ms: 800, rr_curr_ms: 560, delta_pct: 30.0 }
}

test('event rows use the firmware title so AI PVC is not shown as generic arrhythmia', () => {
  assert.equal(eventRow(ai).title, '端侧 AI：频发室性早搏（PVC）')
  assert.equal(eventRow(rr).title, '端侧初筛心律不齐')
  assert.equal(eventRow(ai).ai, true)
  assert.equal(eventRow(rr).ai, false)
  // A row without a title still gets the server's AI-specific label.
  assert.equal(eventRow({ ...ai, title: '' }).title, '室性早搏（AI）')
  // Even if an older server sends the generic label, the firmware title wins.
  assert.equal(eventRow({ ...ai, label: '心律不齐' }).title, '端侧 AI：频发室性早搏（PVC）')
})

test('event detail rows expose AI PVC evidence and R-R screening values separately', () => {
  assert.equal(isAiPvc(ai), true)
  assert.equal(isAiPvc(rr), false)
  const aiRows = Object.fromEntries(eventMeta(ai).map(row => [row.label, row.value]))
  assert.deepEqual(aiRows, {
    '判定方式': '端侧 AI 单拍分类',
    '分类结果': '室性早搏（V）',
    '置信度': '87 %',
    '近窗室早': '3 / 30 拍',
    '前一拍 R-R': '520 ms',
    '后一拍 R-R': '980 ms',
    '单拍推理耗时': '12.4 ms',
    '模型': 'ecg_beat_1dcnn_int8'
  })
  const rrRows = Object.fromEntries(eventMeta(rr).map(row => [row.label, row.value]))
  assert.deepEqual(rrRows, {
    '初筛方式': 'R-R 间期突变',
    'R-R 间期': '800 → 560 ms',
    '变化率': '30.0 %'
  })
  assert.deepEqual(eventMeta({ ...ai, kind: 'sos' }), [])
  assert.deepEqual(eventMeta({ ...ai, meta: null }), [])
})
