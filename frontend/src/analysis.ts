export type Sample = Record<string, number | null> & { TimestampMS: number; ReceivedMS: number; Sequence: number }
export type Point = { sample: Sample; time: number; dt: number; segment: number }
export const wheels = ['FrontLeft', 'FrontRight', 'RearLeft', 'RearRight'] as const
export const wheelLabels = ['左前', '右前', '左後', '右後']
export const gravity = 9.80665

export function timeline(samples: Sample[], decimated = false): Point[] {
  let time = 0
  let segment = 0
  return samples.map((sample, index) => {
    const previous = samples[index - 1]
    if (!previous) return { sample, time, dt: 0, segment }
    const elapsed = ((sample.TimestampMS - previous.TimestampMS) >>> 0) / 1000
    const host = Math.max(0, (sample.ReceivedMS - previous.ReceivedMS) / 1000)
    const clockReset = elapsed > 2 ** 31 / 1000
    const step = clockReset ? host : elapsed
    time += step
    const gap = clockReset || step > 0.25 || host > 1 || (!decimated && sample.Sequence !== previous.Sequence + 1)
    if (gap) segment++
    return { sample, time, dt: gap ? 0 : step, segment }
  })
}

export function sideslip(s: Sample): number | null {
  if (s.VelocityX == null || s.VelocityZ == null || s.VelocityZ < 2) return null
  return Math.atan2(s.VelocityX, s.VelocityZ) * 180 / Math.PI
}

export function axleSlip(s: Sample, start: number): number | null {
  const a = s['TireCombinedSlip' + wheels[start]]
  const b = s['TireCombinedSlip' + wheels[start + 1]]
  return a == null || b == null ? null : (Math.abs(a) + Math.abs(b)) / 2
}

export function durationRate(points: Point[], measure: (sample: Sample) => number | null, threshold: number) {
  let above = 0
  let observed = 0
  for (const [index, point] of points.entries()) {
    if (!point.dt) continue
    const value = measure(points[index - 1].sample)
    if (value == null) continue
    observed += point.dt
    if (value >= threshold) above += point.dt
  }
  return observed ? above / observed : null
}

export function suspensionVelocity(points: Point[], index: number, wheel: string) {
  if (!points[index].dt) return null
  const field = 'SuspensionTravelMeters' + wheel
  const current = points[index].sample[field]
  const previous = points[index - 1].sample[field]
  return current == null || previous == null ? null : (current - previous) / points[index].dt
}

export function peak(points: Point[], field: string, absolute = false) {
  let result: number | null = null
  for (const { sample } of points) {
    const value = sample[field]
    if (value == null) continue
    const candidate: number = absolute ? Math.abs(value) : value
    result = result === null ? candidate : Math.max(result, candidate)
  }
  return result
}

function fft(real: Float64Array, imaginary: Float64Array) {
  const n = real.length
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1
    for (; j & bit; bit >>= 1) j ^= bit
    j ^= bit
    if (i < j) [real[i], real[j]] = [real[j], real[i]]
  }
  for (let length = 2; length <= n; length *= 2) {
    for (let start = 0; start < n; start += length) {
      for (let k = 0; k < length / 2; k++) {
        const angle = -2 * Math.PI * k / length
        const c = Math.cos(angle)
        const s = Math.sin(angle)
        const i = start + k
        const j = i + length / 2
        const a = real[j] * c - imaginary[j] * s
        const b = real[j] * s + imaginary[j] * c
        real[j] = real[i] - a
        imaginary[j] = imaginary[i] - b
        real[i] += a
        imaginary[i] += b
      }
    }
  }
}

export function spectrum(points: Point[], field: string, hz = 40, size = 128) {
  if (!Number.isInteger(size) || size < 8 || (size & (size - 1)) || !Number.isFinite(hz) || hz <= 0)
    throw new RangeError('Invalid FFT configuration')
  const window = Float64Array.from({ length: size }, (_, i) => 0.5 - 0.5 * Math.cos(2 * Math.PI * i / (size - 1)))
  const normalization = hz * window.reduce((sum, v) => sum + v * v, 0)
  const gain = window.reduce((sum, v) => sum + v, 0)
  const psd = new Float64Array(size / 2 + 1)
  const magnitude = new Float64Array(size / 2 + 1)
  let block: number[] = []
  let blocks = 0
  let next = 0
  for (const [i, point] of points.entries()) {
    const previous = points[i - 1]
    const value = point.sample[field]
    const before = previous?.sample[field]
    if (!previous || point.segment !== previous.segment || point.dt > 2 / hz || value == null || before == null) {
      block = []
      next = point.time
      continue
    }
    if (point.dt <= 0) continue
    while (next <= point.time + 1e-9) {
      block.push(before + (value - before) * Math.max(0, Math.min(1, (next - previous.time) / point.dt)))
      next += 1 / hz
      if (block.length < size) continue
      const mean = block.reduce((sum, v) => sum + v, 0) / size
      const real = Float64Array.from(block, (v, k) => (v - mean) * window[k])
      const imaginary = new Float64Array(size)
      fft(real, imaginary)
      for (let k = 0; k < psd.length; k++) {
        const energy = real[k] ** 2 + imaginary[k] ** 2
        const factor = k === 0 || k === size / 2 ? 1 : 2
        psd[k] += factor * energy / normalization
        magnitude[k] += factor * Math.sqrt(energy) / gain
      }
      blocks++
      block = block.slice(size / 2)
    }
  }
  return blocks ? Array.from(psd, (v, k) => ({
    hz: k * hz / size, psd: v / blocks, amplitude: magnitude[k] / blocks,
  })) : []
}

