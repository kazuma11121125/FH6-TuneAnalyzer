import { useEffect, useRef } from 'react'
import * as THREE from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { position, type Sample } from './analysis'
import { thin } from './components'

export default function Track3D({ samples, metric, selected }: {
  samples: Sample[]; metric: (sample: Sample) => number | null; selected?: Sample
}) {
  const node = useRef<HTMLDivElement>(null)
  const [unsupported] = useWebGL()
  const currentSelection = useRef(selected)
  const updateMarker = useRef<(sample?: Sample) => void>(() => {})
  useEffect(() => {
    currentSelection.current = selected
    updateMarker.current(selected)
  }, [selected])
  useEffect(() => {
    const element = node.current
    if (!element || unsupported) return
    const usable = thin(samples, 3500).flatMap(({ item }) => {
      const p = position(item)
      return p ? [{ p, value: metric(item) }] : []
    })
    if (usable.length < 2) return
    let renderer: THREE.WebGLRenderer
    try { renderer = new THREE.WebGLRenderer({ antialias: true }) }
    catch { return }
    renderer.setPixelRatio(Math.min(devicePixelRatio, 2))
    element.append(renderer.domElement)
    const scene = new THREE.Scene()
    scene.background = new THREE.Color('#111b26')
    const vectors = usable.map(({ p }) => new THREE.Vector3(p.x, p.y, p.z))
    const box = new THREE.Box3().setFromPoints(vectors)
    const center = box.getCenter(new THREE.Vector3())
    const diameter = Math.max(10, box.getSize(new THREE.Vector3()).length())
    const camera = new THREE.PerspectiveCamera(45, 1, diameter / 1000, diameter * 12)
    camera.position.set(diameter * 0.65, diameter * 0.74, diameter * 0.65)
    for (const v of vectors) v.sub(center)
    const low = Math.min(...usable.map(({ value }) => value ?? Infinity))
    const high = Math.max(...usable.map(({ value }) => value ?? -Infinity))
    const shades = usable.flatMap(({ value }) => value == null ? [0.35, 0.4, 0.45] :
      new THREE.Color().setHSL(0.65 * (1 - (value - low) / Math.max(0.0001, high - low)), 0.9, 0.57).toArray())
    const path = new THREE.BufferGeometry().setFromPoints(vectors)
    path.setAttribute('color', new THREE.Float32BufferAttribute(shades, 3))
    const material = new THREE.LineBasicMaterial({ vertexColors: true })
    scene.add(new THREE.Line(path, material))
    const marker = new THREE.Mesh(new THREE.SphereGeometry(diameter / 65), new THREE.MeshBasicMaterial({ color: '#ffffff' }))
    scene.add(marker)
    const controls = new OrbitControls(camera, renderer.domElement)
    controls.maxDistance = diameter * 5
    const render = () => renderer.render(scene, camera)
    updateMarker.current = (sample?: Sample) => {
      const p = sample ? position(sample) : null
      marker.visible = p !== null
      if (p) marker.position.set(p.x, p.y, p.z).sub(center)
      render()
    }
    updateMarker.current(currentSelection.current)
    const resize = new ResizeObserver(() => {
      camera.aspect = element.clientWidth / Math.max(1, element.clientHeight)
      camera.updateProjectionMatrix()
      renderer.setSize(element.clientWidth, element.clientHeight)
      render()
    })
    resize.observe(element)
    controls.addEventListener('change', render)
    return () => {
      updateMarker.current = () => {}
      resize.disconnect(); controls.dispose(); path.dispose(); material.dispose()
      marker.geometry.dispose(); marker.material.dispose(); renderer.dispose(); renderer.domElement.remove()
    }
  }, [samples, metric, unsupported])
  return <div ref={node} className="track3d">{unsupported ? '3D 表示には WebGL 2 が必要です。' : samples.length < 2 ? '走行座標を受信すると軌跡を表示します。' : null}</div>
}

function useWebGL() {
  const unsupported = useRef<boolean | undefined>(undefined)
  if (unsupported.current === undefined) {
    const context = document.createElement('canvas').getContext('webgl2')
    unsupported.current = !context
    context?.getExtension('WEBGL_lose_context')?.loseContext()
  }
  return [unsupported.current] as const
}
