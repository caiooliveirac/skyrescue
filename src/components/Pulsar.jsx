// Tela PULSAR — acionamento do protocolo de IAM com supra da Bahia.
//
// Uma pergunta só: onde está o paciente. O município já traz o hospital de
// referência do PULSAR e o polo de onde sairia a ambulância terrestre (a maior
// cidade da região de saúde, ou o que a lista disser). A tela responde com
// dois números lado a lado:
//   AÉREO     = decolagem da base GOA → voo até o município → embarque →
//               voo até o hospital de referência → desembarque/transbordo
//   TERRESTRE = ambulância do polo até o município → atendimento → estrada
//               até o mesmo hospital
// Tudo com os mesmos módulos da tela de operação (computeMission, rotas,
// meteorologia), então os números batem com os da regulação. Sem critérios,
// ficha, LZ, casos: num acionamento do PULSAR isso só atrapalha.
//
// A tela em si não grava nem aciona ninguém: "Abrir caso PULSAR" leva o
// município, o hospital, a ambulância e a decolagem para um caso novo na tela
// de operação (origem PULSAR), que aí segue o fluxo de sempre. A rede vem de
// GET /api/pulsar (server/src/pulsar.js), guardada no aparelho para abrir na hora.
import { useEffect, useMemo, useRef, useState } from 'react'
import { loadCfg } from '../config.js'
import { api } from '../lib/backend.js'
import { geocode, groundRoute, fetchWeather, reversePlace } from '../lib/api.js'
import { computeMission, daylightCheck, combinedWeatherStatus } from '../lib/mission.js'
import { fmtMin, fmtKm, haversineKm } from '../lib/geo.js'
import {
  indexar, buscarMunicipios, sedeMaisProxima, municipioPorNome, hospitalDaRede,
  linhaDoTempo, marcasDoEixo, percursoPulsar, rotaPronta, porDoSol,
} from '../lib/pulsar.js'
import { CENTROS, HOSPITAIS_REF, refDe, refDoPulsar, recursosChips, temHemodinamica } from '../lib/referencias.js'
import PulsarMap from './PulsarMap.jsx'
import Comparativo, { useRotas } from './Comparativo.jsx'
import { IconPulse, IconHeli, IconAmbulance, IconSearch, IconX, IconRoute, IconPlus } from './Icons.jsx'

// v2: a rede passou a trazer as estradas prontas e a versão
const CACHE = 'skyrescue_pulsar_rede_v2'
const lerCache = () => { try { return JSON.parse(localStorage.getItem(CACHE)) } catch (e) { return null } }
const gravarCache = (r) => { try { localStorage.setItem(CACHE, JSON.stringify(r)) } catch (e) { /* ok */ } }

// "1h05" / "48 min" — o número grande do placar
function tempoGrande(min) {
  if (min == null || isNaN(min)) return '—'
  const r = Math.round(min)
  if (r < 60) return <>{r}<small> min</small></>
  return <>{Math.floor(r / 60)}<small>h</small>{String(r % 60).padStart(2, '0')}</>
}

const NIVEL = { ok: 'ok', warn: 'warn', fail: 'fail', unknown: 'none' }

// centro de referência no formato de hospital da tela (o id do PULSAR quando há:
// é com ele que a estrada pré-calculada e a tabela SESAB são achadas)
const hospDoRef = (r, hospPorId) => {
  const daRede = r.pulsarId && hospPorId.get(r.pulsarId)
  return daRede ? hospitalDaRede(daRede) : { id: r.pulsarId || r.id, name: r.name, lat: r.lat, lon: r.lon, heliponto: false, tags: [], note: r.nota || '' }
}
const refDoHosp = (h) => (h ? refDoPulsar(h.id) || refDe(h.id) : null)

