import { useEffect, useMemo, useRef, useState } from 'react'
import { loadCfg, saveCfg, TAG_LABELS, hospitalHelipads, landingPoints, DEFAULTS } from './config.js'
import { novoHospitalDestino, hospitalParaCaso, ehPadrao, hospitalAvulsoDoCaso, hospitaisComAvulso } from './lib/hospital-destino.js'
import { api } from './lib/backend.js'
import { geocode, reversePlace, placeShort, fetchWeather, fetchMetar, groundRoute, transferGroundRoute, overpass, lzQuery, obstacleQuery, heliRadius, parseMapsLink } from './lib/api.js'
import { statusLz, alertasDoCenario } from './lib/cenario.js'
import { catalogNear } from './data/helipads-catalog.js'
import { haversineKm, fmtMin, fmtClock, fmtCoords, fmtCoordsDMS, fmtCoordsDDM, gmapsLink } from './lib/geo.js'
import { origemOpcoes, origemDoPonto, origemDaAeronave, congelaLz, lzRotulo, sugestaoEmenda } from './lib/origem.js'
import { computeMission, autoChecks, daylightCheck, rangeCheck, combinedWeatherStatus, classifyWeather } from './lib/mission.js'
import { computeScore, caseTag, recommendation, evaluateGates, ITEM_BY_ID, SECTIONS } from './lib/score.js'
import { rankLZ, parseObstacles } from './lib/lz.js'
import MapView from './components/MapView.jsx'
import NavMode from './components/NavMode.jsx'
import Stats from './components/Stats.jsx'
import Escala from './components/Escala.jsx'
import CommunityModal from './components/Community.jsx'
import { LzPhotoModal } from './components/LzPhotos.jsx'
import Checklist from './components/Checklist.jsx'
import PatientForm from './components/PatientForm.jsx'
import { CrewCard, CrewRosterModal } from './components/Crew.jsx'
import { crewFilled, crewLinhas, medicoAssinante } from './lib/crew.js'
import Tracking, { MILESTONES, CANCELADO, MilestoneQuick, Intercorrencias, ultimoMarco, marcoLabel, encerrada } from './components/Tracking.jsx'
import * as outbox from './lib/outbox.js'
import SyncBadge from './components/SyncBadge.jsx'
import PatientConflicts from './components/PatientConflicts.jsx'
import { makeDraftSaver, readDraft, draftWorthKeeping } from './lib/draft.js'
import { idadeTexto, emptyPatient, readPatient, readMirror, savePatient, clearPatient, movePatient, migrateLegacyPatient, PATIENT_KEYS, patientWorthKeeping, fichaDaVitima, chaveVitima, vitimaTemFicha, VITIMA_KEYS, CASO_KEYS } from './lib/patient.js'
import { vitimasDoCaso, nomeVitima, resumoVitimas, linhaVitima } from './lib/vitimas.js'
import { CENTROS, refDe, recursosChips, candidatosComparar } from './lib/referencias.js'
import Vitimas from './components/Vitimas.jsx'
import Comparativo, { useRotas } from './components/Comparativo.jsx'
import { REQ_PACIENTE } from './lib/pendencias.js'
import { ORIGENS_CASO, origemCasoCurto, ACIONAMENTO_CER_MIN, acionamentoTerrestre } from './lib/origem-caso.js'
import ConfigModal from './components/ConfigModal.jsx'
import Inscricoes from './components/Inscricoes.jsx'
import SamuContactsModal from './components/SamuContacts.jsx'
import ChecklistGoaModal from './components/ChecklistGoa.jsx'
import PrintModal from './components/PrintModal.jsx'
import { printContent } from './lib/pdf.js'
import { pendencias } from './lib/pendencias.js'
import { DecisionStrip, wxHora, TimePanel, WeatherPanel, LZPanel, AlertsPanel, GatesPanel, CoordReadout } from './components/Results.jsx'
import {
  IconHeli, IconPlus, IconFolder, IconPrint, IconSettings, IconSearch, IconPin,
  IconTarget, IconZap, IconCopy, IconSave, IconDownload, IconHelipadH,
  IconClock, IconCloud, IconAlert, IconRoute, IconX, IconUsers, IconLayers, IconAmbulance, IconChart, IconCheck, IconCalendar, IconPulse, IconEdit,
} from './components/Icons.jsx'

// Telas do caso. No celular (cabine) o app mostra UMA por vez, escolhida no
// hub de ícones; no desktop da central (>= 1020px) todas aparecem juntas como
// sempre. A "rota" é só o hash da URL — sem router, e o botão voltar do
// Android já sai da tela sem sair do caso.
const VIEWS = ['hub', 'caso', 'fatores', 'navegar', 'nav', 'paciente', 'missao', 'stats', 'escala', 'inscricoes']
// telas cheias por cima do caso (sem os botões flutuantes de marcação/checklist)
const TELA_CHEIA = ['nav', 'stats', 'escala', 'inscricoes']
// abas do topo quando o celular está dentro de uma tela: trocar de tela é um
// toque, sem passar pelo hub
const VIEW_TABS = [
  ['caso', 'Caso', IconTarget],
  ['fatores', 'Fatores', IconAlert],
  ['navegar', 'Mapa', IconRoute],
  ['paciente', 'Paciente', IconUsers],
  ['missao', 'Missão', IconClock],
]

function useHashView() {
  const read = () => {
    const v = location.hash.slice(1)
    return VIEWS.includes(v) ? v : 'hub'
  }
  const [view, setView] = useState(read)
  useEffect(() => {
    const h = () => setView(read())
    window.addEventListener('hashchange', h)
    return () => window.removeEventListener('hashchange', h)
  }, [])
  return view
}

function useWide() {
  const mq = () => window.matchMedia('(min-width: 1020px)')
  const [wide, setWide] = useState(() => mq().matches)
  useEffect(() => {
    const m = mq()
    // 'change' cobre girar o celular; 'resize' cobre o desktop arrastando a
    // janela (e emuladores que trocam o viewport sem emitir 'change')
    const h = () => setWide(m.matches)
    m.addEventListener('change', h)
    window.addEventListener('resize', h)
    return () => { m.removeEventListener('change', h); window.removeEventListener('resize', h) }
  }, [])
  return wide
}

const go = (v) => { location.hash = v }

// nome da faixa meteo no aviso de mudança
const WX_NOME = { ok: 'favorável', warn: 'marginal', fail: 'desfavorável', unknown: 'sem dado' }

