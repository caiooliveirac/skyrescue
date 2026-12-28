// Inscrições do COSM 2: tela do admin e HTML de impressão (src/lib/inscricoes.js).
// Sem banco, sem rede, dados fictícios:  node scripts/test-inscricoes.js
import assert from 'node:assert/strict'
import { cosm2List } from '../server/src/cosm2.js'
import { aVerificar, filtrar, fmtTel, htmlImpressao, idade, linkWhats, numerar, resumo } from '../src/lib/inscricoes.js'

const base = {
  nome: 'Ana Souza Teste', nascimento: '1990-01-19', cpf: '52998224725', telefone: '(71) 99999-0001', sexo: 'Feminino',
  email: 'ana@exemplo.test', emergenciaNome: 'Contato Teste', emergenciaTelefone: '7133330000',
  categoria: 'Médico(a)', conselho: 'CRM 1111', instituicao: 'Hospital Fictício', municipio: 'Salvador', samu: 'Sim',
  cursos: ['BLS', 'ACLS'], motivacao: 'Texto de teste', atividade: 'Sim', nadar: 'Sim', taf: '12/01/2027',
  laudos: 'Sim', aprovacao: 'Sim', integral: 'Sim', turnos: 'Sim', veracidade: true, vaga: true, atividades: true,
  normas: true, prazos: true, lgpd: true, recebido_em: '2026-12-28T02:30:00.000Z',
}
const lista = numerar([
  base,
  { ...base, cpf: '11144477735', nome: 'José Antônio Teste', categoria: 'Enfermeiro(a)', municipio: 'Feira de Santana', samu: 'Não', taf: '13/01/2027', nadar: 'Não', turnos: 'Não' },
  { ...base, cpf: '12345678909', nome: 'Beatriz Teste', categoria: 'Enfermeiro(a)', telefone: '+55 71 98888-0002', taf: 'Disponibilidade para ambas as datas' },
])

let ok = 0
const t = async (nome, fn) => { await fn(); ok++; console.log('ok -', nome) }
const nomes = (l) => l.map((i) => i.nome.split(' ')[0])

await t('resumo e pontos a verificar', () => {
  assert.deepEqual(resumo(lista), { total: 3, medicos: 1, enfermeiros: 2, samu: 2, verificar: 1 })
  assert.deepEqual(aVerificar(lista[1]), ['Não sabe nadar', 'Sem disponibilidade dia e noite'])
})

await t('busca sem acento, por CPF pontuado e por município', () => {
  assert.deepEqual(nomes(filtrar(lista, { busca: 'jose anto' })), ['José'])
  assert.deepEqual(nomes(filtrar(lista, { busca: '529.982' })), ['Ana'])
  assert.deepEqual(nomes(filtrar(lista, { busca: 'FEIRA' })), ['José'])
  assert.deepEqual(nomes(filtrar(lista, { busca: '98888' })), ['Beatriz'])
})

await t('filtro do TAF inclui quem pode nas duas datas; ordem e original preservados', () => {
  assert.deepEqual(nomes(filtrar(lista, { taf: '12/01/2027', ordem: 'nome' })), ['Ana', 'Beatriz'])
  assert.deepEqual(nomes(filtrar(lista)), ['Beatriz', 'José', 'Ana'])
  assert.deepEqual(lista.map((i) => i.numero), [1, 2, 3])
})

await t('telefone com e sem +55 e idade no início do curso', () => {
  assert.equal(fmtTel('+55 71 98888-0002'), '(71) 98888-0002')
  assert.equal(linkWhats('+55 71 98888-0002'), 'https://wa.me/5571988880002')
  assert.equal(linkWhats('(71) 99999-0001'), 'https://wa.me/5571999990001')
  assert.equal(idade('1990-01-19'), 36)
  assert.equal(idade('1990-01-18'), 37)
})

await t('impressão: relação não leva CPF; ficha leva; hora de Salvador', () => {
  const rel = htmlImpressao(lista)
  assert.ok(!/529\.?982\.?247/.test(rel))
  assert.ok(rel.includes('Beatriz Teste'))
  const fichas = htmlImpressao(lista, { tipo: 'fichas' })
  assert.equal(fichas.match(/class="folha ficha"/g).length, 3)
  assert.ok(fichas.includes('529.982.247-25'))
  assert.ok(fichas.includes('27/12/2026 23:30'))
})

await t('impressão: texto do candidato nunca vira HTML', () => {
  const mau = '<img src=x onerror=alert(1)>"\'</title><script>alert(2)</script>'
  const i = { ...lista[0] }
  for (const k of ['nome', 'email', 'conselho', 'instituicao', 'municipio', 'telefone', 'motivacao', 'operacional', 'emergenciaNome', 'emergenciaTelefone']) i[k] = mau
  for (const tipo of ['relacao', 'fichas']) {
    const html = htmlImpressao([i], { tipo, recorte: mau })
    assert.ok(!/<img|<script/i.test(html), tipo)
  }
})

await t('API: devolve os campos do formulário e não guarda em cache; falha vira 503', async () => {
  const resposta = () => {
    const r = { headers: {}, code: 200, set(k, v) { r.headers[k] = v }, status(c) { r.code = c; return r }, json(b) { r.body = b; return r } }
    return r
  }
  const { cpf, recebido_em, ...respostas } = base
  const r = resposta()
  await cosm2List(async () => ({ rows: [{ cpf, recebido_em, respostas: { ...respostas, intruso: 'x' } }] }))({}, r)
  assert.equal(r.headers['Cache-Control'], 'no-store')
  assert.equal(r.body.inscricoes[0].cpf, cpf)
  assert.equal(r.body.inscricoes[0].nome, base.nome)
  assert.ok(!('intruso' in r.body.inscricoes[0]))
  const f = resposta()
  const erro = console.error; console.error = () => {}
  await cosm2List(async () => { throw Object.assign(new Error('x'), { code: 'T' }) })({}, f)
  console.error = erro
  assert.equal(f.code, 503)
})

console.log(`\n${ok} testes ok`)
