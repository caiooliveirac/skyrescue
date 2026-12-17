// Teste das vítimas múltiplas (ficha por vítima com chaves prefixadas) e dos
// centros de referência (lista, recursos, comparativo). Sem banco, sem rede:
//   node scripts/test-vitimas-referencias.js
import assert from 'node:assert/strict'
import {
  PATIENT_KEYS, VITIMA_KEYS, CASO_KEYS, MAX_VITIMAS, chaveVitima, fichaDaVitima, vitimaDaChave, vitimaTemFicha, emptyPatient,
} from '../src/lib/patient.js'
import { PATIENT_KEYS as KEYS_SERVIDOR, sanitizePatient, MAX_VITIMAS as MAX_SERVIDOR } from '../server/src/patient-fields.js'
import { vitimasDoCaso, novaVitima, resumoVitimas, linhaVitima, destinoVitima } from '../src/lib/vitimas.js'
import {
  HOSPITAIS_REF, CENTROS, refDe, refDoPulsar, recursosChips, temHemodinamica, hospitalDaConfig, candidatosComparar,
} from '../src/lib/referencias.js'
import { origemOpcoes } from '../src/lib/origem.js'
import { ACIONAMENTO_CER_MIN, acionamentoTerrestre } from '../src/lib/origem-caso.js'
import { computeMission } from '../src/lib/mission.js'

let ok = 0
const t = (nome, fn) => { fn(); ok++; console.log('ok -', nome) }

// ---------------- ficha por vítima ----------------
t('vítima 1 usa as chaves de sempre; as outras, prefixadas', () => {
  assert.equal(chaveVitima(1, 'nome'), 'nome')
  assert.equal(chaveVitima(3, 'nome'), 'v3.nome')
  // responsável pela regulação é do caso: nunca prefixa
  assert.equal(chaveVitima(3, 'medico'), 'medico')
  assert.deepEqual(vitimaDaChave('v12.queixa'), { n: 12, k: 'queixa' })
  assert.deepEqual(vitimaDaChave('queixa'), { n: 1, k: 'queixa' })
})

t('servidor aceita exatamente as chaves que o front grava', () => {
  assert.equal(MAX_VITIMAS, MAX_SERVIDOR)
  const servidor = new Set(KEYS_SERVIDOR)
  for (const k of PATIENT_KEYS) assert.ok(servidor.has(k), `servidor descartaria ${k}`)
  const limpo = sanitizePatient({ 'v2.nome': 'A', [`v${MAX_VITIMAS + 1}.nome`]: 'B', 'v2.medico': 'C', 'v2.inexistente': 'D' })
  assert.deepEqual(limpo, { 'v2.nome': 'A' })
})

t('fichaDaVitima isola a ficha de cada vítima', () => {
  const p = { ...emptyPatient(), nome: 'Um', 'v2.nome': 'Dois', 'v2.queixa': 'queda', medico: 'Dra. X' }
  const f2 = fichaDaVitima(p, 2)
  assert.equal(f2.nome, 'Dois')
  assert.equal(f2.queixa, 'queda')
  assert.equal(f2.medico, 'Dra. X') // do caso
  assert.equal(fichaDaVitima(p, 1).nome, 'Um')
  assert.equal(fichaDaVitima(p, 3).nome, '')
  assert.ok(vitimaTemFicha(p, 2))
  assert.ok(!vitimaTemFicha(p, 3))
  assert.ok(VITIMA_KEYS.every((k) => !CASO_KEYS.includes(k)))
})

// ---------------- lista de vítimas ----------------
t('caso sem lista tem uma vítima; acrescentar numera em sequência', () => {
  assert.equal(vitimasDoCaso([]).length, 1)
  assert.equal(vitimasDoCaso(undefined)[0].n, 1)
  const dois = novaVitima([])
  assert.deepEqual(dois.map((v) => v.n), [1, 2])
  let l = dois
  while (l.length < MAX_VITIMAS) l = novaVitima(l)
  assert.equal(novaVitima(l), null) // teto
  assert.equal(resumoVitimas([]), '')
})

t('linha da vítima: cor, transporte e destino (o do caso quando sobe no GOA)', () => {
  const hosp = [{ id: 'hge', name: 'HGE' }]
  const v = { n: 2, rotulo: 'carona', cor: 'vermelho', transporte: 'goa', hospitalId: '', obs: '' }
  assert.equal(destinoVitima(v, hosp, { name: 'HGE' }), 'HGE')
  assert.equal(linhaVitima(v, hosp, { name: 'HGE' }), 'Vermelho · GOA (helicóptero) · → HGE')
  const lista = [{ n: 1, transporte: 'goa' }, v, { n: 3, transporte: 'usa' }]
  assert.equal(resumoVitimas(lista), '3 vítimas · 2 no GOA · 1 terrestre')
})

