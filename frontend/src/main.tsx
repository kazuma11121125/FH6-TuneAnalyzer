import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { Chart, colors, thin, type Series } from './components'
import {
  axleSlip, corners, durationRate, engineCurve, gravity, matchTrack, peak, position,
  sectorDeltas, shiftPoints, sideslip, spectrum, suspensionVelocity, timeline, wheels, wheelLabels, type Point, type Sample,
} from './analysis'
import { fields, recommendations, trialRecommendation, type Metadata, type Setup } from './setup'
import './style.css'

const Track3D = lazy(() => import('./Track3D'))

type Session = { id: number; startedMS: number; endedMS: number | null; status: string; metadata: Metadata }
type Health = { received: number; invalid: number; queueDrops: number; socketErrors: number; intervalGaps: number; clockResets: number; receiveHz: number; stale: boolean }
type Live = { sample: Sample | null; recording: number; health: Health; storageError: string }
const pages = ['ライブ', 'セッション履歴', 'テレメトリ解析', 'ラップ比較', '走行マップ', 'サスペンション', 'パワートレイン', 'チューニング設定', '変更提案', '設定']
const fmt = (value: number | null | undefined, digits = 1) => value == null || !Number.isFinite(value) ? '—' : value.toFixed(digits)
const scaled = (value: number | null | undefined, factor: number) => value == null ? null : value * factor
const latestId = (data: Sample[]) => data.at(-1)?.Sequence

async function api<T>(url: string, options?: RequestInit): Promise<T> {
  const response = await fetch(url, options)
  const result = await response.json()
  if (!response.ok) throw new Error(result.error ?? response.statusText)
  return result
}

async function getSamples(id: number, signal: AbortSignal) {
  let after = 0
  const result: Sample[] = []
  while (true) {
    const page = await api<{ samples: Sample[]; after: number }>('/api/session/' + id + '?after=' + after, { signal })
    for (const sample of page.samples) result.push(sample)
    if (page.samples.length < 2048) return result
    after = page.after
  }
}

function Panel({ title, children, wide = false }: { title: string; children: ReactNode; wide?: boolean }) {
  return <section className={'panel' + (wide ? ' wide' : '')}><h2>{title}</h2>{children}</section>
}

