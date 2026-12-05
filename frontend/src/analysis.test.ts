import assert from 'node:assert/strict'
import test from 'node:test'
import { durationRate, matchTrack, shiftPoints, spectrum, timeline, type Sample } from './analysis'

const sample = (i: number, milliseconds: number, extra?: Record<string, number | null>): Sample => ({
  TimestampMS: milliseconds >>> 0, ReceivedMS: 100000000 + milliseconds, Sequence: i + 1, ...extra,
})

test('game clock unwrap, clock reset and discontinuities', () => {
  const input = [sample(0, 0xfffffffa), sample(1, 0xfffffffe), sample(2, 0x100000009), sample(4, 0x100000010)]
  const points = timeline(input)
  assert.deepEqual(points.map(p => Math.round(p.time * 1000)), [0, 4, 15, 22])
  assert.deepEqual(points.map(p => p.dt), [0, .004, .011, 0])
  const reset = timeline([sample(0, 1000), { ...sample(1, 1), ReceivedMS: 100001015 }])
  assert.deepEqual(reset.map(p => p.segment), [0, 1])
  assert.equal(reset[1].time, .015)
})

test('Welch spectrum resolves a known jittered sine with a missing interval', () => {
  let millis = 0
  const input = Array.from({ length: 900 }, (_, i) => {
    millis += 11 + i % 9 + (i === 400 ? 600 : 0)
    return sample(i, millis, { signal: 0.025 * Math.sin(2 * Math.PI * 5 * millis / 1000) })
  })
  const values = spectrum(timeline(input), 'signal')
  const peak = values.reduce((a, b) => a.psd > b.psd ? a : b)
  assert.equal(peak.hz, 5)
  assert.ok(Math.abs(peak.amplitude - .025) < .002)
  assert.equal(spectrum(timeline(input.slice(0, 30)), 'signal').length, 0)
})

test('time weighting excludes gaps and missing measurements', () => {
  const points = timeline([
    sample(0, 0, { value: 1 }), sample(1, 10, { value: 0 }),
    sample(2, 50, { value: null }), sample(3, 100, { value: 1 }), sample(4, 900),
  ])
  assert.ok(Math.abs((durationRate(points, s => s.value, 1) ?? -1) - 0.2) < 1e-10)
})

test('track projection aligns different driving lines by position', () => {
  const reference = timeline(Array.from({ length: 51 }, (_, i) => sample(i, i * 40,
    { PositionX: i * 2, PositionY: 0, PositionZ: 0, Speed: 50 })))
  const drive = timeline(Array.from({ length: 51 }, (_, i) => sample(i, i * 50,
    { PositionX: i * 2, PositionY: 0, PositionZ: 3 + Math.sin(i / 3), Speed: 40 })))
  const result = matchTrack(reference, drive)
  assert.equal(result.length, 51)
  assert.ok(Math.abs(result.at(-1)!.deltaTime - .5) < 1e-9)
  assert.equal(result.at(-1)!.deltaSpeed, -36)
})

test('shift estimator only reports a measured adjacent-gear crossing', () => {
  const curve = Array.from({ length: 17 }, (_, i) => ({
    rpm: 2000 + i * 250, torque: i < 12 ? 300 : 300 - (i - 11) * 56, power: 100, count: 3,
  }))
  const [change] = shiftPoints(curve, [3, 2])
  assert.ok(change.rpm != null && change.rpm >= 5000 && change.rpm <= 5500)
  assert.equal(shiftPoints(curve, [2, 3])[0].rpm, null)
})

test('single-setting A/B trial suggests retesting the faster measured setting', async () => {
  const { trialRecommendation } = await import('./setup')
  const lap = (step: number) => timeline(Array.from({ length: 261 }, (_, i) => sample(i, i * step,
    { PositionX: i * 2, PositionY: 0, PositionZ: 0, Speed: 50, CarOrdinal: 42 })))
  const base = { car: '42', track: 'Loop', setup: { pressureFront: '200', heightFront: '105' } }
  const candidate = { ...base, setup: { ...base.setup, pressureFront: '205' } }
  const result = trialRecommendation(lap(40), lap(44), base, candidate)
  assert.match(result?.direction ?? '', /200.*下げる/)
  assert.equal(trialRecommendation(lap(40), lap(44), base, { ...candidate, track: 'Other' }), null)
  assert.equal(trialRecommendation(lap(40), lap(44), base, { ...candidate, setup: { pressureFront: '205', heightFront: '106' } }), null)
})
