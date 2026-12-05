import { useEffect, useRef } from 'react'
import * as echarts from 'echarts/core'
import { LineChart, ScatterChart } from 'echarts/charts'
import { GridComponent, LegendComponent, TooltipComponent, DataZoomComponent, MarkLineComponent } from 'echarts/components'
import { CanvasRenderer } from 'echarts/renderers'
import type { EChartsCoreOption } from 'echarts/core'

echarts.use([LineChart, ScatterChart, GridComponent, LegendComponent, TooltipComponent, DataZoomComponent, MarkLineComponent, CanvasRenderer])
export const colors = ['#58e0dc', '#ffac67', '#9d9aff', '#e585b1', '#a4e772', '#5daaff']

export type Series = { name: string; values: [number, number | null, number?][]; color?: string }

export function Chart({ series, axis, yAxis, cursor, scatter = false, onPick, onAxisPick }: {
  series: Series[]
  axis: string
  yAxis?: string
  cursor?: number
  scatter?: boolean
  onPick?: (index: number) => void
  onAxisPick?: (x: number) => void
}) {
  const node = useRef<HTMLDivElement>(null)
  const instance = useRef<echarts.EChartsType | null>(null)
  const pick = useRef(onPick)
  const axisPick = useRef(onAxisPick)
  useEffect(() => { pick.current = onPick; axisPick.current = onAxisPick }, [onPick, onAxisPick])
  useEffect(() => {
    const element = node.current!
    const chart = echarts.init(element, 'dark')
    instance.current = chart
    const resize = new ResizeObserver(() => chart.resize())
    resize.observe(element)
    chart.on('click', ({ data }: { data?: unknown }) => {
      if (Array.isArray(data) && typeof data[2] === 'number') pick.current?.(data[2])
    })
    chart.getZr().on('click', ({ offsetX, offsetY }) => {
      if (axisPick.current && chart.containPixel({ gridIndex: 0 }, [offsetX, offsetY])) {
        const coordinates = chart.convertFromPixel({ gridIndex: 0 }, [offsetX, offsetY])
        axisPick.current(coordinates[0])
      }
    })
    return () => { resize.disconnect(); chart.dispose(); instance.current = null }
  }, [])
  useEffect(() => {
    const options: EChartsCoreOption = {
      animation: false, backgroundColor: 'transparent', color: colors,
      grid: { left: 70, right: 28, top: 39, bottom: 48 },
      legend: { type: 'scroll', textStyle: { color: '#c0cbd6' } },
      tooltip: { trigger: scatter ? 'item' : 'axis', confine: true, valueFormatter: (v: unknown) => typeof v === 'number' ? v.toFixed(3) : '—' },
      xAxis: { type: 'value', name: axis, nameLocation: 'middle', nameGap: 27, scale: true },
      yAxis: { type: 'value', name: yAxis, scale: true, splitLine: { lineStyle: { color: '#24313b' } } },
      dataZoom: [{ type: 'inside', zoomOnMouseWheel: 'ctrl', moveOnMouseMove: 'shift' }],
      series: series.map((line, i) => ({
        type: scatter ? 'scatter' : 'line', name: line.name, data: line.values, encode: { x: 0, y: 1, tooltip: [0, 1] },
        symbolSize: scatter ? 4 : 5, showSymbol: false, connectNulls: false, lineStyle: { width: 1.7 },
        itemStyle: line.color ? { color: line.color } : undefined,
        markLine: i === 0 && cursor !== undefined ? {
          silent: true, symbol: 'none', label: { show: false }, lineStyle: { color: '#f4f7fb' }, data: [{ xAxis: cursor }],
        } : { data: [] },
      })),
    }
    instance.current?.setOption(options, { replaceMerge: ['series'] })
  }, [series, axis, yAxis, cursor, scatter])
  return <div className="chart" ref={node} />
}

export function thin<T>(items: T[], limit = 2400): { item: T; index: number }[] {
  if (items.length <= limit) return items.map((item, index) => ({ item, index }))
  return Array.from({ length: limit }, (_, i) => {
    const index = Math.round(i * (items.length - 1) / (limit - 1))
    return { item: items[index], index }
  })
}