export default function App({ user, onLogout, onRelogin, onPulsar, casoPulsar }) {
  const [cfg, setCfg] = useState(loadCfg)
  const [showCfg, setShowCfg] = useState(false)
  const [showSamus, setShowSamus] = useState(false)
  const [showChecklistGoa, setShowChecklistGoa] = useState(false)
  const [showPrint, setShowPrint] = useState(false)
  const [showCases, setShowCases] = useState(false)

  // navegação por tela (celular) x tela única (central)
  const view = useHashView()
  const wide = useWide()
  const voltarDe = useRef(null) // tela de onde se abriu Estatísticas, para o Fechar
  const show = (v) => wide || view === v
  // admin e gestor: Estatísticas e contatos das centrais SAMU (o servidor também barra)
  const staff = user?.role === 'admin' || user?.role === 'gestor'
  // Escala dos internos: admin e internos alocam; gestor só consulta
  const veEscala = staff || Boolean(user?.interno)
  // contatos das centrais SAMU: internos também consultam (editar segue com admin/gestor)
  const veContatos = staff || Boolean(user?.interno)
  // Inscrições do COSM 2: CPF e contato de candidatos, só o admin (o servidor também barra)
  const veInscricoes = user?.role === 'admin'
  useEffect(() => {
    if ((view === 'stats' && !staff) || (view === 'escala' && !veEscala) || (view === 'inscricoes' && !veInscricoes)) go('hub')
  }, [view, staff, veEscala, veInscricoes])
  const voltar = (de) => go(voltarDe.current && voltarDe.current !== de ? voltarDe.current : 'hub')

  // ocorrência
  const [scene, setScene] = useState(null)
  const [sceneLabel, setSceneLabel] = useState('')
  const [scenePlace, setScenePlace] = useState(null) // {bairro, cidade} curtos p/ lista e cabeçalho
  // local fixado: clique acidental no mapa não move a cena (só a busca move)
  const [sceneLock, setSceneLock] = useState(false)
  const [q, setQ] = useState('')
  const [geoResults, setGeoResults] = useState(null)
  const [geoBusy, setGeoBusy] = useState(false)
  const [caseId, setCaseId] = useState('')
  const [notes, setNotes] = useState('')

  // ficha do paciente (PII) — vive só no cliente, nunca no snapshot do servidor
  const [patient, setPatient] = useState(emptyPatient)
  const updatePatient = (k, v) => setPatient((p) => ({ ...p, [k]: v }))

  // origem do acionamento e dados da central que pediu (sem dado de paciente)
  const [origemCaso, setOrigemCaso] = useState('samu')
  const [cer, setCer] = useState({})        // {numero, unidade} — solicitação da CER
  const [pulsarInfo, setPulsarInfo] = useState(null) // {municipio, ibge, regiao, ambulancia} — veio da tela PULSAR
  // várias vítimas na mesma ocorrência (lib/vitimas.js); [] = uma só
  const [vitimas, setVitimas] = useState([])
  const [vitimaSel, setVitimaSel] = useState(1) // de quem é a ficha na tela
  // comparativo de destino: hospitais pedidos à mão além dos automáticos
  const [cmpExtra, setCmpExtra] = useState([])
  // anéis de 125/300 km em volta da decolagem; alcanceTs enquadra o de 300
  const [showAneis, setShowAneis] = useState(true)
  const [alcanceTs, setAlcanceTs] = useState(0)

  // checklist
  const [manualChecked, setManualChecked] = useState({})
  const [autoOverrides, setAutoOverrides] = useState({})
  const [critTexts, setCritTexts] = useState({}) // texto dos critérios livres ("Outro")
  // sugestão de critérios pela IA (servidor com ANTHROPIC_API_KEY); null = não configurada
  const [iaOn, setIaOn] = useState(false)
  const [iaSug, setIaSug] = useState(null) // {loading} | {err} | {criterios, centro, justificativa, faltam}
  useEffect(() => { api.iaStatus().then((r) => setIaOn(!!r.disponivel)).catch(() => setIaOn(false)) }, [])
  const [gateManual, setGateManual] = useState({})
  const [gateOverrides, setGateOverrides] = useState({})
  // por que o regulador contrariou a avaliação automática: {gateId: texto}
  const [gateJust, setGateJust] = useState({})

  // recursos / destino
  const [hospitalId, setHospitalId] = useState(cfg.hospitals[0]?.id || '')
  // hospital de destino fora da lista da Config (buscado no campo Destino):
  // vai gravado no caso — ver lib/hospital-destino.js
  const [hospitalCustom, setHospitalCustom] = useState(null)
  const [hq, setHq] = useState('')               // busca de hospital fora da lista
  const [hResults, setHResults] = useState(null)
  const [hBusy, setHBusy] = useState(false)
  const [landingSel, setLandingSel] = useState('auto') // 'auto' | 'lz' | id de heliponto
  const [ambEta, setAmbEta] = useState('')
  const [ambSug, setAmbSug] = useState(null)

  // dados externos
  const [wxScene, setWxScene] = useState(null)
  const [wxBase, setWxBase] = useState(null)
  const [wxErr, setWxErr] = useState(null)
  const [metar, setMetar] = useState(null)
  const [lzList, setLzList] = useState(null)
  const [lzErr, setLzErr] = useState(null)
  const [lzLoading, setLzLoading] = useState(false)
  const [obstacles, setObstacles] = useState(null)
  const [route, setRoute] = useState(null)
  const [xferRoute, setXferRoute] = useState(null) // heliponto de desembarque → hospital
  const [routeErr, setRouteErr] = useState(null)

  const [lzSelId, setLzSelId] = useState(null)
  const [manualLz, setManualLz] = useState(null)
  // LZ fixada: cópia congelada da LZ em vigor (ver lib/origem.js). Enquanto
  // existe, clique no mapa ou na lista não troca o ponto de encontro, e mover
  // a cena (que refaz a busca de candidatos) não o apaga
  const [lzLock, setLzLock] = useState(null)
  // de onde a aeronave decola quando NÃO é da base (null = base). Ocorrências
  // emendadas saem do heliponto onde deixaram o paciente anterior
  const [origin, setOrigin] = useState(null)
  const [mapMode, setMapMode] = useState('scene')
  // aviso curto sobre o mapa quando um clique é ignorado (cena/LZ fixadas) —
  // antes o clique travado simplesmente não fazia nada, e parecia defeito
  const [mapHint, setMapHint] = useState(null)
  const hintTimerRef = useRef(null)
  const flashMapHint = (text) => {
    setMapHint(text)
    clearTimeout(hintTimerRef.current)
    hintTimerRef.current = setTimeout(() => setMapHint(null), 2800)
  }
  const [showObs, setShowObs] = useState(false)
  const [showPads, setShowPads] = useState(true) // camada de helipontos ANAC
  const [focus, setFocus] = useState(null)
  const [baseLayer, setBaseLayer] = useState(() => {
    try { return localStorage.getItem('skyrescue_baselayer') || 'dark' } catch (e) { return 'dark' }
  })
  const pickBaseLayer = (v) => {
    setBaseLayer(v)
    try { localStorage.setItem('skyrescue_baselayer', v) } catch (e) { /* ok */ }
  }

  // aeronave e equipe deste voo (lib/crew.js) + o cadastro de onde se escolhe
  const [crew, setCrew] = useState({})
  const [roster, setRoster] = useState([])
  const [showRoster, setShowRoster] = useState(false)
  const refreshRoster = async () => {
    try { const { members } = await api.listCrew(); setRoster(members) }
    catch (e) { /* sem rede: os campos aceitam nome livre */ }
  }
  useEffect(() => { refreshRoster() }, [])
  const addToRoster = async (m) => { await api.createCrew(m); await refreshRoster() }

  const [events, setEvents] = useState({})
  // intercorrências registradas em texto, cada uma presa à fase em que ocorreu
  // ({at, fase: id do último marco batido ou null, texto, tipo: null por ora})
  const [intercorrencias, setIntercorrencias] = useState([])
  const [wxChange, setWxChange] = useState(null) // {where, from, to, at, reasons} — meteo mudou de faixa após o acionamento
  const [cases, setCases] = useState([])
  const [casesErr, setCasesErr] = useState('')
  // id do caso no banco. null = ainda não salvo; 'tmp-…' = criado sem rede,
  // esperando na caixa de saída (lib/outbox.js) o id de verdade
  const [dbId, setDbId] = useState(null)
  const dbIdRef = useRef(null)
  useEffect(() => { dbIdRef.current = dbId }, [dbId])
  const noServidor = dbId != null && !outbox.isTmp(dbId)
  // estado da rede para a tela (o indicador da barra tem o detalhe)
  const [, setRedeTick] = useState(0)
  useEffect(() => outbox.subscribe(() => setRedeTick((n) => n + 1)), [])
  const semRede = !outbox.status(user?.id).online
  // sessão nova nesta tela: a caixa de saída reconfirma quem está logado
  useEffect(() => { outbox.resetAuth(); outbox.flush() }, [user?.id])
  // divergências pendentes da ficha do caso aberto (só a contagem viaja no poll)
  const [conflitos, setConflitos] = useState(0)
  const [saving, setSaving] = useState(false)
  const [notifying, setNotifying] = useState(false)
  const [notifyMsg, setNotifyMsg] = useState(null) // {ok, text} do acionamento do grupo
  // grupo da missão deste caso: null = nunca acionado, 'ativa', 'encerrada'
  const [missionOpen, setMissionOpen] = useState(null)
  const [saveFlash, setSaveFlash] = useState(false) // confirmação transitória de gravação
  const [saveErr, setSaveErr] = useState('')

  const refreshCases = async () => {
    try { const { cases } = await api.listCases(); setCases(cases); setCasesErr('') }
    catch (e) { setCasesErr(e.message || 'falha ao carregar casos') }
  }
  // a lista se atualiza sozinha: um caso aberto por outro regulador tem que
  // aparecer sem ninguém recarregar a página. Cadência folgada (30 s) — aqui a
  // novidade é "existe um caso novo", não segundos de diferença.
  useEffect(() => {
    const id = setInterval(refreshCases, 30_000)
    const onVis = () => { if (!document.hidden) refreshCases() }
    document.addEventListener('visibilitychange', onVis)
    return () => { clearInterval(id); document.removeEventListener('visibilitychange', onVis) }
  }, [])

  // pontos de pouso sugeridos pela comunidade (pendentes + validados)
  const [communityLz, setCommunityLz] = useState([])
  const [showComm, setShowComm] = useState(false)
  // modo navegação do piloto (GPS) virou tela: view === 'nav'
  const [commDraft, setCommDraft] = useState(null) // {lat, lon} clicado no mapa
  // fotos dos pontos de pouso: o ponto tocado no mapa e a contagem por ponto
  // (uma chamada só alimenta o selo de câmera de todos os marcadores)
  const [photoLz, setPhotoLz] = useState(null)
  const [photoCounts, setPhotoCounts] = useState({})
  const refreshPhotoCounts = async () => {
    try { const { counts } = await api.lzPhotoCounts(); setPhotoCounts(counts) }
    catch (e) { /* camada opcional — segue sem os selos */ }
  }
  const communityRef = useRef([]) // leitura na busca de LZ sem refazer o Overpass a cada refresh
  communityRef.current = communityLz
  const refreshCommunity = async () => {
    try { const { points } = await api.listCommunityLz(); setCommunityLz(points) }
    catch (e) { /* camada opcional — segue sem ela */ }
  }
  useEffect(() => { refreshCases(); refreshCommunity(); refreshPhotoCounts() }, [])

  // rastreamento da aeronave: o modo navegação do piloto reporta a posição;
  // aqui a regulação consulta a cada 10 s e mostra o heli no mapa enquanto
  // o dado estiver fresco (<90 s). O rastro é acumulado no cliente.
  const [acft, setAcft] = useState(null)
  const acftTrailRef = useRef([])
  useEffect(() => {
    let alive = true
    const tick = async () => {
      try {
        const { position } = await api.getAircraft()
        if (!alive) return
        const fresh = position && Date.now() - new Date(position.reported_at).getTime() < 90_000
        if (fresh) {
          const t = acftTrailRef.current
          const last = t[t.length - 1]
          if (!last || last[0] !== position.lat || last[1] !== position.lon) t.push([position.lat, position.lon])
          if (t.length > 300) t.shift()
          setAcft({ ...position, trail: [...t] })
        } else {
          acftTrailRef.current = []
          setAcft(null)
        }
      } catch (e) { /* camada opcional */ }
    }
    tick()
    const id = setInterval(tick, 10_000)
    return () => { alive = false; clearInterval(id) }
  }, [])

  const seqRef = useRef(0)
  const routeSeqRef = useRef(0)
  const revGeoRef = useRef(0)      // invalida reverse-geocode de cliques antigos
  const pendingLzSelRef = useRef(null) // preserva lzSelId restaurado por loadCase

  const hospitals = useMemo(() => hospitaisComAvulso(cfg.hospitals, hospitalCustom), [cfg.hospitals, hospitalCustom])
  // Config + o hospital avulso do caso: é o que o mapa enxerga
  const cfgRun = useMemo(() => (hospitals === cfg.hospitals ? cfg : { ...cfg, hospitals }), [cfg, hospitals])
  const hospital = hospitals.find((h) => h.id === hospitalId) || null
  const escolherDestino = (id) => { setHospitalId(id); setLandingSel('auto') }
  // seletor de destino: Salvador/RMS, depois os centros de referência por
  // cidade (o HAN aparece nos dois: fica em Salvador e é a hemodinâmica de Camaçari)
  const gruposDestino = useMemo(() => {
    const g = [{ grupo: 'Salvador, RMS e outros', itens: hospitals.filter((h) => !h.avulso && (!refDe(h.id) || refDe(h.id).cidade === 'Salvador')) }]
    for (const c of CENTROS) g.push({ grupo: `Referência ${c.grupo}`, itens: c.hospitais.map((r) => hospitals.find((h) => h.id === r.id)).filter(Boolean) })
    const buscados = hospitals.filter((h) => h.avulso)
    if (buscados.length) g.push({ grupo: 'Buscado neste caso', itens: buscados })
    return g.filter((x) => x.itens.length)
  }, [hospitals])

  // a topbar pode quebrar em 2 linhas — o offset da faixa sticky segue a altura real
  useEffect(() => {
    const tb = document.querySelector('.topbar')
    if (!tb || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(() =>
      document.documentElement.style.setProperty('--topbar-h', tb.offsetHeight + 'px')
    )
    ro.observe(tb)
    return () => ro.disconnect()
  }, [])

  // heliponto de desembarque quando o hospital não tem heliponto próprio
  const assocHelipads = hospitalHelipads(cfg, hospital)
  const landingHelipad = useMemo(() => {
    if (!hospital || hospital.heliponto || landingSel === 'lz') return null
    if (landingSel === 'auto') return assocHelipads[0] || null
    return landingPoints(cfg).find((p) => p.id === landingSel) || null
    // eslint-disable-next-line
  }, [hospital, landingSel, cfg])

  // heliponto excluído na Config não pode ficar selecionado
  useEffect(() => {
    if (landingSel !== 'auto' && landingSel !== 'lz' && !landingPoints(cfg).some((p) => p.id === landingSel)) {
      setLandingSel('auto')
    }
  }, [cfg, landingSel])

  // ---------- busca de dados quando a cena muda ----------
  useEffect(() => {
    if (!scene) return
    const seq = ++seqRef.current
    setWxScene(null); setWxErr(null); setMetar(null)
    setLzList(null); setLzErr(null); setLzLoading(true); setObstacles(null)
    // preserva a LZ restaurada por loadCase; limpa nos demais casos
    setLzSelId(pendingLzSelRef.current); pendingLzSelRef.current = null

    fetchWeather(scene.lat, scene.lon)
      .then((w) => seq === seqRef.current && setWxScene(w))
      .catch((e) => seq === seqRef.current && setWxErr(e.message || String(e)))
    fetchMetar().then((m) => seq === seqRef.current && setMetar(m))

    // pontos validados da comunidade perto da cena entram no ranking de LZ
    // (mesmo raio ampliado dos helipontos: são pousos de rotina da equipe)
    const commNear = communityRef.current.filter(
      (p) => p.status === 'aprovado' && haversineKm(scene, p) * 1000 <= heliRadius(cfg.ops.lzRadiusM)
    )

    ;(async () => {
      try {
        const [lzEls, obEls] = await Promise.all([
          overpass(lzQuery(scene.lat, scene.lon, cfg.ops.lzRadiusM)),
          overpass(obstacleQuery(scene.lat, scene.lon, cfg.ops.lzRadiusM + 300)),
        ])
        if (seq !== seqRef.current) return
        const obs = parseObstacles(obEls)
        setObstacles(obs)
        setLzList(rankLZ(lzEls, scene, obs, { catalog: catalogNear(scene, heliRadius(cfg.ops.lzRadiusM)), community: commNear }))
      } catch (e) {
        if (seq === seqRef.current) {
          setLzErr(e.message || String(e))
          // OSM fora do ar não apaga os pontos conhecidos (catálogo + comunidade)
          const cat = catalogNear(scene, heliRadius(cfg.ops.lzRadiusM))
          if (cat.length || commNear.length) setLzList(rankLZ([], scene, null, { catalog: cat, community: commNear }))
        }
      } finally {
        if (seq === seqRef.current) setLzLoading(false)
      }
    })()
  }, [scene, cfg.ops.lzRadiusM]) // eslint-disable-line

  // meteo da base em efeito próprio: arrastar a base não zera LZ/cena
  useEffect(() => {
    if (!scene) return
    let alive = true
    setWxBase(null)
    fetchWeather(cfg.base.lat, cfg.base.lon)
      .then((w) => alive && setWxBase(w))
      .catch(() => {})
    return () => { alive = false }
  }, [scene, cfg.base.lat, cfg.base.lon])

  // rota terrestre cena -> hospital (Google Routes c/ trânsito, OSRM reserva)
  useEffect(() => {
    setRoute(null); setRouteErr(null)
    if (!scene || !hospital) return
    const seq = ++routeSeqRef.current
    groundRoute(scene, hospital, cfg.map?.googleKey)
      .then((r) => seq === routeSeqRef.current && setRoute(r))
      .catch((e) => seq === routeSeqRef.current && setRouteErr(e.message || String(e)))
  }, [scene, hospitalId, hospital?.lat, hospital?.lon, cfg.map?.googleKey]) // eslint-disable-line

  // Meteo reavaliada a cada 10 min enquanto a missão está em curso (do
  // acionamento autorizado até o paciente acolhido). Mudança de FAIXA
  // (favorável / marginal / desfavorável) na cena ou na base vira aviso em
  // destaque, para o interno avisar o comandante antes de ele descobrir no ar.
  const WX_REPOLL_MS = 10 * 60_000
  const missionEmCurso = !!events.decisao && !encerrada(events)
  const wxRef = useRef({ scene: null, base: null })
  wxRef.current = { scene: wxScene, base: wxBase }
  useEffect(() => {
    if (!scene || !missionEmCurso) return
    const rank = { ok: 0, warn: 1, fail: 2 }
    const check = async (where, lat, lon, setter) => {
      const w = await fetchWeather(lat, lon).catch(() => null)
      if (!w) return
      const prev = wxRef.current[where]
      setter(w)
      if (!prev) return
      const a = classifyWeather(prev), b = classifyWeather(w)
      if (a.level !== b.level && rank[b.level] != null) {
        setWxChange({ where, from: a.level, to: b.level, worse: rank[b.level] > (rank[a.level] ?? 0), at: w.at, reasons: b.reasons })
      }
    }
    const tick = () => {
      check('scene', scene.lat, scene.lon, setWxScene)
      check('base', cfg.base.lat, cfg.base.lon, setWxBase)
    }
    const id = setInterval(tick, WX_REPOLL_MS)
    return () => clearInterval(id)
  }, [scene, missionEmCurso, cfg.base.lat, cfg.base.lon]) // eslint-disable-line

  // rota do transbordo: heliponto de desembarque → hospital sem heliponto
  // (o tempo do transbordo deixa de ser constante e segue o fluxo terrestre)
  const xferSeqRef = useRef(0)
  useEffect(() => {
    setXferRoute(null)
    if (!hospital || hospital.heliponto || !landingHelipad) return
    const seq = ++xferSeqRef.current
    transferGroundRoute(landingHelipad, hospital, cfg.map?.googleKey)
      .then((r) => seq === xferSeqRef.current && setXferRoute(r))
      .catch(() => {})
  }, [hospital?.id, hospital?.heliponto, hospital?.lat, hospital?.lon, landingHelipad?.id, landingHelipad?.lat, landingHelipad?.lon, cfg.map?.googleKey]) // eslint-disable-line

  // sugestão de ETA de ambulância a partir das bases cadastradas
  useEffect(() => {
    setAmbSug(null)
    if (!scene || !cfg.ambBases?.length) return
    // todas as bases, da mais próxima à mais distante: o regulador marca a USA
    // que vai mandar num toque. ponytail: 10 rotas por cena (Google c/ trânsito
    // ou OSRM); se a conta pesar, rota só para as 4 primeiras e haversine no resto.
    const bases = cfg.ambBases
      .map((b) => ({ ...b, dKm: haversineKm(b, scene) }))
      .sort((a, b) => a.dKm - b.dKm)
    Promise.all(
      bases.map((b) =>
        groundRoute(b, scene, cfg.map?.googleKey)
          .then((r) => ({ id: b.id, code: b.id.toUpperCase(), name: b.name, min: Math.round(r.durMin * (r.traffic ? 1 : cfg.ground.trafficFactor)) }))
          .catch(() => null)
      )
    ).then((rs) => setAmbSug(rs.filter(Boolean).sort((a, b) => a.min - b.min)))
  }, [scene, cfg.ambBases, cfg.ground.trafficFactor, cfg.map?.googleKey]) // eslint-disable-line

  // ---------- cálculo ----------
  const lzLive = manualLz || (lzList || []).find((c) => c.id === lzSelId) || null
  // fixada, vale a cópia congelada; se o candidato ainda está na lista, o
  // objeto vivo (contorno da área no mapa, obstáculos da busca atual)
  const lzPoint = lzLock
    ? (lzLock.id != null && (lzList || []).find((c) => c.id === lzLock.id)) || lzLock
    : lzLive
  // sem ETA digitado, usa a melhor rota calculada base SAMU → cena — a
  // comparação terrestre × aéreo sai completa sem depender de estimativa manual
  // caso da CER: o paciente já está na unidade que pediu o GOA e quem leva é a
  // ambulância dela (como "unidade tem ambulância" no PULSAR) — 0 min até a
  // cena, não a base SAMU de Salvador mais próxima
  const ambUnid = origemCaso === 'cer'
    ? { id: 'unid', code: 'Unidade', name: cer.unidade?.trim() || 'unidade solicitante', min: 0, unid: true }
    : null
  const ambAuto = ambEta === '' ? ambUnid || (ambSug?.length ? ambSug[0] : null) : null
  // caso do PULSAR (interior): estrada sem o fator de trânsito de Salvador —
  // o mesmo critério da tela do PULSAR, para os números baterem com os de lá
  const cfgCalc = useMemo(
    () => (origemCaso === 'pulsar' ? { ...cfg, ground: { ...cfg.ground, trafficFactor: 1 } } : cfg),
    [cfg, origemCaso]
  )
  const ambEtaNum = ambEta !== '' ? Number(ambEta) : ambAuto ? ambAuto.min : null
  const acionTerr = acionamentoTerrestre(origemCaso, cer)
  const mission = useMemo(
    () =>
      computeMission({
        cfg: cfgCalc,
        scene,
        origin,
        hospital,
        lzPoint: lzPoint ? { lat: lzPoint.lat, lon: lzPoint.lon } : null,
        landingHelipad,
        groundRoute: route,
        transferRoute: xferRoute,
        ambulanceEtaMin: ambEtaNum,
        acionamentoMin: acionTerr,
      }),
    [cfgCalc, scene, origin, hospital, lzPoint, landingHelipad, route, xferRoute, ambEtaNum, acionTerr]
  )
  const autos = useMemo(() => autoChecks(mission), [mission])

  const isChecked = (id) => {
    const item = ITEM_BY_ID[id]
    if (item?.auto) {
      if (autoOverrides[id] !== undefined) return autoOverrides[id]
      return autos[id] === true
    }
    return !!manualChecked[id]
  }
  const isOverridden = (id) => autoOverrides[id] !== undefined
  const toggleItem = (id) => {
    const item = ITEM_BY_ID[id]
    if (item?.auto) setAutoOverrides((p) => ({ ...p, [id]: !isChecked(id) }))
    else setManualChecked((p) => ({ ...p, [id]: !p[id] }))
  }
  const resetAuto = (id) => setAutoOverrides((p) => { const n = { ...p }; delete n[id]; return n })

  const score = useMemo(() => computeScore(isChecked, critTexts), [manualChecked, autoOverrides, autos, critTexts]) // eslint-disable-line
  // "TCE grave · Pituba, Salvador": identifica o caso no cabeçalho e na lista
  const tag = useMemo(() => caseTag(isChecked, critTexts), [manualChecked, autoOverrides, autos, critTexts]) // eslint-disable-line
  const tagFull = [tag, placeShort(scenePlace)].filter(Boolean).join(' · ')

  // história clínica SEM identificação (nome, CPF, CNS, mãe, endereço ficam
  // fora): é só isto que vai para a IA
  const historiaClinica = () => {
    const L = []
    const idade = idadeTexto(patient)
    if (patient.sexo || idade) L.push(`Paciente: ${[patient.sexo, idade].filter(Boolean).join(', ')}`)
    if (patient.queixa) L.push(`Queixa / mecanismo: ${patient.queixa}`)
    if (patient.hipotese) L.push(`Hipótese: ${patient.hipotese}`)
    const sv = [['PA', patient.pa], ['FC', patient.fc], ['FR', patient.fr], ['SpO2', patient.spo2], ['GCS', patient.gcs], ['HGT', patient.hgt], ['Tax', patient.tax]]
      .filter(([, v]) => v).map(([k, v]) => `${k} ${v}`)
    if (sv.length) L.push(`Sinais vitais: ${sv.join(' · ')}`)
    if (patient.comorbidades) L.push(`Comorbidades: ${patient.comorbidades}`)
    if (patient.medUso) L.push(`Medicação em uso: ${patient.medUso}`)
    if (patient.procedimentos) L.push(`Procedimentos: ${patient.procedimentos}`)
    if (notes) L.push(`Observações da regulação: ${notes}`)
    return L.join('\n')
  }
  const pedirSugestao = async () => {
    const historia = historiaClinica()
    if (historia.length < 15) return
    setIaSug({ loading: true })
    const opcoes = SECTIONS.filter((s) => s.id === 'grav' || s.id === 'centro')
      .flatMap((s) => (s.items || s.groups.flatMap((g) => g.items.map((it) => ({ ...it, grupo: g.name }))))
        .filter((it) => !it.text).map((it) => ({ id: it.id, label: it.label, grupo: it.grupo || (s.id === 'centro' ? 'Centro especializado' : null) })))
    try { setIaSug(await api.iaCriterios(historia, opcoes)) }
    catch (e) { setIaSug({ err: e.message || String(e) }) }
  }
  const aplicarSugestao = () => {
    if (!iaSug?.criterios) return
    const ids = [...iaSug.criterios, ...iaSug.centro]
    setManualChecked((p) => ({ ...p, ...Object.fromEntries(ids.map((id) => [id, true])) }))
    setIaSug(null)
  }

  // Hora de referência da avaliação. Enquanto o caso está sendo avaliado ao
  // vivo acompanha o relógio (tick de 30 s); quando o acionamento é autorizado,
  // ou quando um caso salvo é reaberto, congela na hora do acionamento. É essa
  // hora — não a da impressão — que ancora a janela diurna.
  const [caseRefAt, setCaseRefAt] = useState(null) // hora gravada no caso reaberto
  const refAt = events.decisao ?? caseRefAt // null = avaliação ao vivo
  const [nowTick, setNowTick] = useState(() => Date.now())
  useEffect(() => {
    if (refAt) return
    const id = setInterval(() => setNowTick(Date.now()), 30_000)
    return () => clearInterval(id)
  }, [refAt])
  const refMs = refAt ?? nowTick
  // pôr do sol do dia da avaliação (casos reabertos em outro dia não podem usar
  // o pôr do sol de hoje, que é o que a previsão devolve)
  const [refSunset, setRefSunset] = useState(null)
  const sameDay = (a, b) => new Date(a).toDateString() === new Date(b).toDateString()
  const sunsetISO =
    (refSunset && !sameDay(refMs, Date.now()) ? refSunset : null) ||
    wxScene?.sunset || wxBase?.sunset || refSunset

  const daylight = useMemo(
    () =>
      daylightCheck({
        sunsetISO,
        // janela VFR precisa cobrir também o voo de retorno à base
        airTotalMin: mission?.missionEndMin ?? mission?.airTotal,
        nightAllowed: cfg.ops.nightAllowed,
        marginMin: cfg.ops.sunsetMarginMin,
        refMs,
      }),
    [sunsetISO, mission, cfg.ops.nightAllowed, cfg.ops.sunsetMarginMin, refMs]
  )

  const lzStatus = useMemo(() => statusLz({ lzList, lzErr, manualLz, lzLock }), [lzList, lzErr, manualLz, lzLock])

  const autoStatus = {
    weather: !scene ? 'unknown' : (!wxScene && !wxErr ? 'unknown' : combinedWeatherStatus(wxScene, wxBase)),
    daylight: daylight.status,
    lz: lzStatus,
    range: rangeCheck(mission?.missionKm, cfg.aircraft).status,
  }
  const gates = useMemo(
    () => evaluateGates(autoStatus, gateManual, gateOverrides),
    // eslint-disable-next-line
    [JSON.stringify(autoStatus), gateManual, gateOverrides]
  )
  const rec = scene ? recommendation(score, gates) : null

  // hospitais sugeridos pelo perfil clínico
  const wantedTags = useMemo(() => {
    const t = new Set()
    if (isChecked('c_trauma') || isChecked('g_energia') || isChecked('g_tce') || isChecked('g_fraturas')) t.add('trauma')
    if (isChecked('c_neuro') || isChecked('g_tce')) t.add('neuro')
    if (isChecked('c_hemo') || isChecked('g_iam')) t.add('hemodinamica')
    if (isChecked('g_iam')) t.add('iam')
    if (isChecked('g_avc')) t.add('avc')
    if (isChecked('c_queimados') || isChecked('g_queimadura')) t.add('queimados')
    if (isChecked('c_utiped') || isChecked('g_ped_trauma') || isChecked('g_ped_choque') || isChecked('g_ped_sepse') || isChecked('g_ped_resp')) t.add('ped')
    if (isChecked('g_ob_hemorragia') || isChecked('g_ob_eclampsia') || isChecked('g_ob_emergencia')) t.add('obst')
    return t
    // eslint-disable-next-line
  }, [manualChecked, autoOverrides, autos])

  // ---------- comparativo de destino ----------
  // O mesmo paciente levado a outro hospital: os compatíveis com o perfil
  // marcado mais próximos, os da mesma referência (HGC × HAN) e os pedidos à
  // mão. Mesma decolagem, LZ e ambulância; muda o hospital.
  const candidatosCmp = useMemo(
    () => candidatosComparar({ scene, atual: hospital, hospitals, tags: [...wantedTags], extras: cmpExtra }),
    [scene, hospital, hospitals, wantedTags, cmpExtra]
  )
  const rotasCmp = useRotas(scene, candidatosCmp.filter((h) => h.id !== hospital?.id), cfg.map?.googleKey)
  const linhasCmp = useMemo(() => candidatosCmp.map((h) => {
    const atual = h.id === hospital?.id
    const rr = atual ? (route ? { r: route } : routeErr ? { err: routeErr } : null) : rotasCmp[h.id]
    const m = atual ? mission : computeMission({
      cfg: cfgCalc, scene, origin, hospital: h,
      lzPoint: lzPoint ? { lat: lzPoint.lat, lon: lzPoint.lon } : null,
      landingHelipad: hospitalHelipads(cfg, h)[0] || null,
      groundRoute: rr?.r || null, transferRoute: null, ambulanceEtaMin: ambEtaNum, acionamentoMin: acionTerr,
    })
    const ref = refDe(h.id)
    const autonomia = m ? rangeCheck(m.missionKm, cfg.aircraft).status : null
    return {
      id: h.id, atual, extra: cmpExtra.includes(h.id),
      nome: ref ? `${ref.sigla} · ${h.name}` : h.name,
      sub: ref ? ref.cidade : h.heliponto ? 'heliponto próprio' : 'sem heliponto (transbordo)',
      recursos: ref?.recursos || null,
      air: m?.airTotal ?? null, gnd: m?.ground?.total ?? null,
      gndCarregando: !rr && ambEtaNum != null, gndErro: rr?.err,
      aviso: autonomia === 'fail' ? 'além da autonomia (ida e volta)' : autonomia === 'warn' ? 'autonomia no limite' : null,
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [candidatosCmp, rotasCmp, hospital, route, routeErr, mission, cfgCalc, scene, origin, lzPoint, ambEtaNum, acionTerr, cmpExtra])
  const opcoesCmp = useMemo(() => {
    const fora = (h) => !candidatosCmp.some((x) => x.id === h.id)
    return [
      { grupo: 'Salvador e RMS', itens: hospitals.filter((h) => !refDe(h.id) && !h.avulso && fora(h)).map((h) => ({ id: h.id, nome: h.name })) },
      ...CENTROS.map((c) => ({
        grupo: `Referência ${c.grupo}`,
        itens: c.hospitais.filter((r) => hospitals.some((h) => h.id === r.id) && fora(r)).map((r) => ({ id: r.id, nome: `${r.sigla} — ${r.name}` })),
      })),
    ].filter((g) => g.itens.length)
  }, [hospitals, candidatosCmp])

  // ---------- alertas ----------
  const alerts = useMemo(
    () => alertasDoCenario({ cfg, hospital, landingHelipad, lzPoint, scene, daylight, weather: autoStatus.weather, routeErr, mission, xferRoute, origin }),
    [cfg, hospital, landingHelipad, lzPoint, scene, daylight, autoStatus.weather, routeErr, mission, xferRoute, origin]
  )

  // ---------- ações ----------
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

  // hospital de destino fora da lista: mesma busca do local da ocorrência
  // (nome/endereço, "lat, lon") + link do Google Maps, como na Config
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

  const selectPlace = (r) => {
    const seq = ++revGeoRef.current
    setScene({ lat: r.lat, lon: r.lon })
    setSceneLabel(r.label)
    setScenePlace(r.place || null)
    setGeoResults(null)
    setManualLz(null)
    // coordenadas digitadas não trazem bairro/cidade: busca no reverso
    if (!r.place) reversePlace(r.lat, r.lon).then((p) => { if (seq === revGeoRef.current && p.place) setScenePlace(p.place) })
  }

  const onMapClick = async (lat, lon, mode) => {
    if (mode === 'suggest') {
      // clique só dá o ponto de partida — as coordenadas seguem editáveis no formulário
      setCommDraft({ lat, lon })
      setShowComm(true)
      setMapMode('scene')
    } else if (mode === 'origin') {
      setOrigin(origemDoPonto(lat, lon))
      setMapMode('scene')
    } else if (mode === 'lz') {
      setMapMode('scene')
      if (lzLock) { flashMapHint('LZ fixada — destrave a LZ para marcar outra.'); return }
      setManualLz({ lat, lon })
      setLzSelId(null)
    } else {
      // local fixado — ou LZ fixada, que pressupõe a cena definida: clique
      // acidental no mapa não move a ocorrência (a busca continua movendo)
      if (scene && (sceneLock || lzLock)) {
        flashMapHint(sceneLock
          ? 'Local fixado — o clique não move a ocorrência. Destrave em "Local da ocorrência" ou use a busca.'
          : 'LZ fixada — o clique não move a ocorrência. Destrave a LZ para mudar o local.')
        return
      }
      const seq = ++revGeoRef.current
      setScene({ lat, lon })
      setSceneLabel('Ponto marcado no mapa')
      setScenePlace(null)
      setManualLz(null)
      setGeoResults(null)
      const r = await reversePlace(lat, lon)
      if (seq !== revGeoRef.current) return
      if (r.label) setSceneLabel(r.label)
      setScenePlace(r.place)
    }
  }

  // escolha da LZ pela lista: travada, não troca (o painel mostra o porquê)
  const selectLz = (id) => {
    if (lzLock) return
    setLzSelId(id === lzSelId ? null : id)
    setManualLz(null)
  }
  // "Usar como LZ" no modal do marcador: candidato da lista vira a escolha;
  // fora da lista (ponto distante, catálogo omitido), entra como LZ manual
  const usarPontoComoLz = (p) => {
    if (lzLock) return
    const cand = (lzList || []).find((c) => String(c.id) === p.ref)
    if (cand) { setLzSelId(cand.id); setManualLz(null) }
    else { setManualLz({ lat: p.lat, lon: p.lon, name: p.name }); setLzSelId(null) }
  }
  const toggleLzLock = () => {
    if (lzLock) {
      // destravar devolve a mesma LZ como escolha comum — nada se perde. Se o
      // candidato saiu da lista (a cena mudou), ela volta como LZ manual
      const cand = lzLock.id != null && (lzList || []).find((c) => c.id === lzLock.id)
      if (cand) { setLzSelId(cand.id); setManualLz(null) }
      else { setManualLz({ lat: lzLock.lat, lon: lzLock.lon, name: lzLock.name }); setLzSelId(null) }
      setLzLock(null)
    } else if (lzPoint) {
      setLzLock(congelaLz(lzPoint))
    }
  }

  // "mesma equipe do caso anterior": no plantão a equipe costuma ser a mesma
  const crewAnterior = useMemo(() => {
    for (const c of cases) { // mais recente primeiro
      if (dbId != null && String(c.id) === String(dbId)) continue
      const at = new Date(c.updated_at).getTime()
      if (Date.now() - at > 24 * 3600_000) break
      if (crewFilled(c.crew)) return { ref: c.case_ref || `#${c.id}`, at, crew: c.crew }
    }
    return null
  }, [cases, dbId])

  // ---------- decolagem ----------
  const opcoesOrigem = useMemo(() => origemOpcoes(cfg), [cfg])
  const emenda = useMemo(
    () => (origin || !scene ? null : sugestaoEmenda(cases, dbId, opcoesOrigem)),
    [cases, dbId, opcoesOrigem, origin, scene]
  )
  const escolherOrigem = (v) => {
    if (v === 'base') setOrigin(null)
    else if (v === 'acft') { if (acft) setOrigin(origemDaAeronave(acft)) }
    else if (v === 'mapa') { setMapMode('origin'); verMapa() }
    else {
      const o = opcoesOrigem.find((x) => x.key === v)
      if (o) setOrigin({ key: o.key, kind: o.kind, name: o.name, lat: o.lat, lon: o.lon })
    }
  }

  // horário marcado/ajustado vai direto ao servidor (e ao grupo, se a missão
  // foi acionada) — sem esperar o "Atualizar caso". Debounce: o input de hora
  // dispara onChange a cada tecla e mandaria "(corrigido)" repetido ao grupo.
  // Se estiver sem sinal (comum em voo), o horário entra numa fila local e é
  // reenviado quando a conexão voltar — ver lib/outbox.js.
  const evtTimersRef = useRef({})
  // marcar "Acionamento do GOA autorizado" ACIONA o grupo no servidor (o médico
  // não precisa clicar "Grupo da missão" também). A resposta diz se o bot
  // conseguiu falar — sem isso ele não teria como saber que o grupo ficou mudo.
  const onEventSaved = (r) => {
    if (r?.mission === 'aberta') {
      setMissionOpen('ativa')
      setNotifyMsg({ ok: true, text: 'Acionamento autorizado — briefing enviado ao grupo da missão.' })
    } else if (r?.mission === 'erro') {
      setNotifyMsg({ ok: false, text: `Horário gravado, mas o grupo NÃO foi acionado: ${r.missionError || 'falha no Telegram'}` })
    }
  }
  const pushEvent = (id, ts, delay = 1200, nota) => {
    if (dbId == null) return // caso ainda não salvo: fica só local, como antes
    clearTimeout(evtTimersRef.current[id])
    // a entrada SAI do mapa ao disparar: enquanto ela existe, o poll de tempo
    // real não toca neste marco. Se ficasse para trás, a tela nunca mais
    // aceitaria a correção do horário feita em outra tela.
    evtTimersRef.current[id] = setTimeout(() => {
      delete evtTimersRef.current[id]
      // caixa de saída: sem sinal o horário fica no aparelho e sobe depois,
      // com o carimbo original. A resposta chega por outbox.onResult.
      outbox.sendEvent(user?.id, outbox.resolveId(dbId), id, ts, nota)
    }, delay)
  }
  const markEvent = (id) => {
    const ts = Date.now()
    setEvents((p) => ({ ...p, [id]: ts }))
    pushEvent(id, ts)
  }
  // Cancelar o envio é desfecho: encerra a missão no grupo com o motivo. O
  // motivo fica no caso como intercorrência (sincroniza e sai no PDF).
  const cancelarEnvio = (motivo) => {
    const ts = Date.now()
    setIntercorrencias((p) => [...p, { at: ts, fase: ultimoMarco(events), texto: `Envio do helicóptero cancelado — ${motivo}`, tipo: 'cancelamento' }])
    setEvents((p) => ({ ...p, cancelado: ts }))
    pushEvent('cancelado', ts, 0, motivo)
  }
  // marcação rápida (um toque): segura o envio até a janela de "desfazer"
  // fechar, para um toque acidental não ecoar no grupo do Telegram
  const quickMarkEvent = (id, ts) => {
    setEvents((p) => ({ ...p, [id]: ts }))
    pushEvent(id, ts, 6500)
  }
  const undoEvent = (id) => {
    clearTimeout(evtTimersRef.current[id])
    delete evtTimersRef.current[id]
    setEvents((p) => { const n = { ...p }; delete n[id]; return n })
  }
  const editEvent = (id, hhmm) => {
    if (!hhmm) return // campo limpo durante a edição — mantém o horário anterior
    const [h, m] = hhmm.split(':').map(Number)
    if (!Number.isFinite(h) || !Number.isFinite(m)) return
    // A data vem do CASO, não do relógio: corrigir amanhã o horário de hoje
    // gravava a hora certa no dia errado (e a cronologia ficava com +24 h).
    // Referência: o próprio marco, senão o marco anterior, senão a avaliação;
    // entre ontem/hoje/amanhã vale o mais próximo dela (virada da meia-noite).
    const idx = MILESTONES.findIndex((x) => x.id === id)
    const anterior = MILESTONES.slice(0, idx).reverse().find((x) => events[x.id])
    const ref = events[id] || (anterior && events[anterior.id]) || refMs
    const d = new Date(ref); d.setHours(h, m, 0, 0)
    const ts = [-864e5, 0, 864e5].map((k) => d.getTime() + k)
      .sort((a, b) => Math.abs(a - ref) - Math.abs(b - ref))[0]
    setEvents((p) => ({ ...p, [id]: ts }))
    pushEvent(id, ts)
  }

  // ---------- a ocorrência ao vivo, em todas as telas ----------
  // A mesma ocorrência é acompanhada em vários lugares ao mesmo tempo: a
  // regulação no PC, o médico no celular, o piloto no modo navegação. Quando um
  // toca "Decolagem para a cena", tem que aparecer nas outras telas — sem F5, e não
  // só no grupo do Telegram.
  //
  // Poll de 5 s do estado mínimo do caso, mesma escolha do rastreamento:
  // atravessa Cloudflare/nginx e rede de celular sem manutenção, e nesta
  // cadência (marcos separados por minutos) ninguém percebe diferença para SSE.
  const eventsRef = useRef(events)
  useEffect(() => { eventsRef.current = events }, [events])
  const sinceRef = useRef(null)      // updated_at da última resposta desta tela
  const baseRef = useRef(null)       // último snapshot VINDO do servidor
  const [liveMsg, setLiveMsg] = useState(null)   // o que chegou de outra tela

  // Campos que uma PESSOA edita: os únicos que sincronizam e os únicos que
  // disparam gravação. Os derivados (score, tempos, lzPoint, recomendação) cada
  // tela recalcula da SUA Config — que é local do navegador. Se eles entrassem
  // na comparação, duas telas com Config diferente se regravariam em ping-pong
  // para sempre. Eles vão junto na gravação; só não mandam nela.
  const CAMPOS_VIVOS = [
    'id', 'scene', 'sceneLabel', 'scenePlace', 'notes', 'hospitalId', 'hospitalCustom', 'landingSel', 'ambEta',
    'manualChecked', 'autoOverrides', 'critTexts', 'gateManual', 'gateOverrides', 'gateJust', 'lzSelId', 'manualLz',
    'intercorrencias', 'lzLock', 'origin', 'crew', 'origemCaso', 'cer', 'pulsar', 'vitimas', 'comparar',
  ]
  // calculados por cada tela a partir da SUA Config; viajam junto na gravação
  // (alimentam a lista de casos e o relatório) mas nunca disparam gravação
  const DERIVADOS = ['ts', 'hospitalName', 'lzPoint', 'landingName', 'landingPoint', 'scoreTotal',
    'band', 'recommendation', 'gatesOk', 'mission', 'caseTag']
  const mesmo = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null)
  // assinatura do que é AUTORAL no caso — muda => há o que gravar
  const assinaturaViva = (s) =>
    JSON.stringify([...CAMPOS_VIVOS.map((k) => s?.[k] ?? null), s?.events ?? null])

  // aplica no formulário um campo que veio de outra tela
  const SETTERS = {
    id: setCaseId, scene: setScene, sceneLabel: setSceneLabel, scenePlace: setScenePlace, notes: setNotes,
    hospitalId: setHospitalId, hospitalCustom: setHospitalCustom, landingSel: setLandingSel, ambEta: setAmbEta,
    manualChecked: setManualChecked, autoOverrides: setAutoOverrides, critTexts: setCritTexts,
    gateManual: setGateManual, gateOverrides: setGateOverrides, gateJust: setGateJust,
    lzSelId: setLzSelId, manualLz: setManualLz, intercorrencias: setIntercorrencias,
    lzLock: setLzLock, origin: setOrigin, crew: setCrew,
    origemCaso: setOrigemCaso, cer: setCer, pulsar: setPulsarInfo, vitimas: setVitimas, comparar: setCmpExtra,
  }
  const ROTULOS = {
    id: 'identificador', scene: 'local da ocorrência', sceneLabel: 'local da ocorrência', scenePlace: 'local da ocorrência',
    notes: 'observações', hospitalId: 'hospital de destino', hospitalCustom: 'hospital de destino', landingSel: 'ponto de desembarque',
    ambEta: 'tempo da ambulância', manualChecked: 'pontuação', autoOverrides: 'pontuação', critTexts: 'pontuação',
    gateManual: 'condições operacionais', gateOverrides: 'condições operacionais', gateJust: 'condições operacionais',
    lzSelId: 'LZ escolhida', manualLz: 'LZ escolhida', intercorrencias: 'intercorrências',
    lzLock: 'LZ fixada', origin: 'local de decolagem', crew: 'aeronave e equipe',
    origemCaso: 'origem do acionamento', cer: 'solicitação da CER', pulsar: 'dados do PULSAR', vitimas: 'vítimas', comparar: 'comparativo de destino',
  }
  // vazio de cada campo: input controlado do React não aceita null
  const VAZIO = {
    id: '', sceneLabel: '', scenePlace: null, notes: '', ambEta: '', landingSel: 'auto',
    hospitalId: cfg.hospitals[0]?.id || '', hospitalCustom: null, scene: null, lzSelId: null, manualLz: null,
    manualChecked: {}, autoOverrides: {}, critTexts: {}, gateManual: {}, gateOverrides: {}, gateJust: {}, intercorrencias: [],
    lzLock: null, origin: null, crew: {},
    origemCaso: 'samu', cer: {}, pulsar: null, vitimas: [], comparar: [],
  }
  const clientIdRef = useRef(Math.random().toString(36).slice(2, 10) + Date.now().toString(36))
  const ultimoSalvoRef = useRef(null)   // assinatura viva que já está no servidor
  const enviandoRef = useRef(new Set()) // campos com gravação nossa em voo
  const [autoSave, setAutoSave] = useState(null) // {at} | {err}

  // aba oculta consulta MENOS, nunca "nada": kiosk, webview e painel embutido
  // mentem no document.hidden (alguns dizem oculto com a tela na frente), e uma
  // tela de regulação muda por causa disso é justamente o defeito a evitar
  const LIVE_MS = 5000
  const LIVE_MS_OCULTA = 30_000
  useEffect(() => {
    if (dbId == null || outbox.isTmp(dbId)) return // caso só local: nada a consultar
    let alive = true
    let ultimo = 0
    const tick = async (forcar) => {
      const espera = document.hidden ? LIVE_MS_OCULTA : LIVE_MS
      if (!forcar && Date.now() - ultimo < espera - 500) return
      ultimo = Date.now()
      try {
        const r = await api.liveCase(dbId, sinceRef.current)
        outbox.netOk()
        if (!alive) return
        setMissionOpen(r.missionStatus || null)
        setConflitos(r.patientConflicts || 0)

        // ---- ficha do paciente ----
        // No poll viaja só o carimbo de tempo (PII não entra numa resposta que
        // se repete a cada 5 s). Mudou lá => busca a ficha. Precisa vir ANTES
        // do `unchanged`: a ficha muda sem tocar em cases.updated_at, e no
        // caminho curto ela ficaria invisível para sempre.
        if (r.patientAt && r.patientAt !== patientAtRef.current) {
          puxarFicha(dbId)
            .then((base) => { if (base && alive) setLiveMsg({ quais: 'ficha do paciente', by: r.updatedBy }) })
        }

        if (r.unchanged) return
        sinceRef.current = r.updatedAt
        const remoto = r.snapshot || {}
        const base = baseRef.current
        baseRef.current = remoto
        const chamou = []

        // ---- marcos ----
        // um marco que esta tela acabou de tocar (POST em voo, fila offline ou
        // debounce aberto) é MAIS novo que o servidor — nunca sobrescrever
        const pend = outbox.pendingEvents(dbId)
        const prevEv = eventsRef.current
        const chegaram = Object.entries(remoto.events || {}).filter(
          ([id, ts]) => ts && !pend.has(id) && !evtTimersRef.current[id] && prevEv[id] !== ts
        )
        if (chegaram.length) {
          eventsRef.current = { ...prevEv, ...Object.fromEntries(chegaram) }
          setEvents((p) => ({ ...p, ...Object.fromEntries(chegaram) }))
          chamou.push(...chegaram.map(([id, ts]) =>
            `${marcoLabel(id)} ${fmtClock(ts)}`))
        }

        // ---- o resto do caso ----
        // Campo a campo, comparando com o último estado VINDO DO SERVIDOR (não
        // com o nosso): assim uma alteração remota no destino não desfaz a
        // marcação que este operador está fazendo no checklist, e a nossa
        // própria gravação, já refletida na base, não se reaplica.
        //
        // O que NÃO fazer (e eu fiz): descartar a resposta inteira quando o
        // último a gravar fomos nós. A mesma resposta carrega o que as OUTRAS
        // telas gravaram antes — com duas pessoas editando ao mesmo tempo, cada
        // tela via a si própria como última gravadora e engolia a mudança da
        // outra em silêncio, ficando parada para sempre.
        if (base) {
          const tocados = []
          for (const k of CAMPOS_VIVOS) {
            if (enviandoRef.current.has(k)) continue // nossa gravação em voo
            if (mesmo(remoto[k], base[k])) continue
            SETTERS[k]?.(remoto[k] ?? VAZIO[k])
            tocados.push(ROTULOS[k] || k)
          }
          if (tocados.length) chamou.push(...[...new Set(tocados)])
        }

        if (chamou.length) {
          // o que veio de fora já está na tela; a assinatura passa a ser a do
          // servidor para a gravação automática não devolver o mesmo conteúdo
          ultimoSalvoRef.current = assinaturaViva(remoto)
          setLiveMsg({ quais: chamou.join(' · '), by: r.updatedBy })
        }
      } catch (e) {
        // sem rede a tela segue com o que tem; o indicador da barra avisa
        if (!e?.status) outbox.netDown()
      }
    }
    tick(true)
    const id = setInterval(tick, LIVE_MS)
    // voltar para a aba tem que mostrar o estado de agora, não o de 30 s atrás
    const onVis = () => { if (!document.hidden) tick(true) }
    document.addEventListener('visibilitychange', onVis)
    return () => { alive = false; clearInterval(id); document.removeEventListener('visibilitychange', onVis) }
  }, [dbId])

  const destinoLabel = () => {
    if (!hospital) return '—'
    if (hospital.heliponto) return `${hospital.name} (heliponto próprio)`
    if (landingHelipad) return `${hospital.name} (desembarque: ${landingHelipad.name} + transbordo)`
    return `${hospital.name} (sem heliponto → LZ + transbordo)`
  }

  const resumoText = () => {
    const L = []
    L.push('SKYRESCUE — RESUMO DE ACIONAMENTO')
    L.push(`${new Date().toLocaleString('pt-BR')}  ${caseId ? '· Caso ' + caseId : ''}`)
    if (tagFull) L.push(tagFull)
    if (scene) {
      L.push(`Local: ${sceneLabel || '—'}`)
      L.push(`Coords (DDM): ${fmtCoordsDDM(scene)}  |  dec ${fmtCoords(scene)}`)
      L.push(`Maps: ${gmapsLink(scene)}`)
    }
    L.push(`Score: ${score.total} pts — ${score.band.label}`)
    const hits = Object.values(score.perSection).flatMap((s) => s.hits)
    if (hits.length) L.push(`Critérios: ${hits.join('; ')}`)
    if (!gates.ok) L.push(`IMPEDITIVOS: ${gates.fails.map((f) => f.label).join('; ')}`)
    if (mission?.airTotal != null) L.push(`Tempo aéreo estimado: ${fmtMin(mission.airTotal)}${mission.ground.total != null ? ` × terrestre ${fmtMin(mission.ground.total)} (Δ ${fmtMin(Math.abs(mission.delta))})` : ''}`)
    if (hospital) L.push(`Destino: ${destinoLabel()}`)
    const eq = crewLinhas(crew)
    if (eq.length) L.push(`Equipe: ${eq.map(([k, v]) => `${k} ${v}`).join(' · ')}`)
    if (landingHelipad) L.push(`Heliponto de desembarque: ${landingHelipad.name} — ${fmtCoordsDDM(landingHelipad)} (dec ${fmtCoords(landingHelipad)})`)
    if (origin) L.push(`Decolagem: ${origin.name} (não da base) — ${fmtCoordsDDM(origin)}`)
    if (lzPoint) L.push(`LZ${lzLock ? ' (fixada)' : ''}: ${lzRotulo(lzPoint, true)} — ${fmtCoordsDDM(lzPoint)} (dec ${fmtCoords(lzPoint)})${lzPoint.obstFlag ? ' ⚠ obstáculo próximo' : ''}`)
    if (wxScene) {
      const c = classifyWeather(wxScene)
      L.push(`Meteo cena${wxScene.at ? ` (aferida ${wxHora(wxScene)})` : ''}: ${c.level === 'ok' ? 'favorável' : c.level === 'warn' ? 'MARGINAL' : 'DESFAVORÁVEL'} — vento ${Math.round(wxScene.windKmh || 0)} km/h, vis ${wxScene.visM != null ? (wxScene.visM / 1000).toFixed(1) + ' km' : 's/ dado'}`)
    }
    if (wxScene?.sunset) L.push(`Pôr do sol: ${new Date(wxScene.sunset).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}`)
    for (const i of intercorrencias) L.push(`Intercorrência ${fmtClock(i.at)}${i.fase ? ` (após ${MILESTONES.find((m) => m.id === i.fase)?.label || i.fase})` : ''}: ${i.texto}`)
    return L.join('\n')
  }

  const copyResumo = async () => {
    const t = resumoText()
    try {
      await navigator.clipboard.writeText(t)
      alert('Resumo copiado!')
    } catch (e) {
      window.prompt('Copie o resumo:', t)
    }
  }

  const snapshot = () => ({
    v: 2,
    // sem identificador digitado o servidor gera o sequencial do dia
    // (AAAA-MMDD-NNNN) ao criar o caso e o devolve na resposta
    id: caseId || null,
    ts: Date.now(),
    // hora de referência da avaliação + pôr do sol daquele dia: sem isso, ao
    // reabrir/reimprimir o caso a janela diurna seria recalculada com a hora
    // atual e um caso viável apareceria como inviável
    refAt: refMs,
    sunsetISO: sunsetISO || null,
    scene, sceneLabel, scenePlace, hospitalId, hospitalName: hospital?.name || null, landingSel, ambEta, notes,
    // hospital fora dos padrões do app (buscado no caso ou criado na Config
    // deste aparelho): vai inteiro, para abrir igual em qualquer tela
    hospitalCustom: hospital && !ehPadrao(hospital, DEFAULTS.hospitals) ? hospitalParaCaso(hospital) : null,
    manualChecked, autoOverrides, critTexts, gateManual, gateOverrides, gateJust, caseTag: tag,
    lzSelId, manualLz, events, intercorrencias, lzLock, origin, crew,
    origemCaso, cer, pulsar: pulsarInfo, vitimas, comparar: cmpExtra,
    // ponto de encontro nomeado p/ o bot da missão (lzSelId sozinho não
    // resolve fora do app: o candidato vem do Overpass e não fica no snapshot)
    lzPoint: lzPoint ? { name: lzRotulo(lzPoint), lat: lzPoint.lat, lon: lzPoint.lon } : null,
    landingName: landingHelipad?.name || null,
    // onde a aeronave pousa no destino: é dali que sai o caso seguinte quando
    // as ocorrências são emendadas (ver sugestaoEmenda)
    landingPoint: mission?.landing ? { name: mission.landing.name, lat: mission.landing.lat, lon: mission.landing.lon } : null,
    scoreTotal: score.total, band: score.band.key,
    recommendation: rec?.title || null, gatesOk: gates.ok,
    mission: mission ? { airTotal: mission.airTotal, groundTotal: mission.ground.total, delta: mission.delta } : null,
  })

  // ---------- rascunho local ----------
  // No plantão o caso é abandonado no meio o tempo todo (tablet dorme, aba
  // fechada, bateria acaba) e ninguém clica em "Salvar" antes. Todo o estado
  // do caso é espelhado no localStorage a cada mudança e regravado na hora em
  // que a aba some, então reabrir devolve o que estava escrito sem depender
  // de botão nenhum. Ver src/lib/draft.js.
  const draft = useMemo(() => makeDraftSaver(user?.id), [user?.id])
  useEffect(() => () => draft.dispose(), [draft])

  // A RECUPERAÇÃO VEM PRIMEIRO, e não é só questão de gosto: os efeitos rodam
  // na ordem em que são declarados, então um autosave declarado antes rodaria
  // no boot com o estado ainda vazio e apagaria o rascunho que ele deveria
  // restaurar. `booted` também segura o autosave até a tentativa terminar.
  // applySnapshot/newCase são recriados a cada render e ficam definidos mais
  // abaixo; o ref os mantém fora das dependências, para o efeito rodar UMA vez
  // e nunca sobrescrever o que o usuário já digitou depois.
  const lateRef = useRef({})
  const booted = useRef(false)
  const [restored, setRestored] = useState(null) // {at} do rascunho recuperado
  const [bootTick, setBootTick] = useState(0)

  // ficha do paciente guardada para AQUELE caso, com o médico regulador
  // pré-preenchido com quem está logado (se a ficha ainda não disser outro)
  const patientFor = (id) => {
    const p = readPatient(user?.id, id) || emptyPatient()
    if (!p.medico && user?.full_name && !user.interno) p.medico = user.full_name // interno nunca assina
    return p
  }

  useEffect(() => {
    let vivo = true
    // a caixa de saída precisa estar lida antes: restaurar o caso consulta o
    // que este aparelho ainda tem por enviar (para não pôr o servidor por cima)
    outbox.ready.then(() => {
      if (!vivo) return
      migrateLegacyPatient(user?.id) // ficha da v1 (sem caso) vira ficha do rascunho
      const d = readDraft(user?.id)
      if (d) {
        // applySnapshot já traz a ficha do caso que está sendo restaurado. O
        // rascunho pode guardar o id provisório de um caso que já subiu.
        lateRef.current.applySnapshot?.(d.snapshot, outbox.resolveId(d.dbId))
        setRestored({ at: d.at })
      } else {
        setPatient(patientFor(null))
      }
      booted.current = true
      setBootTick((n) => n + 1) // os autosaves esperavam o boot
    })
    return () => { vivo = false }
  }, [user?.id])

  // espelha a ficha no localStorage, na gaveta DO CASO aberto; grava na hora
  // que a aba some, igual ao rascunho. Isto é o espelho offline — a fonte da
  // verdade é o servidor (ver o autosave da ficha, mais abaixo). `dbId` entra
  // nas dependências: trocar de caso troca de gaveta.
  // junto vai a base (como o servidor estava na última sincronização): é ela
  // que, depois de horas sem rede, diz o que ESTE aparelho mudou
  const basePatientRef = useRef(null)      // última ficha VINDA do servidor
  const patientVersionRef = useRef(0)      // versão da ficha no servidor
  const espelhar = () => savePatient(user?.id, dbId, patient, basePatientRef.current, patientVersionRef.current)
  useEffect(() => {
    if (!booted.current) return
    espelhar()
  }, [patient, user?.id, dbId])
  useEffect(() => {
    const flush = () => { if (booted.current) espelhar() }
    const onHide = () => { if (document.visibilityState === 'hidden') flush() }
    document.addEventListener('visibilitychange', onHide)
    window.addEventListener('pagehide', flush)
    return () => {
      document.removeEventListener('visibilitychange', onHide)
      window.removeEventListener('pagehide', flush)
    }
  }, [patient, user?.id, dbId])

  // ---------- ficha do paciente no servidor ----------
  // Mesma mecânica do caso: grava só o que ESTA tela mudou, contra o último
  // estado vindo do servidor. Duas pessoas na mesma ocorrência escrevem em
  // campos diferentes da ficha (a médica a hipótese, a regulação os vitais) e
  // nenhuma pode apagar o campo da outra.
  // espelho do estado para o poll: o efeito que consulta o servidor é criado
  // uma vez por caso e enxergaria uma ficha velha se lesse a closure (mesmo
  // motivo do eventsRef, mais acima)
  const patientRef = useRef(patient)
  useEffect(() => { patientRef.current = patient }, [patient])
  const patientAtRef = useRef(null)        // updated_at da ficha já aplicada
  const [patientSync, setPatientSync] = useState(null) // {at} | {err}
  // Ficha que veio do espelho local para um caso que o servidor não tem ficha:
  // pode ter sido escrita ANTES desta mudança, quando a tela prometia que o
  // dado não sairia do navegador. Fica retida — nada sobe sem o usuário mandar.
  // Não confundir com ficha nova: essa grava sozinha, como todo o resto do caso.
  const [fichaPendente, setFichaPendente] = useState(false)

  // Traz a ficha do servidor para a tela, campo a campo.
  //
  // O que NÃO pode ser sobrescrito é o que esta tela tem de DIFERENTE do último
  // estado que veio do servidor: isso é edição local ainda não gravada. Só o
  // foco não serve de critério — bastaria alguém deixar o cursor parado num
  // campo para ele devolver o valor velho por cima do que o colega escreveu.
  // Quem não digitou nada não tem o que perder, e numa ocorrência ao vivo é
  // melhor ver o valor novo da equipe.
  const puxarFicha = async (id) => {
    try {
      const r = await api.getPatient(id)
      if (String(dbIdRef.current) !== String(id)) return null // a tela já está em outro caso
      const remoto = r.patient || null
      patientAtRef.current = r.updatedAt || null
      patientVersionRef.current = r.version || 0
      if (!remoto) {
        // servidor ainda não tem ficha deste caso: o espelho local (se houver)
        // continua valendo e vira candidato a subir — ver `fichaSoLocal`
        basePatientRef.current = null
        return null
      }
      const anterior = basePatientRef.current
      const atual = patientRef.current
      const naFila = outbox.pendingPatient(id) // o que este aparelho ainda não entregou
      const base = { ...emptyPatient(), ...remoto }
      const novo = { ...atual }
      for (const k of PATIENT_KEYS) {
        // Campo que ESTE aparelho mudou e o servidor ainda não recebeu (na
        // caixa de saída, ou digitado agora): o valor local fica na tela e a
        // base continua sendo a de quando o aparelho divergiu — é ela que vai
        // junto no envio e deixa o servidor ver se o outro lado também mudou.
        // Pôr o valor do servidor por cima aqui era onde se perdia dado.
        if (naFila && k in naFila.changes) { base[k] = naFila.base[k] ?? ''; continue }
        if (anterior && String(atual[k] ?? '') !== String(anterior[k] ?? '')) { base[k] = anterior[k] ?? ''; continue }
        novo[k] = base[k] ?? ''
      }
      if (!novo.medico && user?.full_name && !user.interno) novo.medico = user.full_name
      basePatientRef.current = base
      setFichaPendente(false) // o servidor tem ficha: ela manda, nada a consentir
      setPatient(novo)
      setPatientSync({ at: Date.now() })
      return base
    } catch (e) {
      // sem rede a tela segue com o espelho local. Não precisa reagendar: como
      // `patientAtRef` continua no valor antigo, o próximo poll que der certo
      // vê o carimbo diferente e busca de novo sozinho.
      setPatientSync({ err: e.message || String(e) })
      return null
    }
  }

  // Sobe a ficha inteira de uma vez. Usado quando o caso acaba de nascer no
  // servidor e quando o usuário manda subir uma ficha que só existia local.
  // Vai pela caixa de saída, com base vazia: se nesse meio-tempo alguém criou
  // a ficha no servidor, o que conflitar vira divergência em vez de sobrescrever.
  const subirFicha = (id, p) => {
    const campos = {}
    for (const k of PATIENT_KEYS) if (String(p?.[k] || '').trim() !== '') campos[k] = p[k]
    setFichaPendente(false)
    if (!Object.keys(campos).length) return
    outbox.setPatientPatch(user?.id, id, campos, {}, 0, clientIdRef.current)
  }

  // gravação automática da ficha: 1,5 s depois da última tecla, a diferença
  // entre a tela e a base vai para a caixa de saída — que envia na hora se há
  // rede e segura (e reenvia sozinha) se não há. Só os campos alterados.
  const patientSig = JSON.stringify(PATIENT_KEYS.map((k) => patient?.[k] ?? ''))
  useEffect(() => {
    if (dbId == null || !booted.current) return
    if (fichaPendente) return // ficha retida esperando o "enviar" do usuário
    // servidor sem ficha ainda: a comparação é contra o vazio, e o primeiro
    // campo digitado cria a ficha lá — é o caminho normal de quem preenche
    const base = basePatientRef.current || emptyPatient()
    const alterados = {}
    for (const k of PATIENT_KEYS) {
      if (String(patient[k] ?? '') !== String(base[k] ?? '')) alterados[k] = patient[k] ?? ''
    }
    // médico pré-preenchido sozinho não cria ficha de ninguém (ver patientWorthKeeping)
    if (!basePatientRef.current && !patientWorthKeeping(patient)) return
    const id = dbId
    const t = setTimeout(() => {
      outbox.setPatientPatch(user?.id, id, alterados, base, patientVersionRef.current, clientIdRef.current)
    }, 1500)
    return () => clearTimeout(t)
  }, [patientSig, dbId, fichaPendente, bootTick])

  // Respostas da caixa de saída. Chegam a qualquer hora (inclusive de itens de
  // uma sessão anterior), por isso tudo aqui lê refs, não o estado do render.
  useEffect(() => outbox.onResult((ev) => {
    const aberto = dbIdRef.current
    if (ev.type === 'case.create') {
      refreshCases()
      if (aberto !== ev.tmpId) return
      // o caso criado sem rede ganhou id de verdade: a tela passa a ser dele
      const snap = { ...ev.snapshot, id: ev.case_ref || ev.snapshot.id }
      if (ev.case_ref) setCaseId(ev.case_ref)
      sinceRef.current = null
      baseRef.current = snap
      ultimoSalvoRef.current = assinaturaViva(snap)
      setAutoSave({ at: Date.now() })
      setDbId(ev.id)
    } else if (ev.type === 'patient.patch') {
      if (String(aberto) !== String(ev.caseId)) return // o espelho já foi atualizado pela caixa
      basePatientRef.current = { ...(basePatientRef.current || emptyPatient()), ...ev.fields }
      patientVersionRef.current = ev.version
      patientAtRef.current = ev.updatedAt || patientAtRef.current
      // campo em disputa: a tela volta a mostrar o valor do servidor (o deste
      // aparelho ficou guardado na divergência) — a não ser que a pessoa já
      // tenha digitado outra coisa depois do envio
      setPatient((p) => {
        const n = { ...p }
        for (const k of Object.keys(ev.fields)) {
          if (String(p[k] ?? '') === String(ev.sent[k] ?? '')) n[k] = ev.fields[k]
        }
        return n
      })
      setFichaPendente(false)
      setConflitos(ev.pendingConflicts)
      setPatientSync({ at: Date.now() })
    } else if (ev.type === 'event.save') {
      if (String(aberto) === String(ev.caseId)) onEventSaved(ev.result)
    }
  }), [])

  const fichaSoLocal = fichaPendente && patientWorthKeeping(patient)
  const enviandoFicha = false
  // Subir é ATO EXPLÍCITO, nunca automático: estas fichas foram digitadas sob
  // um aviso na tela de que nunca sairiam do navegador. Quem escreveu decide.
  const enviarFichaLocal = () => {
    if (dbId == null) return
    subirFicha(dbId, patient)
  }

  // assinatura do que compõe o caso: muda => reagenda a gravação do rascunho
  const draftSig = JSON.stringify([
    caseId, scene, sceneLabel, notes, hospitalId, hospitalCustom, hospital?.heliponto, landingSel, ambEta,
    manualChecked, autoOverrides, gateManual, gateOverrides, gateJust,
    lzSelId, manualLz, events, dbId, lzLock, origin, crew,
  ])
  useEffect(() => {
    if (!booted.current) return
    const snap = snapshot()
    if (draftWorthKeeping(snap)) draft.schedule({ snapshot: snap, dbId })
    else draft.clear() // caso vazio (recém-aberto ou "Novo caso") não vira rascunho
  }, [draftSig, draft])

  const discardDraft = () => { draft.clear(); setRestored(null); lateRef.current.newCase?.() }

  // ---------- gravação automática ----------
  // Depois que o caso existe no servidor, ninguém mais precisa clicar
  // "Atualizar caso": a ocorrência é acompanhada em várias telas ao mesmo tempo
  // e o que uma pessoa marca só serve para as outras se chegar lá sozinho.
  // Grava 1,5 s depois da última mudança AUTORAL (assinatura viva) — o que a
  // tela recalcula sozinha não conta, senão gravaria a cada tique do relógio.
  // A auditoria é coalescida no servidor (uma linha por usuário a cada 5 min).
  useEffect(() => {
    if (dbId == null || !booted.current) return
    const snap = snapshot()
    const sig = assinaturaViva(snap)
    if (sig === ultimoSalvoRef.current) return
    const t = setTimeout(async () => {
      // caso criado sem rede e ainda na caixa de saída: o que sobe é o estado
      // mais novo. Se a criação já está em voo, a diferença sobe pelo caminho
      // normal assim que o id de verdade chegar (este efeito roda de novo).
      if (outbox.isTmp(dbId)) {
        if (outbox.updateCaseCreate(dbId, snap)) { ultimoSalvoRef.current = sig; baseRef.current = snap }
        return
      }
      const base = baseRef.current || {}
      // só o que ESTA tela mudou em relação ao que o servidor tem. Mandar o
      // snapshot inteiro apagaria o campo que a outra tela acabou de escrever.
      const alterados = {}
      for (const k of CAMPOS_VIVOS) if (!mesmo(snap[k], base[k])) alterados[k] = snap[k] ?? null
      if (!Object.keys(alterados).length) { ultimoSalvoRef.current = sig; return }
      // os derivados (score, tempos, destino por extenso) acompanham: são o que
      // alimenta a lista de casos e o relatório, e cada tela os recalcula ao abrir
      for (const k of DERIVADOS) alterados[k] = snap[k] ?? null
      const anterior = ultimoSalvoRef.current
      ultimoSalvoRef.current = sig
      const emVoo = Object.keys(alterados)
      emVoo.forEach((k) => enviandoRef.current.add(k))
      try {
        await api.patchCase(dbId, alterados, clientIdRef.current)
        // a base passa a conter o que gravamos — o poll não reaplica isto como
        // novidade. O updated_at NÃO é adotado: a mesma linha pode ter mudanças
        // de outras telas que ainda não vimos.
        baseRef.current = { ...baseRef.current, ...alterados }
        setAutoSave({ at: Date.now() })
      } catch (e) {
        // volta a assinatura: a próxima mudança tenta de novo, e o rascunho
        // local já guardou tudo de qualquer forma
        ultimoSalvoRef.current = anterior
        setAutoSave({ err: e.message || String(e) })
      } finally {
        emVoo.forEach((k) => enviandoRef.current.delete(k))
      }
    }, 1500)
    return () => clearTimeout(t)
    // semRede: a gravação que falhou sem rede é refeita quando ela volta
  }, [draftSig, dbId, semRede, bootTick])

  // grava no servidor (Postgres). dbId != null => atualiza o mesmo caso.
  const saveCase = async () => {
    if (saving) return
    setSaving(true)
    setSaveErr('')
    const snap = snapshot()
    try {
      if (outbox.isTmp(dbId)) {
        // ainda na caixa de saída: atualiza o que vai subir
        outbox.updateCaseCreate(dbId, snap)
      } else if (dbId != null) {
        await api.updateCase(dbId, snap, { clientId: clientIdRef.current })
      } else {
        // Sem rede o caso nasce no aparelho, com id provisório, e sobe pela
        // caixa de saída. O mesmo opId vale para as duas vias: se o POST chegou
        // ao servidor e só a resposta se perdeu, o reenvio devolve o mesmo caso.
        const opId = outbox.newOpId()
        let id, case_ref
        try {
          ({ id, case_ref } = await api.createCase(snap, clientIdRef.current, opId))
        } catch (e) {
          if (!outbox.transient(e)) throw e
          id = outbox.enqueueCaseCreate(user?.id, snap, opId, clientIdRef.current)
        }
        if (case_ref) { snap.id = case_ref; setCaseId(case_ref) }
        // a ficha digitada antes do caso existir no servidor vai junto: no
        // espelho local (muda de gaveta) e no servidor, que passa a ser a
        // fonte da verdade dela a partir daqui
        movePatient(user?.id, null, id)
        subirFicha(id, patient)
        setDbId(id)
      }
      // a base absorve o que gravamos (o poll não reaplica isto como novidade).
      // O `since` NÃO avança com gravação nossa: a mesma linha pode carregar
      // mudança de outra tela que ainda não vimos, e a resposta curta
      // ("unchanged") a esconderia para sempre.
      sinceRef.current = null
      ultimoSalvoRef.current = assinaturaViva(snap)
      baseRef.current = snap
      setAutoSave({ at: Date.now() })
      refreshCases()
      setSaveFlash(true)
      setTimeout(() => setSaveFlash(false), 4000)
    } catch (e) {
      setSaveErr(e.message || String(e))
    } finally {
      setSaving(false)
    }
  }

  // aciona o grupo da missão no Telegram (briefing + orientações do bot).
  // Salva/atualiza antes: o bot lê o snapshot do servidor.
  const notifyGroup = async () => {
    if (notifying || saving) return
    if (outbox.isTmp(dbId)) {
      setNotifyMsg({ ok: false, text: 'Sem rede: o grupo só pode ser acionado depois que o caso subir ao servidor.' })
      return
    }
    setNotifying(true)
    setNotifyMsg(null)
    try {
      const snap = snapshot()
      let id = dbId
      if (id != null) {
        await api.updateCase(id, snap, { clientId: clientIdRef.current })
      } else {
        const r = await api.createCase(snap, clientIdRef.current, outbox.newOpId())
        id = r.id
        if (r.case_ref) { snap.id = r.case_ref; setCaseId(r.case_ref) }
        movePatient(user?.id, null, id) // ver saveCase
        subirFicha(id, patient)
        setDbId(id)
        await refreshCases()
      }
      sinceRef.current = null
      ultimoSalvoRef.current = assinaturaViva(snap)
      baseRef.current = snap
      await api.notifyCase(id)
      setMissionOpen('ativa')
      setNotifyMsg({ ok: true, text: 'Briefing enviado ao grupo da missão.' })
    } catch (e) {
      setNotifyMsg({ ok: false, text: e.message || String(e) })
    } finally {
      setNotifying(false)
    }
  }

  // restaura o estado do app a partir de um snapshot (banco ou rascunho local)
  // `mission` é o status do grupo da missão vindo do servidor ('ativa' |
  // 'encerrada' | null); o rascunho local não sabe e assume nunca acionado
  const applySnapshot = (c, id, mission = null) => {
    revGeoRef.current++
    pendingLzSelRef.current = c.scene ? c.lzSelId || null : null
    setDbId(id ?? null)
    setMissionOpen(mission)
    setNotifyMsg(null)
    // o poll ao vivo recomeça do zero para o caso que está entrando: o que
    // acabou de ser carregado JÁ é o estado do servidor, não é novidade de fora
    // e não precisa ser regravado
    sinceRef.current = null; setLiveMsg(null); setAutoSave(null)
    baseRef.current = c; ultimoSalvoRef.current = assinaturaViva(c)
    setCaseId(c.id || ''); setSceneLabel(c.sceneLabel || ''); setScene(c.scene); setScenePlace(c.scenePlace || null)
    setSceneLock(false)
    // hospital fora da lista desta tela: vem no próprio caso (ou é
    // reconstruído do ponto de pouso, em caso antigo) — não vira mais HGE
    const avulso = hospitalAvulsoDoCaso(c, cfg.hospitals)
    setHospitalCustom(avulso); setHq(''); setHResults(null)
    const hospOk = cfg.hospitals.some((h) => h.id === c.hospitalId) || avulso?.id === c.hospitalId
    setHospitalId(hospOk ? c.hospitalId : cfg.hospitals[0]?.id || '')
    setLandingSel(c.landingSel || 'auto'); setAmbEta(c.ambEta || ''); setNotes(c.notes || '')
    setManualChecked(c.manualChecked || {}); setAutoOverrides(c.autoOverrides || {}); setCritTexts(c.critTexts || {})
    setGateManual(c.gateManual || {}); setGateOverrides(c.gateOverrides || {}); setGateJust(c.gateJust || {})
    setLzSelId(c.lzSelId || null); setManualLz(c.manualLz || null); setEvents(c.events || {})
    setLzLock(c.lzLock || null); setOrigin(c.origin || null); setCrew(c.crew || {})
    setOrigemCaso(c.origemCaso || 'samu'); setCer(c.cer || {}); setPulsarInfo(c.pulsar || null)
    setVitimas(Array.isArray(c.vitimas) ? c.vitimas : []); setVitimaSel(1); setCmpExtra(Array.isArray(c.comparar) ? c.comparar : [])
    setIntercorrencias(Array.isArray(c.intercorrencias) ? c.intercorrencias : []); setWxChange(null)
    // congela a avaliação na hora original do caso (casos antigos, sem refAt,
    // caem no ts da gravação)
    setCaseRefAt(c.refAt || c.ts || null); setRefSunset(c.sunsetISO || null)
    // Ficha do paciente: o espelho local entra na hora (a tela não fica em
    // branco esperando a rede) e o servidor, que é a fonte da verdade, chega
    // logo atrás e vence quando tem conteúdo. Caso sem ficha em lugar nenhum
    // abre em branco — nunca com o paciente do caso anterior.
    const fichaLocal = patientFor(id ?? null)
    setPatient(fichaLocal)
    // o espelho traz também a base e a versão da última sincronização deste
    // aparelho: sem rede, é contra elas que se mede o que foi mudado aqui
    const espelho = readMirror(user?.id, id ?? null)
    const antigo = !espelho || espelho.legacy
    basePatientRef.current = antigo ? null : espelho.base
    patientVersionRef.current = antigo ? 0 : espelho.version
    // espelho perdido (faxina do navegador) com envio ainda na caixa de saída:
    // a tela é refeita a partir do que está na fila, senão o próximo autosave
    // trocaria o envio pendente por "nada mudou"
    const naFila = id != null ? outbox.pendingPatient(id) : null
    if (!espelho && naFila) {
      Object.assign(fichaLocal, naFila.changes)
      basePatientRef.current = { ...emptyPatient(), ...naFila.base }
      setPatient({ ...fichaLocal })
    }
    patientAtRef.current = null
    dbIdRef.current = id ?? null // puxarFicha confere antes do próximo render
    setPatientSync(null)
    setConflitos(0)
    // Espelho ANTIGO (anterior à gravação no servidor) fica retido até o
    // servidor responder: se ele já tem ficha, ela vence; se não tem, subir é
    // decisão do usuário. Espelho novo não precisa disso — sobe só a diferença.
    const noServ = id != null && !outbox.isTmp(id)
    setFichaPendente(noServ && Boolean(espelho?.legacy) && patientWorthKeeping(fichaLocal))
    if (noServ) puxarFicha(id)
    setSaveFlash(false); setSaveErr('')
  }

  // carrega o snapshot completo do banco e restaura o estado do app
  const loadCase = async (row) => {
    try {
      const { case: full } = await api.getCase(row.id)
      applySnapshot(full.snapshot || {}, row.id, full.mission_status || null)
      setRestored(null)
      setShowCases(false)
    } catch (e) {
      alert('Falha ao abrir o caso: ' + (e.message || e))
    }
  }

  const deleteCase = async (row) => {
    if (!confirm(`Excluir o caso ${row.case_ref || row.id} do servidor?`)) return
    try {
      await api.deleteCase(row.id)
      if (dbId === row.id) setDbId(null)
      await refreshCases()
    } catch (e) {
      alert('Falha ao excluir: ' + (e.message || e))
    }
  }

  const doLogout = async () => {
    const { pending } = outbox.status(user?.id)
    if (pending && !confirm(`Há ${pending} item(ns) guardado(s) neste aparelho que ainda não subiram ao servidor. Eles ficam aqui e sobem quando você entrar de novo. Sair assim mesmo?`)) return
    try { await api.logout() } catch (e) { /* segue mesmo assim */ }
    outbox.resetAuth()
    onLogout?.()
  }

  const exportJSON = () => {
    const blob = new Blob([JSON.stringify(snapshot(), null, 2)], { type: 'application/json' })
    const a = document.createElement('a')
    a.href = URL.createObjectURL(blob)
    a.download = (caseId || 'skyrescue-caso') + '.json'
    a.click()
  }

  // o que falta para o caso ficar documentado (não bloqueia nada — ver lib/pendencias.js)
  const pend = pendencias({
    scene, hits: Object.values(score.perSection).flatMap((s) => s.hits), gates, gateJust, patient, events, crew, vitimas,
  })
  const faltamPaciente = pend.filter((p) => p.onde === 'paciente').map((p) => ({ label: p.label.replace('Paciente: ', '') }))

  // ---------- vítimas e a ficha de cada uma ----------
  const listaVitimas = vitimasDoCaso(vitimas)
  const vitimaAtiva = listaVitimas.some((v) => v.n === vitimaSel) ? vitimaSel : 1
  // a ficha na tela é a da vítima escolhida; a gravação traduz para as chaves
  // dela (`v2.nome`), e todo o resto (servidor, caixa de saída) segue igual
  const fichaTela = useMemo(() => (vitimaAtiva === 1 ? patient : fichaDaVitima(patient, vitimaAtiva)), [patient, vitimaAtiva])
  const updateFichaTela = (k, v) => updatePatient(chaveVitima(vitimaAtiva, k), v)
  const faltamDe = (n) => REQ_PACIENTE.filter((f) => !(n > 1 && CASO_KEYS.includes(f.k)) && !String(patient[chaveVitima(n, f.k)] || '').trim())
  const faltamFicha = faltamDe(vitimaAtiva).map((f) => ({ label: f.label }))
  const fichaResumo = (n) => {
    const falta = faltamDe(n).length
    if (!vitimaTemFicha(patient, n)) return { ok: false, texto: 'vazia' }
    return { ok: falta === 0, texto: falta ? `faltam ${falta}` : 'ok' }
  }
  const abrirFichaVitima = (n) => {
    setVitimaSel(n)
    if (!wide) { go('paciente'); window.scrollTo(0, 0); return }
    setTimeout(() => document.getElementById('v-paciente')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 0)
  }
  // tirar a vítima apaga a ficha dela (as chaves v<n>.*): o número pode voltar
  // a ser usado por outra vítima, que não pode herdar a ficha de ninguém
  const removerVitima = (n) => {
    const v = listaVitimas.find((x) => x.n === n)
    if (!v) return
    if (vitimaTemFicha(patient, n) && !confirm(`Tirar ${nomeVitima(v)} do caso? A ficha dela também será apagada.`)) return
    setPatient((p) => ({ ...p, ...Object.fromEntries(VITIMA_KEYS.map((k) => [chaveVitima(n, k), ''])) }))
    setVitimas(listaVitimas.filter((x) => x.n !== n))
    if (vitimaSel === n) setVitimaSel(1)
  }
  const ONDE = { caso: 'Caso', fatores: 'Fatores', paciente: 'Paciente', missao: 'Missão', equipe: 'Missão' }
  // no celular troca de tela; no desktop (tudo à vista) rola até o bloco
  // leva ao mapa quem vai clicar nele (no celular ele mora em outra tela)
  const verMapa = () => {
    if (!wide) { go('navegar'); window.scrollTo(0, 0); return }
    document.querySelector('.mapbox')?.scrollIntoView({ behavior: 'smooth', block: 'center' })
  }
  const irPara = (v) => {
    // a equipe mora na tela Missão do celular; no desktop rola até o card dela
    if (!wide) { go(v === 'equipe' ? 'missao' : v); window.scrollTo(0, 0); return }
    document.getElementById('v-' + v)?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }

  // Conteúdo do PDF (voo + paciente); quem imprime escolhe as seções no
  // PrintModal. Leva o contexto JÁ calculado para ninguém redigitar nada.
  const printData = () => printContent({
    tag: tagFull, scene, sceneLabel, score, gates, rec, mission, hospital, destinoLabel: destinoLabel(),
    meio: rec ? (rec.key === 'blocked' ? 'Terrestre (aéreo inviável no momento)' : rec.key === 'green' ? 'Transporte terrestre' : 'Aeromédico (helicóptero)') : '',
    landingHelipad, lzPoint, lzFixada: !!lzLock, crew, wxScene, metar, daylight, events, intercorrencias, notes,
    patient, medico: user?.interno ? '' : (user?.full_name || ''),
    assinante: medicoAssinante({ interno: !!user?.interno, userName: user?.full_name, patient, roster }),
    gateJust, pend, missionStatus: missionOpen, registro: printReg,
    decolagem: origin ? `${origin.name} (não a base)` : cfg.base?.name,
    usa: (() => {
      const u = ambEta ? ambSug?.find((x) => String(x.min) === ambEta) : ambAuto
      if (u?.unid) return `ambulância da unidade solicitante (${u.name}) — já com o paciente`
      return u ? `${u.code} ${u.name} — ${u.min} min até a cena` : ambEta ? `${ambEta} min até a cena (informado)` : ''
    })(),
    origemCaso, cer, pulsarInfo,
    // várias vítimas: a linha de cada uma (sem PII) e a ficha de cada uma
    vitimas: listaVitimas.length > 1 ? listaVitimas.map((v) => ({ v, nome: nomeVitima(v), linha: linhaVitima(v, hospitals, hospital) })) : [],
    fichas: listaVitimas.filter((v) => v.n > 1 && vitimaTemFicha(patient, v.n)).map((v) => ({ titulo: nomeVitima(v), p: fichaDaVitima(patient, v.n) })),
    resumoVitimas: resumoVitimas(vitimas),
    comparativo: linhasCmp.length > 1 ? linhasCmp : [],
    // croqui: os pontos do voo, os centros de referência e os anéis de alcance
    croqui: scene ? {
      decolagem: origin || cfg.base, base: cfg.base, cena: scene,
      lz: lzPoint && (lzPoint.lat !== scene.lat || lzPoint.lon !== scene.lon) ? lzPoint : null,
      pouso: mission?.landing || null, hospital,
      refs: hospitals.filter((h) => refDe(h.id)).map((h) => ({ ...refDe(h.id), lat: h.lat, lon: h.lon })),
    } : null,
  })
  // autoria (quem abriu, quem autorizou, quem marcou cada horário) vem do
  // servidor na hora de imprimir — é o dado mais fresco e não pesa no poll
  const [printReg, setPrintReg] = useState(null)
  const [printGoa, setPrintGoa] = useState(false)
  const [printCompleto, setPrintCompleto] = useState(false)
  // goa: true = relatório para os bombeiros; 'completo' = a operação inteira
  const abrirImpressao = async (goa = false) => {
    setPrintGoa(goa === true)
    setPrintCompleto(goa === 'completo')
    let reg = null
    if (dbId != null) { try { reg = (await api.getCase(dbId)).case } catch (e) { /* imprime sem autoria */ } }
    setPrintReg(reg); setShowPrint(true)
  }

  const newCase = () => {
    revGeoRef.current++
    draft.clear(); setRestored(null)
    // some só a ficha do rascunho em curso; as fichas dos casos já gravados
    // continuam nas gavetas deles (e no servidor)
    clearPatient(user?.id, null)
    setPatient(patientFor(null))
    basePatientRef.current = null; patientAtRef.current = null; patientVersionRef.current = 0
    setPatientSync(null); setFichaPendente(false); setConflitos(0)
    setDbId(null); setSaveFlash(false); setSaveErr('')
    setMissionOpen(null); setNotifyMsg(null)
    sinceRef.current = null; baseRef.current = null; ultimoSalvoRef.current = null
    setLiveMsg(null); setAutoSave(null)
    setScene(null); setSceneLabel(''); setScenePlace(null); setSceneLock(false); setQ(''); setCaseId(''); setNotes(''); setGeoResults(null)
    setManualChecked({}); setAutoOverrides({}); setCritTexts({}); setGateManual({}); setGateOverrides({}); setGateJust({})
    setAmbEta(''); setLzSelId(null); setManualLz(null); setEvents({}); setLandingSel('auto'); setIntercorrencias([]); setWxChange(null)
    setLzLock(null); setOrigin(null); setCrew({})
    setOrigemCaso('samu'); setCer({}); setPulsarInfo(null); setVitimas([]); setVitimaSel(1); setCmpExtra([])
    setCaseRefAt(null); setRefSunset(null); setNowTick(Date.now())
    setHospitalId(cfg.hospitals[0]?.id || ''); setHospitalCustom(null); setHq(''); setHResults(null)
    setWxScene(null); setWxBase(null); setMetar(null); setLzList(null); setObstacles(null); setRoute(null)
  }

  // publica para o efeito de recuperação (declarado antes destas funções)
  lateRef.current.applySnapshot = applySnapshot
  lateRef.current.newCase = newCase

  // "Abrir caso PULSAR" (tela do PULSAR): caso novo, origem PULSAR, já com o
  // município, o hospital, a ambulância, a decolagem e o critério de IAM com supra
  const casoPulsarVisto = useRef(null)
  useEffect(() => {
    const d = casoPulsar
    if (!d || casoPulsarVisto.current === d.nonce) return
    casoPulsarVisto.current = d.nonce
    if (dbId == null && scene && !confirm('Há um caso em edição que ainda não foi salvo no servidor. Abrir o caso do PULSAR no lugar dele? O que está na tela será descartado.')) return
    newCase()
    setOrigemCaso('pulsar')
    setPulsarInfo({ municipio: d.municipio, ibge: d.ibge, regiao: d.regiao || null, ambulancia: d.ambulancia || null })
    setScene({ lat: d.scene.lat, lon: d.scene.lon })
    setSceneLabel(`${d.municipio} - BA${d.ponto ? ' (ponto marcado no mapa)' : ''}`)
    setScenePlace({ bairro: null, cidade: d.municipio })
    // o hospital da Config (centro de referência ou mesmo lugar); senão vai no caso como avulso
    const noCfg = cfg.hospitals.find((h) => h.id === d.refId) || cfg.hospitals.find((h) => h.id === d.hospital.id) ||
      cfg.hospitals.find((h) => haversineKm(h, d.hospital) < 0.3)
    if (noCfg) { setHospitalCustom(null); setHospitalId(noCfg.id) }
    else {
      const h = novoHospitalDestino({ name: d.hospital.name, lat: d.hospital.lat, lon: d.hospital.lon, heliponto: d.hospital.heliponto })
      setHospitalCustom(h); setHospitalId(h.id)
    }
    setLandingSel('auto')
    if (d.eta != null) setAmbEta(String(d.eta))
    if (d.origem) setOrigin(d.origem)
    setManualChecked({ g_iam: true })
    go('caso')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [casoPulsar])

  // ---------- render ----------
  return (
    <>
      <div className="topbar">
        <div className="brand">
          <div className="logo-mark"><IconHeli size={21} /></div>
          <div>
            <div className="logo-word">SkyRescue<span className="beta">BETA</span></div>
            <div className="sub">Apoio à decisão aeromédica · SAMU 192 Salvador × GOA/CBMBA</div>
          </div>
        </div>
        <div className="spacer" />
        <button className="tbtn" onClick={newCase} title="Novo caso"><IconPlus size={14} /> <span className="tlabel">Novo caso</span></button>
        <button className="tbtn" onClick={() => setShowCases(true)} title={`Casos registrados (${cases.length})`}>
          <IconFolder size={14} /> <span className="tlabel">Casos ({cases.length})</span>
        </button>
        {staff && (
          <button className="tbtn" onClick={() => { voltarDe.current = view; go('stats') }} title="Estatísticas das ocorrências e diagnóstico dos horários">
            <IconChart size={14} /> <span className="tlabel">Estatísticas</span>
          </button>
        )}
        {veEscala && (
          <button className="tbtn" onClick={() => { voltarDe.current = view; go('escala') }} title="Escala dos internos">
            <IconCalendar size={14} /> <span className="tlabel">Escala</span>
          </button>
        )}
        {/* no celular a entrada é o ícone do hub: a barra não ganha mais uma linha */}
        {veInscricoes && wide && (
          <button className="tbtn" onClick={() => { voltarDe.current = view; go('inscricoes') }} title="Inscrições do COSM 2">
            <IconEdit size={14} /> <span className="tlabel">Inscrições</span>
          </button>
        )}
        {onPulsar && (
          <button className="tbtn pulsar" onClick={onPulsar} title="PULSAR (IAM com supra): tempo aéreo × terrestre até o hospital de referência">
            <IconPulse size={15} /> <span className="tlabel">PULSAR</span>
          </button>
        )}
        <button className="tbtn" onClick={abrirImpressao} title="Imprimir o caso em PDF, escolhendo o que sai">
          <IconPrint size={14} /> <span className="tlabel">Imprimir</span>
        </button>
        <button className="tbtn" onClick={() => setShowChecklistGoa(true)} title="Checklist diário da base GOA"><IconCheck size={14} /> <span className="tlabel">Checklist GOA</span></button>
        {veContatos && <button className="tbtn" onClick={() => setShowSamus(true)} title="Contatos das centrais SAMU"><IconAmbulance size={14} /> <span className="tlabel">SAMUs</span></button>}
        <button className="tbtn" onClick={() => setShowCfg(true)} title="Configuração"><IconSettings size={14} /> <span className="tlabel">Config</span></button>
        {/* interno(a) marcado pelo admin: abre o portal mnrs.com.br já logado, com os atalhos
            dele (Frota e Quadro — só leitura), sem segunda senha (server/src/portal.js); nova aba */}
        {user?.portal && (
          <button className="tbtn" onClick={() => window.open('/api/auth/portal', '_blank', 'noopener')}
            title="Abrir o portal mnrs.com.br (Frota e Quadro Informativo), com este login">
            <IconLayers size={14} /> <span className="tlabel">Portal</span>
          </button>
        )}
        <SyncBadge userId={user?.id} onRelogin={onRelogin} />
        {user && <span className="who" title={user.role}>{user.full_name || user.username}</span>}
        <button className="tbtn" onClick={doLogout} title="Encerrar sessão"><IconX size={14} /> <span className="tlabel">Sair</span></button>
      </div>

      {/* faixa de decisão só na central: no celular o score já está no hub e no
          card "Pontuação de elegibilidade", e a faixa custava uma tela inteira */}
      {wide && <DecisionStrip scene={scene} score={score} gates={gates} rec={rec} onCopy={copyResumo} tag={tagFull} />}

      {semRede && (
        <div className="notice">
          <b>Sem conexão com o servidor.</b> Mapa, meteorologia, rotas e a lista de casos ficam indisponíveis.
          O caso, a ficha do paciente e os horários continuam funcionando: ficam guardados neste aparelho e
          sobem sozinhos quando a rede voltar.
        </div>
      )}

      {restored && (
        <div className="notice notice-draft">
          <b>Rascunho recuperado</b> — o caso voltou como estava às{' '}
          {new Date(restored.at).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}.
          {noServidor ? ' Já existe no servidor; use "Atualizar caso" para gravar as mudanças.'
            : dbId != null ? ' Foi criado sem rede e sobe sozinho quando ela voltar.' : ' Ainda não foi gravado no servidor.'}
          <button className="tbtn" onClick={discardDraft} style={{ marginLeft: 10 }}>Descartar e começar novo</button>
        </div>
      )}

      {!wide && view === 'hub' && (
        <div className="hub">
          <button className="tile" onClick={() => go('caso')}>
            <IconTarget size={38} />
            <span className="t">Caso</span>
            <span className="d">local · pontuação · destino</span>
            <span className={'badge ' + (score.total >= 9 ? 'fail' : score.total >= 5 ? 'warn' : score.total > 0 ? 'ok' : '')}>
              {score.total} pts{tag ? ` · ${tag}` : rec ? ` · ${score.band.label}` : ''}
            </span>
          </button>

          <button className="tile" onClick={() => go('fatores')}>
            <IconAlert size={38} />
            <span className="t">Fatores</span>
            <span className="d">gates · meteo · tempos · LZ</span>
            <span className={'badge ' + (gates.fails.length ? 'fail' : gates.warns.length ? 'warn' : 'ok')}>
              {gates.fails.length ? `${gates.fails.length} impeditivo${gates.fails.length > 1 ? 's' : ''}`
                : gates.warns.length ? `${gates.warns.length} a confirmar`
                : 'condições ok'}
            </span>
          </button>

          <button className="tile" onClick={() => go('navegar')}>
            <IconRoute size={38} />
            <span className="t">Navegação</span>
            <span className="d">mapa · LZ · modo piloto</span>
            <span className="badge">{mission?.airTotal != null ? `aéreo ${fmtMin(mission.airTotal)}` : 'sem cena'}</span>
          </button>

          <button className="tile" onClick={() => go('paciente')}>
            <IconUsers size={38} />
            <span className="t">Paciente</span>
            <span className="d">ficha · prontuário</span>
            <span className={'badge ' + (faltamPaciente.length ? 'warn' : 'ok')}>
              {faltamPaciente.length ? `faltam ${faltamPaciente.length} campos` : 'ficha completa'}
            </span>
          </button>

          <button className="tile" onClick={() => go('missao')}>
            <IconClock size={38} />
            <span className="t">Missão</span>
            <span className="d">equipe · horários · registro</span>
            {pend.length > 0 && <span className="badge warn">{pend.length} pendência{pend.length > 1 ? 's' : ''} no registro</span>}
            <span className={'badge ' + (missionOpen === 'ativa' ? 'ok' : dbId == null ? 'warn' : '')}>
              {missionOpen === 'ativa' ? 'grupo acionado'
                : dbId == null ? 'não salvo'
                : `${Object.keys(events).length} horário${Object.keys(events).length === 1 ? '' : 's'}`}
            </span>
          </button>
          <button className="tile" onClick={() => setShowChecklistGoa(true)}>
            <IconCheck size={38} />
            <span className="t">Checklist</span>
            <span className="d">base GOA · diário</span>
          </button>
          {veInscricoes && (
            <button className="tile" onClick={() => { voltarDe.current = 'hub'; go('inscricoes') }}>
              <IconEdit size={38} />
              <span className="t">Inscrições</span>
              <span className="d">COSM 2 · candidatos</span>
            </button>
          )}
          {onPulsar && (
            <button className="tile pulsar" onClick={onPulsar}>
              <IconPulse size={38} />
              <span className="t">PULSAR</span>
              <span className="d">IAM com supra · aéreo × terrestre</span>
            </button>
          )}
        </div>
      )}

      {!wide && view !== 'hub' && view !== 'nav' && (
        <div className="viewbar">
          <button className="vtab home" onClick={() => go('hub')} title="Todas as telas"><IconLayers size={17} /></button>
          {VIEW_TABS.map(([v, label, Icon]) => (
            <button key={v} className={'vtab' + (view === v ? ' on' : '')} onClick={() => go(v)}>
              <Icon size={17} /> {label}
            </button>
          ))}
          <button className="vtab" onClick={() => setShowChecklistGoa(true)}><IconCheck size={17} /> Checklist</button>
        </div>
      )}

      {(wide || view !== 'hub') && (
      <div className="wrap">
        {/* -------- coluna esquerda: avaliação -------- */}
        {(show('caso') || show('fatores') || show('paciente')) && (
        <div className="col">
          {show('caso') && (
          <div className="card" id="v-caso">
            <h2><span className="step-num">1</span> Local da ocorrência</h2>
            <div className="origem-caso" role="radiogroup" aria-label="Origem do acionamento">
              {ORIGENS_CASO.map((o) => (
                <button key={o.k} role="radio" aria-checked={origemCaso === o.k} className={origemCaso === o.k ? 'on' : ''}
                  onClick={() => setOrigemCaso(o.k)}>
                  <b>{o.label}</b><small>{o.d}</small>
                </button>
              ))}
            </div>
            {origemCaso === 'cer' && (
              <div className="origem-extra">
                <input type="text" value={cer.numero || ''} maxLength={40} onChange={(e) => setCer((c) => ({ ...c, numero: e.target.value }))}
                  placeholder="Nº da solicitação na CER" />
                <input type="text" value={cer.unidade || ''} maxLength={120} onChange={(e) => setCer((c) => ({ ...c, unidade: e.target.value }))}
                  placeholder="Unidade solicitante (hospital/UPA e cidade)" />
                <label className="small" title="Tempo entre a CER acionar o terrestre, a equipe responder e sair da base — soma no tempo terrestre">
                  Acionamento do terrestre pela CER{' '}
                  <input type="number" min="0" step="5" style={{ width: 64 }} value={cer.acionamento ?? ''}
                    onChange={(e) => setCer((c) => ({ ...c, acionamento: e.target.value }))} placeholder={String(ACIONAMENTO_CER_MIN)} /> min
                </label>
                <div className="small" style={{ flexBasis: '100%' }}>A CER aciona o GOA para uma unidade do interior: marque abaixo onde a unidade fica e escolha o centro de referência no destino.</div>
              </div>
            )}
            {origemCaso === 'pulsar' && (
              <div className="origem-extra">
                {pulsarInfo
                  ? <span className="small">Aberto pela tela do PULSAR: <b>{pulsarInfo.municipio}</b>{pulsarInfo.regiao ? ` (região de saúde de ${pulsarInfo.regiao})` : ''}{pulsarInfo.ambulancia ? ` · ${pulsarInfo.ambulancia}` : ''}. Estrada sem o fator de trânsito de Salvador, como no PULSAR.</span>
                  : <span className="small">IAM com supra: a tela do PULSAR escolhe o município e o hospital de referência e abre o caso já preenchido.</span>}
                {onPulsar && <button className="btn xs pulsar" onClick={onPulsar}><IconPulse size={13} /> {pulsarInfo ? 'rever no PULSAR' : 'abrir o PULSAR'}</button>}
              </div>
            )}
            <div className="row">
              <input
                type="text"
                placeholder="Endereço, rodovia c/ km, cidade — ou lat, lon"
                value={q}
                onChange={(e) => setQ(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && doSearch()}
                style={{ flex: 1 }}
              />
              <button className="btn" onClick={doSearch} disabled={geoBusy}>{geoBusy ? <span className="spin" /> : <><IconSearch size={14} /> Buscar</>}</button>
            </div>
            <div className="small" style={{ marginTop: 5 }}>…ou clique direto no mapa.</div>
            {geoResults && (
              <div className="geo-results">
                {geoResults.length === 0 && <button disabled>Nenhum resultado — tente outro termo ou clique no mapa</button>}
                {geoResults.map((r, i) => (
                  <button key={i} onClick={() => selectPlace(r)}>{r.label}</button>
                ))}
              </div>
            )}
            {scene && (
              <div style={{ marginTop: 10 }}>
                <div style={{ fontWeight: 700, fontSize: 13.5, display: 'flex', alignItems: 'center', gap: 6 }}>
                  <IconPin size={14} style={{ color: 'var(--fail)' }} /> <span style={{ flex: 1 }}>{sceneLabel || 'Ponto marcado'}</span>
                  <button
                    className={'btn xs' + (sceneLock ? '' : ' sec')} onClick={() => setSceneLock((v) => !v)}
                    title={sceneLock ? 'Clique no mapa não move a cena. Toque para liberar.' : 'Fixar: clique acidental no mapa deixa de mover a cena'}
                  >
                    {sceneLock ? '🔒 fixado' : 'fixar local'}
                  </button>
                </div>
                <CoordReadout point={scene} label="Coordenadas" />
                <div className="mono small" style={{ marginTop: 3 }}>{fmtCoordsDMS(scene)}</div>
              </div>
            )}
            <div className="field" style={{ marginTop: 10, marginBottom: 0 }}>
              <label>Identificador do caso (não usar dados pessoais do paciente)</label>
              <input type="text" value={caseId} onChange={(e) => setCaseId(e.target.value)} placeholder="em branco: gerado ao salvar (AAAA-MMDD-NNNN)" />
            </div>
          </div>
          )}

          {show('caso') && (
            <Vitimas vitimas={vitimas} onChange={setVitimas} hospitals={hospitals} hospital={hospital}
              fichaDe={fichaResumo} onFicha={abrirFichaVitima} onRemover={removerVitima} />
          )}

          {/* fluxo da comunicação: solicitante passa o paciente, depois o comandante
              avalia as condições de voo — a ficha vem antes da pontuação, para a história alimentar os critérios */}
          {show('paciente') && (
          <PatientForm
            patient={fichaTela} onChange={updateFichaTela}
            vitimas={listaVitimas} vitimaSel={vitimaAtiva} onVitima={setVitimaSel} temFicha={(n) => vitimaTemFicha(patient, n)}
            sync={patientSync} soLocal={fichaSoLocal} enviando={enviandoFicha}
            aviso={noServidor && <PatientConflicts caseId={dbId} count={conflitos}
              onResolved={(n) => { setConflitos(n); puxarFicha(dbId) }} />}
            onEnviar={enviarFichaLocal} faltam={faltamFicha}
            interno={!!user?.interno} roster={roster} onRosterAdd={addToRoster}
            assinante={medicoAssinante({ interno: !!user?.interno, userName: user?.full_name, patient, roster })} />
          )}

          {show('caso') && (
          <div className="card" style={{ paddingBottom: 10 }}>
            <h2>
              <span className="step-num">2</span> Pontuação de elegibilidade
              <span className={'badge ' + (score.total >= 9 ? 'fail' : score.total >= 5 ? 'warn' : score.total > 0 ? 'ok' : '')}>{score.total} pts</span>
            </h2>
            <div className="small" style={{ marginBottom: 4 }}>
              Marque o que se aplica — itens <span className="auto-tag" style={{ fontStyle: 'normal' }}>AUTO</span> são calculados pelos tempos e podem ser sobrescritos.
            </div>
            {iaOn && (
              <div style={{ marginTop: 6 }}>
                <button className="btn xs sec" onClick={pedirSugestao} disabled={iaSug?.loading || historiaClinica().length < 15}
                  title={historiaClinica().length < 15 ? 'Preencha queixa/mecanismo e hipótese na ficha do paciente' : 'A IA lê a história clínica (sem identificação) e sugere critérios'}>
                  {iaSug?.loading ? <span className="spin" /> : '✦'} Sugerir critérios pela história (IA)
                </button>
                {iaSug && !iaSug.loading && (
                  <div className={'alert ' + (iaSug.err ? 'fail' : 'info')} style={{ marginTop: 8, display: 'block' }}>
                    {iaSug.err ? <>IA: {iaSug.err}</> : (
                      <>
                        {[...iaSug.criterios, ...iaSug.centro].length ? (
                          <div>
                            <b>Sugestão:</b>{' '}
                            {[...iaSug.criterios, ...iaSug.centro].map((id) => (
                              <span key={id} className={'badge ' + (isChecked(id) ? 'ok' : 'info')} style={{ marginRight: 4 }}>{ITEM_BY_ID[id]?.label || id}</span>
                            ))}
                          </div>
                        ) : <div><b>Sem critério sustentado pela história.</b></div>}
                        <div className="small" style={{ marginTop: 4 }}>{iaSug.justificativa}</div>
                        {iaSug.faltam?.length > 0 && (
                          <div className="small" style={{ marginTop: 4 }}>Perguntar ao solicitante: {iaSug.faltam.join(' · ')}</div>
                        )}
                        <div className="row" style={{ marginTop: 6 }}>
                          {[...iaSug.criterios, ...iaSug.centro].length > 0 && <button className="btn xs" onClick={aplicarSugestao}>Aplicar sugestão</button>}
                          <button className="btn xs sec" onClick={() => setIaSug(null)}>fechar</button>
                        </div>
                        <div className="small" style={{ marginTop: 4, opacity: 0.7 }}>Apoio à decisão ({iaSug.modelo}); quem decide é o médico regulador.</div>
                      </>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
          )}
          {show('caso') && (
          <Checklist isChecked={isChecked} isOverridden={isOverridden} onToggle={toggleItem} onReset={resetAuto} score={score}
            texts={critTexts} onText={(id, v) => setCritTexts((p) => ({ ...p, [id]: v }))} />
          )}


          {show('fatores') && (
          <div className="card" id="v-fatores">
            <h2><span className="step-num">3</span> Condições operacionais (gates)</h2>
            <GatesPanel gates={gates} manualVals={gateManual} just={gateJust} onJust={(id, t) => setGateJust((p) => ({ ...p, [id]: t }))} onManual={(id, v) => setGateManual((p) => ({ ...p, [id]: v }))} onOverride={(id, v) => setGateOverrides((p) => { const n = { ...p }; if (v) n[id] = v; else delete n[id]; return n })} />
          </div>
          )}

          {show('caso') && (
          <div className="card">
            <h2>Observações da regulação</h2>
            <textarea rows={3} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="mecanismo, achados, decisão, contatos…" style={{ width: '100%' }} />
          </div>
          )}

        </div>
        )}

        {/* -------- coluna direita: mapa e operação -------- */}
        {(show('caso') || show('fatores') || show('navegar') || show('missao')) && (
        <div className="col">
          {show('navegar') && (
          <div className="card mapbox">
            <div className="mapmode">
              <button className={mapMode === 'scene' ? 'on' : ''} onClick={() => setMapMode('scene')}><IconPin size={13} /> Ocorrência</button>
              <button className={mapMode === 'lz' ? 'on' : ''}
                onClick={() => (lzLock ? flashMapHint('LZ fixada — destrave a LZ para marcar outra.') : setMapMode(mapMode === 'lz' ? 'scene' : 'lz'))}>
                <IconTarget size={13} /> Marcar LZ
              </button>
              {/* trava da LZ à mão no próprio mapa — é aqui que o clique errado acontece */}
              {lzPoint && (
                <button className={lzLock ? 'on' : ''} onClick={toggleLzLock}
                  title={lzLock ? 'LZ fixada: clique no mapa ou na lista não a troca. Toque para destravar.' : 'Fixar a LZ: clique acidental no mapa deixa de trocar o ponto de encontro'}>
                  {lzLock ? '🔒 LZ fixada' : '🔓 Fixar LZ'}
                </button>
              )}
              {mapMode === 'origin' && (
                <button className="on" onClick={() => setMapMode('scene')} title="Cancelar">▲ Toque no local de decolagem… ✕</button>
              )}
              <button className={showObs ? 'on' : ''} onClick={() => setShowObs(!showObs)}><IconZap size={13} /> Obstáculos</button>
              <button className={showPads ? 'on' : ''} onClick={() => setShowPads(!showPads)} title="Helipontos registrados ANAC/CIAD e pontos da comunidade"><IconHelipadH size={13} /> Helipontos</button>
              <button className={showAneis ? 'on' : ''} onClick={() => setShowAneis(!showAneis)}
                title="Anéis de 125 km e 300 km em volta de onde a aeronave decola (base ou a decolagem escolhida no caso)">◎ Alcance</button>
              {showAneis && <button onClick={() => setAlcanceTs(Date.now())} title="Enquadrar o anel de 300 km e os centros de referência">⤢ 300 km</button>}
              <button className={mapMode === 'suggest' ? 'on' : 'sugerir'} onClick={() => setShowComm(true)} title="Conhece um bom local de pouso? Marque no mapa e sugira — depois de validado entra na base de todos">
                <IconPlus size={13} /> {mapMode === 'suggest' ? 'Clique no local do pouso…' : 'Sugerir ponto de pouso'}
              </button>
            </div>
            {mapHint && <div className="maphint" role="status">{mapHint}</div>}
            <MapView
              cfg={cfgRun} scene={scene} origin={origin} hospitalId={hospitalId} landingHelipad={landingHelipad}
              lz={lzList} lzPoint={lzPoint} lzLocked={!!lzLock}
              obstacles={obstacles} route={route} transferRoute={xferRoute} mode={mapMode} showObs={showObs} showPads={showPads}
              communityLz={communityLz} aircraft={acft}
              focus={focus}
              baseLayer={baseLayer} googleKey={cfg.map?.googleKey || ''}
              onMapClick={onMapClick}
              onPointClick={setPhotoLz} photoCounts={photoCounts}
              aneis={showAneis} alcanceTs={alcanceTs}
            />
            <div className="maplayers">
              <button className={baseLayer === 'dark' ? 'on' : ''} onClick={() => pickBaseLayer('dark')}>Mapa</button>
              <button className={baseLayer === 'sat' ? 'on' : ''} onClick={() => pickBaseLayer('sat')}>Satélite</button>
              <button className={baseLayer === 'hybrid' ? 'on' : ''} onClick={() => pickBaseLayer('hybrid')}>Híbrido</button>
            </div>
            <button className="navlaunch" onClick={() => go('nav')} title="Modo navegação do piloto — posição GPS ao vivo, rumo e ETE">
              <IconRoute size={15} /> Navegar
            </button>
          </div>
          )}

          {show('caso') && (
          <div className="card">
            <h2><span className="step-num">4</span> Destino e operação</h2>
            <div className="field">
              <label>Decolagem da aeronave</label>
              <select value={origin ? origin.key : 'base'} onChange={(e) => escolherOrigem(e.target.value)}>
                <option value="base">{cfg.base.name} — base (padrão)</option>
                {/* origem gravada que esta Config não conhece (outra tela, caso antigo) */}
                {origin && !['acft', 'mapa'].includes(origin.key) && !opcoesOrigem.some((o) => o.key === origin.key) && (
                  <option value={origin.key}>{origin.name}</option>
                )}
                {['Hospitais com heliponto', 'Helipontos de apoio', 'Centros de referência'].map((g) => (
                  <optgroup key={g} label={g}>
                    {opcoesOrigem.filter((o) => o.grupo === g).map((o) => <option key={o.key} value={o.key}>{o.name}</option>)}
                  </optgroup>
                ))}
                {origin?.key === 'acft' ? <option value="acft">{origin.name}</option>
                  : acft ? <option value="acft">Posição atual do GOA (GPS, {fmtClock(new Date(acft.reported_at).getTime())})</option> : null}
                <option value="mapa">{origin?.key === 'mapa' ? `Ponto marcado no mapa (${fmtCoords(origin)})` : 'Outro ponto — marcar no mapa…'}</option>
              </select>
              {mapMode === 'origin' ? (
                <div className="small"><b>Toque no mapa</b> no ponto de onde a aeronave vai decolar.</div>
              ) : origin ? (
                <div className="small">
                  Voo de ida calculado a partir de <b>{origin.name}</b>{origin.airborne ? ', sem tempo de decolagem (já em voo)' : ''}; o retorno no fim da missão segue para a base.{' '}
                  <button className="btn xs sec" onClick={() => setOrigin(null)}>voltar para a base</button>
                </div>
              ) : (
                <div className="small">Emendou ocorrências ou a aeronave já está fora? Troque aqui e o voo de ida sai de lá.</div>
              )}
              {emenda && (
                <button className="btn xs" style={{ marginTop: 6 }} onClick={() => setOrigin(emenda.origem)}
                  title="A aeronave está onde pousou a ocorrência anterior">
                  ▲ Emendando com o caso {emenda.caseRef}? Decolar de {emenda.origem.name} (pouso às {fmtClock(emenda.at)})
                </button>
              )}
            </div>
            <div className="field">
              <label>Hospital de destino</label>
              <select value={hospitalId} onChange={(e) => escolherDestino(e.target.value)}>
                {gruposDestino.map((g) => (
                  <optgroup key={g.grupo} label={g.grupo}>
                    {g.itens.map((h) => {
                      const sug = h.tags?.some((t) => wantedTags.has(t))
                      const ref = refDe(h.id)
                      return (
                        <option key={h.id} value={h.id}>
                          {sug ? '★ ' : ''}{ref ? `${ref.sigla} — ` : ''}{h.name}{ref && ref.cidade !== ref.grupo ? ` (${ref.cidade})` : ''}{h.heliponto ? ' · heliponto próprio' : ''}
                          {ref ? ` — ${recursosChips(ref.recursos).map((c) => c.label).join(', ')}` : h.tags?.length ? ` — ${h.tags.map((t) => TAG_LABELS[t] || t).join('/')}` : ''}{h.avulso ? ' · buscado (fora da lista)' : ''}
                        </option>
                      )
                    })}
                  </optgroup>
                ))}
              </select>
              {refDe(hospital?.id) && (
                <div className="cmp-rc" style={{ marginTop: 6 }}>
                  {recursosChips(refDe(hospital.id).recursos).map((c) => <i key={c.k} className={c.nivel}>{c.label}</i>)}
                </div>
              )}
              <details className="refs-rapidos" open={origemCaso !== 'samu' || (scene && haversineKm(scene, cfg.base) > 80)}>
                <summary>Centros de referência (AVC/IAM) por cidade</summary>
                <div className="refs-grid">
                  {CENTROS.map((c) => (
                    <div key={c.grupo} className="refs-cidade">
                      <span className="refs-nome">{c.grupo}</span>
                      {c.hospitais.filter((r) => hospitals.some((h) => h.id === r.id)).map((r) => (
                        <button key={r.id} className={'btn xs ' + (hospitalId === r.id ? '' : 'sec')} onClick={() => escolherDestino(r.id)}
                          title={`${r.name} — ${r.cidade}: ${recursosChips(r.recursos).map((x) => x.label).join(', ')}${r.nota ? '. ' + r.nota : ''}`}>
                          {r.sigla}
                          <span className="refs-rc">{recursosChips(r.recursos).map((x) => <i key={x.k} className={x.nivel}>{x.k === 'tromb' ? 'T' : x.k === 'tc' ? 'TC' : 'H'}</i>)}</span>
                        </button>
                      ))}
                    </div>
                  ))}
                </div>
                <div className="small">T = trombolítico · TC = tomografia · H = hemodinâmica (âmbar: com restrição de dias; riscado: inoperante).</div>
              </details>
              <div style={{ display: 'flex', gap: 6, marginTop: 6 }}>
                <input
                  type="text"
                  placeholder="Outro hospital: nome, endereço, link do Maps — ou lat, lon"
                  value={hq}
                  onChange={(e) => setHq(e.target.value)}
                  onKeyDown={(e) => e.key === 'Enter' && buscarHospital()}
                  style={{ flex: 1 }}
                />
                <button className="btn sec" onClick={buscarHospital} disabled={hBusy}>{hBusy ? <span className="spin" /> : <><IconSearch size={14} /> Buscar</>}</button>
              </div>
              {hResults && (
                <div className="geo-results">
                  {hResults.length === 0 && <button disabled>Nenhum resultado — tente o nome com a cidade, cole o link do Maps ou digite lat, lon</button>}
                  {hResults.map((r, i) => (
                    <button key={i} onClick={() => escolherHospital(r)}>{r.label}</button>
                  ))}
                </div>
              )}
              {hospital?.avulso && hospital.id === hospitalCustom?.id && (
                <div className="small" style={{ marginTop: 6 }}>
                  <input type="text" value={hospital.name} onChange={(e) => setHospitalCustom((h) => ({ ...h, name: e.target.value }))} style={{ width: '100%', marginBottom: 4 }} />
                  Destino fora da lista, gravado no caso (abre igual em qualquer aparelho). {fmtCoords(hospital)}{' '}
                  <label style={{ whiteSpace: 'nowrap' }}>
                    <input type="checkbox" checked={!!hospital.heliponto} onChange={(e) => { setHospitalCustom((h) => ({ ...h, heliponto: e.target.checked })); setLandingSel('auto') }} /> tem heliponto próprio
                  </label>
                  {!hospital.heliponto && <> — sem heliponto: pouso em LZ próxima + transbordo de {cfg.times.transbordoMin} min.</>}
                </div>
              )}
              {hospital?.note && <div className="small">{hospital.note}</div>}
              {[...wantedTags].length > 0 && <div className="small">★ = compatível com o perfil clínico marcado</div>}
            </div>

            {hospital && !hospital.heliponto && (
              <div className="field">
                <label>Heliponto de desembarque (transbordo até {hospital.name})</label>
                <select value={landingSel} onChange={(e) => setLandingSel(e.target.value)}>
                  <option value="auto">
                    {assocHelipads.length ? `Padrão — ${assocHelipads[0].name}` : 'LZ próxima ao hospital + transbordo'}
                  </option>
                  {landingPoints(cfg).map((p) => (
                    <option key={p.id} value={p.id}>
                      {hospital.helipadIds?.includes(p.id) ? '★ ' : ''}{p.name}{p.kind === 'privado' ? ' · rede privada' : ''}
                    </option>
                  ))}
                  <option value="lz">Pousar em LZ próxima + transbordo</option>
                </select>
                {landingHelipad?.note && <div className="small">{landingHelipad.note}</div>}
                {landingHelipad && <CoordReadout point={landingHelipad} label={landingHelipad.name} />}
              </div>
            )}

            <div className="field" style={{ marginBottom: 0 }}>
              <label>ETA da ambulância mais próxima até a cena (min)</label>
              <input
                type="number" min="0" value={ambEta} onChange={(e) => setAmbEta(e.target.value)}
                placeholder={ambAuto?.unid ? '0 — ambulância da unidade solicitante' : ambAuto ? `${ambAuto.min} — rota ${ambAuto.code} ${ambAuto.name}` : 'informe o tempo estimado'}
              />
              {ambAuto?.unid ? (
                <div className="small">
                  Caso da CER: leva a ambulância da própria unidade solicitante ({ambAuto.name}), já com o paciente (0 min até a cena), mais {acionTerr} min de acionamento pela CER — toque numa USA ou digite se for outra.
                </div>
              ) : ambAuto && (
                <div className="small">
                  Usando automaticamente a rota terrestre {ambAuto.code} ({ambAuto.name}) → cena ({ambAuto.min} min) — toque numa USA ou digite para substituir.
                </div>
              )}
              {(ambUnid || ambSug?.length > 0) && (
                <div className="row" style={{ flexWrap: 'wrap', gap: 5, marginTop: 6 }}>
                  {ambUnid && (
                    <button className={'btn xs' + (ambEta === '' ? '' : ' sec')} title="Ambulância da unidade solicitante, já com o paciente"
                      onClick={() => setAmbEta('')}><b>Unidade</b> 0′</button>
                  )}
                  {(ambSug || []).map((s) => (
                    <button key={s.id} className={'btn xs' + (String(s.min) === ambEta ? '' : ' sec')} title={`${s.name}: ${s.min} min de rota até a cena`}
                      onClick={() => setAmbEta(String(s.min))}><b>{s.code}</b> {s.min}′</button>
                  ))}
                </div>
              )}
              {!cfg.ambBases?.length && <div className="small">Dica: cadastre bases SAMU em Config para sugestão automática.</div>}
            </div>
            {scene && hospital && linhasCmp.length > 0 && (
              <div className="field" style={{ marginTop: 12, marginBottom: 0 }}>
                <label>Comparar destinos — levar para um ou outro hospital</label>
                <Comparativo linhas={linhasCmp} onUsar={escolherDestino} opcoesExtra={opcoesCmp}
                  onAdd={(id) => setCmpExtra((x) => (x.includes(id) ? x : [...x, id]))}
                  onRemove={(id) => setCmpExtra((x) => x.filter((y) => y !== id))}
                  nota={linhasCmp.length < 2 ? 'Escolha outro hospital abaixo para comparar.' : ''} />
              </div>
            )}
          </div>
          )}

          {show('fatores') && (
          <div className="card">
            <h2><IconClock size={14} /> Tempos estimados {route == null && scene && !routeErr ? <span className="spin" /> : null}</h2>
            <TimePanel mission={mission} />
          </div>
          )}

          {show('fatores') && scene && (
            <div className="card">
              <h2><IconTarget size={14} /> Áreas de pouso próximas à ocorrência</h2>
              <LZPanel
                lz={lzList} lzErr={lzErr} lzLoading={lzLoading} lzPoint={lzPoint} manualLz={manualLz}
                locked={!!lzLock} onToggleLock={toggleLzLock}
                onSelect={selectLz}
                onFocus={(c) => setFocus({ lat: c.lat, lon: c.lon, ts: Date.now() })}
                onClearManual={() => { if (!lzLock) setManualLz(null) }}
                onRetry={() => { pendingLzSelRef.current = lzSelId; setScene((s) => (s ? { ...s } : s)) }}
                mode={mapMode} setMode={setMapMode}
              />
              {/* sempre visível: marcar a LZ desta ocorrência e sugerir ponto novo para a base */}
              <div className="lz-sugerir">
                <span className="small" style={{ flexBasis: '100%' }}>
                  Nenhuma serve ou conhece um local melhor? Marque no mapa — e sugira para a base, para os próximos casos.
                </span>
                <button className={'btn xs ' + (mapMode === 'lz' ? '' : 'sec')} disabled={!!lzLock} title={lzLock ? 'LZ fixada — destrave para marcar outra' : undefined}
                  onClick={() => { setMapMode(mapMode === 'lz' ? 'scene' : 'lz'); verMapa() }}>
                  <IconTarget size={13} /> {mapMode === 'lz' ? 'Clique no mapa…' : 'Marcar LZ no mapa'}
                </button>
                <button className="btn xs ghost" onClick={() => { if (lzPoint?.id == null && lzPoint) setCommDraft({ lat: lzPoint.lat, lon: lzPoint.lon }); setShowComm(true) }}>
                  <IconPlus size={13} /> {lzPoint && lzPoint.id == null ? 'Sugerir esta LZ para a base' : 'Sugerir novo ponto de pouso'}
                </button>
              </div>
            </div>
          )}

          {show('fatores') && scene && (
            <div className="card">
              <h2><IconCloud size={14} /> Meteorologia</h2>
              <WeatherPanel wxScene={wxScene} wxBase={wxBase} wxErr={wxErr} metar={metar} daylight={daylight} />
            </div>
          )}

          {show('fatores') && scene && (
            <div className="card">
              <h2><IconAlert size={14} /> Alertas de segurança</h2>
              <AlertsPanel alerts={alerts} />
            </div>
          )}

          {show('missao') && (
            <CrewCard crew={crew} onChange={setCrew} roster={roster} onRosterAdd={addToRoster}
              onOpenRoster={() => setShowRoster(true)} prev={crewAnterior} cobrar={!!events.decisao && !events.cancelado} />
          )}

          {show('missao') && scene && (
            <div className="card">
              <h2 id="v-missao"><IconRoute size={14} /> Acompanhamento da missão</h2>
              <Tracking events={events} onMark={markEvent} onEdit={editEvent} onCancel={cancelarEnvio} mission={mission} />
              <Intercorrencias lista={intercorrencias} events={events}
                onAdd={(texto) => setIntercorrencias((p) => [...p, { at: Date.now(), fase: ultimoMarco(events), texto, tipo: null }])}
                onRemove={(i) => setIntercorrencias((p) => p.filter((_, k) => k !== i))} />
              {dbId == null ? (
                <div className="small" style={{ marginTop: 8 }}>
                  <b>Salve o caso</b> para que os horários — e o acionamento do grupo — cheguem ao servidor.
                </div>
              ) : missionOpen === 'ativa' ? (
                <div className="small" style={{ marginTop: 8 }}>
                  Grupo da missão <b>acionado</b>: cada horário marcado aqui é avisado no Telegram na hora.
                </div>
              ) : (
                <div className="small" style={{ marginTop: 8 }}>
                  Marcar <b>Acionamento do GOA autorizado</b> aciona o grupo da missão no Telegram e envia o briefing.
                </div>
              )}
              {liveMsg && (
                <div className="alert ok" style={{ marginTop: 8, marginBottom: 0 }}>
                  <IconUsers size={15} style={{ flex: 'none', marginTop: 1 }} />
                  <span>Atualizado em outra tela: <b>{liveMsg.quais}</b>{liveMsg.by ? <> · por {liveMsg.by}</> : null}</span>
                </div>
              )}
            </div>
          )}

          {show('missao') && (
            <div className="card">
              <h2>
                <IconAlert size={14} /> Documentação do caso
                <span className={'badge ' + (pend.length ? 'warn' : 'ok')} style={{ marginLeft: 'auto' }}>
                  {pend.length ? `${pend.length} pendente${pend.length > 1 ? 's' : ''}` : 'completa'}
                </span>
              </h2>
              {pend.length ? (
                <>
                  <div className="small">
                    Nada aqui impede o acionamento: é o que falta para o registro ficar completo. Enquanto houver
                    pendência, a lista <b>sai impressa no PDF</b>. Toque num item para ir até ele.
                  </div>
                  <div className="pend-list">
                    {pend.map((p) => (
                      <button key={p.id} onClick={() => irPara(p.onde)}>
                        <span>•</span>{p.label}<span>{ONDE[p.onde]} ›</span>
                      </button>
                    ))}
                  </div>
                </>
              ) : (
                <div className="small">Tudo o que o registro exige está preenchido.</div>
              )}
            </div>
          )}

          {show('missao') && scene && (
            <div className="card">
              <h2>
                <IconSave size={14} /> Registro
                <span className={'badge ' + (!noServidor && dbId != null ? 'warn' : dbId != null && !autoSave?.err ? 'ok' : autoSave?.err ? 'fail' : '')} style={{ marginLeft: 'auto' }}>
                  {dbId == null ? 'Não salvo'
                    : !noServidor ? 'Guardado no aparelho · sobe quando houver rede'
                    : autoSave?.err ? `Caso #${dbId} · sem gravar`
                    : `Caso #${dbId} · salvo ${autoSave?.at ? fmtClock(autoSave.at) : 'automaticamente'}`}
                </span>
                {missionOpen && (
                  <span className={'badge ' + (missionOpen === 'ativa' ? 'ok' : '')} style={{ marginLeft: 6 }}>
                    {missionOpen === 'ativa' ? 'Grupo acionado' : 'Missão encerrada'}
                  </span>
                )}
              </h2>
              <div className="row">
                <button className="btn" onClick={saveCase} disabled={saving}
                  title={dbId != null ? 'O caso já se grava sozinho a cada alteração; use para forçar agora' : 'Grava o caso no servidor'}>
                  {saving ? <span className="spin" /> : <IconSave size={14} />} {dbId != null ? 'Salvar agora' : 'Salvar caso'}
                </button>
                <button className="btn sec" onClick={notifyGroup} disabled={notifying}
                  title={missionOpen === 'ativa'
                    ? 'Reenvia o briefing da missão ao grupo do Telegram'
                    : 'Envia o briefing da missão ao grupo do Telegram (salva o caso antes). Marcar "Acionamento do GOA autorizado" faz isso sozinho.'}>
                  {notifying ? <span className="spin" /> : <IconUsers size={14} />} {missionOpen === 'ativa' ? 'Reenviar briefing' : 'Grupo da missão'}
                </button>
                <button className="btn sec" onClick={() => setShowCases(true)}><IconFolder size={14} /> Casos ({cases.length})</button>
                <button className="btn sec" onClick={copyResumo}><IconCopy size={14} /> Copiar resumo</button>
                <button className="btn sec" onClick={() => abrirImpressao()} title="PDF do caso (voo e paciente), escolhendo o que sai — para imprimir, anexar ao e-mail e assinar no gov.br"><IconPrint size={14} /> Imprimir / PDF</button>
                <button className="btn sec" onClick={() => abrirImpressao(true)} title="PDF só do voo, sem nenhum dado do paciente — para enviar aos bombeiros do GOA"><IconHeli size={14} /> Relatório p/ GOA</button>
                <button className="btn sec" onClick={() => abrirImpressao('completo')} title="Tudo num PDF só: ocorrência, vítimas e fichas, destino e comparativo, croqui com alcance, equipe, horários e intercorrências"><IconDownload size={14} /> PDF da operação</button>
                <button className="btn sec" onClick={exportJSON}><IconDownload size={14} /> Exportar JSON</button>
              </div>
              {saveFlash && (
                <div className="alert ok" style={{ marginTop: 10, marginBottom: 0 }}>
                  <IconSave size={15} style={{ flex: 'none', marginTop: 1 }} />
                  {noServidor
                    ? <>Caso gravado no servidor. Aparece na lista <b>Casos ({cases.length})</b> — abra para revê-lo depois.{' '}</>
                    : <>Sem rede: o caso ficou <b>guardado neste aparelho</b> e sobe sozinho quando a conexão voltar. Pode seguir preenchendo a ficha e marcando os horários.{' '}</>}
                  <button className="btn xs sec" style={{ marginLeft: 4 }} onClick={newCase}><IconPlus size={12} /> Iniciar novo caso</button>
                </div>
              )}
              {saveErr && (
                <div className="alert fail" style={{ marginTop: 10, marginBottom: 0 }}>
                  <IconAlert size={15} style={{ flex: 'none', marginTop: 1 }} /> Falha ao salvar no servidor: {saveErr}
                </div>
              )}
              {autoSave?.err && (
                <div className="alert fail" style={{ marginTop: 10, marginBottom: 0 }}>
                  <IconAlert size={15} style={{ flex: 'none', marginTop: 1 }} />
                  <span>
                    A gravação automática falhou ({autoSave.err}). O caso está guardado neste
                    aparelho e volta a subir na próxima alteração — ou clique em <b>Salvar agora</b>.
                  </span>
                </div>
              )}
              {notifyMsg && (
                <div className={'alert ' + (notifyMsg.ok ? 'ok' : 'fail')} style={{ marginTop: 10, marginBottom: 0 }}>
                  {notifyMsg.ok ? <IconUsers size={15} style={{ flex: 'none', marginTop: 1 }} /> : <IconAlert size={15} style={{ flex: 'none', marginTop: 1 }} />}
                  {notifyMsg.text}
                </div>
              )}
              {dbId != null && !saveFlash && (
                <div className="small" style={{ marginTop: 8 }}>
                  Editando um caso já registrado. Alterações usam <b>Atualizar caso</b>; para registrar uma ocorrência diferente, clique em <b>Novo caso</b>.
                </div>
              )}
            </div>
          )}
        </div>
        )}
      </div>
      )}

      <div className="footer">
        <b>SkyRescue β</b> — ferramenta de apoio à decisão em fase piloto. Não substitui o julgamento do médico regulador, os protocolos do SAMU 192 / SESAB, nem a decisão final do comandante da aeronave (GOA/CBMBA). Meteorologia (Open-Meteo) e áreas de pouso (OpenStreetMap) são indicativas e exigem confirmação operacional. Rotas terrestres via OSRM, sem trânsito em tempo real. Os casos são registrados no servidor do GOA com controle de acesso e autoria. Dados pessoais de paciente só na <b>Ficha do paciente</b>, que é restrita à equipe autorizada e tem todo acesso registrado — fora dela (identificador do caso, observações) não escreva dado identificável.
      </div>

      {showPrint && <PrintModal goa={printGoa} completo={printCompleto} conteudo={printData()} meta={{ caseId, refMs, refFrozen: refAt != null, divergencias: conflitos }} onClose={() => setShowPrint(false)} />}
      {showChecklistGoa && <ChecklistGoaModal user={user} onClose={() => setShowChecklistGoa(false)} />}
      {showSamus && veContatos && <SamuContactsModal user={user} onClose={() => setShowSamus(false)} />}
      {showRoster && <CrewRosterModal roster={roster} onChanged={refreshRoster} onClose={() => setShowRoster(false)} />}
      {showCfg && <ConfigModal cfg={cfg} user={user} onClose={() => setShowCfg(false)}
        onInscricoes={() => { setShowCfg(false); voltarDe.current = view; go('inscricoes') }}
        onSave={(c) => { setCfg(c); saveCfg(c); setShowCfg(false) }} />}

      {view === 'stats' && staff && (
        <Stats base={cfg.base} onClose={() => voltar('stats')} />
      )}

      {view === 'escala' && veEscala && <Escala user={user} onClose={() => voltar('escala')} />}

      {view === 'inscricoes' && veInscricoes && <Inscricoes onClose={() => voltar('inscricoes')} />}

      {view === 'nav' && (
        <NavMode
          cfg={cfg} scene={scene} lzPoint={lzPoint} origin={origin}
          hospital={hospital} landingHelipad={landingHelipad}
          events={events} onQuickMark={quickMarkEvent} onUndoMark={undoEvent}
          onClose={() => go(wide ? 'caso' : 'navegar')}
        />
      )}

      {/* chip flutuante de marcação rápida: aparece após o primeiro horário
          registrado e some quando a missão termina (todos os marcos feitos) */}
      {scene && !TELA_CHEIA.includes(view) && Object.keys(events).length > 0 && (
        <MilestoneQuick events={events} onMark={quickMarkEvent} onUndo={undoEvent} className="qmark-fab" />
      )}

      {/* checklist da base GOA a um toque de qualquer tela (fora do modo piloto) */}
      {!TELA_CHEIA.includes(view) && !showChecklistGoa && (
        <button className={'chk-fab' + (scene && Object.keys(events).length > 0 ? ' above-qmark' : '')}
          onClick={() => setShowChecklistGoa(true)} title="Checklist diário da base GOA">
          <IconCheck size={15} /> Checklist GOA
        </button>
      )}

      {photoLz && (
        <LzPhotoModal
          point={photoLz}
          user={user}
          lzUse={scene ? {
            em: !!lzPoint && Math.abs(lzPoint.lat - photoLz.lat) < 1e-6 && Math.abs(lzPoint.lon - photoLz.lon) < 1e-6,
            motivo: lzLock ? 'LZ fixada — destrave a LZ para escolher outra.' : null,
          } : null}
          onUseLz={usarPontoComoLz}
          onClose={() => setPhotoLz(null)}
          onChanged={() => { refreshPhotoCounts(); refreshCommunity() }}
        />
      )}

      {showComm && (
        <CommunityModal
          user={user}
          points={communityLz}
          draft={commDraft}
          onDraftDone={() => setCommDraft(null)}
          onClose={() => { setShowComm(false); setCommDraft(null) }}
          onPickOnMap={() => { setShowComm(false); setMapMode('suggest'); verMapa() }}
          refresh={refreshCommunity}
          onFocus={(p) => { setShowComm(false); setFocus({ lat: p.lat, lon: p.lon, ts: Date.now() }) }}
        />
      )}

      {wxChange && (
        <div className="modal-bg" onClick={() => setWxChange(null)}>
          <div className={'modal wxchange ' + (wxChange.worse ? 'fail' : 'ok')} onClick={(e) => e.stopPropagation()}>
            <h3><IconAlert size={18} /> Meteorologia {wxChange.worse ? 'PIOROU' : 'melhorou'} {wxChange.where === 'base' ? 'na base' : 'na cena'}</h3>
            <div style={{ fontSize: 15, margin: '8px 0' }}>
              {WX_NOME[wxChange.from]} → <b>{WX_NOME[wxChange.to]}</b>{wxChange.at ? <span className="small"> · aferido {String(wxChange.at).slice(11, 16)}</span> : null}
            </div>
            {wxChange.reasons?.length > 0 && <ul className="small" style={{ margin: '0 0 10px 18px' }}>{wxChange.reasons.map((r, i) => <li key={i}>{r}</li>)}</ul>}
            <div className="small">Avise o comandante da aeronave. Decisão final é dele, com fontes oficiais (REDEMET).</div>
            <div className="row" style={{ marginTop: 12 }}><button className="btn" onClick={() => setWxChange(null)}>Ciente</button></div>
          </div>
        </div>
      )}

      {showCases && (
        <div className="modal-bg" onClick={() => setShowCases(false)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <h3><IconFolder size={17} /> Casos registrados (servidor)</h3>
            {casesErr && <div className="login-err">Falha ao carregar casos: {casesErr}</div>}
            {!cases.length && !casesErr && <div className="small">Nenhum caso registrado ainda.</div>}
            {cases.map((c) => (
              <div key={c.id} className="lzrow" style={{ cursor: 'default' }}>
                <div className="lzmain">
                  <div className="n">
                    {c.case_ref || `#${c.id}`}
                    {c.origem_caso && c.origem_caso !== 'samu' && <span className={'badge origem-' + c.origem_caso} style={{ marginLeft: 6 }}>{origemCasoCurto(c.origem_caso)}</span>}
                    {c.n_vitimas > 1 && <span className="badge" style={{ marginLeft: 4 }}>{c.n_vitimas} vítimas</span>}
                    {(c.case_tag || c.scene_place || c.vitima) && <span style={{ color: 'var(--accent)' }}> · {[c.case_tag, c.vitima, placeShort(c.scene_place)].filter(Boolean).join(' · ')}</span>}
                    {' '}<span className="type">{new Date(c.updated_at).toLocaleString('pt-BR')}</span>
                  </div>
                  <div className="m">
                    {c.scene_label || '—'} · score {c.score_total ?? '—'}{c.score_band ? ` (${c.score_band})` : ''}
                    {c.created_by_name || c.created_by_username ? ` · por ${c.created_by_name || c.created_by_username}` : ''}
                  </div>
                </div>
                <button className="btn xs sec" onClick={() => loadCase(c)}>abrir</button>
                <button className="btn xs warn" onClick={() => deleteCase(c)}><IconX size={12} /></button>
              </div>
            ))}
          </div>
        </div>
      )}

      <PrintSheet
        caseId={caseId} tag={tagFull} scene={scene} sceneLabel={sceneLabel} score={score} gates={gates} rec={rec}
        mission={mission} hospital={hospital} landingHelipad={landingHelipad} lzPoint={lzPoint} wxScene={wxScene} origin={origin}
        metar={metar} events={events} intercorrencias={intercorrencias} notes={notes} daylight={daylight} destinoLabel={destinoLabel()}
        refMs={refMs} refFrozen={refAt != null}
      />
    </>
  )
}

function PrintSheet({ caseId, tag, scene, sceneLabel, score, gates, rec, mission, hospital, landingHelipad, lzPoint, wxScene, origin, metar, events, intercorrencias, notes, daylight, destinoLabel, refMs, refFrozen }) {
  const hits = Object.values(score.perSection).flatMap((s) => s.hits)
  const printedAt = new Date()
  const assessedAt = new Date(refMs)
  return (
    <div className="print-sheet">
      <h1>SkyRescue — Registro de avaliação para acionamento aeromédico</h1>
      {/* a avaliação vale para a hora do acionamento; a hora da impressão vai
          separada para o documento não se contradizer quando reimpresso */}
      <div>SAMU 192 Salvador × GOA/CBMBA · Avaliação: {assessedAt.toLocaleString('pt-BR')} {caseId ? `· Caso ${caseId}` : ''}{tag ? ` · ${tag}` : ''}</div>
      <div style={{ fontSize: 10, color: '#666' }}>
        Impresso em {printedAt.toLocaleString('pt-BR')}. Todos os critérios abaixo — inclusive a janela diurna — referem-se à hora da avaliação{refFrozen ? '' : ' (avaliação em curso)'}.
      </div>

      <h2>Ocorrência</h2>
      <table><tbody>
        <tr><th>Local</th><td>{sceneLabel || '—'}</td></tr>
        <tr><th>Coordenadas (DDM)</th><td>{scene ? fmtCoordsDDM(scene) : '—'}</td></tr>
        <tr><th>Coordenadas (dec)</th><td>{scene ? `${fmtCoords(scene)} · ${fmtCoordsDMS(scene)}` : '—'}</td></tr>
      </tbody></table>

      <h2>Pontuação SkyRescue</h2>
      <table><tbody>
        <tr><th>Score</th><td><b>{score.total} pts</b> — {score.band.label}</td></tr>
        <tr><th>Critérios marcados</th><td>{hits.join('; ') || 'nenhum'}</td></tr>
        <tr><th>Recomendação</th><td>{rec ? rec.title : '—'}{!gates.ok ? ` · IMPEDITIVOS: ${gates.fails.map((f) => f.label).join('; ')}` : ''}</td></tr>
      </tbody></table>

      <h2>Tempos estimados</h2>
      <table><tbody>
        <tr><th>Aeromédico (total)</th><td>{fmtMin(mission?.airTotal)}</td></tr>
        <tr><th>Terrestre (total)</th><td>{fmtMin(mission?.ground?.total)}</td></tr>
        <tr><th>Diferença</th><td>{mission?.delta != null ? (mission.delta > 0 ? `aéreo ${fmtMin(mission.delta)} mais rápido` : `terrestre ${fmtMin(-mission.delta)} mais rápido`) : '—'}</td></tr>
        {origin && <tr><th>Decolagem</th><td>{origin.name} (não a base)</td></tr>}
        <tr><th>Destino</th><td>{destinoLabel}</td></tr>
        {landingHelipad && <tr><th>Heliponto desemb.</th><td>{landingHelipad.name} · {fmtCoordsDDM(landingHelipad)} <span style={{ color: '#666' }}>(dec {fmtCoords(landingHelipad)})</span></td></tr>}
        <tr><th>LZ</th><td>{lzPoint ? <>{lzRotulo(lzPoint)} · {fmtCoordsDDM(lzPoint)} <span style={{ color: '#666' }}>(dec {fmtCoords(lzPoint)})</span></> : 'não definida'}</td></tr>
      </tbody></table>

      <h2>Condições</h2>
      <table><tbody>
        <tr><th>Meteorologia (cena){wxScene?.at ? ` · aferida ${wxHora(wxScene)}` : ''}</th><td>{wxScene ? `vento ${Math.round(wxScene.windKmh || 0)} km/h · rajadas ${Math.round(wxScene.gustKmh || 0)} km/h · vis ${wxScene.visM != null ? (wxScene.visM / 1000).toFixed(1) + ' km' : 's/ dado'} · precip ${wxScene.precip ?? '—'} mm/h` : 'sem dados'}</td></tr>
        {metar && <tr><th>METAR SBSV</th><td>{metar}</td></tr>}
        <tr><th>Janela diurna</th><td>{daylight?.note || '—'}</td></tr>
        <tr><th>Gates</th><td>{gates.rows.map((g) => `${g.label}: ${g.effective.toUpperCase()}`).join(' · ')}</td></tr>
      </tbody></table>

      <h2>Cronologia da missão</h2>
      <table><tbody>
        {[...MILESTONES, ...(events.cancelado ? [CANCELADO] : [])].map((m) => (
          <tr key={m.id}><th>{m.label}</th><td>{events[m.id] ? new Date(events[m.id]).toLocaleTimeString('pt-BR') : '—'}</td></tr>
        ))}
      </tbody></table>
      {intercorrencias?.length > 0 && (<>
        <h2>Intercorrências</h2>
        <table><tbody>
          {intercorrencias.map((i, k) => (
            <tr key={k}><th>{fmtClock(i.at)}{i.fase ? ` · após ${MILESTONES.find((m) => m.id === i.fase)?.label || i.fase}` : ''}</th><td>{i.texto}</td></tr>
          ))}
        </tbody></table>
      </>)}

      {notes && (<><h2>Observações</h2><div>{notes}</div></>)}

      <div style={{ marginTop: 10, fontSize: 10 }}>
        Documento de apoio à decisão gerado pelo SkyRescue β. Estimativas indicativas; decisão final: médico regulador e comandante da aeronave.
      </div>
      <div className="sig">
        <div>Médico Regulador</div>
        <div>Rádio-Operador / TARM</div>
      </div>
    </div>
  )
}
