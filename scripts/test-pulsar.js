// Teste do PULSAR: base de municípios, a lista de referências do protocolo e
// as funções da tela (server/src/pulsar.js, src/lib/pulsar.js).
//   node scripts/test-pulsar.js
// Falha aqui = a lista em server/db/pulsar-referencias.json tem erro (município
// com grafia que não existe, hospital sem coordenada, município em dois
// hospitais) — e o deploy não sai.
import assert from 'node:assert/strict'
import { lerArquivos, montarReferencias, resolverPolos, normalizar as normServ } from '../server/src/pulsar.js'
import { normalizar, indexar, buscarMunicipios, sedeMaisProxima, municipioPorNome, hospitalDaRede, linhaDoTempo, posicaoEm, marcasDoEixo, percursoPulsar,
  chaveRota, codificarPolilinha, decodificarPolilinha, simplificar, rotaPronta, porDoSol } from '../src/lib/pulsar.js'
import { computeMission } from '../src/lib/mission.js'
import { haversineKm } from '../src/lib/geo.js'
import { HOSPITAIS_REF } from '../src/lib/referencias.js'

let ok = 0
const t = (nome, fn) => { fn(); ok++; console.log('ok -', nome) }
const { municipios, referencias, rotas, versao } = lerArquivos()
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
  tem('Jequié aparece em duas referências')
  tem('hospital desconhecido: h-x')
  tem('"Lugar Nenhum" não existe')
})

t('lista real: as seis regiões dos mapas inteiras + os 7 de Jequié do slide', () => {
  const r = montarReferencias(municipios, referencias)
  const de = new Map(r.linhas.map((l) => [l.ibge, l]))
  const doMun = (nome) => de.get(municipios.find((m) => m.nome === nome).ibge)
  // mapa da região = região de saúde inteira, sem sobra nem falta
  for (const [regiao, hosp] of [['Jacobina', 'vicentina-goulart'], ['Ribeira do Pombal', 'santa-tereza'], ['Alagoinhas', 'dantas-biao'], ['Irecê', 'mario-dourado'], ['Camaçari', 'hg-camacari'], ['Porto Seguro', 'hrlem']]) {
    const daRegiao = municipios.filter((m) => m.regiao === regiao)
    for (const m of daRegiao) assert.equal(de.get(m.ibge).hospital_id, hosp, `${m.nome} (${regiao})`)
    const comHosp = r.linhas.filter((l) => l.hospital_id === hosp).length
    assert.equal(comHosp, daRegiao.length, `${regiao}: ${comHosp} com referência, ${daRegiao.length} na região`)
  }
  assert.equal(r.linhas.filter((l) => l.hospital_id).length, 19 + 16 + 18 + 19 + 6 + 8 + 7)
  // Alagoinhas: Dantas Bião padrão, Litoral Norte como alternativa
  assert.deepEqual(doMun('Rio Real').hospitais, ['dantas-biao', 'litoral-norte'])
  assert.deepEqual(doMun('Mairi').hospitais, ['vicentina-goulart'])
  // Jequié: só os citados no slide
  assert.equal(doMun('Boa Nova').hospital_id, 'jequie')
  assert.equal(doMun('Jequié').hospital_id, null)
  assert.equal(doMun('Salvador').hospital_id, null)
})

t('centros de referência ligados à lista (pulsarId): o hospital existe e está no mesmo ponto', () => {
  const hosp = new Map(referencias.hospitais.map((h) => [h.id, h]))
  for (const r of HOSPITAIS_REF.filter((x) => x.pulsarId)) {
    const h = hosp.get(r.pulsarId)
    assert.ok(h, `${r.sigla}: pulsarId "${r.pulsarId}" não está em pulsar-referencias.json`)
    assert.ok(haversineKm(r, h) < 0.05, `${r.sigla}: posição diferente da lista do PULSAR`)
  }
  // Porto Seguro: a região inteira vai para o HRLEM
  assert.equal(HOSPITAIS_REF.find((x) => x.id === 'hrlem').pulsarId, 'hrlem')
})

