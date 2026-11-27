// Teste do hospital de destino fora da lista (src/lib/hospital-destino.js).
//   node scripts/test-hospital-destino.js
import assert from 'node:assert/strict'
import { novoHospitalDestino, hospitalParaCaso, ehPadrao, hospitalAvulsoDoCaso, hospitaisComAvulso } from '../src/lib/hospital-destino.js'

let ok = 0
const t = (nome, fn) => { fn(); ok++; console.log('ok -', nome) }
const LISTA = [{ id: 'hge', name: 'HGE' }, { id: 'suburbio', name: 'Hospital do Subúrbio', heliponto: true }]
const VIC = novoHospitalDestino({ name: 'Hospital Regional Vicentina Goulart', lat: -11.190199, lon: -40.5163649, addr: 'Jacobina, Bahia' })

t('hospital buscado: sem heliponto por padrão, marcado como avulso', () => {
  assert.equal(VIC.heliponto, false)
  assert.equal(VIC.avulso, true)
  assert.equal(VIC.lat, -11.190199)
  assert.ok(!ehPadrao(VIC, LISTA))
  assert.ok(ehPadrao(LISTA[0], LISTA))
})

t('caso novo traz o hospital no próprio snapshot', () => {
  const c = { hospitalId: VIC.id, hospitalName: VIC.name, hospitalCustom: hospitalParaCaso(VIC) }
  const a = hospitalAvulsoDoCaso(c, LISTA)
  assert.equal(a.id, VIC.id)
  assert.equal(a.lat, VIC.lat)
})

t('cópia para o caso é estável (duas telas não regravam em ping-pong)', () => {
  assert.deepEqual(hospitalParaCaso(hospitalParaCaso(VIC)), hospitalParaCaso(VIC))
})

t('caso antigo com hospital só da Config: reconstrói pelo ponto de pouso', () => {
  const c = { hospitalId: 'h1732', hospitalName: 'Hospital Regional Vicentina Goulart', landingPoint: { name: 'Hospital Regional Vicentina Goulart', lat: -11.19, lon: -40.51 } }
  const a = hospitalAvulsoDoCaso(c, LISTA)
  assert.equal(a.id, 'h1732')
  assert.equal(a.lat, -11.19)
  assert.equal(a.heliponto, false)
})

t('caso antigo pousando em heliponto de apoio: não inventa posição', () => {
  const c = { hospitalId: 'h1732', hospitalName: 'Hosp X', landingPoint: { name: 'LZ Jacobina', lat: -11.16, lon: -40.55 } }
  assert.equal(hospitalAvulsoDoCaso(c, LISTA), null)
})

t('hospital da lista: nada de avulso', () => {
  assert.equal(hospitalAvulsoDoCaso({ hospitalId: 'hge', hospitalName: 'HGE' }, LISTA), null)
})

t('lista da tela = Config + avulso (sem duplicar)', () => {
  assert.equal(hospitaisComAvulso(LISTA, null), LISTA)
  assert.equal(hospitaisComAvulso(LISTA, VIC).length, 3)
  assert.equal(hospitaisComAvulso(LISTA, { ...LISTA[0] }), LISTA)
})

console.log(`\n${ok} testes ok`)
