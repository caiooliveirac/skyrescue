// Teste do PULSAR: base de municípios, a lista de referências do protocolo e
// as funções da tela (server/src/pulsar.js, src/lib/pulsar.js).
//   node scripts/test-pulsar.js
// Falha aqui = a lista em server/db/pulsar-referencias.json tem erro (município
// com grafia que não existe, hospital sem coordenada, município em dois
// hospitais) — e o deploy não sai.
import assert from 'node:assert/strict'
import { lerArquivos, montarReferencias, resolverPolos, normalizar as normServ } from '../server/src/pulsar.js'
import { normalizar, indexar, buscarMunicipios, sedeMaisProxima, municipioPorNome, hospitalDaRede, linhaDoTempo, posicaoEm, marcasDoEixo } from '../src/lib/pulsar.js'
import { computeMission } from '../src/lib/mission.js'
import { haversineKm } from '../src/lib/geo.js'

let ok = 0
const t = (nome, fn) => { fn(); ok++; console.log('ok -', nome) }
const { municipios, referencias } = lerArquivos()
// a API devolve populacao (coluna); o arquivo usa pop
const comoApi = municipios.map((m) => ({ ...m, populacao: m.pop, hospital_id: null, polo_ibge: null }))

t('base: os 417 municípios da Bahia, sem repetição', () => {
  assert.equal(municipios.length, 417)
  assert.equal(new Set(municipios.map((m) => m.ibge)).size, 417)
  assert.equal(new Set(municipios.map((m) => normServ(m.nome))).size, 417)
  for (const m of municipios) assert.ok(String(m.ibge).startsWith('29') && String(m.ibge).length === 7, m.nome)
})

t('base: sede dentro da Bahia, população, região e macrorregião em todos', () => {
  for (const m of municipios) {
    assert.ok(m.lat > -18.6 && m.lat < -8.3 && m.lon > -46.7 && m.lon < -37.3, `${m.nome} fora da Bahia`)
    assert.ok(m.pop > 0, `${m.nome} sem população`)
    assert.ok(m.regiao && m.macro, `${m.nome} sem região`)
  }
  assert.equal(new Set(municipios.map((m) => m.regiao)).size, 28)
  assert.equal(new Set(municipios.map((m) => m.macro)).size, 9)
})

t('lista do PULSAR (pulsar-referencias.json) sem erro', () => {
  const r = montarReferencias(municipios, referencias)
  assert.deepEqual(r.erros, [])
  assert.equal(r.linhas.length, 417)
})

t('lista com erro é recusada com o motivo', () => {
  const ruim = {
    hospitais: [
      { id: 'h-a', nome: 'Hospital A', lat: -13.85, lon: -40.08 },
      { id: 'h-b', nome: 'Hospital B', lat: 0, lon: 0 },
      { id: 'H B', nome: 'id fora do padrão', lat: -13, lon: -40 },
    ],
    referencias: [
      { hospital: 'h-a', municipios: ['jequie', 'Jaguaquara', 'Cidade Inventada'] },
      { hospital: 'h-b', municipios: ['JEQUIÉ'] },
      { hospital: 'h-x', municipios: ['Itiruçu'] },
    ],
    polos: { 'Maracás': 'Lugar Nenhum' },
  }
  const { erros } = montarReferencias(municipios, ruim)
  const tem = (txt) => assert.ok(erros.some((e) => e.includes(txt)), `faltou o erro: ${txt}\n${erros.join('\n')}`)
  tem('h-b: coordenada ausente ou fora da Bahia')
  tem('id ausente ou fora do padrão')
  tem('"Cidade Inventada" não existe')
  tem('Jequié está em dois hospitais')
  tem('hospital desconhecido: h-x')
  tem('"Lugar Nenhum" não existe')
})

t('lista válida: grafia sem acento acha o município; polo da lista vale', () => {
  const boa = {
    hospitais: [{ id: 'h-a', nome: 'Hospital A', municipio: 'Jequié', lat: -13.85, lon: -40.08, heliponto: true }],
    referencias: [{ hospital: 'h-a', municipios: ['jequie', 'ITIRUCU', 'Dias d Avila'] }],
    polos: { Itiruçu: 'Jaguaquara' },
  }
  const r = montarReferencias(municipios, boa)
  assert.deepEqual(r.erros, [])
  const de = (nome) => r.linhas.find((l) => l.ibge === municipios.find((m) => m.nome === nome).ibge)
  assert.equal(de('Jequié').hospital_id, 'h-a')
  assert.equal(de("Dias d'Ávila").hospital_id, 'h-a')
  assert.equal(de('Itiruçu').polo_ibge, municipios.find((m) => m.nome === 'Jaguaquara').ibge)
  assert.equal(de('Salvador').hospital_id, null)
})

t('polo padrão = maior cidade da região de saúde; o da lista prevalece', () => {
  const p = resolverPolos(comoApi)
  const polo = (nome) => p.find((m) => m.ibge === p.find((x) => x.nome === nome).polo_ibge).nome
  assert.equal(polo('Itiruçu'), 'Jequié')
  assert.equal(polo('Jequié'), 'Jequié')
  assert.equal(polo('Muritiba'), 'Cruz das Almas')
  assert.equal(polo('Lauro de Freitas'), 'Salvador')
  // Ibotirama não é a maior da região que leva o nome dela
  assert.equal(polo('Ibotirama'), 'Barra')
  const comLista = resolverPolos(comoApi.map((m) => (m.nome === 'Itiruçu' ? { ...m, polo_ibge: 2917508 } : m)))
  const it = comLista.find((m) => m.nome === 'Itiruçu')
  assert.equal(it.polo_ibge, 2917508)
  assert.equal(it.polo_da_lista, true)
})

