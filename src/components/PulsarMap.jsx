// Mapa da tela PULSAR: só o que entra na comparação — base GOA, paciente,
// hospital de referência e o polo de onde sai a ambulância. Aéreo em ciano
// tracejado (linha reta, como o cálculo), terrestre em laranja pela rota real.
// Cada caminho leva o próprio tempo escrito em cima; a "corrida" anima os dois
// veículos na mesma escala de tempo, para ver quem entrega antes.
import { useEffect, useRef } from 'react'
import L from 'leaflet'
import 'leaflet/dist/leaflet.css'
import { posicaoEm } from '../lib/pulsar.js'
import { fmtMin, haversineKm, minDistToLineM } from '../lib/geo.js'
import { HOSPITAIS_REF } from '../lib/referencias.js'
import { desenharAneis, refIcon, refTooltip, vigiarZoom } from '../lib/mapa-ref.js'

const ESRI_DARK = 'https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}'
const ESRI_LABELS = 'https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Reference/MapServer/tile/{z}/{y}/{x}'
const ESRI_ATTR = 'Esri, HERE, Garmin, &copy; OpenStreetMap'

const heliSvg = (s = 18) =>
  `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 5h13"/><path d="M9.5 5v3"/><path d="M6 11.5c0-2 1.6-3.5 3.5-3.5h3c2.5 0 4.5 2 4.5 4.5v1a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2v-2z"/><path d="M17 12h3.2a1 1 0 0 0 .9-1.4L20 8"/><path d="M8 18.5h8"/><path d="M10 15.5v3M14 15.5v3"/></svg>`
const ambSvg = (s = 16) =>
  `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2.5 7.5h11v9h-11z"/><path d="M13.5 10h3.6l3 3v3.5h-6.6"/><circle cx="6.5" cy="17.5" r="1.6"/><circle cx="16.5" cy="17.5" r="1.6"/><path d="M7.5 10v3M6 11.5h3"/></svg>`
const crossSvg =
  '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.4" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>'

const icone = (html, size) => L.divIcon({ className: 'mk', html, iconSize: [size, size], iconAnchor: [size / 2, size / 2] })
const baseIcon = () => icone(`<div class="mk-base">${heliSvg()}</div>`, 34)
const poloIcon = () => icone(`<div class="pz-polo">${ambSvg()}</div>`, 28)
const hospIcon = (heli) => icone(`<div class="mk-hosp ${heli ? 'heli' : 'noheli'} sel">${crossSvg}${heli ? '<span class="hbadge">H</span>' : ''}</div>`, 26)
const originIcon = () => icone('<div class="mk-origin">▲</div>', 24)
const sceneIcon = () => icone('<div class="mk-scene"><span class="ring"></span><span class="core"></span></div>', 34)
const runnerIcon = (kind) => icone(`<div class="pz-runner ${kind}">${kind === 'air' ? heliSvg(16) : ambSvg(15)}</div>`, 30)
const tagIcon = (kind, text) =>
  L.divIcon({ className: 'mk', html: `<div class="pz-tag ${kind}">${text}</div>`, iconSize: null, iconAnchor: [0, 0] })

// nome vindo do OpenStreetMap (hospital buscado) entra em tooltip HTML
const esc = (t) => String(t ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])
const meioReta = (a, b) => [(a.lat + b.lat) / 2, (a.lon + b.lon) / 2]

// rótulo do terrestre: entre pontos a 1/4, 1/2 e 3/4 de cada trecho de
// estrada, o mais longe da linha aérea, do rótulo do aéreo e dos marcadores
// (paciente, hospital, polo) — quando a ambulância faz o mesmo corredor da
// aeronave os dois não se tapam, e o rótulo não cobre o paciente
function lugarDoRotulo(trechos, aereo, marcadores = []) {
  const linha = aereo.map((p) => ({ lat: p.lat, lon: p.lon }))
  const rotAir = meioReta(aereo[0], aereo[1])
  const evitar = [{ lat: rotAir[0], lon: rotAir[1] }, ...marcadores.filter(Boolean)]
  let melhor = null
  let dMelhor = -1
  for (const g of trechos) {
    for (const f of [0.25, 0.5, 0.75]) {
      const c = g[Math.min(g.length - 1, Math.floor(g.length * f))]
      const p = { lat: c[0], lon: c[1] }
      const d = Math.min(minDistToLineM(p, linha), ...evitar.map((q) => haversineKm(p, q) * 1000))
      if (d > dMelhor) { dMelhor = d; melhor = c }
    }
  }
  return melhor
}

const DURACAO_CORRIDA_MS = 6000

