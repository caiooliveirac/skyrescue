// Pré-calcula as estradas das cidades da lista do PULSAR, para a tela abrir
// instantânea: nada de serviço de rota na hora do acionamento.
//   node scripts/pulsar-rotas.js           # calcula só o que falta (ou cujo ponto mudou)
//   node scripts/pulsar-rotas.js --tudo    # recalcula tudo
// Para cada município com referência: polo → município (a ambulância que vem
// buscar) e município → cada hospital de referência (o transporte; é também a
// estrada quando a unidade tem ambulância própria). Fonte: OSRM público
// (router.project-osrm.org), 1 pedido por segundo, como a política dele pede.
// Grava server/db/pulsar-rotas.json; o migrate leva para a tabela pulsar_rota.
// Rodar de novo sempre que a lista (pulsar-referencias.json) ganhar cidade.
import fs from 'node:fs'
import { lerArquivos, montarReferencias, resolverPolos } from '../server/src/pulsar.js'
import { chaveRota, decodificarPolilinha, codificarPolilinha, simplificar } from '../src/lib/pulsar.js'

const ARQ = new URL('../server/db/pulsar-rotas.json', import.meta.url)
const TUDO = process.argv.includes('--tudo')
const espera = (ms) => new Promise((r) => setTimeout(r, ms))

const { municipios, referencias } = lerArquivos()
const { hospitais, linhas, erros } = montarReferencias(municipios, referencias)
if (erros.length) { console.error('lista com erro:\n  ' + erros.join('\n  ')); process.exit(1) }

const porIbge = new Map(municipios.map((m) => [m.ibge, m]))
const hospPorId = new Map(hospitais.map((h) => [h.id, h]))
const polos = new Map(resolverPolos(municipios.map((m) => {
  const l = linhas.find((x) => x.ibge === m.ibge)
  return { ...m, populacao: m.pop, polo_ibge: l.polo_ibge }
})).map((m) => [m.ibge, m.polo_ibge]))

// pares a calcular
const pares = []
for (const l of linhas) {
  if (!l.hospitais.length) continue
  const m = porIbge.get(l.ibge)
  const poloIbge = polos.get(l.ibge)
  if (poloIbge !== l.ibge) {
    const p = porIbge.get(poloIbge)
    pares.push({ chave: chaveRota(`m:${p.ibge}`, `m:${m.ibge}`), de: [p.lat, p.lon], para: [m.lat, m.lon], nome: `${p.nome} → ${m.nome}` })
  }
  for (const id of l.hospitais) {
    const h = hospPorId.get(id)
    pares.push({ chave: chaveRota(`m:${m.ibge}`, `h:${id}`), de: [m.lat, m.lon], para: [h.lat, h.lon], nome: `${m.nome} → ${h.nome}` })
  }
}

const antes = fs.existsSync(ARQ) ? JSON.parse(fs.readFileSync(ARQ, 'utf8')) : { rotas: {} }
const mesmo = (a, b) => a && b && Math.abs(a[0] - b[0]) < 1e-6 && Math.abs(a[1] - b[1]) < 1e-6

async function osrm(de, para) {
  const u = `https://router.project-osrm.org/route/v1/driving/${de[1]},${de[0]};${para[1]},${para[0]}?overview=full&geometries=polyline`
  for (let tentativa = 1; tentativa <= 4; tentativa++) {
    try {
      const r = await fetch(u, { headers: { 'User-Agent': 'skyrescue-pulsar/1.0' }, signal: AbortSignal.timeout(30000) })
      if (r.status === 429) throw new Error('429')
      const j = await r.json()
      if (j.code !== 'Ok' || !j.routes?.[0]) throw new Error(j.code || 'sem rota')
      return j.routes[0]
    } catch (e) {
      if (tentativa === 4) throw e
      await espera(2000 * tentativa)
    }
  }
}

const rotas = {}
let calculadas = 0, reaproveitadas = 0
for (const p of pares) {
  const velha = antes.rotas?.[p.chave]
  if (!TUDO && velha && mesmo(velha.de, p.de) && mesmo(velha.para, p.para)) { rotas[p.chave] = velha; reaproveitadas++; continue }
  const r = await osrm(p.de, p.para)
  const geo = simplificar(decodificarPolilinha(r.geometry), 60)
  rotas[p.chave] = {
    de: p.de, para: p.para,
    min: Math.round((r.duration / 60) * 10) / 10,
    km: Math.round((r.distance / 1000) * 10) / 10,
    geo: codificarPolilinha(geo),
  }
  calculadas++
  console.log(`${String(calculadas).padStart(3)} ${p.nome}: ${rotas[p.chave].km} km, ${rotas[p.chave].min} min (${geo.length} pontos)`)
  await espera(1100)
}

const saida = {
  _leia: 'Gerado por scripts/pulsar-rotas.js — não editar à mão. Estradas das cidades da lista do PULSAR (OSRM, sem trânsito): min/km da rota e o traçado simplificado (polilinha precisão 5). de/para guardam os pontos usados, para recalcular só o que mudou.',
  fonte: 'OSRM (router.project-osrm.org), sem trânsito em tempo real',
  geradoEm: new Date().toISOString().slice(0, 10),
  rotas,
}
fs.writeFileSync(ARQ, JSON.stringify(saida, null, 1) + '\n')
console.log(`\n${pares.length} trechos: ${calculadas} calculados, ${reaproveitadas} reaproveitados → ${ARQ.pathname} (${(fs.statSync(ARQ).size / 1024).toFixed(0)} kB)`)