function App() {
  const [page, setPage] = useState(0)
  const [live, setLive] = useState<Live>()
  const [connected, setConnected] = useState(false)
  const [trail, setTrail] = useState<Sample[]>([])
  const lastSequence = useRef<number>()
  const [sessions, setSessions] = useState<Session[]>([])
  const [id, setId] = useState(0)
  const [samples, setSamples] = useState<Sample[]>([])
  const [compareId, setCompareId] = useState(0)
  const [compareSamples, setCompareSamples] = useState<Sample[]>([])
  const [setup, setSetup] = useState<Metadata>({})
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [loading, setLoading] = useState(false)
  const [index, setIndex] = useState(0)
  const [speed, setSpeed] = useState(1)
  const [playing, setPlaying] = useState(false)
  const [axis, setAxis] = useState<'time' | 'distance'>('time')
  const [filter, setFilter] = useState('')

  const refresh = useCallback(async () => {
    try { setSessions(await api('/api/sessions')) }
    catch (cause) { setError(String(cause)) }
  }, [])
  useEffect(() => { void refresh() }, [refresh])
  useEffect(() => {
    let socket: WebSocket | undefined
    let retry = 0
    let stopped = false
    const connect = () => {
      socket = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/ws/live')
      socket.onopen = () => { setConnected(true); lastSequence.current = undefined }
      socket.onmessage = event => {
        const state: Live = JSON.parse(event.data)
        setLive(state)
        const sample = state.sample
        if (sample?.IsRaceOn === 1 && sample.Sequence !== lastSequence.current) {
          setTrail(old => latestId(old) === sample.Sequence ? old :
            latestId(old) !== undefined && sample.Sequence < latestId(old)! ? [sample] : [...old.slice(-2399), sample])
          lastSequence.current = sample.Sequence
        }
      }
      socket.onclose = () => {
        if (stopped) return
        setConnected(false)
        retry = window.setTimeout(connect, 1000)
      }
      socket.onerror = () => socket?.close()
    }
    connect()
    return () => { stopped = true; clearTimeout(retry); socket?.close() }
  }, [])
  useEffect(() => {
    const controller = new AbortController()
    setSamples([]); setIndex(0); setPlaying(false); setLoading(Boolean(id))
    if (id) getSamples(id, controller.signal).then(data => {
      if (!controller.signal.aborted) { setSamples(data); setLoading(false) }
    }).catch(cause => {
      if (!controller.signal.aborted) { setError(String(cause)); setLoading(false) }
    })
    return () => controller.abort()
  }, [id])
  useEffect(() => {
    setCompareSamples([])
    if (!compareId || compareId === id) return
    const controller = new AbortController()
    getSamples(compareId, controller.signal).then(data => {
      if (!controller.signal.aborted) setCompareSamples(data)
    }).catch(cause => { if (!controller.signal.aborted) setError(String(cause)) })
    return () => controller.abort()
  }, [compareId, id])

  const drivingSamples = useMemo(() => samples.filter(s => s.IsRaceOn === 1), [samples])
  const points = useMemo(() => timeline(drivingSamples), [drivingSamples])
  const comparison = useMemo(() => compareId === id ? points :
    timeline(compareSamples.filter(s => s.IsRaceOn === 1)), [compareId, id, points, compareSamples])
  const pick = (value: number) => { setPlaying(false); setIndex(value) }
  const anchor = useRef(0)
  const current = useRef(index)
  current.current = index
  useEffect(() => {
    if (!playing || !points.length) return
    anchor.current = performance.now() - points[current.current].time * 1000 / speed
    const timer = setInterval(() => {
      const time = (performance.now() - anchor.current) * speed / 1000
      let next = current.current
      while (next < points.length - 1 && points[next + 1].time <= time) next++
      setIndex(next)
      if (next === points.length - 1) setPlaying(false)
    }, 33)
    return () => clearInterval(timer)
  }, [playing, points, speed])

  const record = async () => {
    setBusy(true); setError('')
    try {
      const endpoint = live?.recording ? 'stop' : 'start'
      await api('/api/' + endpoint, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(setup),
      })
      await refresh()
    } catch (cause) { setError(String(cause)) }
    finally { setBusy(false) }
  }

  const session = sessions.find(s => s.id === id)
  const other = sessions.find(s => s.id === compareId)
  const liveStatus = !connected ? '未接続' : live?.health.stale !== false ? '受信待機' : live.sample?.IsRaceOn !== 1 ? '走行待機' : 'UDP 受信中'

  return <div className="app">
    <aside className="sidebar">
      <div className="brand"><span className="brand-mark">FH6</span><span>Tune Analyzer</span></div>
      <nav aria-label="画面">{pages.map((label, i) => <button key={label} aria-current={i === page ? 'page' : undefined}
        className={i === page ? 'active' : ''} onClick={() => setPage(i)}>{label}</button>)}</nav>
      <div className="sidebar-footer"><span className={'dot ' + (live?.health.stale === false && connected ? 'good' : '')} />{liveStatus}</div>
    </aside>
    <main>
      <header><div><h1>{pages[page]}</h1>
        <div className="subtle">{page === 0 ? (live?.sample?.IsRaceOn === 1 ? '車両 ID ' + live.sample.CarOrdinal : 'ゲームの Data Out または UDP 送信機を待機中') :
          session ? session.metadata.name || 'セッション ' + session.id : '走行解析ワークスペース'}</div></div>
        <button className={live?.recording ? 'danger' : 'primary'} disabled={!connected || busy} onClick={() => void record()}>
          {live?.recording ? '■ 録画停止' : '● 録画開始'}
        </button>
      </header>
      {(error || live?.storageError) && <div role="alert" className="error">{error || '保存エラー ' + live?.storageError}
        {error && <button onClick={() => setError('')}>閉じる</button>}</div>}
      {page === 0 && <Dashboard sample={live?.sample?.IsRaceOn === 1 ? live.sample : undefined} trail={trail} health={live?.health} />}
      {page === 1 && <Panel title="記録済みセッション" wide>
        <div className="toolbar"><label>検索 <input value={filter} onChange={e => setFilter(e.target.value)} placeholder="車種・コース・設定名" /></label>
          <button onClick={() => void refresh()}>更新</button></div>
        <div className="table-wrap"><table><thead><tr>{['日時', 'セッション', '車種', 'コース', '設定', '状態', ''].map((label, n) => <th key={n}>{label}</th>)}</tr></thead>
          <tbody>{sessions.filter(s => JSON.stringify(s.metadata).toLowerCase().includes(filter.toLowerCase())).map(s =>
            <tr key={s.id}><td>{new Date(s.startedMS).toLocaleString('ja-JP')}</td><td>{s.metadata.name || '#' + s.id}</td>
              <td>{s.metadata.car || '—'}</td><td>{s.metadata.track || '—'}</td><td>{s.metadata.tune || '—'}</td>
              <td>{statusLabel(s.status)}</td><td><button onClick={() => { setId(s.id); setPage(2) }}>開く</button>{' '}
              <button onClick={() => { setSetup(s.metadata); setPage(7) }}>設定を再利用</button></td></tr>)}</tbody></table></div>
        {sessions.length === 0 && <p className="subtle">録画を開始するとセッションが表示されます。</p>}
      </Panel>}
      {page >= 2 && page <= 6 && <div className="toolbar session-toolbar">
        <label>セッション <select value={id} onChange={e => setId(Number(e.target.value))}><option value={0}>選択してください</option>
          {sessions.map(s => <option key={s.id} value={s.id}>{s.metadata.name || '走行 ' + s.id}</option>)}</select></label>
        {points.length > 0 && <><button onClick={() => {
          if (!playing && index === points.length - 1) { current.current = 0; setIndex(0) }
          setPlaying(!playing)
        }}>{playing ? '一時停止' : '再生'}</button>
          <select aria-label="再生速度" value={speed} onChange={e => setSpeed(Number(e.target.value))}>
            {[0.25, 0.5, 1, 2, 4].map(v => <option key={v} value={v}>{v} 倍</option>)}</select>
          <input type="range" aria-label="再生位置" min="0" max={points.length - 1} value={index} onChange={e => pick(Number(e.target.value))} />
          <span className="mono">{fmt(points[index]?.time)} / {fmt(points.at(-1)?.time)} 秒</span></>}
        {samples.length > 0 && <button onClick={() => csvDownload(samples, id)}>CSV 保存</button>}
        {loading && <span role="status">読み込み中</span>}
      </div>}
      {page === 2 && <Telemetry points={points} index={index} pick={pick} axis={axis} setAxis={setAxis} />}
      {page === 3 && <Comparison points={points} other={comparison} sessions={sessions} compareId={compareId}
        setCompareId={setCompareId} setup={session?.metadata.setup} otherSetup={other?.metadata.setup} />}
      {page === 4 && <Track samples={id ? drivingSamples : trail} index={id ? index : trail.length - 1} onPick={id ? pick : undefined} />}
      {page === 5 && <Suspension points={points} index={index} pick={pick} />}
      {page === 6 && <Powertrain points={points} setup={session?.metadata.setup} />}
      {page === 7 && <SetupForm values={setup} onChange={setSetup} />}
      {page === 8 && <Panel title="走行データに基づく変更候補" wide>
        <label>セッション <select value={id} onChange={e => setId(Number(e.target.value))}><option value={0}>選択してください</option>
          {sessions.map(s => <option key={s.id} value={s.id}>{s.metadata.name || '走行 ' + s.id}</option>)}</select></label>
        <label className="trial">一項目変更した比較セッション <select value={compareId}
          onChange={e => setCompareId(Number(e.target.value))}><option value={0}>選択なし</option>
          {sessions.filter(s => s.id !== id).map(s => <option key={s.id} value={s.id}>{s.metadata.name || '走行 ' + s.id}</option>)}</select></label>
        <Recommendations points={points} metadata={session?.metadata} comparison={comparison}
          trial={id !== compareId ? other?.metadata : undefined} />
      </Panel>}
      {page === 9 && <div className="grid"><Panel title="接続と保存"><p>既定ポートは UDP 20440、HTTP 8080。変更は起動時に設定ファイルで指定します。</p>
        <p>セッション中の生パケットは SQLite に記録されます。CSV・Parquet・生バイナリの書き出しコマンドは README を参照してください。</p></Panel>
        <Panel title="通信統計"><HealthDetails health={live?.health} /></Panel></div>}
    </main>
  </div>
}
function statusLabel(status: string) {
  return ({ recording: '録画中', completed: '完了', interrupted: '中断', storage_error: '保存エラー', queue_loss: '一部欠落', imported: '移行済み' } as Record<string, string>)[status] ?? status
}