export function corners(points: Point[]) {
  const result: { start: Point; end: Point; minimumSpeed: number; peakG: number; direction: number }[] = []
  let current: typeof result[number] | undefined
  for (const p of points) {
    const lateral = p.sample.AccelerationX
    const speed = p.sample.Speed
    const direction = lateral == null ? 0 : Math.sign(lateral)
    const active = speed != null && speed >= 5 && lateral != null && Math.abs(lateral) >= 0.35 * gravity
    if (current && (!active || current.direction !== direction || current.end.segment !== p.segment)) {
      if (current.end.time - current.start.time >= 0.5) result.push(current)
      current = undefined
    }
    if (!active) continue
    current ??= { start: p, end: p, minimumSpeed: speed, peakG: 0, direction }
    current.end = p
    current.minimumSpeed = Math.min(current.minimumSpeed, speed)
    current.peakG = Math.max(current.peakG, Math.abs(lateral) / gravity)
  }
  if (current && current.end.time - current.start.time >= 0.5) result.push(current)
  return result
}

export function engineCurve(points: Point[]) {
  const bins = new Map<number, { rpm: number; torque: number; power: number; count: number }>()
  for (const { sample: s } of points) {
    if (s.Accel == null || s.Accel < 242 || s.CurrentEngineRpm == null || s.CurrentEngineRpm < 1000 ||
        s.Torque == null || s.Torque <= 0 || s.Power == null) continue
    const rpm = Math.round(s.CurrentEngineRpm / 250) * 250
    const bin = bins.get(rpm) ?? { rpm, torque: 0, power: 0, count: 0 }
    bin.torque += s.Torque
    bin.power += s.Power
    bin.count++
    bins.set(rpm, bin)
  }
  return [...bins.values()].sort((a, b) => a.rpm - b.rpm).map(b => ({
    rpm: b.rpm, torque: b.torque / b.count, power: b.power / b.count / 1000, count: b.count,
  }))
}

export function shiftPoints(curve: ReturnType<typeof engineCurve>, ratios: number[]) {
  const result = []
  const torqueAt = (rpm: number) => {
    const hi = curve.findIndex(p => p.rpm >= rpm)
    if (hi < 0) return null
    if (curve[hi].rpm === rpm) return curve[hi].torque
    if (hi === 0 || curve[hi].rpm - curve[hi - 1].rpm > 500) return null
    const a = curve[hi - 1], b = curve[hi]
    return a.torque + (b.torque - a.torque) * (rpm - a.rpm) / (b.rpm - a.rpm)
  }
  for (let gear = 0; gear < ratios.length - 1; gear++) {
    const a = ratios[gear], b = ratios[gear + 1]
    let previous: { rpm: number; difference: number } | undefined
    let shift: number | null = null
    if (a > b && b > 0) for (const p of curve) {
      const next = torqueAt(p.rpm * b / a)
      if (next == null) {
        previous = undefined
        continue
      }
      const difference = p.torque * a - next * b
      if (previous && p.rpm - previous.rpm <= 500 && previous.difference > 0 && difference <= 0) {
        shift = Math.round(previous.rpm + (p.rpm - previous.rpm) * previous.difference / (previous.difference - difference))
        break
      }
      previous = { rpm: p.rpm, difference }
    }
    result.push({ gear: gear + 1, rpm: shift })
  }
  return result
}

export type Position = { x: number; y: number; z: number }
export function position(s: Sample): Position | null {
  const { PositionX: x, PositionY: y, PositionZ: z } = s
  return x == null || y == null || z == null ? null : { x, y, z }
}