t('proposta do GOA: 19 municípios, 7 acima de 300 km, todos com referência', () => {
  const r = montarReferencias(municipios, referencias)
  const prop = r.linhas.filter((l) => l.goa_proposta)
  assert.equal(prop.length, 19)
  assert.equal(r.linhas.filter((l) => l.goa_acima_300).length, 7)
  for (const l of prop) assert.ok(l.hospital_id, `${l.ibge} na proposta sem referência`)
  const nome = (l) => municipios.find((m) => m.ibge === l.ibge).nome
  assert.deepEqual(r.linhas.filter((l) => l.goa_unidade).map((l) => `${nome(l)}:${l.goa_unidade}`).sort(), ['Esplanada:UPA', 'Rio Real:hospital'])
  assert.equal(r.meta.propostaGoa.regras.length, 2)
  assert.ok(r.meta.propostaGoa.regras.some((g) => /IAM/.test(g.caso) && /médico disponível para tripular/.test(g.texto)))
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

t('percurso: a conta do slide (base → unidade → hospital, sem volta) bate com as marcas de 300 km', () => {
  const r = montarReferencias(municipios, referencias)
  const hosp = new Map(r.hospitais.map((h) => [h.id, h]))
  const aircraft = { cruiseKmh: 200, routeFactor: 1.05, rangeKm: 550 }
  const base = { lat: -12.7805, lon: -38.4023 }
  const acima = new Set(referencias.propostaGoa.acima300)
  let batem = 0
  for (const nome of referencias.propostaGoa.municipios) {
    const m = municipios.find((x) => x.nome === nome)
    const h = hosp.get(r.linhas.find((l) => l.ibge === m.ibge).hospital_id)
    const dOut = haversineKm(base, m) * 1.05, dSH = haversineKm(m, h) * 1.05
    const p = percursoPulsar({ dOut, dSH, missionKm: dOut + dSH + haversineKm(h, base) * 1.05 }, aircraft)
    assert.notEqual(p.status, 'fail', `${nome}: a proposta inclui, então a ida cabe na autonomia`)
    if ((p.status === 'warn') === acima.has(nome)) batem++
  }
  // 18 de 19 batem; Mairi fica no fio (~309 km) sem a marca no slide
  assert.ok(batem >= 18, `só ${batem} de 19 batem com o slide`)
  const longe = percursoPulsar({ dOut: 400, dSH: 80, missionKm: 900 }, aircraft)
  assert.equal(longe.status, 'fail')
  const perto = percursoPulsar({ dOut: 150, dSH: 80, missionKm: 460 }, aircraft)
  assert.deepEqual([perto.status, perto.reabastecer], ['ok', true])
})

t('estradas prontas: toda cidade da lista tem as suas, com os pontos de hoje (senão: node scripts/pulsar-rotas.js)', () => {
  assert.ok(rotas?.rotas, 'falta server/db/pulsar-rotas.json')
  const r = montarReferencias(municipios, referencias)
  const hosp = new Map(r.hospitais.map((h) => [h.id, h]))
  const polos = new Map(resolverPolos(comoApi).map((m) => [m.ibge, m.polo_ibge]))
  const perto = (a, b) => Math.abs(a[0] - b[0]) < 1e-6 && Math.abs(a[1] - b[1]) < 1e-6
  let n = 0
  for (const l of r.linhas.filter((x) => x.hospitais.length)) {
    const m = municipios.find((x) => x.ibge === l.ibge)
    const pares = l.hospitais.map((id) => [`m:${m.ibge}`, `h:${id}`, [m.lat, m.lon], [hosp.get(id).lat, hosp.get(id).lon]])
    const pIbge = polos.get(m.ibge)
    if (pIbge !== m.ibge) { const p = municipios.find((x) => x.ibge === pIbge); pares.push([`m:${p.ibge}`, `m:${m.ibge}`, [p.lat, p.lon], [m.lat, m.lon]]) }
    for (const [de, para, a, b] of pares) {
      const e = rotas.rotas[chaveRota(de, para)]
      assert.ok(e, `sem estrada pronta ${m.nome}: ${de} → ${para}`)
      assert.ok(perto(e.de, a) && perto(e.para, b), `estrada ${de} → ${para} calculada com outro ponto (rode o script de novo)`)
      assert.ok(e.min > 0 && e.km > 0)
      const g = decodificarPolilinha(e.geo)
      assert.ok(g.length >= 2)
      // o OSRM encaixa o ponto na estrada mais próxima: começo e fim a poucos km
      assert.ok(haversineKm({ lat: g[0][0], lon: g[0][1] }, { lat: a[0], lon: a[1] }) < 5, `${de}: traçado começa longe`)
      assert.ok(haversineKm({ lat: g.at(-1)[0], lon: g.at(-1)[1] }, { lat: b[0], lon: b[1] }) < 5, `${para}: traçado termina longe`)
      n++
    }
  }
  assert.ok(n > 150, `${n} estradas`)
  const pr = rotaPronta(rotas.rotas, `m:${municipios.find((x) => x.nome === 'Mairi').ibge}`, 'h:vicentina-goulart')
  assert.ok(pr.pronta && pr.durMin > 60 && pr.geo.length > 2)
  assert.equal(rotaPronta(rotas.rotas, 'm:1', 'h:x'), null)
  assert.match(versao, /^[0-9a-f]{12}$/)
})

t('estradas prontas conferidas com as tabelas SESAB dos mapas (sem fator de trânsito)', () => {
  const r = montarReferencias(municipios, referencias)
  const erros = []
  for (const l of r.linhas) {
    for (const [h, t] of Object.entries(l.sesab || {})) {
      if (t.km < 5) continue // unidade no próprio polo: minutos de cidade, fora da conta
      const e = rotas.rotas[chaveRota(`m:${l.ibge}`, `h:${h}`)]
      erros.push(Math.abs(e.min - t.min) / t.min)
    }
  }
  erros.sort((a, b) => a - b)
  const mediana = erros[Math.floor(erros.length / 2)]
  const ate15 = erros.filter((e) => e <= 0.15).length / erros.length
  assert.ok(erros.length >= 60, `${erros.length} comparações`)
  assert.ok(mediana < 0.05, `erro mediano ${(mediana * 100).toFixed(1)}%`)
  assert.ok(ate15 >= 0.85, `só ${(ate15 * 100).toFixed(0)}% até 15%`)
})

t('polilinha: ida e volta exatas; simplificar mantém as pontas e corta pontos', () => {
  const pts = [[-12.1, -38.4], [-12.2, -38.45], [-12.35, -38.51]]
  assert.deepEqual(decodificarPolilinha(codificarPolilinha(pts)), pts)
  const reta = Array.from({ length: 50 }, (_, i) => [-12 - i * 0.001, -38 - i * 0.001])
  const s = simplificar(reta, 60)
  assert.equal(s.length, 2)
  assert.deepEqual([s[0], s[1]], [reta[0], reta[49]])
  const curva = [[-12, -38], [-12.05, -38.2], [-12, -38.4]]
  assert.equal(simplificar(curva, 60).length, 3)
})

t('pôr do sol no aparelho bate com o Open-Meteo (01/12/2026)', () => {
  const hhmm = (d) => new Date(d.getTime() - 3 * 3600_000).toISOString().slice(11, 16)
  const dia = new Date('2026-12-01T18:00:00Z')
  assert.equal(hhmm(porDoSol(-11.19, -40.51, dia)), '17:53') // Jacobina
  assert.equal(hhmm(porDoSol(-12.78, -38.40, dia)), '17:47') // Simões Filho (base)
  // depois das 21h em Salvador ainda é o mesmo dia civil
  assert.equal(hhmm(porDoSol(-12.78, -38.40, new Date('2026-12-02T01:30:00Z'))), '17:47')
})

console.log(`\n${ok} testes ok`)