function HealthDetails({ health }: { health?: Health }) {
  return <dl className="details">{[
    ['受信周波数 (Hz)', health?.stale ? '0.0' : fmt(health?.receiveHz)], ['全受信', health?.received],
    ['長さ異常', health?.invalid], ['リング欠落', health?.queueDrops], ['周期ギャップ（推定）', health?.intervalGaps],
    ['時計の不連続', health?.clockResets], ['ソケットエラー', health?.socketErrors],
  ].map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value ?? '—'}</dd></div>)}</dl>
}

function csvDownload(samples: Sample[], id: number) {
  if (!samples.length) return
  const columns = ['Sequence', 'ReceivedMS', ...Object.keys(samples[0]).filter(k => k !== 'Sequence' && k !== 'ReceivedMS')]
  const parts = [columns.join(',') + '\r\n', ...samples.map(sample =>
    columns.map(key => sample[key] ?? '').join(',') + '\r\n')]
  const url = URL.createObjectURL(new Blob(parts, { type: 'text/csv;charset=utf-8' }))
  const link = document.createElement('a')
  link.href = url
  link.download = 'fh6-session-' + id + '.csv'
  link.click()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}

function Dashboard({ sample: s, trail, health }: { sample?: Sample; trail: Sample[]; health?: Health }) {
  const liveSeries = useMemo(() => [{ name: '車速', values: timeline(trail, true).map(({ time, sample }) =>
    [time, scaled(sample.Speed, 3.6)] as [number, number | null]) }], [trail])
  return <div className="grid">
    <section className="metrics wide">
      {[
        ['車速', scaled(s?.Speed, 3.6), 'km/h'], ['エンジン回転数', s?.CurrentEngineRpm, 'rpm'],
        ['エンジン出力', scaled(s?.Power, .001), 'kW'], ['トルク', s?.Torque, 'N·m'], ['ギア', s?.Gear, ''],
      ].map(([label, value, unit]) => <div key={label} className="metric"><span>{label}</span><strong>{fmt(value as number, label === 'ギア' || label === 'エンジン回転数' ? 0 : 1)}</strong><small>{unit}</small></div>)}
    </section>
    <Panel title="車速推移" wide><Chart series={liveSeries} axis="時間 (秒)" yAxis="km/h" /></Panel>
    <Panel title="操作入力">{[['アクセル', s?.Accel, 255], ['ブレーキ', s?.Brake, 255], ['クラッチ', s?.Clutch, 255],
      ['ハンドブレーキ', s?.HandBrake, 255], ['ステアリング', s?.Steer, 127]].map(([name, value, max]) =>
      <div className="input-readout" key={name}><span>{name}</span><meter min={name === 'ステアリング' ? -100 : 0} max={100}
        value={scaled(value as number | null, 100 / (max as number)) ?? 0} /><b>{fmt(scaled(value as number | null, 100 / (max as number)), 0)}%</b></div>)}</Panel>
    <Panel title="車体挙動"><dl className="details">{[
      ['横 / 前後加速度 (G)', [s?.AccelerationX, s?.AccelerationZ].map(v => fmt(scaled(v, 1 / gravity), 2)).join(' / ')],
      ['ヨー / ピッチ / ロール (°)', [s?.Yaw, s?.Pitch, s?.Roll].map(v => fmt(scaled(v, 180 / Math.PI))).join(' / ')],
      ['ヨー / ピッチ / ロール角速度 (rad/s)', [s?.AngularVelocityY, s?.AngularVelocityX, s?.AngularVelocityZ].map(v => fmt(v, 2)).join(' / ')],
    ].map(([name, value]) => <div key={name}><dt>{name}</dt><dd>{value}</dd></div>)}</dl></Panel>
    <Panel title="タイヤ・サスペンション"><table><thead><tr><th>輪</th><th>温度*</th><th>複合スリップ</th><th>変位 (mm)</th></tr></thead><tbody>
      {wheels.map((wheel, i) => <tr key={wheel}><th>{wheelLabels[i]}</th><td>{fmt(s?.['TireTemp' + wheel])}</td>
        <td>{fmt(s?.['TireCombinedSlip' + wheel], 2)}</td><td>{fmt(scaled(s?.['SuspensionTravelMeters' + wheel], 1000))}</td></tr>)}</tbody></table>
      <small>* 公式仕様に温度単位の記載なし</small></Panel>
    <Panel title="通信状態"><HealthDetails health={health} /></Panel>
  </div>
}