// ---------------- centros de referência ----------------
t('lista da regulação: cidades na ordem e recursos', () => {
  assert.deepEqual(CENTROS.map((c) => c.grupo), ['Camaçari', 'Jequié', 'Teixeira de Freitas', 'Porto Seguro', 'Irecê', 'Jacobina', 'Alagoinhas', 'Ribeira do Pombal'])
  assert.deepEqual(CENTROS.find((c) => c.grupo === 'Camaçari').hospitais.map((h) => h.sigla), ['HGC', 'HAN'])
  assert.equal(refDoPulsar('jequie').sigla, 'HGPV')
  assert.equal(refDe('hgpv').recursos.hemodinamica, '24h')
  // Irecê: hemodinâmica existe mas está inoperante
  const irece = refDe('mario-dourado')
  assert.ok(!temHemodinamica(irece.recursos))
  assert.equal(recursosChips(irece.recursos).find((c) => c.k === 'hemo').nivel, 'off')
  assert.equal(recursosChips(refDe('litoral-norte').recursos).find((c) => c.k === 'hemo').nivel, 'warn')
  const ids = HOSPITAIS_REF.map((h) => h.id)
  assert.equal(new Set(ids).size, ids.length)
})

t('hospital da Config: tags para a ★ do perfil clínico', () => {
  assert.deepEqual(hospitalDaConfig(refDe('vicentina-goulart')).tags, ['avc', 'iam'])
  assert.deepEqual(hospitalDaConfig(refDe('hgpv')).tags, ['avc', 'iam', 'hemodinamica'])
  assert.ok(!hospitalDaConfig(refDe('mario-dourado')).tags.includes('hemodinamica'))
})

t('comparativo: atual primeiro, mesma referência junto (HGC × HAN), pedido à mão incluído', () => {
  const hospitals = HOSPITAIS_REF.map(hospitalDaConfig)
  const scene = { lat: -12.62, lon: -38.05 } // perto de Camaçari
  const atual = hospitals.find((h) => h.id === 'hg-camacari')
  const c = candidatosComparar({ scene, atual, hospitals, tags: [], extras: ['hecb'] })
  assert.equal(c[0].id, 'hg-camacari')
  assert.ok(c.some((h) => h.id === 'ananery'))
  assert.ok(c.some((h) => h.id === 'hecb'))
  assert.equal(candidatosComparar({ scene: null, atual, hospitals }).length, 0)
})

t('decolagem pode sair de um centro de referência', () => {
  const cfg = { hospitals: HOSPITAIS_REF.map(hospitalDaConfig), helipads: [] }
  const o = origemOpcoes(cfg).find((x) => x.key === 'ref/hgpv')
  assert.ok(o && o.grupo === 'Centros de referência' && /Jequié/.test(o.name))
})

// ---------------- acionamento do terrestre pela CER ----------------
t('caso da CER soma 1 h de acionamento ao terrestre (ajustável); SAMU e PULSAR não', () => {
  assert.equal(ACIONAMENTO_CER_MIN, 60)
  assert.equal(acionamentoTerrestre('cer', {}), 60)
  assert.equal(acionamentoTerrestre('cer', { acionamento: '' }), 60)
  assert.equal(acionamentoTerrestre('cer', { acionamento: '30' }), 30)
  assert.equal(acionamentoTerrestre('samu', { acionamento: '30' }), 0)
  assert.equal(acionamentoTerrestre('pulsar', null), 0)
  const h = HOSPITAIS_REF.find((x) => x.id === 'hgpv')
  // src/config.js não carrega no Node (import.meta.env): números da Config padrão
  const cfg = {
    base: { name: 'Base GOA', lat: -12.7805, lon: -38.4023 },
    aircraft: { cruiseKmh: 200, routeFactor: 1.05, rangeKm: 550 },
    times: { acionamentoMin: 10, embarqueMin: 10, desembarqueMin: 5, transbordoMin: 15, cenaMin: 15, pickupStopMin: 7 },
    ground: { trafficFactor: 1.25 }, ops: { pickupEnabled: false }, hospitals: [],
  }
  const base = { cfg, scene: { lat: -13.53, lon: -40.15 }, origin: null, hospital: hospitalDaConfig(h), lzPoint: null,
    landingHelipad: null, groundRoute: { durMin: 40, distKm: 50, traffic: true }, transferRoute: null, ambulanceEtaMin: 0 }
  const sem = computeMission(base)
  const com = computeMission({ ...base, acionamentoMin: 60 })
  assert.equal(com.ground.total, sem.ground.total + 60)
  assert.equal(com.ground.partial, sem.ground.partial + 60)
  assert.equal(com.ground.acionamentoMin, 60)
  assert.equal(com.airTotal, sem.airTotal)
})

console.log(`\n${ok} testes ok`)