t('normalização igual no servidor e na tela', () => {
  for (const s of ["Dias d'Ávila", 'São Félix do Coribe', 'Muquém do São Francisco', '  JEQUIÉ  ']) assert.equal(normalizar(s), normServ(s))
})

const indice = indexar(resolverPolos(comoApi))
t('busca: sem acento, começo do nome primeiro, maior cidade desempata', () => {
  assert.equal(buscarMunicipios(indice, 'jequie')[0].nome, 'Jequié')
  assert.equal(buscarMunicipios(indice, 'VITORIA DA')[0].nome, 'Vitória da Conquista')
  const santo = buscarMunicipios(indice, 'santo a').map((m) => m.nome)
  assert.equal(santo[0], 'Santo Antônio de Jesus')
  assert.ok(santo.includes('Santo Amaro'))
  // palavra do meio também acha
  assert.ok(buscarMunicipios(indice, 'conquista').some((m) => m.nome === 'Vitória da Conquista'))
  assert.deepEqual(buscarMunicipios(indice, ''), [])
  assert.deepEqual(buscarMunicipios(indice, 'xyzw'), [])
})

t('clique no mapa: sede mais próxima e nome do Nominatim', () => {
  assert.equal(sedeMaisProxima(comoApi, { lat: -13.857, lon: -40.084 }).nome, 'Jequié')
  assert.equal(municipioPorNome(comoApi, 'Santo Antonio de Jesus').nome, 'Santo Antônio de Jesus')
  assert.equal(municipioPorNome(comoApi, 'Lisboa'), null)
  assert.equal(municipioPorNome(comoApi, null), null)
})

t('corrida: linha do tempo interpola na estrada e para onde deve', () => {
  const ld = linhaDoTempo([
    { min: 10, em: [0, 0] },
    { min: 20, geo: [[0, 0], [0, 1], [0, 2]] },
    { min: 5, em: [0, 2] },
  ])
  assert.equal(ld.total, 35)
  assert.deepEqual(posicaoEm(ld, -1), [0, 0])
  assert.deepEqual(posicaoEm(ld, 5), [0, 0])
  const meio = posicaoEm(ld, 20)
  assert.ok(Math.abs(meio[1] - 1) < 1e-9)
  assert.deepEqual(posicaoEm(ld, 32), [0, 2])
  assert.deepEqual(posicaoEm(ld, 99), [0, 2])
})

t('eixo das barras: marcas legíveis, no máximo ~6', () => {
  assert.deepEqual(marcasDoEixo(0), [])
  assert.deepEqual(marcasDoEixo(50), [15, 30, 45])
  assert.deepEqual(marcasDoEixo(170), [30, 60, 90, 120, 150])
  assert.deepEqual(marcasDoEixo(400), [120, 240, 360])
  assert.ok(marcasDoEixo(900).length <= 6)
})

t('tempos: mesmo modelo da tela de operação (base GOA → município → hospital)', () => {
  // os números da Config padrão (src/config.js não carrega no Node: usa import.meta.env)
  const cfg = {
    base: { name: 'Base GOA', lat: -12.7805, lon: -38.4023 },
    aircraft: { cruiseKmh: 200, routeFactor: 1.05, rangeKm: 550 },
    times: { acionamentoMin: 10, embarqueMin: 10, desembarqueMin: 5, transbordoMin: 15, cenaMin: 15, pickupStopMin: 7 },
    ground: { trafficFactor: 1.25 },
    ops: { pickupEnabled: false },
    hospitals: [],
  }
  const jequie = comoApi.find((m) => m.nome === 'Jequié')
  const hosp = hospitalDaRede({ id: 'h-teste', nome: 'Hospital Teste', lat: jequie.lat + 0.01, lon: jequie.lon, heliponto: true })
  const m = computeMission({
    cfg, scene: { lat: jequie.lat, lon: jequie.lon }, origin: null, hospital: hosp, lzPoint: null, landingHelipad: null,
    groundRoute: { durMin: 4, distKm: 2, traffic: true }, transferRoute: null, ambulanceEtaMin: 0,
  })
  // decolagem + voo (linha reta × fator, a 200 km/h) + embarque + voo curto + desembarque no heliponto
  const voo = (a, b) => (haversineKm(a, b) * 1.05 / 200) * 60
  const esperado = 10 + voo(cfg.base, jequie) + 10 + voo(jequie, hosp) + 5
  assert.ok(Math.abs(m.airTotal - esperado) < 1e-9, `aéreo ${m.airTotal} ≠ ${esperado}`)
  assert.ok(m.airTotal > 85 && m.airTotal < 100, 'Jequié fica a ~1h30 de aéreo da base')
  assert.equal(m.ground.total, 0 + cfg.times.cenaMin + 4)
  assert.ok(m.missionKm > 450, 'ida e volta de Jequié passa do limite prudencial do AS350')
})

console.log(`\n${ok} testes ok`)