type Axis = 'time' | 'distance'
const coordinate = (p: Point, axis: Axis) => axis === 'time' ? p.time : p.sample.DistanceTraveled
type Channel = [string, (p: Point, index: number) => number | null]
const channel = (label: string, field: string, factor = 1): Channel => [label, p => scaled(p.sample[field], factor)]

function traces(points: Point[], axis: Axis, channels: Channel[]): Series[] {
  const reduced = thin(points).filter(({ item }) => coordinate(item, axis) != null)
  return channels.map(([name, get]) => ({
    name, values: reduced.flatMap(({ item, index }, displayIndex) => {
      const x = coordinate(item, axis)!
      const row: [number, number | null, number?] = [x, get(item, index), index]
      return displayIndex && reduced[displayIndex - 1].item.segment !== item.segment ? [[x, null], row] : [row]
    }),
  }))
}

function TimeChart({ points, channels, index, pick, axis = 'time' }: {
  points: Point[]; channels: Channel[]; index: number; pick: (i: number) => void; axis?: Axis
}) {
  const series = useMemo(() => traces(points, axis, channels), [points, axis, channels])
  return <Chart series={series} axis={axis === 'time' ? '時間 (秒)' : '走行距離 (m)'}
    cursor={points[index] ? coordinate(points[index], axis) ?? undefined : undefined}
    onPick={pick} onAxisPick={value => {
      let best = 0, distance = Infinity
      for (const [i, p] of points.entries()) {
        const x = coordinate(p, axis)
        if (x == null || Math.abs(x - value) >= distance) continue
        distance = Math.abs(x - value); best = i
      }
      if (distance < Infinity) pick(best)
    }} />
}

