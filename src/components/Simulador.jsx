// Tela de simulação — perfil 'simulador' (ex.: conta "pulsar").
//
// Para treino e planejamento: marca um local, escolhe de onde a aeronave
// decola e para qual hospital vai, e vê no mapa distâncias, tempos aéreo ×
// terrestre, meteorologia, áreas de pouso e alertas. Tudo é calculado no
// navegador com os MESMOS módulos da tela de operação (lib/mission.js,
// lib/cenario.js, lib/api.js, Results.jsx), então os números são os mesmos que
// a regulação vê.
//
// O que NÃO existe aqui, de propósito: critérios e pontuação, ficha do
// paciente, equipe, horários, casos, acionamentos, estatísticas, checklist,
// escala, contatos e a posição real da aeronave. Nada é gravado no servidor
// nem no aparelho, e nada aciona o Telegram. A API também recusa tudo isso
// para este perfil (simuladorGate em server/src/auth.js) — esconder na tela
// não é a trava, é só a interface.
import { useEffect, useMemo, useRef, useState } from 'react'
import { loadCfg, TAG_LABELS, hospitalHelipads, landingPoints } from '../config.js'
import { novoHospitalDestino, hospitaisComAvulso } from '../lib/hospital-destino.js'
import { api } from '../lib/backend.js'
import { geocode, reversePlace, fetchWeather, fetchMetar, groundRoute, transferGroundRoute, overpass, lzQuery, obstacleQuery, heliRadius, parseMapsLink } from '../lib/api.js'
import { catalogNear } from '../data/helipads-catalog.js'
import { haversineKm, fmtKm, fmtCoords, fmtCoordsDMS } from '../lib/geo.js'
import { origemOpcoes, origemDoPonto, congelaLz } from '../lib/origem.js'
import { computeMission, daylightCheck, rangeCheck, combinedWeatherStatus } from '../lib/mission.js'
import { evaluateGates } from '../lib/score.js'
import { rankLZ, parseObstacles } from '../lib/lz.js'
import { statusLz, alertasDoCenario } from '../lib/cenario.js'
import MapView from './MapView.jsx'
import { TimePanel, WeatherPanel, LZPanel, AlertsPanel, CoordReadout } from './Results.jsx'
import { IconPulse, IconHeli, IconPlus, IconSearch, IconPin, IconTarget, IconZap, IconHelipadH, IconClock, IconCloud, IconAlert, IconRoute, IconX } from './Icons.jsx'

function useWide() {
  const mq = () => window.matchMedia('(min-width: 1020px)')
  const [wide, setWide] = useState(() => mq().matches)
  useEffect(() => {
    const m = mq()
    const h = () => setWide(m.matches)
    m.addEventListener('change', h)
    window.addEventListener('resize', h)
    return () => { m.removeEventListener('change', h); window.removeEventListener('resize', h) }
  }, [])
  return wide
}

const STATUS_BADGE = {
  ok: <span className="badge ok">OK</span>,
  warn: <span className="badge warn">ATENÇÃO</span>,
  fail: <span className="badge fail">IMPEDITIVO</span>,
}