export default function PulsarMap({ base, origem = null, scene, hospital, polo, rotaPolo, rotaHosp, mission, corrida, onMapClick }) {
  const divRef = useRef(null)
  const mapRef = useRef(null)
  const layRef = useRef(null)
  const runRef = useRef(null)
  const clockRef = useRef(null)
  const fitRef = useRef('')
  const clickRef = useRef(onMapClick)
  clickRef.current = onMapClick

  useEffect(() => {
    const m = L.map(divRef.current, { zoomControl: true, rotateControl: false, attributionControl: true })
      .setView([-12.6, -41.5], 6)
    L.tileLayer(ESRI_DARK, { maxZoom: 18, maxNativeZoom: 16, attribution: ESRI_ATTR }).addTo(m)
    // nomes das cidades: camada transparente. No zoom o Leaflet mantém o nível
    // anterior ampliado até o novo carregar — no mapa base isso fica escondido,
    // nos nomes vira um "Salvador" gigante e borrado. Some no zoom e volta
    // quando o nível novo carregou (e o velho foi descartado, 250 ms depois).
    const nomes = L.tileLayer(ESRI_LABELS, { maxZoom: 18, maxNativeZoom: 16, className: 'pz-nomes' }).addTo(m)
    let volta = null
    m.on('zoomstart', () => { clearTimeout(volta); nomes.setOpacity(0); volta = setTimeout(() => nomes.setOpacity(1), 5000) })
    nomes.on('load', () => { clearTimeout(volta); volta = setTimeout(() => nomes.setOpacity(1), 320) })
    m.on('click', (e) => clickRef.current && clickRef.current(e.latlng.lat, e.latlng.lng))
    layRef.current = L.layerGroup().addTo(m)
    runRef.current = L.layerGroup().addTo(m)
    vigiarZoom(m)
    mapRef.current = m
    // o mapa nasce dentro de uma tela que ainda está montando: confere o tamanho
    const t = setTimeout(() => m.invalidateSize(), 120)
    return () => {
      clearTimeout(t); clearTimeout(volta)
      // fechar a tela no meio do zoom animado: o Leaflet deixa um setTimeout de
      // 250 ms (_onZoomTransitionEnd) que mexeria no mapa já removido e
      // estoura "_leaflet_pos". Marcar o zoom como encerrado faz ele sair cedo.
      m._animatingZoom = false
      m.remove()
    }
  }, [])

  // desenho estático: pontos, caminhos e o tempo de cada um
  useEffect(() => {
    const m = mapRef.current
    const lay = layRef.current
    if (!m || !lay) return
    lay.clearLayers()
    // de onde a aeronave sai: a base, ou onde ela está (deixou paciente num
    // centro de referência); os anéis de 125/300 km ficam em volta desse ponto
    const de = origem || base
    desenharAneis(lay, de)
    // centros de referência sempre no mapa, com cidade e sigla escritas
    for (const r of HOSPITAIS_REF) {
      L.marker([r.lat, r.lon], { icon: refIcon(r, hospital && Math.abs(hospital.lat - r.lat) < 1e-4 && Math.abs(hospital.lon - r.lon) < 1e-4), zIndexOffset: 150 })
        .bindTooltip(refTooltip(r)).addTo(lay)
    }
    L.marker([base.lat, base.lon], { icon: baseIcon(), zIndexOffset: 400 })
      .bindTooltip(`${esc(base.name)}<br><small>${origem ? 'base do GOA' : 'decolagem do GOA'}</small>`).addTo(lay)
    if (origem) {
      L.marker([origem.lat, origem.lon], { icon: originIcon(), zIndexOffset: 450 })
        .bindTooltip(`${esc(origem.name)}<br><small>a aeronave sai daqui</small>`).addTo(lay)
    }
    // enquadrar: com um zoom animado em curso o Leaflet ignora o pedido novo
    // (trocar de município rápido deixava o mapa no enquadramento velho) —
    // espera o fim do zoom e enquadra
    const enquadrar = (fn) => {
      if (m._animatingZoom) m.once('zoomend', () => setTimeout(fn, 0))
      else fn()
    }
    if (!scene) {
      if (fitRef.current !== 'vazio') { fitRef.current = 'vazio'; enquadrar(() => m.setView([-12.6, -41.5], 6, { animate: false })) }
      return
    }

    // aéreo: base → paciente → hospital (retas, como no cálculo)
    if (hospital) {
      L.polyline([[de.lat, de.lon], [scene.lat, scene.lon], [hospital.lat, hospital.lon]], {
        color: '#22d3ee', weight: 3.5, opacity: 0.95, dashArray: '9 8', lineCap: 'round',
      }).addTo(lay)
    } else {
      L.polyline([[de.lat, de.lon], [scene.lat, scene.lon]], { color: '#22d3ee', weight: 3, opacity: 0.7, dashArray: '9 8' }).addTo(lay)
    }

    // terrestre: polo → paciente → hospital pela estrada (contorno escuro por baixo)
    const gnd = [rotaPolo?.geo, rotaHosp?.geo].filter((g) => g && g.length > 1)
    for (const g of gnd) {
      L.polyline(g, { color: '#0b1220', weight: 7, opacity: 0.85 }).addTo(lay)
      L.polyline(g, { color: '#fb923c', weight: 4, opacity: 0.95 }).addTo(lay)
    }

    // tempos escritos no próprio caminho: aéreo no meio da perna que sai da
    // base; terrestre no trecho de estrada mais longe da linha aérea
    if (mission?.airTotal != null) {
      L.marker(meioReta(de, scene), { icon: tagIcon('air', `${heliSvg(13)} ${fmtMin(mission.airTotal)}`), interactive: false, zIndexOffset: 200 }).addTo(lay)
    }
    if (mission?.ground?.total != null) {
      const at = lugarDoRotulo(gnd, hospital ? [de, scene, hospital] : [de, scene], [scene, hospital, polo])
      if (at) L.marker(at, { icon: tagIcon('gnd', `${ambSvg(12)} ${fmtMin(mission.ground.total)}`), interactive: false, zIndexOffset: 200 }).addTo(lay)
    }

    if (polo) {
      L.marker([polo.lat, polo.lon], { icon: poloIcon(), zIndexOffset: 300 })
        .bindTooltip(`${esc(polo.nome)}<br><small>saída da ambulância terrestre</small>`).addTo(lay)
    }
    if (hospital) {
      L.marker([hospital.lat, hospital.lon], { icon: hospIcon(hospital.heliponto), zIndexOffset: 500 })
        .bindTooltip(`${esc(hospital.name)}<br><small>referência PULSAR</small>`).addTo(lay)
    }
    L.marker([scene.lat, scene.lon], { icon: sceneIcon(), zIndexOffset: 600 }).bindTooltip('Paciente').addTo(lay)

    // enquadra quando os pontos mudam (não a cada rota que chega)
    const pts = [[de.lat, de.lon], [scene.lat, scene.lon]]
    if (hospital) pts.push([hospital.lat, hospital.lon])
    if (polo) pts.push([polo.lat, polo.lon])
    const key = pts.map((p) => p.map((v) => v.toFixed(3)).join(',')).join('|')
    if (key !== fitRef.current) {
      fitRef.current = key
      enquadrar(() => { if (fitRef.current === key) m.fitBounds(L.latLngBounds(pts), { padding: [46, 46], maxZoom: 11 }) })
    }
  }, [base, origem, scene, hospital, polo, rotaPolo, rotaHosp, mission])

  // corrida: os dois veículos andam na mesma escala de tempo
  useEffect(() => {
    const run = runRef.current
    if (!run) return
    run.clearLayers()
    if (clockRef.current) clockRef.current.textContent = ''
    if (!corrida?.air || !corrida?.gnd) return
    const max = Math.max(corrida.air.total, corrida.gnd.total)
    if (!(max > 0)) return
    const mk = {
      air: L.marker(posicaoEm(corrida.air, 0), { icon: runnerIcon('air'), interactive: false, zIndexOffset: 1200 }).addTo(run),
      gnd: L.marker(posicaoEm(corrida.gnd, 0), { icon: runnerIcon('gnd'), interactive: false, zIndexOffset: 1100 }).addTo(run),
    }
    let raf = 0
    const t0 = performance.now()
    const passo = (agora) => {
      const f = Math.min(1, (agora - t0) / DURACAO_CORRIDA_MS)
      const t = f * max
      mk.air.setLatLng(posicaoEm(corrida.air, t))
      mk.gnd.setLatLng(posicaoEm(corrida.gnd, t))
      if (clockRef.current) {
        const chegou = (ld) => t >= ld.total
        clockRef.current.innerHTML =
          `<b>T+ ${fmtMin(t)}</b>` +
          `<span class="air${chegou(corrida.air) ? ' fim' : ''}">${heliSvg(12)} ${chegou(corrida.air) ? 'entregou ' + fmtMin(corrida.air.total) : 'a caminho'}</span>` +
          `<span class="gnd${chegou(corrida.gnd) ? ' fim' : ''}">${ambSvg(12)} ${chegou(corrida.gnd) ? 'entregou ' + fmtMin(corrida.gnd.total) : 'a caminho'}</span>`
      }
      if (f < 1) raf = requestAnimationFrame(passo)
      // chegaram: os veículos saem de cima do hospital (o relógio fica com o placar)
      else fim = setTimeout(() => run.clearLayers(), 2500)
    }
    let fim = null
    raf = requestAnimationFrame(passo)
    return () => { cancelAnimationFrame(raf); clearTimeout(fim) }
  }, [corrida])

  return (
    <div className="pz-map">
      <div ref={divRef} className="pz-map-canvas" />
      <div ref={clockRef} className="pz-clock" aria-live="off" />
    </div>
  )
}