function Telemetry({ points, index, pick, axis, setAxis }: {
  points: Point[]; index: number; pick: (i: number) => void; axis: Axis; setAxis: (axis: Axis) => void
}) {
  const s = points[index]?.sample
  const turns = useMemo(() => corners(points), [points])
  const track = useMemo(() => points.map(p => p.sample), [points])
  const stats = useMemo(() => ({
    speed: scaled(peak(points, 'Speed'), 3.6), lateral: scaled(peak(points, 'AccelerationX', true), 1 / gravity),
    acceleration: scaled(peak(points, 'AccelerationZ'), 1 / gravity),
    braking: points.reduce<number | null>((max, p) => {
      const g = scaled(p.sample.AccelerationZ, -1 / gravity)
      return g == null ? max : max == null ? g : Math.max(max, g)
    }, null),
  }), [points])
  const gg = useMemo<Series[]>(() => [{ name: 'G-G', values: thin(points).flatMap(({ item: { sample }, index: i }) =>
    sample.AccelerationX == null || sample.AccelerationZ == null ? [] :
      [[sample.AccelerationX / gravity, sample.AccelerationZ / gravity, i]]) }], [points])
  return <div className="grid">
    <Panel title="速度と操作入力" wide><div className="toolbar"><label>横軸 <select value={axis} onChange={e => setAxis(e.target.value as Axis)}>
      <option value="time">時間</option><option value="distance">走行距離</option></select></label>
      <span>カーソル {fmt(s?.Speed == null ? null : s.Speed * 3.6)} km/h</span></div>
      <TimeChart points={points} axis={axis} index={index} pick={pick} channels={[channel('車速 (km/h)', 'Speed', 3.6),
        channel('アクセル (%)', 'Accel', 100 / 255), channel('ブレーキ (%)', 'Brake', 100 / 255)]} /></Panel>
    <Panel title="車体横滑り角・ヨーレート"><TimeChart points={points} axis={axis} index={index} pick={pick}
      channels={[[ '横滑り角 (°)', p => sideslip(p.sample) ], channel('ヨーレート (°/s)', 'AngularVelocityY', 180 / Math.PI)]} /></Panel>
    <Panel title="G-G ダイアグラム"><Chart series={gg} axis="横加速度 (G)" yAxis="前後加速度 (G)" scatter onPick={pick} /></Panel>
    <Panel title="前後輪のグリップ傾向"><TimeChart points={points} axis={axis} index={index} pick={pick}
      channels={[[ '前輪 平均絶対複合スリップ', p => axleSlip(p.sample, 0) ], ['後輪 平均絶対複合スリップ', p => axleSlip(p.sample, 2)]]} />
      <p className="subtle">旋回中の前輪偏りはアンダーステア、後輪偏りはオーバーステアの参考指標です。実舵角とタイヤ荷重は未計測です。</p></Panel>
    <Panel title="加速・制動・旋回のピーク"><dl className="details">{[
      ['最高車速 (km/h)', stats.speed], ['最大横加速度 (G)', stats.lateral],
      ['最大前方加速度 (G)', stats.acceleration], ['最大減速度 (G)', stats.braking],
    ].map(([name, value]) => <div key={name}><dt>{name}</dt><dd>{fmt(value as number, 2)}</dd></div>)}</dl>
      <h3>グリップ喪失の観測時間率</h3><div className="chips">{wheels.map((w, i) =>
        <span key={w}>{wheelLabels[i]} {fmt(scaled(durationRate(points, p => p['TireCombinedSlip' + w] == null ? null :
          Number(Math.abs(p['TireCombinedSlip' + w]!) > 1), 1), 100))}%</span>)}</div></Panel>
    <Panel title="旋回区間" wide><div className="table-wrap"><table><thead><tr><th>時刻 (秒)</th><th>方向</th><th>最低速 (km/h)</th>
      <th>最大横 G</th></tr></thead><tbody>{turns.map(turn => <tr key={turn.start.time}>
        <td><button onClick={() => pick(points.indexOf(turn.start))}>{fmt(turn.start.time)}–{fmt(turn.end.time)}</button></td>
        <td>{turn.direction > 0 ? '右' : '左'}</td><td>{fmt(turn.minimumSpeed * 3.6)}</td><td>{fmt(turn.peakG, 2)}</td></tr>)}</tbody></table></div>
      {!turns.length && <p className="subtle">検出条件を満たす旋回区間がありません。</p>}</Panel>
    <Track samples={track} index={index} onPick={pick} />
  </div>
}