export default function Simulador({ user, onLogout, onPulsar }) {
  const wide = useWide()
  // Config deste aparelho (bases, hospitais, helipontos, fatores) — só leitura aqui
  const [cfg] = useState(loadCfg)

  // local simulado
  const [scene, setScene] = useState(null)
  const [sceneLabel, setSceneLabel] = useState('')
  const [sceneLock, setSceneLock] = useState(false)
  const [q, setQ] = useState('')
  const [geoResults, setGeoResults] = useState(null)
  const [geoBusy, setGeoBusy] = useState(false)

  // decolagem e destino
  const [origin, setOrigin] = useState(null) // null = base
  const [hospitalId, setHospitalId] = useState(cfg.hospitals[0]?.id || '')
  const [hospitalCustom, setHospitalCustom] = useState(null)
  const [hq, setHq] = useState('')
  const [hResults, setHResults] = useState(null)
  const [hBusy, setHBusy] = useState(false)
  const [landingSel, setLandingSel] = useState('auto')
  const [ambEta, setAmbEta] = useState('')
  const [ambSug, setAmbSug] = useState(null)

  // dados externos (direto do navegador: Open-Meteo, OSM, OSRM/Google)
  const [wxScene, setWxScene] = useState(null)
  const [wxBase, setWxBase] = useState(null)
  const [wxErr, setWxErr] = useState(null)
  const [metar, setMetar] = useState(null)
  const [lzList, setLzList] = useState(null)
  const [lzErr, setLzErr] = useState(null)
  const [lzLoading, setLzLoading] = useState(false)
  const [obstacles, setObstacles] = useState(null)
  const [route, setRoute] = useState(null)
  const [xferRoute, setXferRoute] = useState(null)
  const [routeErr, setRouteErr] = useState(null)

  // LZ e mapa
  const [lzSelId, setLzSelId] = useState(null)
  const [manualLz, setManualLz] = useState(null)
  const [lzLock, setLzLock] = useState(null)
  const [mapMode, setMapMode] = useState('scene')
  const [mapHint, setMapHint] = useState(null)
  const hintTimerRef = useRef(null)
  const flashMapHint = (text) => {
    setMapHint(text)
    clearTimeout(hintTimerRef.current)
    hintTimerRef.current = setTimeout(() => setMapHint(null), 2800)
  }
  const [showObs, setShowObs] = useState(false)
  const [showPads, setShowPads] = useState(true)
  const [focus, setFocus] = useState(null)
  const [baseLayer, setBaseLayer] = useState(() => {
    try { return localStorage.getItem('skyrescue_baselayer') || 'dark' } catch (e) { return 'dark' }
  })
  const pickBaseLayer = (v) => {
    setBaseLayer(v)
    try { localStorage.setItem('skyrescue_baselayer', v) } catch (e) { /* ok */ }
  }

  const seqRef = useRef(0)
  const routeSeqRef = useRef(0)
  const xferSeqRef = useRef(0)
  const revGeoRef = useRef(0)

  const hospitals = useMemo(() => hospitaisComAvulso(cfg.hospitals, hospitalCustom), [cfg.hospitals, hospitalCustom])
  const cfgRun = useMemo(() => (hospitals === cfg.hospitals ? cfg : { ...cfg, hospitals }), [cfg, hospitals])
  const hospital = hospitals.find((h) => h.id === hospitalId) || null

  const assocHelipads = hospitalHelipads(cfg, hospital)
  const landingHelipad = useMemo(() => {
    if (!hospital || hospital.heliponto || landingSel === 'lz') return null
    if (landingSel === 'auto') return assocHelipads[0] || null
    return landingPoints(cfg).find((p) => p.id === landingSel) || null
    // eslint-disable-next-line
  }, [hospital, landingSel, cfg])

  // ---------- dados quando o local muda ----------
  useEffect(() => {
    if (!scene) return
    const seq = ++seqRef.current
    setWxScene(null); setWxErr(null); setMetar(null)
    setLzList(null); setLzErr(null); setLzLoading(true); setObstacles(null)
    setLzSelId(null)

    fetchWeather(scene.lat, scene.lon)
      .then((w) => seq === seqRef.current && setWxScene(w))
      .catch((e) => seq === seqRef.current && setWxErr(e.message || String(e)))
    fetchMetar().then((m) => seq === seqRef.current && setMetar(m))

    // sem pontos da comunidade: são dados do servidor, fora do alcance deste perfil
    const cat = () => catalogNear(scene, heliRadius(cfg.ops.lzRadiusM))
    ;(async () => {
      try {
        const [lzEls, obEls] = await Promise.all([
          overpass(lzQuery(scene.lat, scene.lon, cfg.ops.lzRadiusM)),
          overpass(obstacleQuery(scene.lat, scene.lon, cfg.ops.lzRadiusM + 300)),
        ])
        if (seq !== seqRef.current) return
        const obs = parseObstacles(obEls)
        setObstacles(obs)
        setLzList(rankLZ(lzEls, scene, obs, { catalog: cat(), community: [] }))
      } catch (e) {
        if (seq === seqRef.current) {
          setLzErr(e.message || String(e))
          const c = cat()
          if (c.length) setLzList(rankLZ([], scene, null, { catalog: c, community: [] }))
        }
      } finally {
        if (seq === seqRef.current) setLzLoading(false)
      }
    })()
  }, [scene, cfg.ops.lzRadiusM]) // eslint-disable-line

  useEffect(() => {
    if (!scene) return
    let alive = true
    setWxBase(null)
    fetchWeather(cfg.base.lat, cfg.base.lon).then((w) => alive && setWxBase(w)).catch(() => {})
    return () => { alive = false }
  }, [scene, cfg.base.lat, cfg.base.lon])

  // rota terrestre cena → hospital
  useEffect(() => {
    setRoute(null); setRouteErr(null)
    if (!scene || !hospital) return
    const seq = ++routeSeqRef.current
    groundRoute(scene, hospital, cfg.map?.googleKey)
      .then((r) => seq === routeSeqRef.current && setRoute(r))
      .catch((e) => seq === routeSeqRef.current && setRouteErr(e.message || String(e)))
  }, [scene, hospitalId, hospital?.lat, hospital?.lon, cfg.map?.googleKey]) // eslint-disable-line

  // transbordo: heliponto de desembarque → hospital sem heliponto
  useEffect(() => {
    setXferRoute(null)
    if (!hospital || hospital.heliponto || !landingHelipad) return
    const seq = ++xferSeqRef.current
    transferGroundRoute(landingHelipad, hospital, cfg.map?.googleKey)
      .then((r) => seq === xferSeqRef.current && setXferRoute(r))
      .catch(() => {})
  }, [hospital?.id, hospital?.heliponto, hospital?.lat, hospital?.lon, landingHelipad?.id, landingHelipad?.lat, landingHelipad?.lon, cfg.map?.googleKey]) // eslint-disable-line

  // ETA de ambulância a partir das bases SAMU da Config
  useEffect(() => {
    setAmbSug(null)
    if (!scene || !cfg.ambBases?.length) return
    let alive = true
    const bases = cfg.ambBases.map((b) => ({ ...b, dKm: haversineKm(b, scene) })).sort((a, b) => a.dKm - b.dKm)
    Promise.all(
      bases.map((b) =>
        groundRoute(b, scene, cfg.map?.googleKey)
          .then((r) => ({ id: b.id, code: b.id.toUpperCase(), name: b.name, min: Math.round(r.durMin * (r.traffic ? 1 : cfg.ground.trafficFactor)) }))
          .catch(() => null)
      )
    ).then((rs) => alive && setAmbSug(rs.filter(Boolean).sort((a, b) => a.min - b.min)))
    return () => { alive = false }
  }, [scene, cfg.ambBases, cfg.ground.trafficFactor, cfg.map?.googleKey]) // eslint-disable-line

  // ---------- cálculo ----------
  const lzLive = manualLz || (lzList || []).find((c) => c.id === lzSelId) || null
  const lzPoint = lzLock
    ? (lzLock.id != null && (lzList || []).find((c) => c.id === lzLock.id)) || lzLock
    : lzLive
  const ambAuto = ambEta === '' && ambSug?.length ? ambSug[0] : null
  const mission = useMemo(
    () => computeMission({
      cfg, scene, origin, hospital,
      lzPoint: lzPoint ? { lat: lzPoint.lat, lon: lzPoint.lon } : null,
      landingHelipad, groundRoute: route, transferRoute: xferRoute,
      ambulanceEtaMin: ambEta !== '' ? Number(ambEta) : ambAuto ? ambAuto.min : null,
    }),
    [cfg, scene, origin, hospital, lzPoint, landingHelipad, route, xferRoute, ambEta, ambAuto]
  )

  // janela diurna pela hora de agora (relógio de 30 s)
  const [nowTick, setNowTick] = useState(() => Date.now())
  useEffect(() => {
    const id = setInterval(() => setNowTick(Date.now()), 30_000)
    return () => clearInterval(id)
  }, [])
  const daylight = useMemo(
    () => daylightCheck({
      sunsetISO: wxScene?.sunset || wxBase?.sunset,
      airTotalMin: mission?.missionEndMin ?? mission?.airTotal,
      nightAllowed: cfg.ops.nightAllowed,
      marginMin: cfg.ops.sunsetMarginMin,
      refMs: nowTick,
    }),
    [wxScene, wxBase, mission, cfg.ops.nightAllowed, cfg.ops.sunsetMarginMin, nowTick]
  )

  const autoStatus = {
    weather: !scene ? 'unknown' : (!wxScene && !wxErr ? 'unknown' : combinedWeatherStatus(wxScene, wxBase)),
    daylight: daylight.status,
    lz: statusLz({ lzList, lzErr, manualLz, lzLock }),
    range: rangeCheck(mission?.missionKm, cfg.aircraft).status,
  }
  // só as condições calculadas; aeronave, equipe e segurança são do plantão real
  const condicoes = evaluateGates(autoStatus, {}, {}).rows.filter((g) => g.auto)
  const alerts = useMemo(
    () => alertasDoCenario({ cfg, hospital, landingHelipad, lzPoint, scene, daylight, weather: autoStatus.weather, routeErr, mission, xferRoute, origin }),
    // eslint-disable-next-line
    [cfg, hospital, landingHelipad, lzPoint, scene, daylight, autoStatus.weather, routeErr, mission, xferRoute, origin]
  )

  // ---------- ações ----------
  const selectPlace = (r) => {
    revGeoRef.current++
    setScene({ lat: r.lat, lon: r.lon })
    setSceneLabel(r.label)
    setGeoResults(null)
    setManualLz(null)
  }
  const doSearch = async () => {
    if (!q.trim()) return
    setGeoBusy(true); setGeoResults(null)
    try {
      const m = q.trim().match(/^(-?\d+[.,]\d+)[,;\s]+(-?\d+[.,]\d+)$/)
      if (m) {
        selectPlace({ lat: parseFloat(m[1].replace(',', '.')), lon: parseFloat(m[2].replace(',', '.')), label: 'Coordenadas informadas' })
      } else {
        const r = await geocode(q + (q.toLowerCase().includes('bahia') || q.toLowerCase().includes(' ba') ? '' : ', Bahia'))
        setGeoResults(r.length ? r : [])
      }
    } catch (e) {
      setGeoResults([])
    } finally {
      setGeoBusy(false)
    }
  }

  const escolherHospital = (r) => {
    const name = r.nome || String(r.label || '').split(',')[0].trim() || 'Hospital de destino'
    const h = novoHospitalDestino({ name, lat: r.lat, lon: r.lon, addr: r.label })
    setHospitalCustom(h); setHospitalId(h.id); setLandingSel('auto')
    setHResults(null); setHq('')
  }
  const buscarHospital = async () => {
    let text = hq.trim()
    if (!text) return
    setHBusy(true); setHResults(null)
    try {
      const m = text.match(/^(-?\d+[.,]\d+)[,;\s]+(-?\d+[.,]\d+)$/)
      if (m) { escolherHospital({ lat: parseFloat(m[1].replace(',', '.')), lon: parseFloat(m[2].replace(',', '.')), nome: 'Hospital de destino' }); return }
      if (/(maps\.app\.goo\.gl|goo\.gl|g\.co)\//.test(text)) text = (await api.expandUrl(text)).url
      const p = parseMapsLink(text)
      if (p) { escolherHospital({ lat: p.lat, lon: p.lon, nome: p.name || 'Hospital de destino' }); return }
      if (/^https?:/.test(text)) { setHResults([]); return }
      const r = await geocode(text + (/bahia|\bba\b/i.test(text) ? '' : ', Bahia'))
      setHResults(r.length ? r : [])
    } catch (e) {
      setHResults([])
    } finally {
      setHBusy(false)
    }
  }

  const onMapClick = async (lat, lon, mode) => {
    if (mode === 'origin') {
      setOrigin(origemDoPonto(lat, lon))
      setMapMode('scene')
    } else if (mode === 'lz') {
      setMapMode('scene')
      if (lzLock) { flashMapHint('LZ fixada — destrave a LZ para marcar outra.'); return }
      setManualLz({ lat, lon })
      setLzSelId(null)
    } else {
      if (scene && (sceneLock || lzLock)) {
        flashMapHint(sceneLock
          ? 'Local fixado — o clique não move o local. Destrave em "Local simulado" ou use a busca.'
          : 'LZ fixada — o clique não move o local. Destrave a LZ para mudar.')
        return
      }
      const seq = ++revGeoRef.current
      setScene({ lat, lon })
      setSceneLabel('Ponto marcado no mapa')
      setManualLz(null)
      setGeoResults(null)
      const r = await reversePlace(lat, lon)
      if (seq !== revGeoRef.current) return
      if (r.label) setSceneLabel(r.label)
    }
  }

  const selectLz = (id) => {
    if (lzLock) return
    setLzSelId(id === lzSelId ? null : id)
    setManualLz(null)
  }
  const toggleLzLock = () => {
    if (lzLock) {
      const cand = lzLock.id != null && (lzList || []).find((c) => c.id === lzLock.id)
      if (cand) { setLzSelId(cand.id); setManualLz(null) }
      else { setManualLz({ lat: lzLock.lat, lon: lzLock.lon, name: lzLock.name }); setLzSelId(null) }
      setLzLock(null)
    } else if (lzPoint) {
      setLzLock(congelaLz(lzPoint))
    }
  }

  const opcoesOrigem = useMemo(() => origemOpcoes(cfg), [cfg])
  const verMapa = () => document.querySelector('.mapbox')?.scrollIntoView({ behavior: 'smooth', block: 'center' })
  const escolherOrigem = (v) => {
    if (v === 'base') setOrigin(null)
    else if (v === 'mapa') { setMapMode('origin'); verMapa() }
    else {
      const o = opcoesOrigem.find((x) => x.key === v)
      if (o) setOrigin({ key: o.key, kind: o.kind, name: o.name, lat: o.lat, lon: o.lon })
    }
  }

  const novaSimulacao = () => {
    revGeoRef.current++
    setScene(null); setSceneLabel(''); setSceneLock(false); setQ(''); setGeoResults(null)
    setOrigin(null); setHospitalId(cfg.hospitals[0]?.id || ''); setHospitalCustom(null); setHq(''); setHResults(null)
    setLandingSel('auto'); setAmbEta(''); setAmbSug(null)
    setLzSelId(null); setManualLz(null); setLzLock(null); setMapMode('scene')
    setWxScene(null); setWxBase(null); setWxErr(null); setMetar(null)
    setLzList(null); setLzErr(null); setObstacles(null); setRoute(null); setXferRoute(null); setRouteErr(null)
  }

  const sair = async () => {
    try { await api.logout() } catch (e) { /* segue mesmo assim */ }
    onLogout?.()
  }

  // ---------- blocos ----------
  const cardLocal = (
    <div className="card" key="local">
      <h2><span className="step-num">1</span> Local simulado</h2>
      <div className="row">
        <input
          type="text" placeholder="Endereço, rodovia c/ km, cidade — ou lat, lon"
          value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && doSearch()}
          style={{ flex: 1 }}
        />
        <button className="btn" onClick={doSearch} disabled={geoBusy}>{geoBusy ? <span className="spin" /> : <><IconSearch size={14} /> Buscar</>}</button>
      </div>
      <div className="small" style={{ marginTop: 5 }}>…ou clique direto no mapa.</div>
      {geoResults && (
        <div className="geo-results">
          {geoResults.length === 0 && <button disabled>Nenhum resultado — tente outro termo ou clique no mapa</button>}
          {geoResults.map((r, i) => <button key={i} onClick={() => selectPlace(r)}>{r.label}</button>)}
        </div>
      )}
      {scene && (
        <div style={{ marginTop: 10 }}>
          <div style={{ fontWeight: 700, fontSize: 13.5, display: 'flex', alignItems: 'center', gap: 6 }}>
            <IconPin size={14} style={{ color: 'var(--fail)' }} /> <span style={{ flex: 1 }}>{sceneLabel || 'Ponto marcado'}</span>
            <button className={'btn xs' + (sceneLock ? '' : ' sec')} onClick={() => setSceneLock((v) => !v)}
              title={sceneLock ? 'Clique no mapa não move o local. Toque para liberar.' : 'Fixar: clique acidental no mapa deixa de mover o local'}>
              {sceneLock ? '🔒 fixado' : 'fixar local'}
            </button>
          </div>
          <CoordReadout point={scene} label="Coordenadas" />
          <div className="mono small" style={{ marginTop: 3 }}>{fmtCoordsDMS(scene)}</div>
        </div>
      )}
    </div>
  )

  const cardDestino = (
    <div className="card" key="destino">
      <h2><span className="step-num">2</span> Decolagem e destino</h2>
      <div className="field">
        <label>Decolagem da aeronave</label>
        <select value={origin ? origin.key : 'base'} onChange={(e) => escolherOrigem(e.target.value)}>
          <option value="base">{cfg.base.name} — base (padrão)</option>
          {['Hospitais com heliponto', 'Helipontos de apoio'].map((g) => (
            <optgroup key={g} label={g}>
              {opcoesOrigem.filter((o) => o.grupo === g).map((o) => <option key={o.key} value={o.key}>{o.name}</option>)}
            </optgroup>
          ))}
          <option value="mapa">{origin?.key === 'mapa' ? `Ponto marcado no mapa (${fmtCoords(origin)})` : 'Outro ponto — marcar no mapa…'}</option>
        </select>
        {mapMode === 'origin' ? (
          <div className="small"><b>Toque no mapa</b> no ponto de onde a aeronave vai decolar.</div>
        ) : origin ? (
          <div className="small">
            Voo de ida calculado a partir de <b>{origin.name}</b>; o retorno segue para a base.{' '}
            <button className="btn xs sec" onClick={() => setOrigin(null)}>voltar para a base</button>
          </div>
        ) : null}
      </div>
      <div className="field">
        <label>Hospital de destino</label>
        <select value={hospitalId} onChange={(e) => { setHospitalId(e.target.value); setLandingSel('auto') }}>
          {hospitals.map((h) => (
            <option key={h.id} value={h.id}>
              {h.name}{h.heliponto ? ' · heliponto próprio' : ''}{h.tags?.length ? ` — ${h.tags.map((t) => TAG_LABELS[t] || t).join('/')}` : ''}{h.avulso ? ' · buscado' : ''}
            </option>
          ))}
        </select>
        <div style={{ display: 'flex', gap: 6, marginTop: 6 }}>
          <input type="text" placeholder="Outro hospital: nome, endereço, link do Maps — ou lat, lon"
            value={hq} onChange={(e) => setHq(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && buscarHospital()} style={{ flex: 1 }} />
          <button className="btn sec" onClick={buscarHospital} disabled={hBusy}>{hBusy ? <span className="spin" /> : <><IconSearch size={14} /> Buscar</>}</button>
        </div>
        {hResults && (
          <div className="geo-results">
            {hResults.length === 0 && <button disabled>Nenhum resultado — tente o nome com a cidade, cole o link do Maps ou digite lat, lon</button>}
            {hResults.map((r, i) => <button key={i} onClick={() => escolherHospital(r)}>{r.label}</button>)}
          </div>
        )}
        {hospital?.avulso && hospital.id === hospitalCustom?.id && (
          <div className="small" style={{ marginTop: 6 }}>
            Destino fora da lista. {fmtCoords(hospital)}{' '}
            <label style={{ whiteSpace: 'nowrap' }}>
              <input type="checkbox" checked={!!hospital.heliponto} onChange={(e) => { setHospitalCustom((h) => ({ ...h, heliponto: e.target.checked })); setLandingSel('auto') }} /> tem heliponto
            </label>
            {!hospital.heliponto && <> — sem heliponto: pouso em LZ próxima + transbordo.</>}
          </div>
        )}
        {hospital?.note && <div className="small">{hospital.note}</div>}
      </div>
      {hospital && !hospital.heliponto && (
        <div className="field">
          <label>Heliponto de desembarque (transbordo até {hospital.name})</label>
          <select value={landingSel} onChange={(e) => setLandingSel(e.target.value)}>
            <option value="auto">{assocHelipads.length ? `Padrão — ${assocHelipads[0].name}` : 'LZ próxima ao hospital + transbordo'}</option>
            {landingPoints(cfg).map((p) => (
              <option key={p.id} value={p.id}>{hospital.helipadIds?.includes(p.id) ? '★ ' : ''}{p.name}{p.kind === 'privado' ? ' · rede privada' : ''}</option>
            ))}
            <option value="lz">Pousar em LZ próxima + transbordo</option>
          </select>
          {landingHelipad?.note && <div className="small">{landingHelipad.note}</div>}
        </div>
      )}
      <div className="field" style={{ marginBottom: 0 }}>
        <label>ETA da ambulância mais próxima até o local (min)</label>
        <input type="number" min="0" value={ambEta} onChange={(e) => setAmbEta(e.target.value)}
          placeholder={ambAuto ? `${ambAuto.min} — rota ${ambAuto.code} ${ambAuto.name}` : 'informe o tempo estimado'} />
        {ambAuto && <div className="small">Usando a rota terrestre {ambAuto.code} ({ambAuto.name}) → local ({ambAuto.min} min) — toque numa base ou digite para trocar.</div>}
        {ambSug && ambSug.length > 0 && (
          <div className="row" style={{ flexWrap: 'wrap', gap: 5, marginTop: 6 }}>
            {ambSug.map((s) => (
              <button key={s.id} className={'btn xs' + (String(s.min) === ambEta ? '' : ' sec')} title={`${s.name}: ${s.min} min de rota até o local`}
                onClick={() => setAmbEta(String(s.min))}><b>{s.code}</b> {s.min}′</button>
            ))}
          </div>
        )}
      </div>
    </div>
  )

  const cardTempos = (
    <div className="card" key="tempos">
      <h2>
        <IconClock size={14} /> Tempos estimados {route == null && scene && !routeErr ? <span className="spin" /> : null}
        {mission?.missionKm != null && <span className="badge" style={{ marginLeft: 'auto' }}>missão {fmtKm(mission.missionKm)}</span>}
      </h2>
      <TimePanel mission={mission} />
    </div>
  )

  const cardCondicoes = scene && (
    <div className="card" key="condicoes">
      <h2><IconAlert size={14} /> Condições calculadas</h2>
      {condicoes.map((g) => (
        <div className="gate" key={g.id}>
          <span className="glabel">{g.label}</span>
          {STATUS_BADGE[g.status] || <span className="badge">SEM DADO</span>}
        </div>
      ))}
      <div className="small" style={{ marginTop: 6 }}>Aeronave, equipe e segurança operacional são do plantão real e não entram na simulação.</div>
    </div>
  )

  const cardAlertas = scene && (
    <div className="card" key="alertas">
      <h2><IconAlert size={14} /> Alertas de segurança</h2>
      <AlertsPanel alerts={alerts} />
    </div>
  )

  const cardMeteo = scene && (
    <div className="card" key="meteo">
      <h2><IconCloud size={14} /> Meteorologia</h2>
      <WeatherPanel wxScene={wxScene} wxBase={wxBase} wxErr={wxErr} metar={metar} daylight={daylight} />
    </div>
  )

  const cardLz = scene && (
    <div className="card" key="lz">
      <h2><IconTarget size={14} /> Áreas de pouso próximas ao local</h2>
      <LZPanel
        lz={lzList} lzErr={lzErr} lzLoading={lzLoading} lzPoint={lzPoint} manualLz={manualLz}
        locked={!!lzLock} onToggleLock={toggleLzLock}
        onSelect={selectLz}
        onFocus={(c) => setFocus({ lat: c.lat, lon: c.lon, ts: Date.now() })}
        onClearManual={() => { if (!lzLock) setManualLz(null) }}
        onRetry={() => setScene((s) => (s ? { ...s } : s))}
        mode={mapMode} setMode={setMapMode}
      />
    </div>
  )

  const cardMapa = (
    <div className="card mapbox" key="mapa">
      <div className="mapmode">
        <button className={mapMode === 'scene' ? 'on' : ''} onClick={() => setMapMode('scene')}><IconPin size={13} /> Local</button>
        <button className={mapMode === 'lz' ? 'on' : ''}
          onClick={() => (lzLock ? flashMapHint('LZ fixada — destrave a LZ para marcar outra.') : setMapMode(mapMode === 'lz' ? 'scene' : 'lz'))}>
          <IconTarget size={13} /> Marcar LZ
        </button>
        {lzPoint && (
          <button className={lzLock ? 'on' : ''} onClick={toggleLzLock}>{lzLock ? '🔒 LZ fixada' : '🔓 Fixar LZ'}</button>
        )}
        {mapMode === 'origin' && (
          <button className="on" onClick={() => setMapMode('scene')} title="Cancelar">▲ Toque no local de decolagem… ✕</button>
        )}
        <button className={showObs ? 'on' : ''} onClick={() => setShowObs(!showObs)}><IconZap size={13} /> Obstáculos</button>
        <button className={showPads ? 'on' : ''} onClick={() => setShowPads(!showPads)} title="Helipontos registrados ANAC/CIAD"><IconHelipadH size={13} /> Helipontos</button>
      </div>
      {mapHint && <div className="maphint" role="status">{mapHint}</div>}
      <MapView
        cfg={cfgRun} scene={scene} origin={origin} hospitalId={hospitalId} landingHelipad={landingHelipad}
        lz={lzList} lzPoint={lzPoint} lzLocked={!!lzLock}
        obstacles={obstacles} route={route} transferRoute={xferRoute} mode={mapMode} showObs={showObs} showPads={showPads}
        communityLz={[]} aircraft={null}
        focus={focus}
        baseLayer={baseLayer} googleKey={cfg.map?.googleKey || ''}
        onMapClick={onMapClick}
      />
      <div className="maplayers">
        <button className={baseLayer === 'dark' ? 'on' : ''} onClick={() => pickBaseLayer('dark')}>Mapa</button>
        <button className={baseLayer === 'sat' ? 'on' : ''} onClick={() => pickBaseLayer('sat')}>Satélite</button>
        <button className={baseLayer === 'hybrid' ? 'on' : ''} onClick={() => pickBaseLayer('hybrid')}>Híbrido</button>
      </div>
    </div>
  )

  return (
    <>
      <div className="topbar">
        <div className="brand">
          <div className="logo-mark"><IconHeli size={21} /></div>
          <div>
            <div className="logo-word">SkyRescue<span className="beta sim">SIMULAÇÃO</span></div>
            <div className="sub">Distâncias e tempos aeromédicos · treino e planejamento</div>
          </div>
        </div>
        <div className="spacer" />
        {onPulsar && <button className="tbtn pulsar" onClick={onPulsar} title="IAM com supra: tempo aéreo × terrestre até o hospital de referência"><IconPulse size={15} /> PULSAR</button>}
        <button className="tbtn" onClick={novaSimulacao} title="Limpar e começar outra simulação"><IconPlus size={14} /> <span className="tlabel">Nova simulação</span></button>
        {user && <span className="who" title={user.role}>{user.full_name || user.username}</span>}
        <button className="tbtn" onClick={sair} title="Encerrar sessão"><IconX size={14} /> <span className="tlabel">Sair</span></button>
      </div>

      <div className="notice notice-sim">
        <IconRoute size={15} style={{ flex: 'none' }} />
        <span><b>Modo simulação.</b> Nada é gravado e ninguém é acionado. Estimativas para treino e planejamento — não use em ocorrência real.</span>
      </div>

      {wide ? (
        <div className="wrap">
          <div className="col">{[cardLocal, cardDestino, cardTempos, cardCondicoes, cardAlertas, cardMeteo]}</div>
          <div className="col">{[cardMapa, cardLz]}</div>
        </div>
      ) : (
        <div className="wrap">
          <div className="col">{[cardLocal, cardDestino, cardMapa, cardTempos, cardCondicoes, cardAlertas, cardLz, cardMeteo]}</div>
        </div>
      )}

      <div className="footer">
        <b>SkyRescue β — simulação.</b> Ferramenta de apoio em fase piloto; não substitui o julgamento do médico regulador, os protocolos do SAMU 192 / SESAB, nem a decisão do comandante da aeronave (GOA/CBMBA). Meteorologia (Open-Meteo) e áreas de pouso (OpenStreetMap) são indicativas. Rotas terrestres via OSRM ou Google, conforme a configuração.
      </div>
    </>
  )
}
