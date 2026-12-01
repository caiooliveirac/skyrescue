// PULSAR — funções puras da tela (src/components/Pulsar.jsx), testáveis com
// Node (scripts/test-pulsar.js). A rede (municípios, hospital de referência e
// polo da ambulância) vem de GET /api/pulsar — ver server/src/pulsar.js.
import { haversineKm } from './geo.js'

// mesma regra do servidor: "Dias d'Ávila" == "dias davila"
export function normalizar(s) {
  return String(s || '')
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/['’`´]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
}

// índice de busca: a chave normalizada vai junto, calculada uma vez
export function indexar(municipios) {
  return (municipios || []).map((m) => ({ m, k: normalizar(m.nome) }))
}

// começo do nome > começo de uma palavra > qualquer parte; depois quem tem
// referência na lista; empate: a maior
// cidade primeiro (com "santo a", Santo Antônio de Jesus vem antes de Santo
// Amaro — a população desempata melhor que a ordem alfabética)
export function buscarMunicipios(indice, texto, n = 7) {
  const q = normalizar(texto)
  if (!q) return []
  const achados = []
  for (const { m, k } of indice) {
    const nivel = k.startsWith(q) ? 0 : (' ' + k).includes(' ' + q) ? 1 : k.includes(q) ? 2 : -1
    if (nivel >= 0) achados.push([nivel, m])
  }
  // no mesmo nível, quem está na lista do PULSAR vem antes
  const naLista = (m) => (m.hospital_id ? 1 : 0)
  achados.sort((a, b) => a[0] - b[0] || naLista(b[1]) - naLista(a[1]) || (b[1].populacao || 0) - (a[1].populacao || 0))
  return achados.slice(0, n).map((x) => x[1])
}

// município cuja sede está mais perto do ponto (clique no mapa sem nome de cidade)
export function sedeMaisProxima(municipios, p) {
  let melhor = null
  let dMin = Infinity
  for (const m of municipios || []) {
    const d = haversineKm(m, p)
    if (d < dMin) { dMin = d; melhor = m }
  }
  return melhor
}

// nome que o Nominatim devolve ("Santo Antônio de Jesus") → município da rede
// (sem espaços na comparação: "Dias d'Ávila" == "Dias D Avila")
export function municipioPorNome(municipios, nome) {
  const k = normalizar(nome).replace(/ /g, '')
  if (!k) return null
  return (municipios || []).find((m) => normalizar(m.nome).replace(/ /g, '') === k) || null
}

// hospital no formato que computeMission espera
export function hospitalDaRede(h) {
  if (!h) return null
  return { id: h.id, name: h.nome, lat: h.lat, lon: h.lon, heliponto: Boolean(h.heliponto), tags: [], note: h.nota || '' }
}

// ---------- corrida no mapa ----------
// Linha do tempo de um veículo: etapas em sequência. `geo` = [[lat,lon], ...]
// percorrido em `min` minutos; sem geo (ou um ponto só) = parado em `em`.
// Devolve { total, etapas } com início/fim de cada etapa e as distâncias
// acumuladas da polilinha, para posicaoEm() interpolar.
export function linhaDoTempo(etapas) {
  let t = 0
  const out = []
  for (const e of etapas) {
    const min = Math.max(0, Number(e.min) || 0)
    const geo = e.geo && e.geo.length > 1 ? e.geo : null
    let cum = null
    if (geo) {
      cum = [0]
      for (let i = 1; i < geo.length; i++) {
        cum.push(cum[i - 1] + haversineKm({ lat: geo[i - 1][0], lon: geo[i - 1][1] }, { lat: geo[i][0], lon: geo[i][1] }))
      }
    }
    const em = geo ? geo[geo.length - 1] : e.em || (e.geo && e.geo[0]) || null
    out.push({ ...e, t0: t, t1: t + min, geo, cum, em })
    t += min
  }
  return { total: t, etapas: out }
}

function pontoNaPolilinha(geo, cum, frac) {
  const alvo = cum[cum.length - 1] * frac
  let i = 1
  while (i < cum.length - 1 && cum[i] < alvo) i++
  const seg = cum[i] - cum[i - 1]
  const f = seg > 0 ? (alvo - cum[i - 1]) / seg : 1
  const a = geo[i - 1], b = geo[i]
  return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f]
}

// posição [lat, lon] no minuto t (antes do início: primeiro ponto; depois do
// fim: último)
export function posicaoEm(ld, t) {
  if (!ld?.etapas?.length) return null
  const etapas = ld.etapas
  const inicio = etapas[0].geo ? etapas[0].geo[0] : etapas[0].em
  if (t <= 0) return inicio
  for (const e of etapas) {
    if (t <= e.t1) {
      if (!e.geo) return e.em
      const frac = e.t1 > e.t0 ? (t - e.t0) / (e.t1 - e.t0) : 1
      return pontoNaPolilinha(e.geo, e.cum, Math.min(1, Math.max(0, frac)))
    }
  }
  const ult = etapas[etapas.length - 1]
  return ult.em || (ult.geo && ult.geo[ult.geo.length - 1])
}

// marcas do eixo de tempo (min) para as barras: de 30 em 30 até 2 h, depois
// de hora em hora — nunca mais que ~6 marcas
export function marcasDoEixo(maxMin) {
  if (!(maxMin > 0)) return []
  const passos = [15, 30, 60, 120, 180, 240]
  const passo = passos.find((p) => maxMin / p <= 6) || 360
  const out = []
  for (let t = passo; t < maxMin; t += passo) out.push(t)
  return out
}

// ---------- percurso do aéreo no PULSAR ----------
// A proposta de acionamento do GOA marca as unidades em que o "percurso total
// ultrapassa 300 km" — e a conta que bate com as marcas do slide é base →
// unidade → hospital, SEM a volta (os 7 marcados passam de 300 km assim; os
// outros ficam abaixo). A proposta inclui municípios cuja ida e volta passa do
// limite prudencial do AS350: o GOA conta com reabastecer no destino. Então:
//   - impeditivo só se a IDA até o hospital passar do limite prudencial;
//   - acima de 300 km na ida = a marca do slide (atenção);
//   - ida e volta acima do limite = aviso de reabastecer no destino.
export const MARCA_PROPOSTA_KM = 300
export function percursoPulsar(mission, aircraft, marcaKm = MARCA_PROPOSTA_KM) {
  if (!mission || mission.dSH == null) return { status: 'unknown' }
  const limite = aircraft.rangeKm * 0.8
  const idaKm = mission.dOut + mission.dSH
  const totalKm = mission.missionKm
  const status = idaKm > limite ? 'fail' : idaKm > marcaKm ? 'warn' : 'ok'
  return { status, idaKm, totalKm, limite, marcaKm, reabastecer: totalKm > limite && idaKm <= limite }
}