const metrics = {
  speed: (s: Sample) => scaled(s.Speed, 3.6),
  g: (s: Sample) => s.AccelerationX == null ? null : Math.abs(s.AccelerationX) / gravity,
  slip: (s: Sample) => {
    const front = axleSlip(s, 0), rear = axleSlip(s, 2)
    return front == null || rear == null ? null : Math.max(front, rear)
  },
}
function Track({ samples, index, onPick }: { samples: Sample[]; index: number; onPick?: (i: number) => void }) {
  const [view, setView] = useState('2D')
  const [metric, setMetric] = useState<keyof typeof metrics>('speed')
  const selected = samples[index]
  const path = useMemo(() => {
    const dense = thin(samples).flatMap(({ item, index }) => {
      const p = position(item)
      return p ? [{ p, v: metrics[metric](item), index }] : []
    })
    const usable = dense.flatMap(({ v }) => v == null ? [] : [v])
    const min = usable.length ? Math.min(...usable) : 0
    const max = usable.length ? Math.max(...usable) : 0
    const groups: Series[] = Array.from({ length: 5 }, (_, i) => ({
      name: fmt(min + (max - min) * i / 5) + '〜' + fmt(min + (max - min) * (i + 1) / 5),
      color: ['#577af3', '#25b0ec', '#47e1bf', '#ffca62', '#ff736c'][i], values: [],
    }))
    const unknown: Series = { name: '欠測', values: [], color: colors[5] }
    for (const { p, v, index } of dense) {
      const group = v == null ? unknown : groups[Math.min(4, Math.floor((v - min) * 5 / Math.max(max - min, 1e-9)))]
      group.values.push([p.x, p.z, index])
    }
    return [...groups, unknown].filter(group => group.values.length)
  }, [samples, metric])
  const marker = selected && position(selected)
  const withSelection = marker ? [...path, { name: '選択位置', color: 'white', values: [[marker.x, marker.z, index] as [number, number, number]] }] : path
  return <Panel title="走行軌跡" wide><div className="toolbar">
    <select aria-label="表示次元" value={view} onChange={e => setView(e.target.value)}><option>2D</option><option>3D</option></select>
    <label>色分け <select value={metric} onChange={e => setMetric(e.target.value as keyof typeof metrics)}>
      <option value="speed">速度 (km/h)</option><option value="g">横 G の絶対値</option><option value="slip">複合スリップ</option></select></label></div>
    {view === '2D' ? <Chart series={withSelection} axis="ワールド X (m)" yAxis="ワールド Z (m)" scatter onPick={onPick} /> :
      <Suspense fallback={<p className="subtle">3D 表示を読み込み中</p>}><Track3D samples={samples} metric={metrics[metric]} selected={selected} /></Suspense>}
  </Panel>
}

function Suspension({ points, index, pick }: { points: Point[]; index: number; pick: (i: number) => void }) {
  const [wheel, setWheel] = useState<string>(wheels[0])
  const [kind, setKind] = useState<'psd' | 'amplitude'>('psd')
  const result = useMemo(() => spectrum(points, 'SuspensionTravelMeters' + wheel), [points, wheel])
  return <div className="grid">
    <Panel title="4 輪サスペンション変位" wide><TimeChart points={points} index={index} pick={pick}
      channels={wheels.map((w, i) => channel(wheelLabels[i] + ' (mm)', 'SuspensionTravelMeters' + w, 1000))} /></Panel>
    <Panel title="サスペンション変位速度"><TimeChart points={points} index={index} pick={pick}
      channels={wheels.map((w, i) => [wheelLabels[i] + ' (mm/s)', (_, k) => scaled(suspensionVelocity(points, k, w), 1000)])} />
      <p className="subtle">圧縮限界付近（正規化変位 0.95 以上）の観測時間率</p>
      <div className="chips">{wheels.map((w, i) => <span key={w}>{wheelLabels[i]} {fmt(scaled(durationRate(points,
        p => p['NormalizedSuspensionTravel' + w], 0.95), 100))}%</span>)}</div></Panel>
    <Panel title="サスペンション周波数解析"><div className="toolbar"><select aria-label="周波数解析する輪" value={wheel}
      onChange={e => setWheel(e.target.value)}>{wheels.map((w, i) => <option key={w} value={w}>{wheelLabels[i]}</option>)}</select>
      <select aria-label="周波数解析指標" value={kind} onChange={e => setKind(e.target.value as typeof kind)}>
        <option value="psd">PSD</option><option value="amplitude">FFT 振幅</option></select></div>
      <Chart axis="周波数 (Hz)" yAxis={kind === 'psd' ? 'mm²/Hz' : 'mm'} series={[{ name: kind === 'psd' ? 'PSD' : '平均 FFT 振幅',
        values: result.map(r => [r.hz, r[kind] * (kind === 'psd' ? 1e6 : 1e3)]) }]} />
      {!result.length && <p className="subtle">3.2 秒以上連続した有効データが必要です。</p>}</Panel>
  </div>
}

function Powertrain({ points, setup }: { points: Point[]; setup?: Setup }) {
  const curve = useMemo(() => engineCurve(points), [points])
  const ratios = (setup?.gears ?? '').split(',').map(s => Number(s.trim())).filter(v => v > 0 && Number.isFinite(v))
  const shifts = shiftPoints(curve, ratios)
  return <div className="grid"><Panel title="全開域の出力・トルク曲線" wide><Chart axis="エンジン回転数 (rpm)" series={[
    { name: '出力 (kW)', values: curve.map(p => [p.rpm, p.power]) },
    { name: 'トルク (N·m)', values: curve.map(p => [p.rpm, p.torque]) },
  ]} /><p className="subtle">アクセル 95% 相当以上の測定点を 250 rpm 幅で集計。</p></Panel>
    <Panel title="隣接ギアの駆動力推定"><dl className="details">{shifts.map(s => <div key={s.gear}>
      <dt>{s.gear} → {s.gear + 1} 速</dt><dd>{s.rpm == null ? '交点の観測なし' : fmt(s.rpm, 0) + ' rpm'}</dd></div>)}</dl>
      {!shifts.length && <p>記録時に隣接ギアの比率を登録してください。</p>}</Panel></div>
}