export function matchTrack(reference: Point[], drive: Point[]) {
  const cellSize = 20
  const key = (x: number, z: number) => Math.floor(x / cellSize) + ',' + Math.floor(z / cellSize)
  const segments = new Map<string, { i: number; a: Position; b: Position; distance: number; length: number }[]>()
  let distance = 0
  for (let i = 1; i < reference.length; i++) {
    const a = position(reference[i - 1].sample), b = position(reference[i].sample)
    if (!a || !b || reference[i - 1].segment !== reference[i].segment) continue
    const length = Math.hypot(a.x - b.x, a.z - b.z)
    if (length < 0.01 || length > cellSize * 2) continue
    const entry = { i, a, b, distance, length }
    distance += length
    const cells = new Set<string>()
    for (const x of [a.x, b.x, (a.x + b.x) / 2]) for (const z of [a.z, b.z, (a.z + b.z) / 2]) cells.add(key(x, z))
    for (const cell of cells) {
      const bucket = segments.get(cell) ?? []
      bucket.push(entry)
      segments.set(cell, bucket)
    }
  }
  let lastIndex = 0
  let lastDistance = 0
  const result = []
  for (const [index, p] of drive.entries()) {
    const q = position(p.sample)
    const past = index > 0 && drive[index - 1].segment === p.segment ? position(drive[index - 1].sample) : null
    if (!q) continue
    let best: { score: number; time: number; distance: number; index: number; speed: number | null } | undefined
    const nearby = new Set<string>()
    for (const dx of [-cellSize, 0, cellSize]) for (const dz of [-cellSize, 0, cellSize])
      nearby.add(key(q.x + dx, q.z + dz))
    for (const cell of nearby) for (const { i, a, b, distance: start, length } of segments.get(cell) ?? []) {
      if (i < lastIndex - 2) continue
      const dx = b.x - a.x, dz = b.z - a.z
      if (past && dx * (q.x - past.x) + dz * (q.z - past.z) < 0) continue
      const f = Math.max(0, Math.min(1, ((q.x - a.x) * dx + (q.z - a.z) * dz) / length ** 2))
      const along = start + length * f
      const error = Math.hypot(q.x - a.x - f * dx, q.z - a.z - f * dz, q.y - a.y - f * (b.y - a.y))
      if (error > 15 || along < lastDistance - 3 || (lastIndex && along > lastDistance + 40)) continue
      const score = error + 0.03 * Math.abs(along - lastDistance)
      if (!best || score < best.score) {
        const lo = reference[i - 1], hi = reference[i]
        const loSpeed = lo.sample.Speed, hiSpeed = hi.sample.Speed
        best = { score, distance: along, index: i, time: lo.time + (hi.time - lo.time) * f,
          speed: loSpeed == null || hiSpeed == null ? null : loSpeed + (hiSpeed - loSpeed) * f }
      }
    }
    if (!best) continue
    lastIndex = Math.max(lastIndex, best.index)
    lastDistance = Math.max(lastDistance, best.distance)
    result.push({ point: p, reference: reference[best.index], distance: best.distance,
      referenceTime: best.time - reference[0].time,
      driveTime: p.time - drive[0].time,
      deltaTime: p.time - drive[0].time - (best.time - reference[0].time),
      deltaSpeed: p.sample.Speed == null || best.speed == null ? null : (p.sample.Speed - best.speed) * 3.6 })
  }
  return result
}

export function sectorDeltas(matches: ReturnType<typeof matchTrack>, interval = 100) {
  const result = []
  let startDistance = 0
  let boundary = interval
  let referenceStart = 0, driveStart = 0
  let haveStart = false
  for (let i = 1; i < matches.length; i++) {
    const a = matches[i - 1], b = matches[i]
    const span = b.distance - a.distance
    if (span <= 0) continue
    if (a.point.segment !== b.point.segment || a.reference.segment !== b.reference.segment || span > 15) {
      haveStart = false
      boundary = Math.ceil(b.distance / interval) * interval
      continue
    }
    if (boundary < a.distance) boundary = Math.ceil(a.distance / interval) * interval
    while (boundary <= b.distance) {
      const fraction = (boundary - a.distance) / span
      const referenceTime = a.referenceTime + (b.referenceTime - a.referenceTime) * fraction
      const driveTime = a.driveTime + (b.driveTime - a.driveTime) * fraction
      if (haveStart) {
        const reference = referenceTime - referenceStart, drive = driveTime - driveStart
        if (reference > 0 && drive > 0) result.push({ startDistance, endDistance: boundary, reference, drive })
      }
      haveStart = true
      startDistance = boundary
      referenceStart = referenceTime
      driveStart = driveTime
      boundary += interval
    }
  }
  return result
}
