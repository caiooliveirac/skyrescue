// Teste da conferência da rota do transbordo (src/lib/route-check.js) e do
// efeito no tempo aéreo (src/lib/mission.js). Sem rede: rotas fictícias.
//   node scripts/test-transbordo.js
import assert from 'node:assert/strict'
import { conferirTransbordo, rotaPlausivel, limiteKm, estimativaPelaReta, fonteTransbordo } from '../src/lib/route-check.js'
import { computeMission } from '../src/lib/mission.js'
import { haversineKm } from '../src/lib/geo.js'

let ok = 0
const t = async (nome, fn) => { await fn(); ok++; console.log('ok -', nome) }

// Jacobina: aeroporto (LZ de destino) e Hospital Regional Vicentina Goulart — 4,8 km em linha reta
const LZ = { id: 'lz-jac', name: 'Aeroporto de Jacobina', lat: -11.1640584, lon: -40.5515029 }
const VIC = { id: 'vic', name: 'Hospital Regional Vicentina Goulart', lat: -11.190199, lon: -40.5163649, heliponto: false, helipadIds: ['lz-jac'] }
// IML → HGE: rota real de 4,1 km para 2,6 km de reta
const IML = { lat: -12.992060322910149, lon: -38.512868285179145 }
const HGE = { lat: -12.994944067305742, lon: -38.48873376846314 }

const google = (distKm, durMin) => async () => ({ distKm, durMin, geo: null, traffic: true })
const osrm = (distKm, durMin) => async () => ({ distKm, durMin, geo: null, traffic: false })
const falha = async () => { throw new Error('fora do ar') }

await t('limite: 3× a reta, com folga mínima de 5 km', () => {
  assert.equal(limiteKm(10), 30)
  assert.equal(limiteKm(0.6), 5.6)
  assert.ok(rotaPlausivel({ distKm: 4.1 }, haversineKm(IML, HGE)), 'IML → HGE real continua aceita')
  assert.ok(!rotaPlausivel({ distKm: 70 }, haversineKm(LZ, VIC)))
  assert.ok(rotaPlausivel({ distKm: 0 }, 5), 'sem distância não há o que julgar')
})

await t('rota plausível passa intacta (sem campo descartada)', async () => {
  const r = await conferirTransbordo(LZ, VIC, { principal: google(5.5, 9), reserva: osrm(5.5, 7) })
  assert.equal(r.distKm, 5.5)
  assert.equal(r.traffic, true)
  assert.equal(r.descartada, undefined)
})

await t('Google absurdo (70 km) → segunda opinião do OSRM', async () => {
  const r = await conferirTransbordo(LZ, VIC, { principal: google(70, 65), reserva: osrm(5.5, 7) })
  assert.equal(r.distKm, 5.5)
  assert.equal(r.traffic, false)
  assert.equal(r.descartada.distKm, 70)
  assert.ok(Math.abs(r.descartada.retaKm - 4.8) < 0.1)
  assert.equal(fonteTransbordo(r), 'rota OSRM')
})

await t('Google e OSRM absurdos → estimativa pela linha reta', async () => {
  const r = await conferirTransbordo(LZ, VIC, { principal: google(70, 65), reserva: osrm(68, 60) })
  assert.equal(r.estimada, true)
  assert.ok(Math.abs(r.distKm - 4.8 * 1.4) < 0.2)
  assert.ok(r.durMin > 12 && r.durMin < 15, `~13 min a 30 km/h, veio ${r.durMin}`)
  assert.equal(r.descartada.distKm, 70)
  assert.equal(fonteTransbordo(r), 'estimativa pela linha reta')
})

await t('OSRM fora do ar na segunda opinião → estimativa', async () => {
  const r = await conferirTransbordo(LZ, VIC, { principal: google(70, 65), reserva: falha })
  assert.equal(r.estimada, true)
})

await t('OSRM absurdo como rota principal (sem Google) → estimativa, sem chamar de novo', async () => {
  let chamou = false
  const r = await conferirTransbordo(LZ, VIC, { principal: osrm(70, 60), reserva: async () => { chamou = true; return { distKm: 5 } } })
  assert.equal(r.estimada, true)
  assert.equal(chamou, false)
})

await t('falha total continua lançando (app cai no transbordo fixo da Config)', async () => {
  await assert.rejects(conferirTransbordo(LZ, VIC, { principal: falha, reserva: osrm(5, 7) }))
})

await t('tempo aéreo: rota absurda não infla mais o transbordo', async () => {
  const cfg = {
    base: { lat: -12.7805, lon: -38.4023 },
    aircraft: { cruiseKmh: 200, routeFactor: 1.05, rangeKm: 550 },
    times: { acionamentoMin: 10, embarqueMin: 10, desembarqueMin: 5, transbordoMin: 15, cenaMin: 15, pickupStopMin: 7 },
    ground: { trafficFactor: 1.25 },
    ops: { pickupEnabled: false },
    hospitals: [VIC],
  }
  const scene = { lat: -11.30, lon: -40.45 }
  const base = { cfg, scene, hospital: VIC, landingHelipad: LZ, lzPoint: null, groundRoute: null, ambulanceEtaMin: null }
  const absurda = computeMission({ ...base, transferRoute: { distKm: 70, durMin: 65, traffic: true } })
  const conferida = await conferirTransbordo(LZ, VIC, { principal: google(70, 65), reserva: osrm(68, 60) })
  const m = computeMission({ ...base, transferRoute: conferida })
  assert.equal(absurda.finalMin, 70)
  assert.ok(m.finalMin < 20, `transbordo conferido ~18 min, veio ${m.finalMin}`)
  assert.ok(absurda.airTotal - m.airTotal > 50)
  const leg = m.legs.find((l) => l.k === 'final')
  assert.match(leg.label, /estimativa pela linha reta/)
})

await t('estimativa não leva o fator de trânsito do OSRM por cima', () => {
  const e = estimativaPelaReta(5)
  assert.equal(e.traffic, false)
  assert.equal(e.estimada, true)
  assert.equal(e.distKm, 7)
  assert.equal(e.durMin, 14)
})

console.log(`\n${ok} testes ok`)