function lapOptions(points: Point[]) {
  return [...new Set(points.flatMap(p => p.sample.LapNumber == null ? [] : [p.sample.LapNumber]))]
}
function lap(points: Point[], number: string) {
  return number === '' ? points : points.filter(p => p.sample.LapNumber === Number(number))
}
const elapsed = (points: Point[]) => points.length > 1 ? points.at(-1)!.time - points[0].time : null

function Comparison({ points, other, sessions, compareId, setCompareId, setup, otherSetup }: {
  points: Point[]; other: Point[]; sessions: Session[]; compareId: number; setCompareId: (id: number) => void;
  setup?: Setup; otherSetup?: Setup
}) {
  const [first, setFirst] = useState('')
  const [second, setSecond] = useState('')
  const reference = useMemo(() => lap(points, first), [points, first])
  const drive = useMemo(() => lap(other, second), [other, second])
  const matches = useMemo(() => matchTrack(reference, drive), [reference, drive])
  useEffect(() => { setFirst('') }, [points])
  useEffect(() => { setSecond('') }, [other])
  const data = thin(matches).map(x => x.item)
  const terminal = data.at(-1)
  const reportedLap = (full: Point[], selection: string) => {
    if (selection === '') return null
    const following = full.find(p => p.sample.LapNumber === Number(selection) + 1)?.sample.LastLap
    return following != null && following > 0 ? following : null
  }
  const base = reportedLap(points, first), next = reportedLap(other, second)
  const sectors = useMemo(() => sectorDeltas(matches), [matches])
  const changes = fields.filter(([key]) => (setup?.[key] ?? '') !== (otherSetup?.[key] ?? ''))
  const brakes = useMemo(() => {
    const starts = []
    for (const [i, p] of matches.entries()) {
      const previous = matches[i - 1]
      if (!previous) continue
      const a = p.point.sample.Brake, b = previous.point.sample.Brake
      if (a != null && b != null && a > 51 && b <= 51) starts.push({ distance: p.distance, name: '比較側', time: p.point.time })
    }
    const origin = reference[0]?.time ?? 0
    const referenceProjection = matchTrack(reference, reference)
    for (const [i, p] of referenceProjection.entries()) {
      const previous = referenceProjection[i - 1]
      const a = p.point.sample.Brake, b = previous?.point.sample.Brake
      if (a != null && b != null && a > 51 && b <= 51) starts.push({ distance: p.distance, name: '基準側', time: p.point.time - origin })
    }
    return starts
  }, [matches, reference])
  return <div className="grid">
    <Panel title="位置座標で走行を比較" wide><div className="toolbar">
      <label>比較セッション <select value={compareId} onChange={e => setCompareId(Number(e.target.value))}>
        <option value={0}>選択してください</option>{sessions.map(s => <option key={s.id} value={s.id}>{s.metadata.name || '走行 ' + s.id}</option>)}</select></label>
      <label>基準ラップ <select value={first} onChange={e => setFirst(e.target.value)}><option value="">全体</option>
        {lapOptions(points).map(n => <option key={n} value={n}>{n + 1}</option>)}</select></label>
      <label>比較ラップ <select value={second} onChange={e => setSecond(e.target.value)}><option value="">全体</option>
        {lapOptions(other).map(n => <option key={n} value={n}>{n + 1}</option>)}</select></label></div>
      <div className="chips"><span>照合 {matches.length} / {drive.length} 点</span>
        <span>照合終端の差 {fmt(terminal?.deltaTime, 3)} 秒</span>
        <span>ラップタイム差 {fmt(base != null && next != null ? next - base : null, 3)} 秒</span>
        <span>記録範囲 {fmt(elapsed(reference), 1)} / {fmt(elapsed(drive), 1)} 秒</span>
        <span>時間改善率 {fmt(base && next != null ? (base - next) / base * 100 : null, 2)}%</span></div>
      <Chart axis="基準走行ラインに沿った距離 (m)" series={[
        { name: '区間累積タイム差 (秒)', values: data.map(p => [p.distance, p.deltaTime]) },
        { name: '車速差 (km/h)', values: data.map(p => [p.distance, p.deltaSpeed]) },
      ]} /></Panel>
    <Panel title="スリップ・変位差"><Chart axis="基準距離 (m)" series={wheels.flatMap((w, i) => [
      { name: wheelLabels[i] + ' スリップ差', values: data.map(p => [p.distance, difference(p.point.sample, p.reference.sample, 'TireCombinedSlip' + w)]) } as Series,
      { name: wheelLabels[i] + ' 変位差 (mm)', values: data.map(p => [p.distance, scaled(difference(p.point.sample, p.reference.sample, 'SuspensionTravelMeters' + w), 1000)]) } as Series,
    ])} /></Panel>
    <Panel title="制動開始点"><div className="table-wrap"><table><thead><tr><th>走行</th><th>基準距離 (m)</th></tr></thead>
      <tbody>{brakes.map((b, i) => <tr key={i}><td>{b.name}</td><td>{fmt(b.distance)}</td></tr>)}</tbody></table></div></Panel>
    <Panel title="位置照合区間のタイム差" wide><div className="table-wrap"><table><thead><tr>
      <th>基準距離 (m)</th><th>基準 (秒)</th><th>比較 (秒)</th><th>差 (秒)</th><th>改善率 (%)</th>
    </tr></thead><tbody>{sectors.map(s => <tr key={s.startDistance}><td>{s.startDistance}–{s.endDistance}</td>
      <td>{fmt(s.reference, 3)}</td><td>{fmt(s.drive, 3)}</td><td>{fmt(s.drive - s.reference, 3)}</td>
      <td>{fmt((s.reference - s.drive) / s.reference * 100, 2)}</td></tr>)}</tbody></table></div></Panel>
    <Panel title="チューニング差分" wide><table><thead><tr><th>調整項目</th><th>基準</th><th>比較側</th></tr></thead><tbody>
      {changes.map(([key, label]) => <tr key={key}><th>{label}</th><td>{setup?.[key] || '—'}</td><td>{otherSetup?.[key] || '—'}</td></tr>)}
    </tbody></table>{!changes.length && <p className="subtle">登録された変更点はありません。</p>}</Panel>
  </div>
}
function difference(a: Sample, b: Sample, field: string) {
  return a[field] == null || b[field] == null ? null : a[field]! - b[field]!
}

