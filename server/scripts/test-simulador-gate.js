// Trava do perfil de simulação (simuladorGate, src/auth.js) — unidade, sem banco.
//   node scripts/test-simulador-gate.js
// Confere: toda rota da API recusa o simulador, exceto as de SIMULADOR_PODE;
// as liberadas existem de verdade em index.js (sem erro de digitação abrindo
// nada); e os outros perfis passam direto, sem mudança.
import fs from 'node:fs'

// auth.js importa db.js, que exige DATABASE_URL — o pool não conecta sem query
process.env.DATABASE_URL ||= 'postgres://ci@127.0.0.1:1/nada'
const { simuladorGate, SIMULADOR_PODE } = await import('../src/auth.js')

let falhas = 0
const ok = (nome, cond, detalhe = '') => {
  console.log(`${cond ? '  OK  ' : ' FALHA'} ${nome}${detalhe ? ` — ${detalhe}` : ''}`)
  if (!cond) falhas++
}

// rotas declaradas em index.js: app.get('/api/...', ...)
const fonte = fs.readFileSync(new URL('../src/index.js', import.meta.url), 'utf8')
const rotas = [...fonte.matchAll(/app\.(get|post|put|patch|delete)\(\s*'(\/api\/[^']+)'/g)]
  .map(([, m, p]) => ({ method: m.toUpperCase(), path: p.replace(/:[a-z]+/gi, '1') }))
ok('index.js tem rotas para conferir', rotas.length > 40, `${rotas.length} rotas`)

function roda(user, method, path) {
  let status = null, passou = false
  const res = { status(s) { status = s; return this }, json() { return this } }
  simuladorGate({ user, method, path }, res, () => { passou = true })
  return { status, passou }
}

const sim = { id: 9, username: 'pulsar', role: 'simulador' }
for (const r of rotas) {
  const liberada = SIMULADOR_PODE.has(`${r.method} ${r.path}`)
  const { status, passou } = roda(sim, r.method, r.path)
  if (liberada) ok(`simulador passa em ${r.method} ${r.path}`, passou && status == null)
  else ok(`simulador barrado em ${r.method} ${r.path}`, !passou && status === 403, `status ${status}`)
}

// cada liberação aponta para uma rota que existe
const declaradas = new Set(rotas.map((r) => `${r.method} ${r.path}`))
for (const k of SIMULADOR_PODE) ok(`liberação existe em index.js: ${k}`, declaradas.has(k))

// o essencial da ficha e do registro fica fora da lista
for (const k of ['GET /api/cases', 'GET /api/cases/1/patient', 'GET /api/stats', 'GET /api/acionamentos', 'POST /api/cases', 'POST /api/auth/password', 'GET /api/aircraft/position']) {
  ok(`fora da lista: ${k}`, !SIMULADOR_PODE.has(k))
}

// variações de caminho e método não abrem nada
for (const [m, p] of [['GET', '/api/auth/me/'], ['HEAD', '/api/cases'], ['GET', '/API/cases'], ['POST', '/api/auth/me'], ['GET', '/api/rota-que-nao-existe']]) {
  const { status, passou } = roda(sim, m, p)
  ok(`simulador barrado em ${m} ${p}`, !passou && status === 403)
}

// outros perfis e visitante: a trava não interfere
for (const user of [null, { role: 'regulador' }, { role: 'operador' }, { role: 'gestor' }, { role: 'admin' }]) {
  const { status, passou } = roda(user, 'GET', '/api/cases')
  ok(`${user?.role || 'visitante'} passa pela trava`, passou && status == null)
}

console.log(falhas ? `\n${falhas} falha(s)` : '\ntudo certo')
process.exit(falhas ? 1 : 0)
