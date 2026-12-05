import { axleSlip, corners, durationRate, gravity, wheels, type Point } from './analysis'

export const fields = [
  ['pressureFront', '前タイヤ空気圧 (kPa)'], ['pressureRear', '後タイヤ空気圧 (kPa)'],
  ['gears', 'ギア比（カンマ区切り）'], ['finalDrive', 'ファイナルギア比'],
  ['camberFront', '前キャンバー (°)'], ['camberRear', '後キャンバー (°)'],
  ['toeFront', '前トー (°)'], ['toeRear', '後トー (°)'], ['caster', 'キャスター (°)'],
  ['arbFront', '前アンチロールバー'], ['arbRear', '後アンチロールバー'],
  ['springFront', '前スプリングレート (N/mm)'], ['springRear', '後スプリングレート (N/mm)'],
  ['heightFront', '前車高 (mm)'], ['heightRear', '後車高 (mm)'],
  ['bumpFront', '前バンプ減衰'], ['bumpRear', '後バンプ減衰'],
  ['reboundFront', '前リバウンド減衰'], ['reboundRear', '後リバウンド減衰'],
  ['aeroFront', '前ダウンフォース'], ['aeroRear', '後ダウンフォース'],
  ['brakeBalance', 'ブレーキ前配分 (%)'], ['brakePressure', 'ブレーキ圧 (%)'],
  ['diffFrontAccel', '前デフ加速 (%)'], ['diffFrontDecel', '前デフ減速 (%)'],
  ['diffRearAccel', '後デフ加速 (%)'], ['diffRearDecel', '後デフ減速 (%)'], ['diffCenter', 'デフ後輪配分 (%)'],
] as const
export type Setup = Partial<Record<typeof fields[number][0], string>>
export type Metadata = { name?: string; car?: string; track?: string; tune?: string; drivetrain?: string; setup?: Setup }

type Recommendation = {
  problem: string; evidence: string; section: string; direction: string; effect: string; tradeoff: string; confidence: string
}