export default function Pulsar({ user, onClose, onAbrirCaso }) {
  // Estrada sem o fator de trânsito da Config (1,25, calibrado para Salvador):
  // no interior o OSRM puro bate com as tabelas dos mapas da SESAB (erro
  // mediano 2,6% em 56 unidades; com 1,25 o terrestre saía ~27% mais longo).
  // Rota do Google, quando houver, já traz o trânsito do momento.
  const [cfg] = useState(() => { const c = loadCfg(); return { ...c, ground: { ...c.ground, trafficFactor: 1 } } })
  const base = cfg.base
  const gKey = cfg.map?.googleKey
  // de onde a aeronave sai: a base, ou um centro de referência onde ela pousou
  // (deixou um paciente em Jequié e segue de lá)
  const [origemId, setOrigemId] = useState('')
  const origem = useMemo(() => {
    const r = origemId && refDe(origemId)
    return r ? { key: `ref/${r.id}`, kind: 'ref', name: `${r.name} — ${r.cidade}`, lat: r.lat, lon: r.lon } : null
  }, [origemId])
  const de = origem || base

  // ---------- rede do PULSAR ----------
  const [rede, setRede] = useState(lerCache)
  const [redeErr, setRedeErr] = useState(null)
  // a cópia do aparelho abre na hora; o servidor só manda tudo de novo se a
  // lista mudou (mesma versão → resposta de poucos bytes)
  useEffect(() => {
    api.pulsar(lerCache()?.versao)
      .then((r) => { if (r?.igual) return; setRede(r); gravarCache(r); setRedeErr(null) })
      .catch((e) => setRedeErr(e.message || String(e)))
  }, [])
  const municipios = rede?.municipios || []
  const hospitaisRede = rede?.hospitais || []
  const indice = useMemo(() => indexar(municipios), [rede]) // eslint-disable-line
  const porIbge = useMemo(() => new Map(municipios.map((m) => [m.ibge, m])), [rede]) // eslint-disable-line
  const hospPorId = useMemo(() => new Map(hospitaisRede.map((h) => [h.id, h])), [rede]) // eslint-disable-line

  // ---------- onde está o paciente ----------
  const [texto, setTexto] = useState('')
  const [aberto, setAberto] = useState(false)
  const [realce, setRealce] = useState(0)
  const sugestoes = useMemo(() => buscarMunicipios(indice, texto), [indice, texto])
  const [mun, setMun] = useState(null)
  const [ponto, setPonto] = useState(null) // ponto exato marcado no mapa (senão a sede)
  const [hospTroca, setHospTroca] = useState(null) // hospital escolhido no lugar da referência
  const [poloTroca, setPoloTroca] = useState(null) // ibge do polo escolhido no lugar do padrão
  const [editando, setEditando] = useState(null) // 'hosp' | 'polo' | null
  const [cmpExtra, setCmpExtra] = useState([]) // centros de referência pedidos no comparativo
  const inputRef = useRef(null)
  const cliqueSeq = useRef(0)

  const scene = useMemo(
    () => (ponto ? { lat: ponto.lat, lon: ponto.lon } : mun ? { lat: mun.lat, lon: mun.lon } : null),
    [ponto, mun]
  )
  const hospRef = mun?.hospital_id ? hospPorId.get(mun.hospital_id) || null : null
  const hospital = useMemo(() => hospTroca || hospitalDaRede(hospRef), [hospTroca, hospRef])
  const poloPadrao = (mun && porIbge.get(mun.polo_ibge)) || null
  const polo = (poloTroca && porIbge.get(poloTroca)) || poloPadrao
  // a proposta do GOA manda olhar primeiro se a unidade tem ambulância (e médico)
  // própria: então a estrada é só unidade → hospital, sem vir do polo
  const propria = Boolean(mun && poloTroca === mun.ibge && poloPadrao?.ibge !== mun.ibge)
  const proposta = rede?.meta?.propostaGoa || null
  // a tela é do IAM: a regra que fala de IAM fica à vista, as outras recolhidas
  const regrasGoa = {
    iam: (proposta?.regras || []).filter((g) => /IAM/i.test(g.caso)),
    outras: (proposta?.regras || []).filter((g) => !/IAM/i.test(g.caso)),
  }
  const MUN_PROPOSTA = municipios.filter((m) => m.goa_proposta).length
  // referências do município, em ordem (Alagoinhas tem duas)
  const refsMun = (mun?.hospitais || []).map((id) => hospPorId.get(id)).filter(Boolean)
  const outrasRefs = refsMun.filter((h) => h.id !== hospital?.id)
  const posRef = hospital ? (mun?.hospitais || []).indexOf(hospital.id) : -1
  const descricaoDestino = posRef === 0
    ? `referência PULSAR${hospRef?.municipio ? ` · ${hospRef.municipio}` : ''}${refsMun.length > 1 ? ' (padrão da lista)' : ''}`
    : posRef > 0
      ? `também referência PULSAR · ${hospPorId.get(hospital.id)?.municipio || ''}`
      : 'escolhido aqui (não é a referência da lista)'
  const notaHosp = hospital ? hospPorId.get(hospital.id)?.nota || null : null

  const escolher = (m, pontoExato = null) => {
    if (!m) return
    setMun(m); setPonto(pontoExato); setHospTroca(null); setPoloTroca(null); setEditando(null); setCmpExtra([])
    setTexto(m.nome); setAberto(false); setRealce(0)
    inputRef.current?.blur()
  }
  const limpar = () => {
    cliqueSeq.current++
    setMun(null); setPonto(null); setHospTroca(null); setPoloTroca(null); setEditando(null)
    setTexto(''); setAberto(true)
    setTimeout(() => inputRef.current?.focus(), 0)
  }
  const teclas = (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); setRealce((i) => Math.min(i + 1, sugestoes.length - 1)) }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setRealce((i) => Math.max(i - 1, 0)) }
    else if (e.key === 'Enter' && sugestoes[realce]) escolher(sugestoes[realce])
    else if (e.key === 'Escape') setAberto(false)
  }

  // clique no mapa: o ponto exato vale; o município é o do endereço (Nominatim)
  // ou, sem resposta, o da sede mais próxima
  const clicarMapa = async (lat, lon) => {
    if (!municipios.length) return
    const seq = ++cliqueSeq.current
    const perto = sedeMaisProxima(municipios, { lat, lon })
    escolher(perto, { lat, lon })
    const r = await reversePlace(lat, lon)
    if (seq !== cliqueSeq.current) return
    const m = municipioPorNome(municipios, r.place?.cidade)
    if (m && m.ibge !== perto.ibge) { setMun(m); setTexto(m.nome) }
  }

  // ---------- rotas terrestres ----------
  // Cidade da lista com o paciente na sede: estrada já calculada (e, para o
  // transporte, o tempo oficial da tabela SESAB quando o mapa traz) — sai na
  // hora, sem serviço de rota. Ponto marcado no mapa, hospital ou polo fora da
  // lista: calcula ao vivo, como antes.
  const rotaHospPronta = useMemo(() => {
    if (!mun || ponto || !hospital) return null
    const r = rotaPronta(rede?.rotas, `m:${mun.ibge}`, `h:${hospital.id}`)
    const t = mun.sesab?.[hospital.id]
    if (t) return { ...(r || { geo: null, traffic: false, pronta: true }), durMin: t.min, distKm: t.km, sesab: t }
    return r
  }, [rede, mun, ponto, hospital])
  const rotaPoloPronta = useMemo(() => {
    if (!mun || ponto || !polo || polo.ibge === mun.ibge) return null
    return rotaPronta(rede?.rotas, `m:${polo.ibge}`, `m:${mun.ibge}`)
  }, [rede, mun, ponto, polo])

  const [rotaHospVivo, setRotaHospVivo] = useState(null)
  const [rotaHospErr, setRotaHospErr] = useState(null)
  const [rotaPoloVivo, setRotaPoloVivo] = useState(null)
  const [rotaPoloErr, setRotaPoloErr] = useState(null)
  const seqHosp = useRef(0)
  const seqPolo = useRef(0)
  const [tentativa, setTentativa] = useState(0)

  useEffect(() => {
    seqHosp.current++
    setRotaHospVivo(null); setRotaHospErr(null)
    if (!scene || !hospital || rotaHospPronta) return
    const seq = seqHosp.current
    groundRoute(scene, hospital, gKey)
      .then((r) => seq === seqHosp.current && setRotaHospVivo(r))
      .catch((e) => seq === seqHosp.current && setRotaHospErr(e.message || String(e)))
  }, [scene, hospital?.lat, hospital?.lon, gKey, tentativa, rotaHospPronta]) // eslint-disable-line

  useEffect(() => {
    seqPolo.current++
    setRotaPoloVivo(null); setRotaPoloErr(null)
    if (!scene || !polo || rotaPoloPronta) return
    // ambulância já está na cidade do paciente: sem estrada a percorrer
    if (haversineKm(polo, scene) < 0.5) { setRotaPoloVivo({ durMin: 0, distKm: 0, geo: null, traffic: true, local: true }); return }
    const seq = seqPolo.current
    groundRoute(polo, scene, gKey)
      .then((r) => seq === seqPolo.current && setRotaPoloVivo(r))
      .catch((e) => seq === seqPolo.current && setRotaPoloErr(e.message || String(e)))
  }, [scene, polo?.ibge, gKey, tentativa, rotaPoloPronta]) // eslint-disable-line

  const rotaHosp = rotaHospPronta || rotaHospVivo
  const rotaPolo = rotaPoloPronta || rotaPoloVivo

  // ---------- meteorologia e luz do dia ----------
  const [wxScene, setWxScene] = useState(null)
  const [wxErr, setWxErr] = useState(null)
  const [wxBase, setWxBase] = useState(null)
  useEffect(() => {
    setWxScene(null); setWxErr(null)
    if (!scene) return
    let vivo = true
    fetchWeather(scene.lat, scene.lon).then((w) => vivo && setWxScene(w)).catch((e) => vivo && setWxErr(e.message || String(e)))
    return () => { vivo = false }
  }, [scene])
  useEffect(() => {
    let vivo = true
    fetchWeather(base.lat, base.lon).then((w) => vivo && setWxBase(w)).catch(() => {})
    return () => { vivo = false }
  }, [base.lat, base.lon])
  const [agora, setAgora] = useState(() => Date.now())
  useEffect(() => {
    const id = setInterval(() => setAgora(Date.now()), 30_000)
    return () => clearInterval(id)
  }, [])

  // ---------- cálculo ----------
  const eta = rotaPolo ? rotaPolo.durMin * (rotaPolo.traffic ? 1 : cfg.ground.trafficFactor) : null
  const mission = useMemo(
    () => computeMission({
      cfg, scene, origin: origem, hospital, lzPoint: null, landingHelipad: null,
      groundRoute: rotaHosp, transferRoute: null, ambulanceEtaMin: eta,
    }),
    [cfg, scene, origem, hospital, rotaHosp, eta]
  )
  const air = mission?.airTotal ?? null
  const gnd = mission?.ground?.total ?? null
  const leg = (k) => mission?.legs.find((l) => l.k === k)?.min ?? 0
  // chegada ao paciente: aeronave = decolagem + voo de ida (com a parada da equipe, se houver)
  const airNoPaciente = mission ? leg('acionamento') + mission.flightOutMin : null
  const gndNoPaciente = eta

  const percurso = percursoPulsar(mission, cfg.aircraft)
  const daylight = daylightCheck({
    // calculado no aparelho (bate com o Open-Meteo no minuto): sai na hora
    sunsetISO: scene ? porDoSol(scene.lat, scene.lon, new Date(agora)).toISOString() : null,
    airTotalMin: mission?.missionEndMin ?? air,
    nightAllowed: cfg.ops.nightAllowed,
    marginMin: cfg.ops.sunsetMarginMin,
    refMs: agora,
  })
  const meteo = !scene ? 'unknown' : !wxScene && !wxErr ? 'unknown' : combinedWeatherStatus(wxScene, wxBase)
  const aereoImpedido = percurso.status === 'fail' || daylight.status === 'fail' || meteo === 'fail'

  // ---------- corrida no mapa ----------
  const [replay, setReplay] = useState(0)
  const corrida = useMemo(() => {
    if (air == null || gnd == null || !scene || !hospital || !polo) return null
    const S = [scene.lat, scene.lon], H = [hospital.lat, hospital.lon], B = [de.lat, de.lon], P = [polo.lat, polo.lon]
    return {
      air: linhaDoTempo([
        { min: leg('acionamento'), em: B },
        { min: mission.flightOutMin, geo: [B, S] },
        { min: leg('embarque'), em: S },
        { min: leg('voo_volta'), geo: [S, H] },
        { min: leg('final'), em: H },
      ]),
      gnd: linhaDoTempo([
        { min: mission.ground.etaMin, geo: rotaPolo?.geo?.length > 1 ? rotaPolo.geo : [P, S] },
        { min: mission.ground.cenaMin, em: S },
        { min: mission.ground.toHospMin, geo: rotaHosp?.geo?.length > 1 ? rotaHosp.geo : [S, H] },
      ]),
      replay,
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [air, gnd, scene, hospital, polo, rotaPolo, rotaHosp, replay, de])

  // ---------- trocar hospital ----------
  const [hq, setHq] = useState('')
  const [hRes, setHRes] = useState(null)
  const [hBusy, setHBusy] = useState(false)
  // sem lista carregada, os hospitais de hemodinâmica da Config servem de opção
  const hospCfg = useMemo(
    () => (cfg.hospitals || []).filter((h) => (h.tags || []).some((t) => t === 'iam' || t === 'hemodinamica')),
    [cfg.hospitals]
  )
  const escolherHosp = (v) => {
    if (v === 'ref') setHospTroca(null)
    else if (v.startsWith('centro:')) {
      const r = refDe(v.slice(7))
      if (r) { const h = hospDoRef(r, hospPorId); setHospTroca(h.id === hospRef?.id ? null : h) }
    }
    else if (v.startsWith('rede:')) setHospTroca(hospitalDaRede(hospPorId.get(v.slice(5))))
    else if (v.startsWith('cfg:')) {
      const h = hospCfg.find((x) => x.id === v.slice(4))
      if (h) setHospTroca({ id: h.id, name: h.name, lat: h.lat, lon: h.lon, heliponto: !!h.heliponto, tags: [], note: '' })
    }
    setEditando(null)
  }
  const buscarHosp = async () => {
    const t = hq.trim()
    if (!t) return
    setHBusy(true); setHRes(null)
    try {
      const r = await geocode(t + (/bahia|\bba\b/i.test(t) ? '' : ', Bahia'))
      setHRes(r)
    } catch (e) {
      setHRes([])
    } finally {
      setHBusy(false)
    }
  }
  const pegarHospBuscado = (r) => {
    setHospTroca({ id: 'avulso', name: String(r.label).split(',')[0].trim() || 'Hospital', lat: r.lat, lon: r.lon, heliponto: false, tags: [], note: '' })
    setHRes(null); setHq(''); setEditando(null)
  }
  const hospSelectValue = !hospTroca ? 'ref' : refDoHosp(hospTroca) ? `centro:${refDoHosp(hospTroca).id}` : hospPorId.has(hospTroca.id) ? `rede:${hospTroca.id}` : hospCfg.some((h) => h.id === hospTroca.id) ? `cfg:${hospTroca.id}` : 'avulso'
  // hospitais da lista do PULSAR que não estão entre os centros de referência
  const redeFora = hospitaisRede.filter((h) => !refDoPulsar(h.id))
  const hospCfgFora = hospCfg.filter((h) => !refDe(h.id))
  const recursosDest = refDoHosp(hospital)?.recursos || null

  // polos possíveis: cidades da mesma região (maiores primeiro) + polos das outras regiões
  const opcoesPolo = useMemo(() => {
    if (!mun) return []
    const mesma = municipios.filter((m) => m.regiao === mun.regiao).sort((a, b) => (b.populacao || 0) - (a.populacao || 0))
    const polos = new Set(municipios.map((m) => m.polo_ibge))
    const outros = municipios.filter((m) => polos.has(m.ibge) && m.regiao !== mun.regiao).sort((a, b) => a.nome.localeCompare(b.nome))
    return [{ grupo: `Região de saúde de ${mun.regiao}`, itens: mesma }, { grupo: 'Polos das outras regiões', itens: outros }]
  }, [mun, municipios])

  // ---------- comparativo de destino ----------
  // o mesmo paciente levado a outro hospital: as outras referências do
  // município e da mesma cidade (HGC × HAN, Dantas Bião × Litoral Norte), a
  // hemodinâmica e o trombolítico mais próximos e o que for pedido à mão
  const candidatos = useMemo(() => {
    if (!scene || !hospital) return []
    const out = []
    const pega = (h, extra = false) => { if (h && !out.some((x) => x.id === h.id)) out.push(extra ? { ...h, extra: true } : h) }
    pega(hospital)
    for (const id of cmpExtra) { const r = refDe(id); if (r) pega(hospDoRef(r, hospPorId), true) }
    for (const h of refsMun) pega(hospitalDaRede(h))
    const atualRef = refDoHosp(hospital)
    if (atualRef) for (const r of HOSPITAIS_REF) if (r.grupo === atualRef.grupo) pega(hospDoRef(r, hospPorId))
    const perto = [...HOSPITAIS_REF].sort((a, b) => haversineKm(scene, a) - haversineKm(scene, b))
    const falta = (r) => !out.some((x) => x.id === (r.pulsarId || r.id))
    const hemo = perto.find((r) => temHemodinamica(r.recursos) && falta(r))
    if (hemo) pega(hospDoRef(hemo, hospPorId))
    const tromb = perto.find((r) => r.recursos.trombolitico && falta(r))
    if (tromb) pega(hospDoRef(tromb, hospPorId))
    return out
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scene, hospital, cmpExtra, rede, mun])
  const rotasCmp = useRotas(
    scene, candidatos.filter((h) => h.id !== hospital?.id), gKey,
    (h) => {
      if (!mun || ponto) return null
      const r = rotaPronta(rede?.rotas, `m:${mun.ibge}`, `h:${h.id}`)
      const t = mun.sesab?.[h.id]
      return t ? { ...(r || { geo: null, traffic: false, pronta: true }), durMin: t.min, distKm: t.km, sesab: t } : r
    },
    `${mun?.ibge}|${ponto ? 1 : 0}|${rede?.versao}`
  )
  const linhasCmp = candidatos.map((h) => {
    const atual = h.id === hospital.id
    const rr = atual ? (rotaHosp ? { r: rotaHosp } : rotaHospErr ? { err: rotaHospErr } : null) : rotasCmp[h.id]
    const m = atual ? mission : computeMission({
      cfg, scene, origin: origem, hospital: h, lzPoint: null, landingHelipad: null,
      groundRoute: rr?.r || null, transferRoute: null, ambulanceEtaMin: eta,
    })
    const ref = refDoHosp(h)
    const perc = percursoPulsar(m, cfg.aircraft)
    return {
      id: h.id, atual, extra: !!h.extra, recursos: ref?.recursos || null,
      nome: ref ? `${ref.sigla} · ${ref.name}` : h.name,
      sub: ref ? ref.cidade : hospPorId.get(h.id)?.municipio || '',
      air: m?.airTotal ?? null, gnd: m?.ground?.total ?? null,
      gndCarregando: !rr && eta != null, gndErro: rr?.err,
      aviso: perc.status === 'fail' ? 'só a ida já passa da autonomia' : perc.reabastecer ? 'a volta depende de reabastecer' : null,
    }
  })
  const usarCmp = (id) => {
    const h = candidatos.find((x) => x.id === id)
    if (!h) return
    const { extra, ...limpo } = h // eslint-disable-line no-unused-vars
    setHospTroca(id === hospRef?.id ? null : limpo)
  }
  const opcoesCmp = CENTROS.map((c) => ({
    grupo: `Referência ${c.grupo}`,
    itens: c.hospitais.filter((r) => !candidatos.some((x) => x.id === (r.pulsarId || r.id))).map((r) => ({ id: r.id, nome: `${r.sigla} — ${r.name}` })),
  })).filter((g) => g.itens.length)

  // ---------- abrir caso ----------
  const abrirCaso = () => onAbrirCaso?.({
    municipio: mun.nome, ibge: mun.ibge, regiao: mun.regiao, scene, ponto: !!ponto,
    hospital: { id: hospital.id, name: hospital.name, lat: hospital.lat, lon: hospital.lon, heliponto: !!hospital.heliponto },
    refId: refDoHosp(hospital)?.id || null,
    ambulancia: propria ? `ambulância da própria unidade em ${mun.nome}` : polo ? `ambulância de ${polo.nome}` : null,
    eta: eta != null ? Math.round(eta) : null,
    origem,
  })

  // ---------- blocos ----------
  const max = Math.max(air || 0, gnd || 0)
  const marcas = marcasDoEixo(max)
  const pct = (m) => `${Math.max(0, (m / max) * 100)}%`
  const segsAir = mission && air != null ? [
    { k: 'acion', min: leg('acionamento'), cls: 'idle', t: 'Acionamento → decolagem' },
    { k: 'ida', min: mission.flightOutMin, cls: 'move', t: `Voo ${origem ? refDe(origemId)?.cidade || 'origem' : 'base'} → ${mun?.nome || 'paciente'}` },
    { k: 'emb', min: leg('embarque'), cls: 'idle', t: 'Pouso + embarque do paciente' },
    { k: 'volta', min: leg('voo_volta'), cls: 'move', t: `Voo → ${hospital?.name || 'hospital'}` },
    { k: 'final', min: leg('final'), cls: 'idle', t: hospital?.heliponto ? 'Desembarque no heliponto' : 'Pouso próximo + transbordo' },
  ] : []
  const segsGnd = mission && gnd != null ? [
    { k: 'desl', min: mission.ground.etaMin, cls: 'move', t: `Ambulância ${polo?.nome || 'polo'} → ${mun?.nome || 'paciente'}` },
    { k: 'cena', min: mission.ground.cenaMin, cls: 'idle', t: 'Atendimento e embarque' },
    { k: 'transp', min: mission.ground.toHospMin, cls: 'move', t: `Estrada → ${hospital?.name || 'hospital'}` },
  ] : []

  // de onde veio cada número da estrada, dito por extenso nas premissas
  const fonteEstrada = (() => {
    const partes = []
    if (rotaHosp?.sesab) partes.push(`Transporte até o hospital: tempo e distância da tabela SESAB do mapa da Rede PULSAR (${rotaHosp.sesab.unidade}).`)
    const pronta = [rotaPolo, rotaHosp].some((r) => r?.pronta && !r?.sesab)
    if (pronta) partes.push(`Estrada pré-calculada (${rede?.meta?.rotas?.fonte || 'OSRM'}${rede?.meta?.rotas?.geradoEm ? `, ${rede.meta.rotas.geradoEm.split('-').reverse().join('/')}` : ''}).`)
    if ([rotaPolo, rotaHosp].some((r) => r && !r.pronta && !r.local)) {
      partes.push([rotaPolo, rotaHosp].some((r) => r?.traffic && !r.local) ? 'Estrada calculada agora pelo Google, com o trânsito do momento.' : 'Estrada calculada agora pelo OSRM.')
    }
    partes.push('Sem o fator de trânsito de Salvador: no interior o OSRM puro bate com as tabelas da SESAB (diferença mediana de 2,6%).')
    return partes.join(' ')
  })()

  const carregandoGnd = scene && hospital && polo && gnd == null && !rotaHospErr && !rotaPoloErr

  const placar = mun && hospital && (
    <div className="pz-card pz-placar">
      <div className="pz-lados">
        <div className={'pz-lado air' + (aereoImpedido ? ' impedido' : '') + (air != null && gnd != null && air <= gnd ? ' vence' : '')}>
          <div className="k"><IconHeli size={16} /> Aéreo</div>
          <div className="v">{tempoGrande(air)}</div>
          <div className="s">no paciente em {fmtMin(airNoPaciente)}</div>
        </div>
        <div className={'pz-lado gnd' + (air != null && gnd != null && gnd < air ? ' vence' : '')}>
          <div className="k"><IconAmbulance size={16} /> Terrestre</div>
          <div className="v">{carregandoGnd ? <span className="spin" /> : tempoGrande(gnd)}</div>
          <div className="s">{rotaPolo?.local ? <>ambulância já na cidade</> : gndNoPaciente != null ? <>no paciente em {fmtMin(gndNoPaciente)}</> : rotaPoloErr || rotaHospErr ? 'sem rota terrestre' : 'calculando a estrada…'}</div>
        </div>
      </div>

      {air != null && gnd != null && max > 0 && (
        <div className="pz-barras" role="img" aria-label={`Aéreo ${fmtMin(air)}, terrestre ${fmtMin(gnd)}`}>
          {[['air', segsAir, air, airNoPaciente], ['gnd', segsGnd, gnd, gndNoPaciente]].map(([k, segs, total, contato]) => (
            <div key={k} className={'pz-barra ' + k}>
              <span className="ico">{k === 'air' ? <IconHeli size={14} /> : <IconAmbulance size={14} />}</span>
              <div className="trilho">
                {marcas.map((m) => <i key={m} className="grade" style={{ left: pct(m) }} />)}
                {segs.map((s) => (
                  <div key={s.k} className={'seg ' + s.cls} style={{ width: pct(s.min) }} title={`${s.t}: ${fmtMin(s.min)}`} />
                ))}
                {contato != null && <i className="contato" style={{ left: pct(contato) }} title={`Chega ao paciente em ${fmtMin(contato)}`} />}
              </div>
              <b className="fim">{fmtMin(total)}</b>
            </div>
          ))}
          <div className="pz-barra eixo">
            <span />
            <div className="trilho">
              {marcas.map((m) => <span key={m} style={{ left: pct(m) }}>{m % 60 === 0 ? `${m / 60} h` : `${m} min`}</span>)}
            </div>
            <span />
          </div>
          <div className="pz-legenda"><span><i className="move" /> em deslocamento</span><span><i className="idle" /> parado (decolagem, embarque, entrega)</span><span><i className="contato" /> chega ao paciente</span></div>
        </div>
      )}

      {air != null && gnd != null && (
        <div className={'pz-delta ' + (gnd - air >= 0 ? 'air' : 'gnd')}>
          {gnd - air >= 0
            ? <>A aeronave entrega o paciente <b>{fmtMin(gnd - air)}</b> antes</>
            : <>A ambulância entrega o paciente <b>{fmtMin(air - gnd)}</b> antes</>}
          {aereoImpedido && <span className="pz-alerta"> · mas o aéreo está impedido agora (ver abaixo)</span>}
        </div>
      )}
      {(rotaHospErr || rotaPoloErr) && (
        <div className="small" style={{ marginTop: 8 }}>
          Sem rota terrestre ({rotaPoloErr ? `${polo?.nome} → ${mun.nome}` : `${mun.nome} → hospital`}): o serviço de rotas não respondeu.{' '}
          <button className="btn xs sec" onClick={() => setTentativa((n) => n + 1)}>tentar de novo</button>
        </div>
      )}

      <div className="pz-chips">
        <span className={'pz-chip ' + NIVEL[percurso.status]}
          title={`Base → ${mun.nome} → hospital, em linha reta × fator de rota. Limite prudencial: ${fmtKm(percurso.limite)}; a proposta do GOA marca acima de ${percurso.marcaKm} km.`}>
          Até o hospital {percurso.idaKm != null ? fmtKm(percurso.idaKm) : '—'}{percurso.status === 'warn' ? ` · acima de ${percurso.marcaKm} km` : percurso.status === 'fail' ? ' · além da autonomia' : ''}
        </span>
        <span className={'pz-chip ' + NIVEL[daylight.status]} title={daylight.note}>
          Luz do dia {daylight.status === 'ok' ? `ok · pôr do sol ${daylight.sunset ? daylight.sunset.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }) : ''}` : daylight.status === 'warn' ? 'apertada' : daylight.status === 'fail' ? 'insuficiente' : '…'}
        </span>
        <span className={'pz-chip ' + NIVEL[meteo]} title="Pior condição entre a base e o local (Open-Meteo, indicativo — a palavra final é do piloto)">
          Meteorologia {meteo === 'ok' ? 'favorável' : meteo === 'warn' ? 'marginal' : meteo === 'fail' ? 'desfavorável' : '…'}
        </span>
      </div>
      {percurso.status === 'fail' && (
        <div className="small pz-nota fail">Só a ida (base → {mun.nome} → hospital, ~{fmtKm(percurso.idaKm)}) já passa do limite prudencial de {fmtKm(percurso.limite)} do {cfg.aircraft.model}: precisa reabastecer no caminho.</div>
      )}
      {percurso.reabastecer && (
        <div className="small pz-nota">Ida e volta à base dá ~{fmtKm(percurso.totalKm)}, acima do limite prudencial de {fmtKm(percurso.limite)}: a volta depende de reabastecer no destino.</div>
      )}
      {daylight.status === 'fail' && <div className="small pz-nota fail">{daylight.note} O GOA voa só de dia (VFR).</div>}

      <details className="pz-etapas">
        <summary>Etapas e premissas</summary>
        <table className="legtable">
          <tbody>
            {segsAir.map((s) => <tr key={'a' + s.k}><td><IconHeli size={12} /> {s.t}</td><td>{fmtMin(s.min)}</td></tr>)}
            {segsGnd.map((s) => <tr key={'g' + s.k}><td><IconAmbulance size={12} /> {s.t}{s.k === 'desl' && rotaPolo?.distKm != null ? ` · ${fmtKm(rotaPolo.distKm)}` : s.k === 'transp' && rotaHosp?.distKm != null ? ` · ${fmtKm(rotaHosp.distKm)}` : ''}{s.k === 'transp' && rotaHosp?.sesab ? ` · tabela SESAB (${rotaHosp.sesab.unidade})` : ''}</td><td>{fmtMin(s.min)}</td></tr>)}
          </tbody>
        </table>
        <div className="small" style={{ marginTop: 6 }}>
          Voo em linha reta × {cfg.aircraft.routeFactor} a {cfg.aircraft.cruiseKmh} km/h ({cfg.aircraft.model}), saindo de {origem ? origem.name : base.name}.
          {fonteEstrada}
          Tempos fixos da Config: decolagem {cfg.times.acionamentoMin} min, embarque {cfg.times.embarqueMin} min, atendimento terrestre {cfg.times.cenaMin} min,
          {hospital?.heliponto ? ` desembarque ${cfg.times.desembarqueMin} min.` : ` pouso fora do hospital + transbordo ${cfg.times.transbordoMin} min (hospital sem heliponto).`}
        </div>
        {rede?.meta?.fonte && <div className="small" style={{ marginTop: 6 }}>Lista do PULSAR: {rede.meta.fonte}</div>}
      </details>
    </div>
  )

  const listaVazia = rede && hospitaisRede.length === 0

  const painel = (
    <div className="pz-panel">
      <div className="pz-card pz-onde">
        <label htmlFor="pz-mun">Onde está o paciente?</label>
        <div className="pz-busca">
          <IconSearch size={18} />
          <input
            id="pz-mun" ref={inputRef} type="text" autoComplete="off" spellCheck="false"
            placeholder={rede ? 'Município — ex.: Jequié, Irecê, Valença' : 'carregando municípios…'}
            value={texto}
            onChange={(e) => { setTexto(e.target.value); setAberto(true); setRealce(0) }}
            onFocus={() => setAberto(true)}
            onBlur={() => setTimeout(() => setAberto(false), 150)}
            onKeyDown={teclas}
            autoFocus
          />
          {(texto || mun) && <button className="pz-limpa" onClick={limpar} title="Limpar"><IconX size={15} /></button>}
        </div>
        {aberto && texto && !(mun && texto === mun.nome) && (
          <div className="pz-sug" role="listbox">
            {sugestoes.length === 0 && <div className="vazio">Nenhum município da Bahia com “{texto}”.</div>}
            {sugestoes.map((m, i) => (
              <button key={m.ibge} role="option" aria-selected={i === realce} className={i === realce ? 'on' : ''}
                onMouseDown={(e) => e.preventDefault()} onClick={() => escolher(m)}>
                <b>{m.nome}</b>
                <span>{m.hospital_id && hospPorId.get(m.hospital_id) ? `→ ${hospPorId.get(m.hospital_id).nome}` : `região de ${m.regiao} · fora da lista`}</span>
                {m.goa_proposta && <i className="pz-goa-tag" title="Na proposta de acionamento do GOA do PULSAR">GOA</i>}
              </button>
            ))}
          </div>
        )}
        {!mun && <div className="small" style={{ marginTop: 6 }}>…ou toque no mapa onde o paciente está.</div>}
        <div className="pz-decola">
          <label htmlFor="pz-de"><IconHeli size={14} /> Aeronave sai de</label>
          <select id="pz-de" value={origemId} onChange={(e) => setOrigemId(e.target.value)}>
            <option value="">{base.name} (base)</option>
            {CENTROS.map((c) => (
              <optgroup key={c.grupo} label={`Pousada na referência de ${c.grupo}`}>
                {c.hospitais.map((r) => <option key={r.id} value={r.id}>{r.sigla} — {r.cidade}</option>)}
              </optgroup>
            ))}
          </select>
        </div>
        {redeErr && !rede && <div className="small pz-nota fail">Não consegui carregar os municípios ({redeErr}). Confira a conexão e recarregue.</div>}

        {mun && (
          <div className="pz-trajeto">
            <div className="linha">
              <span className="rot">Paciente</span>
              <span className="val"><b>{mun.nome}</b>{ponto ? ' · ponto marcado no mapa' : ''}<small>região de saúde de {mun.regiao}</small></span>
            </div>
            <div className="linha">
              <span className="rot">Destino</span>
              <span className="val">
                {hospital
                  ? <><b>{hospital.name}</b>{hospital.heliponto ? ' · heliponto' : ''}<small>{descricaoDestino}</small>
                      {recursosDest && <span className="cmp-rc">{recursosChips(recursosDest).map((c) => <i key={c.k} className={c.nivel}>{c.label}</i>)}</span>}
                      {notaHosp && <small className="pz-nota-hosp">{notaHosp}</small>}</>
                  : <span className="pz-alerta">{listaVazia
                      ? 'A lista de referências do PULSAR ainda não foi carregada no sistema — escolha o hospital de destino.'
                      : `${mun.nome} não está na lista de referências do PULSAR — escolha o hospital de destino.`}</span>}
              </span>
              <button className="btn xs sec" onClick={() => setEditando(editando === 'hosp' ? null : 'hosp')}>{hospital ? 'trocar' : 'escolher'}</button>
            </div>
            {outrasRefs.length > 0 && editando !== 'hosp' && (
              <div className="pz-editar pz-alt">
                {outrasRefs.map((h) => (
                  <button key={h.id} className="btn xs sec" onClick={() => setHospTroca(h.id === hospRef?.id ? null : hospitalDaRede(h))}>
                    {h.id === hospRef?.id ? 'voltar para' : 'também referência:'} {h.nome}
                  </button>
                ))}
              </div>
            )}
            {(editando === 'hosp' || !hospital) && (
              <div className="pz-editar">
                <select value={hospSelectValue} onChange={(e) => escolherHosp(e.target.value)}>
                  <option value="ref" disabled={!hospRef}>{hospRef ? `Referência: ${hospRef.nome}` : 'Sem referência na lista'}</option>
                  {CENTROS.map((c) => (
                    <optgroup key={c.grupo} label={`Referência ${c.grupo}`}>
                      {c.hospitais.map((r) => (
                        <option key={r.id} value={`centro:${r.id}`}>
                          {r.sigla} — {r.name}{r.cidade !== c.grupo ? ` (${r.cidade})` : ''} · {recursosChips(r.recursos).map((x) => x.label).join(', ')}
                        </option>
                      ))}
                    </optgroup>
                  ))}
                  {redeFora.length > 0 && (
                    <optgroup label="Outros hospitais do PULSAR">
                      {redeFora.map((h) => <option key={h.id} value={`rede:${h.id}`}>{h.nome}{h.municipio ? ` — ${h.municipio}` : ''}</option>)}
                    </optgroup>
                  )}
                  {hospCfgFora.length > 0 && (
                    <optgroup label="Salvador — hemodinâmica (Config)">
                      {hospCfgFora.map((h) => <option key={h.id} value={`cfg:${h.id}`}>{h.name}</option>)}
                    </optgroup>
                  )}
                  {hospSelectValue === 'avulso' && <option value="avulso">{hospTroca.name} (buscado)</option>}
                </select>
                <div className="row" style={{ marginTop: 6 }}>
                  <input type="text" placeholder="Outro hospital: nome e cidade" value={hq}
                    onChange={(e) => setHq(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && buscarHosp()} style={{ flex: 1 }} />
                  <button className="btn sec" onClick={buscarHosp} disabled={hBusy}>{hBusy ? <span className="spin" /> : 'Buscar'}</button>
                </div>
                {hRes && (
                  <div className="geo-results">
                    {hRes.length === 0 && <button disabled>Nada encontrado — tente o nome com a cidade</button>}
                    {hRes.map((r, i) => <button key={i} onClick={() => pegarHospBuscado(r)}>{r.label}</button>)}
                  </div>
                )}
              </div>
            )}
            <div className="linha">
              <span className="rot">Ambulância</span>
              <span className="val">
                {propria
                  ? <><b>da própria unidade em {mun.nome}</b><small>leva o paciente direto ao hospital</small></>
                  : polo ? <><b>sai de {polo.nome}</b><small>{poloTroca ? 'escolhido aqui' : mun.polo_da_lista ? 'definido na lista do PULSAR' : `maior cidade da região de saúde de ${mun.regiao}`}</small></> : '—'}
              </span>
              <button className="btn xs sec" onClick={() => setEditando(editando === 'polo' ? null : 'polo')}>trocar</button>
            </div>
            {poloPadrao && poloPadrao.ibge !== mun.ibge && editando !== 'polo' && (
              <div className="pz-editar">
                <div className="pz-seg" role="group" aria-label="De onde sai a ambulância">
                  <button className={!poloTroca ? 'on' : ''} onClick={() => setPoloTroca(null)}>vem de {poloPadrao.nome}</button>
                  <button className={propria ? 'on' : ''} onClick={() => setPoloTroca(mun.ibge)}>unidade tem ambulância</button>
                </div>
              </div>
            )}
            {editando === 'polo' && (
              <div className="pz-editar">
                <select value={polo?.ibge || ''} onChange={(e) => { const v = Number(e.target.value); setPoloTroca(v === mun.polo_ibge ? null : v); setEditando(null) }}>
                  {opcoesPolo.map((g) => (
                    <optgroup key={g.grupo} label={g.grupo}>
                      {g.itens.map((m) => <option key={m.ibge} value={m.ibge}>{m.nome}{m.ibge === mun.polo_ibge ? ' (padrão)' : ''}</option>)}
                    </optgroup>
                  ))}
                </select>
              </div>
            )}
            {mun.goa_proposta ? (
              <div className="pz-goa">
                <div className="t">
                  <IconHeli size={14} /> <b>{proposta?.titulo || 'Proposta de acionamento do GOA'}</b>
                  {mun.goa_unidade && <span className="pz-chip none">{mun.goa_unidade}</span>}
                  {mun.goa_acima_300 && <span className="pz-chip warn" title={proposta?.nota300 || ''}>percurso total &gt; 300 km</span>}
                </div>
                {regrasGoa.iam.map((g) => <div key={g.caso} className="r"><b>{g.caso}:</b> {g.texto}</div>)}
                {regrasGoa.outras.length > 0 && (
                  <details className="r"><summary>{regrasGoa.outras.map((g) => g.caso).join(' · ')}</summary>
                    {regrasGoa.outras.map((g) => <div key={g.caso}><b>{g.caso}:</b> {g.texto}</div>)}
                  </details>
                )}
              </div>
            ) : hospRef ? (
              <div className="small pz-fora">{mun.nome} não está na proposta de acionamento do GOA do PULSAR (slide com {MUN_PROPOSTA} municípios).</div>
            ) : null}
          </div>
        )}
      </div>
      {placar}
      {mun && hospital && onAbrirCaso && (
        <div className="pz-card pz-abrir">
          <button className="btn" onClick={abrirCaso}><IconPlus size={15} /> Abrir caso PULSAR</button>
          <span className="small">Leva {mun.nome}, {hospital.name}{origem ? `, a decolagem de ${origem.name}` : ''} e a ambulância para um caso novo na tela de operação — lá seguem ficha, critérios, LZ e grupo da missão.</span>
        </div>
      )}
      {mun && hospital && linhasCmp.length > 1 && (
        <div className="pz-card">
          <div className="pz-cmp-t">Comparar destinos</div>
          <Comparativo linhas={linhasCmp} onUsar={usarCmp} opcoesExtra={opcoesCmp}
            onAdd={(id) => setCmpExtra((x) => (x.includes(id) ? x : [...x, id]))}
            onRemove={(id) => setCmpExtra((x) => x.filter((rid) => (refDe(rid)?.pulsarId || rid) !== id))}
            nota="Terrestre: a mesma ambulância até o paciente e, dali, a estrada até cada hospital." />
        </div>
      )}
    </div>
  )

  return (
    <div className="pz">
      <div className="pz-top">
        <div className="pz-marca"><IconPulse size={20} /></div>
        <div className="pz-titulo">
          <div className="t">PULSAR</div>
          <div className="s">IAM com supra · aéreo × terrestre até a referência</div>
        </div>
        <div className="spacer" />
        {corrida && <button className="tbtn" onClick={() => setReplay((n) => n + 1)} title="Ver de novo os dois veículos no mapa"><IconRoute size={14} /> <span className="tlabel">Repetir no mapa</span></button>}
        {user && <span className="who">{user.full_name || user.username}</span>}
        <button className="tbtn" onClick={onClose} title="Voltar à tela de antes"><IconX size={14} /> <span className="tlabel">Fechar</span></button>
      </div>
      <div className="pz-corpo">
        {painel}
        <div className="pz-mapcol">
          <PulsarMap
            base={base} origem={origem} scene={scene} hospital={hospital} polo={polo}
            rotaPolo={rotaPolo} rotaHosp={rotaHosp} mission={mission}
            corrida={corrida} onMapClick={clicarMapa}
          />
        </div>
      </div>
      <div className="pz-rodape">
        Estimativa para apoiar o acionamento — não substitui a regulação nem a decisão do comandante da aeronave. Esta tela não grava nem aciona ninguém; o caso só nasce em “Abrir caso PULSAR”.
      </div>
    </div>
  )
}
