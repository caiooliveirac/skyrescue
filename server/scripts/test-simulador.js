// Perfil de simulação de ponta a ponta: login, cookie e cada rota da API de
// verdade. Roda contra a API de desenvolvimento ligada no MESMO banco de
// dev/teste (a trava recusa outro banco):
//   BASE=http://127.0.0.1:3012 DATABASE_URL=postgres://localhost/skyrescue_dev node scripts/test-simulador.js
// Usa usuários próprios (prefixo t-sim-) e cria um caso de teste para haver o
// que vazar; apaga tudo no fim.
import fs from 'node:fs'
import { query, pool } from '../src/db.js'
import { hashPassword, SIMULADOR_PODE } from '../src/auth.js'
import { exigirBancoDeTeste } from './banco-de-teste.js'

const BASE = process.env.BASE || 'http://127.0.0.1:3012'
const SENHA = 'senha-de-teste-do-simulador'

let falhas = 0
const ok = (nome, cond, detalhe = '') => {
  console.log(`${cond ? '  OK  ' : ' FALHA'} ${nome}${detalhe ? ` — ${detalhe}` : ''}`)
  if (!cond) falhas++
}

async function usuario(username, role) {
  const { rows } = await query(
    `INSERT INTO users (username, password_hash, full_name, role)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (username) DO UPDATE SET password_hash = EXCLUDED.password_hash, role = EXCLUDED.role, active = TRUE
     RETURNING id`,
    [username, hashPassword(SENHA), `Teste ${username}`, role]
  )
  return rows[0].id
}

async function login(username) {
  const r = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password: SENHA }),
  })
  const cookie = (r.headers.get('set-cookie') || '').split(';')[0]
  return { status: r.status, body: await r.json().catch(() => null), cookie }
}

const chama = (cookie, method, path, body) =>
  fetch(BASE + path, {
    method, redirect: 'manual',
    headers: { Cookie: cookie, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  })

async function main() {
  await exigirBancoDeTeste()
  const simId = await usuario('t-sim-pulsar', 'simulador')
  await usuario('t-sim-regulador', 'regulador')
  // um caso de hoje com ficha: o que o simulador NÃO pode ver
  const caso = await query(
    `INSERT INTO cases (case_ref, snapshot, created_by) VALUES ('t-sim-caso', '{"sceneLabel":"teste"}', $1) RETURNING id`, [simId])
  const casoId = caso.rows[0].id
  await query(`INSERT INTO case_patient (case_id, data) VALUES ($1, '{"nome":"Paciente Teste"}')`, [casoId])

  try {
    const s = await login('t-sim-pulsar')
    ok('simulador entra', s.status === 200 && s.body?.user?.role === 'simulador', `status ${s.status}`)
    const me = await chama(s.cookie, 'GET', '/api/auth/me')
    ok('simulador lê /auth/me', me.status === 200)

    // todas as rotas declaradas em index.js, com o id do caso de teste
    const fonte = fs.readFileSync(new URL('../src/index.js', import.meta.url), 'utf8')
    const rotas = [...fonte.matchAll(/app\.(get|post|put|patch|delete)\(\s*'(\/api\/[^']+)'/g)]
      .map(([, m, p]) => ({ method: m.toUpperCase(), modelo: p, path: p.replace(/:[a-z]+/gi, String(casoId)) }))
    for (const r of rotas) {
      if (r.modelo === '/api/auth/logout') continue // encerraria a sessão no meio do teste
      const liberada = SIMULADOR_PODE.has(`${r.method} ${r.modelo}`)
      const resp = await chama(s.cookie, r.method, r.path, r.method === 'GET' || r.method === 'DELETE' ? null : {})
      if (liberada) ok(`simulador usa ${r.method} ${r.modelo}`, resp.status !== 403, `status ${resp.status}`)
      else ok(`simulador barrado em ${r.method} ${r.modelo}`, resp.status === 403, `status ${resp.status}`)
    }

    // nada foi gravado por ele
    const gravou = await query('SELECT count(*)::int AS n FROM cases WHERE created_by = $1 AND case_ref <> $2', [simId, 't-sim-caso'])
    ok('simulador não criou caso', gravou.rows[0].n === 0)
    const ficha = await query('SELECT count(*)::int AS n FROM case_audit WHERE user_id = $1', [simId])
    ok('simulador não deixou trilha de leitura de ficha', ficha.rows[0].n === 0)

    // o regulador segue vendo a operação do dia
    const reg = await login('t-sim-regulador')
    const lista = await chama(reg.cookie, 'GET', '/api/cases')
    const casos = (await lista.json()).cases || []
    ok('regulador continua vendo os casos', lista.status === 200 && casos.some((c) => c.id === casoId))
    const fichaReg = await chama(reg.cookie, 'GET', `/api/cases/${casoId}/patient`)
    ok('regulador continua abrindo a ficha', fichaReg.status === 200)

    const out = await chama(s.cookie, 'POST', '/api/auth/logout')
    ok('simulador sai', out.status === 200)
    const depois = await chama(s.cookie, 'GET', '/api/auth/me')
    ok('sessão encerrada depois de sair', depois.status === 401)
  } finally {
    await query('DELETE FROM case_audit WHERE case_id = $1', [casoId])
    await query('DELETE FROM cases WHERE id = $1', [casoId])
    await query("DELETE FROM sessions WHERE user_id IN (SELECT id FROM users WHERE username LIKE 't-sim-%')")
    await query("DELETE FROM users WHERE username LIKE 't-sim-%'")
    await pool.end()
  }
  console.log(falhas ? `\n${falhas} falha(s)` : '\ntudo certo')
  process.exit(falhas ? 1 : 0)
}

main().catch(async (e) => { console.error(e); await pool.end().catch(() => {}); process.exit(1) })