export function recommendations(points: Point[], setup: Setup = {}): Recommendation[] {
  const result: Recommendation[] = []
  const turns = corners(points)
  const observed = points.reduce((total, p) => total + p.dt, 0)
  if (observed < 5) return result
  for (const [axle, pair] of [['前', wheels.slice(0, 2)], ['後', wheels.slice(2)]] as const) {
    const field = axle === '前' ? 'heightFront' : 'heightRear'
    const compression = (s: Point['sample']) => {
      const values = pair.map(w => s['NormalizedSuspensionTravel' + w])
      return values.some(v => v == null) ? null : Math.max(...values as number[])
    }
    const rate = durationRate(points, compression, 0.95)
    const events = points.filter(p => p.dt && (compression(p.sample) ?? 0) >= 0.95)
    const springField = axle === '前' ? 'springFront' : 'springRear'
    const adjustable = setup[field] ? 'height' : setup[springField] ? 'spring' : null
    if (adjustable && rate !== null && rate >= 0.02 && events.length >= 5) {
      result.push({
        problem: axle + 'サスペンションが圧縮限界付近に滞在',
        evidence: '正規化変位 0.95 以上の観測時間率 ' + (rate * 100).toFixed(1) + '%',
        section: events[0].time.toFixed(1) + ' 秒から ' + events.at(-1)!.time.toFixed(1) + ' 秒の範囲に ' + events.length + ' 点',
        direction: axle + (adjustable === 'height' ? '車高を少し上げる' : 'スプリングレートを一段上げる'),
        effect: '同じ区間で圧縮限界付近の滞在時間が減るか比較',
        tradeoff: adjustable === 'height' ? '重心や空力バランスが変わる可能性' : '荒れた路面で接地が悪化する可能性', confidence: '中（実際の底付きは未確認）',
      })
    }
  }
  const evidence = turns.flatMap(turn => {
    const values = points.slice(lowerBound(points, turn.start.time), lowerBound(points, turn.end.time)).flatMap(p => {
      const s = p.sample
      const front = axleSlip(s, 0), rear = axleSlip(s, 2)
      if (!p.dt || front == null || rear == null || s.Brake == null || s.Brake > 30 || s.Accel == null || s.Accel > 180 ||
          Math.abs(s.AccelerationX ?? 0) < 0.35 * gravity) return []
      return [{ difference: front - rear, dt: p.dt }]
    })
    const seconds = values.reduce((sum, v) => sum + v.dt, 0)
    const contrast = values.reduce((sum, v) => sum + v.difference * v.dt, 0) / seconds
    return seconds >= 0.35 && Math.abs(contrast) >= 0.25 ? [{ time: turn.start.time, contrast }] : []
  })
  const frontBias = evidence.filter(e => e.contrast > 0)
  const rearBias = evidence.filter(e => e.contrast < 0)
  const consistent = frontBias.length > rearBias.length ? frontBias : rearBias
  const front = consistent === frontBias
  if (consistent.length >= 2 && consistent.length / evidence.length >= 0.75 && setup[front ? 'arbFront' : 'arbRear']) {
    result.push({
      problem: (front ? '前' : '後') + '輪の複合スリップが旋回中に偏る',
      evidence: '強い加減速を除いた複数の旋回で、前後輪の平均絶対スリップ差が同じ向きに 0.25 以上',
      section: consistent.map(e => e.time.toFixed(1) + ' 秒').join('、'),
      direction: (front ? '前' : '後') + 'アンチロールバーを一段弱める',
      effect: '該当軸のスリップ偏りが減るか比較', tradeoff: 'ロール量や舵の応答が変わる可能性',
      confidence: '低（タイヤ荷重と実舵角は未計測）',
    })
  }
  const brakeEvents = collectEvidence(points, s => {
    if ((s.Brake ?? 0) < 153 || (s.Accel ?? 255) > 25 || Math.abs(s.Steer ?? 127) > 15 ||
        (s.Speed ?? 0) < 12 || Math.abs(s.AccelerationX ?? 100) > 0.25 * gravity) return null
    const [fl, fr, rl, rr] = wheels.map(w => s['TireSlipRatio' + w])
    if (fl == null || fr == null || rl == null || rr == null) return null
    const front = (Math.abs(fl) + Math.abs(fr)) / 2
    const rear = (Math.abs(rl) + Math.abs(rr)) / 2
    return front > 1 && rear < .8 ? 1 : rear > 1 && front < .8 ? -1 : null
  })
  const frontBrakes = brakeEvents.filter(e => e.value > 0)
  const rearBrakes = brakeEvents.filter(e => e.value < 0)
  const braking = frontBrakes.length > rearBrakes.length ? frontBrakes : rearBrakes
  if (setup.brakeBalance && braking.length >= 2 && braking.length / brakeEvents.length >= .75) {
    const axle = braking === frontBrakes ? '前' : '後'
    result.push({
      problem: '直線制動中に' + axle + '輪の縦スリップが先に増える',
      evidence: 'ブレーキ 60% 以上で、該当軸の平均絶対縦スリップが 1 超、反対側は 0.8 未満',
      section: intervals(braking),
      direction: axle === '前' ? 'ブレーキ前配分を一段減らす' : 'ブレーキ前配分を一段増やす',
      effect: '制動時の前後スリップの偏りが減るか比較', tradeoff: '反対側のスリップや制動距離が増える可能性',
      confidence: '低（制動装置や ABS の動作は未計測）',
    })
  }
  const ratios = (setup.gears ?? '').split(',').filter(v => Number(v.trim()) > 0)
  if (setup.finalDrive && ratios.length >= 2) {
    const topGear = ratios.length
    const limit = collectEvidence(points, s =>
      s.Gear === topGear && (s.Accel ?? 0) >= 242 && (s.Brake ?? 255) < 13 &&
      Math.abs(s.AccelerationX ?? 100) < .2 * gravity && (s.EngineMaxRpm ?? 0) > 1000 &&
      (s.CurrentEngineRpm ?? 0) >= (s.EngineMaxRpm ?? Infinity) * .98 ? 1 : null, .6)
    if (limit.length >= 2) result.push({
      problem: '直線全開で最上段ギアの回転数が上限付近に滞在',
      evidence: '記録したギア比の段数と現在ギアが一致。最大回転数の 98% 以上が 0.6 秒以上継続',
      section: intervals(limit), direction: 'ファイナルギア比の数値を一段下げる',
      effect: '上限付近の滞在が減るか比較', tradeoff: '加速時の駆動力が低下する可能性',
      confidence: '低（実際のリミッター介入は未計測）',
    })
  }
  return result
}

function lowerBound(points: Point[], time: number) {
  let lo = 0, hi = points.length
  while (lo < hi) {
    const middle = (lo + hi) >>> 1
    if (points[middle].time < time) lo = middle + 1
    else hi = middle
  }
  return lo
}


function collectEvidence(points: Point[], measure: (s: Point['sample']) => number | null, minimum = .25) {
  const events: { start: number; end: number; value: number }[] = []
  let current: typeof events[number] | null = null
  const flush = () => {
    if (current && current.end - current.start >= minimum) events.push(current)
    current = null
  }
  for (const p of points) {
    const value = p.dt ? measure(p.sample) : null
    if (value == null || (current && current.value !== value)) flush()
    if (value != null) {
      current ??= { start: p.time, end: p.time, value }
      current.end = p.time
    }
  }
  flush()
  return events
}

function intervals(events: ReturnType<typeof collectEvidence>) {
  return events.map(e => e.start.toFixed(1) + '–' + e.end.toFixed(1) + ' 秒').join('、')
}