function SetupForm({ values, onChange }: { values: Metadata; onChange: (values: Metadata) => void }) {
  return <Panel title="次の録画に保存するチューニング設定" wide>
    <p className="subtle">車両・装着パーツごとに調整できる項目だけ入力してください。空欄は未登録として扱います。</p>
    <div className="setup-grid">
      {([['name', 'セッション名'], ['car', '車種'], ['track', 'コース'], ['tune', 'チューニング名']] as const).map(([key, label]) =>
        <label key={key}>{label}<input maxLength={150} value={values[key] ?? ''} onChange={e => onChange({ ...values, [key]: e.target.value })} /></label>)}
      <label>駆動方式<select value={values.drivetrain ?? ''} onChange={e => {
        const drivetrain = e.target.value
        const setup = { ...values.setup }
        if (drivetrain === 'RWD') { delete setup.diffFrontAccel; delete setup.diffFrontDecel }
        if (drivetrain === 'FWD') { delete setup.diffRearAccel; delete setup.diffRearDecel }
        if (drivetrain === 'RWD' || drivetrain === 'FWD') delete setup.diffCenter
        onChange({ ...values, drivetrain, setup })
      }}>
        <option value="">未指定</option><option>FWD</option><option>RWD</option><option>AWD</option></select></label>
      {fields.filter(([key]) => !(values.drivetrain === 'FWD' && (key.startsWith('diffRear') || key === 'diffCenter')) &&
        !(values.drivetrain === 'RWD' && (key.startsWith('diffFront') || key === 'diffCenter'))).map(([key, label]) =>
        <label key={key}>{label}<input type={key === 'gears' ? 'text' : 'number'} step="any" value={values.setup?.[key] ?? ''}
          onChange={e => onChange({ ...values, setup: { ...values.setup, [key]: e.target.value } })} /></label>)}
    </div>
  </Panel>
}

function Recommendations({ points, metadata, comparison, trial }: {
  points: Point[]; metadata?: Metadata; comparison: Point[]; trial?: Metadata
}) {
  const candidates = useMemo(() => {
    const list = recommendations(points, metadata?.setup)
    const tested = trialRecommendation(points, comparison, metadata, trial)
    return tested ? [...list, tested] : list
  }, [points, metadata, comparison, trial])
  return <>
    <p className="subtle">候補を比較するときは、一項目ずつ変更し、同じコース区間と走行条件で測定してください。</p>
    {candidates.length === 0 && <p>このセッションで提案の根拠となる観測量または登録設定が不足しています。</p>}
    <details className="recommendation"><summary>追加の比較計測が必要な設定</summary>
      <dl className="details">
        <div><dt>タイヤ空気圧</dt><dd>冷間・温間の実圧と、圧力だけを変更した比較走行が必要。</dd></div>
        <div><dt>バンプ・リバウンド減衰</dt><dd>同一区間の入力条件と減衰だけを変更した変位応答の比較が必要。</dd></div>
        <div><dt>デファレンシャル</dt><dd>駆動軸、制御介入、路面条件を確認し、加速側・減速側を別々に比較。</dd></div>
        <div><dt>エアロ設定</dt><dd>同条件の高速区間で設定差による横 G、スリップ、直線速度の再現性を確認。</dd></div>
      </dl>
    </details>
    {candidates.map(item => <article className="recommendation" key={item.problem}>
      <h3>{item.problem}</h3><dl className="details">{[
        ['テレメトリ', item.evidence], ['発生区間', item.section], ['変更方向', item.direction],
        ['期待効果', item.effect], ['副作用', item.tradeoff], ['信頼度', item.confidence],
      ].map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
    </article>)}
  </>
}

createRoot(document.getElementById('root')!).render(<App />)
