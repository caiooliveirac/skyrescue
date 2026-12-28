import crypto from 'node:crypto'
import express from 'express'
import cookieParser from 'cookie-parser'
import { query, pool } from './db.js'
import {
  hashPassword, verifyPassword, createSession, destroySession,
  cookieOptions, authMiddleware, requireAuth, requireAdmin, requireStaff, isStaff, allowService,
  COOKIE_NAME, startSessionGC, simuladorGate,
} from './auth.js'
import { startBot, notifyMission, echoMilestones, MILESTONES } from './telegram.js'
import { sanitizePatient, PATIENT_KEYS } from './patient-fields.js'
import { mergePatient } from './patient-merge.js'
import * as wa from './whatsapp.js'
import { sugerirCriterios, iaDisponivel } from './ia.js'
import { portalConfigurado, destinoPortal } from './portal.js'
import * as checklist from './checklist.js'
import { clientIp, str, lerAcionamento, cadeiaAcionamento } from './acionamento-publico.js'
import { listarPulsar } from './pulsar.js'
import { cosm2Export, cosm2List, cosm2Registration } from './cosm2.js'

const app = express()
app.set('trust proxy', 1) // atrás do nginx/Cloudflare
// upload de foto de ponto de pouso: corpo maior que o resto da API. Precisa vir
// ANTES do parser global — o body-parser marca req._body e o seguinte não reprocessa.
// O teto de 3 MB é folga: o cliente já manda <500 kB (ver src/lib/photo.js).
app.use('/api/lz-photos', express.json({ limit: '3mb' }))
app.use('/api/checklist-goa/nc', express.json({ limit: '4mb' }))
app.post('/api/cosm2/inscricoes', express.json({ limit: '32kb' }), cosm2Registration(query))
app.use(express.json({ limit: '1mb' }))
app.use(cookieParser())
app.use(authMiddleware)
// perfil de simulação: só o que está em SIMULADOR_PODE (auth.js); o resto, 403
app.use(simuladorGate)
app.get('/api/cosm2/inscricoes', requireAdmin, cosm2List(query))
app.get('/api/cosm2/inscricoes.csv', requireAdmin, cosm2Export(query))

// `portal`: o botão "Painel" aparece (usuário marcado e servidor com a chave)
// `interno`: interno(a) de medicina (acesso_portal) — vê a Escala dos internos
const publicUser = (u) => ({
  id: u.id, username: u.username, full_name: u.full_name, role: u.role,
  portal: Boolean(u.acesso_portal) && portalConfigurado(),
  interno: Boolean(u.acesso_portal),
})

// ---------- health ----------
app.get('/api/health', async (_req, res) => {
  try { await query('SELECT 1'); res.json({ ok: true }) }
  catch (e) { res.status(503).json({ ok: false, error: e.message }) }
})

// expande link curto do Google Maps (maps.app.goo.gl) — o navegador não
// consegue seguir o redirect por CORS; só hosts do Google, sem proxy aberto.
app.get('/api/expand-url', requireAuth, async (req, res) => {
  const u = String(req.query.u || '')
  let host
  try { host = new URL(u).hostname } catch (e) { return res.status(400).json({ error: 'URL inválida' }) }
  if (!/^(maps\.app\.goo\.gl|goo\.gl|g\.co)$/.test(host)) {
    return res.status(400).json({ error: 'só links curtos do Google Maps' })
  }
  try {
    const r = await fetch(u, { redirect: 'follow' })
    res.json({ url: r.url })
  } catch (e) {
    res.status(502).json({ error: 'falha ao expandir link: ' + e.message })
  }
})

// ---------- acionamento público (tela "Acionar GOA", sem login) ----------
// Quem cai no site e pede o helicóptero não tem conta. O pedido é gravado e o
// bot do WhatsApp (whatsapp.js) avisa o grupo e os plantonistas; a resposta
// diz se o aviso chegou, para a tela oferecer o WhatsApp da própria pessoa
// como plano B quando não chegou. Validação, limite por IP/global e IP do
// cliente: acionamento-publico.js.

// o aviso é a razão de ser da rota: espera por ele, mas com teto — o médico
// da rua não pode ficar olhando um spinner por causa do WhatsApp
async function avisarAcionamento(row, opts) {
  let r
  try {
    r = await Promise.race([
      wa.notifyAcionamento(row, opts),
      new Promise((resolve) => setTimeout(() => resolve({ status: 'pendente', detail: {} }), 25_000).unref?.()),
    ])
  } catch (e) {
    console.error('acionamento: aviso whatsapp:', e.message)
    r = { status: 'falhou', detail: { erro: e.message } }
  }
  const privados = Object.entries(r.detail).filter(([k]) => k !== 'group' && k !== 'motivo' && k !== 'erro')
  return {
    id: row.id,
    apelido: wa.apelido(row),
    createdAt: row.created_at,
    whatsapp: r.status,   // 'ok' | 'parcial' | 'falhou' | 'desconectado' | 'desligado' | 'pendente'
    grupo: r.detail.group ?? null,
    privados: { ok: privados.filter(([, x]) => x).length, total: privados.length },
  }
}

// Etapa 1 (ou pedido já completo, quando a etapa 1 não conseguiu sair): grava
// e avisa.
app.post('/api/acionamentos', ...cadeiaAcionamento(), async (req, res) => {
  const { v, completo } = req.acionamento
  try {
    const token = crypto.randomBytes(18).toString('base64url')
    const { rows } = await query(
      `INSERT INTO acionamento (central, medico, fone, tipo, detalhe, local_txt, lat, lon, pin_label, ip,
                                token, paciente_nome, paciente_idade, completo_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13, CASE WHEN $14 THEN now() END) RETURNING *`,
      [v.central || null, v.medico || null, v.fone || null, v.tipo || null, v.detalhe || null, v.localTxt,
        v.lat, v.lon, v.pinLabel || null, clientIp(req), token, v.pacNome || null, v.pacIdade || null, completo]
    )
    res.status(201).json({ ...(await avisarAcionamento(rows[0])), token })
  } catch (e) {
    console.error('acionamento:', e)
    res.status(500).json({ error: 'erro ao registrar o acionamento' })
  }
})

// Etapa 2: a passagem completa do caso, por quem abriu o pedido (token da
// etapa 1). Endereço diferente do primeiro aviso vai destacado na mensagem.
// Rota pública ⇒ janela de 6 h e teto de revisões por pedido.
const perto = (a, b) => a != null && b != null && Math.abs(a - b) < 1e-4
app.patch('/api/acionamentos/:id', async (req, res) => {
  const b = req.body || {}
  const { v, error } = lerAcionamento(b, true)
  if (error) return res.status(400).json({ error })
  try {
    const prev = (await query(
      `SELECT * FROM acionamento WHERE id = $1 AND created_at > now() - interval '6 hours'`,
      [Number(req.params.id) || 0]
    )).rows[0]
    if (!prev || !prev.token || prev.token !== str(b.token, 60)) return res.status(404).json({ error: 'acionamento não encontrado' })
    if (prev.revisoes >= 5) return res.status(429).json({ error: 'muitas alterações neste acionamento — ligue para a regulação' })
    const mudou = prev.local_txt !== v.localTxt ||
      ((prev.lat != null || v.lat != null) && !(perto(prev.lat, v.lat) && perto(prev.lon, v.lon)))
    const { rows } = await query(
      `UPDATE acionamento SET central=$2, medico=$3, fone=$4, tipo=$5, detalhe=$6, local_txt=$7, lat=$8, lon=$9,
              pin_label=$10, paciente_nome=$11, paciente_idade=$12, local_anterior=$13,
              completo_at=now(), revisoes=revisoes+1
        WHERE id=$1 RETURNING *`,
      [prev.id, v.central, v.medico, v.fone, v.tipo, v.detalhe || null, v.localTxt, v.lat, v.lon,
        v.pinLabel || null, v.pacNome || null, v.pacIdade || null,
        mudou ? [prev.local_txt, prev.pin_label].filter(Boolean).join(' — ') : null]
    )
    res.json({ ...(await avisarAcionamento(rows[0], { segundo: true })), enderecoAlterado: mudou })
  } catch (e) {
    console.error('acionamento (passagem):', e)
    res.status(500).json({ error: 'erro ao registrar a passagem do caso' })
  }
})

// usuário logado que não é admin/gestor só vê o dia corrente (casos, acionamentos)
const soHoje = (u) => Boolean(u) && !isStaff(u)

// a equipe logada vê o que chegou pelo site (auditoria do plantão)
app.get('/api/acionamentos', requireAuth, async (_req, res) => {
  const { rows } = await query(
    `SELECT id, created_at, central, medico, fone, tipo, detalhe, local_txt, lat, lon, pin_label,
            paciente_nome, paciente_idade, local_anterior, completo_at, wa_status, wa_detail, wa_sent_at
       FROM acionamento
      ${soHoje(_req.user) ? "WHERE (created_at AT TIME ZONE 'America/Bahia')::date = (now() AT TIME ZONE 'America/Bahia')::date" : ''}
      ORDER BY created_at DESC LIMIT 200`
  )
  res.json({ acionamentos: rows })
})

// ---------- bot do WhatsApp: painel do admin ----------
app.get('/api/whatsapp/status', requireAdmin, async (_req, res) => {
  res.json(await wa.getStatus())
})

// gera código de pareamento para o número do chip (sem número: QR)
app.post('/api/whatsapp/pair', requireAdmin, async (req, res) => {
  try { res.json(await wa.requestPairing(req.body?.phone)) }
  catch (e) { res.status(409).json({ error: e.message }) }
})

app.post('/api/whatsapp/logout', requireAdmin, async (_req, res) => {
  try { res.json(await wa.logout()) }
  catch (e) { res.status(500).json({ error: e.message }) }
})

// manda uma mensagem de teste para o grupo e os destinatários
app.post('/api/whatsapp/test', requireAdmin, async (req, res) => {
  const who = req.user.full_name || req.user.username
  const r = await wa.broadcast(`🧪 *SkyRescue — teste do bot*\nEnviado por ${who} em ${new Date().toLocaleString('pt-BR', { timeZone: 'America/Bahia' })}. Se você leu, os avisos de acionamento vão chegar aqui.`)
  res.json(r)
})

app.post('/api/whatsapp/recipients', requireAdmin, async (req, res) => {
  try { res.status(201).json({ recipient: await wa.addRecipient(req.body?.phone, req.body?.name) }) }
  catch (e) { res.status(400).json({ error: e.message }) }
})

app.patch('/api/whatsapp/recipients/:id', requireAdmin, async (req, res) => {
  if (!/^\d{1,18}$/.test(req.params.id)) return res.status(404).json({ error: 'destinatário não encontrado' })
  const r = await wa.setRecipientActive(req.params.id, req.body?.active)
  if (!r) return res.status(404).json({ error: 'destinatário não encontrado' })
  res.json({ recipient: r })
})

app.delete('/api/whatsapp/recipients/:id', requireAdmin, async (req, res) => {
  if (!/^\d{1,18}$/.test(req.params.id) || !(await wa.removeRecipient(req.params.id)))
    return res.status(404).json({ error: 'destinatário não encontrado' })
  res.json({ ok: true })
})

app.delete('/api/whatsapp/group', requireAdmin, async (_req, res) => {
  await wa.unbindGroup()
  res.json({ ok: true })
})

// ---------- auth ----------
// Senha errada repetida: 5 falhas em 15 min travam aquele usuário (por IP) e
// 20 travam o IP — força bruta deixa de ser viável. Acerto zera o usuário.
const LOGIN_FALHAS = new Map()
const LOGIN_JANELA_MS = 15 * 60_000, LOGIN_MAX_USUARIO = 5, LOGIN_MAX_IP = 20
const falhasRecentes = (k, now) => (LOGIN_FALHAS.get(k) || []).filter((t) => now - t < LOGIN_JANELA_MS)
const SENHA_MIN = (role) => (role === 'admin' || role === 'gestor' ? 12 : 8)

app.post('/api/auth/login', async (req, res) => {
  const { username, password } = req.body || {}
  if (!username || !password) return res.status(400).json({ error: 'usuário e senha obrigatórios' })
  const now = Date.now(), ip = clientIp(req)
  const kU = `u:${ip}:${String(username).trim().toLowerCase()}`, kI = `i:${ip}`
  if (falhasRecentes(kU, now).length >= LOGIN_MAX_USUARIO || falhasRecentes(kI, now).length >= LOGIN_MAX_IP)
    return res.status(429).json({ error: 'muitas tentativas — aguarde 15 minutos' })
  try {
    const { rows } = await query(
      'SELECT id, username, full_name, role, active, acesso_portal, password_hash FROM users WHERE lower(username) = lower($1)',
      [String(username).trim()]
    )
    const u = rows[0]
    // verifica a senha mesmo sem usuário (mitiga enumeração por timing)
    const ok = u && u.active && verifyPassword(password, u.password_hash)
    if (!ok) {
      for (const k of [kU, kI]) LOGIN_FALHAS.set(k, [...falhasRecentes(k, now), now])
      if (LOGIN_FALHAS.size > 5000) LOGIN_FALHAS.clear() // mapa não cresce sem limite
      return res.status(401).json({ error: 'usuário ou senha incorretos' })
    }
    LOGIN_FALHAS.delete(kU)

    const { token } = await createSession(u.id, { userAgent: req.headers['user-agent'], ip: clientIp(req) })
    await query('UPDATE users SET last_login_at = now() WHERE id = $1', [u.id])
    res.cookie(COOKIE_NAME, token, cookieOptions())
    res.json({ user: publicUser(u) })
  } catch (e) {
    console.error('login:', e)
    res.status(500).json({ error: 'erro interno' })
  }
})

app.post('/api/auth/logout', async (req, res) => {
  await destroySession(req.cookies?.[COOKIE_NAME])
  res.clearCookie(COOKIE_NAME, { ...cookieOptions(), maxAge: undefined })
  res.json({ ok: true })
})

app.get('/api/auth/me', requireAuth, (req, res) => res.json({ user: publicUser(req.user) }))

// passagem para o portal mnrs.com.br (server/src/portal.js): navegação de
// clique, não API — responde com 302 para o porteiro, que emite a sessão de lá
app.get('/api/auth/portal', requireAuth, (req, res) => {
  if (!portalConfigurado()) return res.status(404).json({ error: 'portal não configurado' })
  if (!req.user.acesso_portal) return res.status(403).send('Seu usuário não tem acesso ao portal. Fale com a coordenação do GOA.')
  console.log(`[portal] ${new Date().toISOString()} handoff ${JSON.stringify({ id: req.user.id, username: req.user.username })}`)
  res.set('Cache-Control', 'no-store')
  res.redirect(302, destinoPortal(req.user, String(req.query.proximo || '')))
})

// troca da própria senha
app.post('/api/auth/password', requireAuth, async (req, res) => {
  const { currentPassword, newPassword } = req.body || {}
  const min = SENHA_MIN(req.user.role)
  if (!newPassword || String(newPassword).length < min)
    return res.status(400).json({ error: `nova senha deve ter ao menos ${min} caracteres` })
  const { rows } = await query('SELECT password_hash FROM users WHERE id = $1', [req.user.id])
  if (!rows[0] || !verifyPassword(currentPassword || '', rows[0].password_hash))
    return res.status(401).json({ error: 'senha atual incorreta' })
  await query('UPDATE users SET password_hash = $1 WHERE id = $2', [hashPassword(newPassword), req.user.id])
  // derruba as outras sessões (quem tinha a senha antiga sai); a atual segue
  await query('DELETE FROM sessions WHERE user_id = $1 AND token_hash <> $2', [req.user.id, req.user.sessionHash])
  res.json({ ok: true })
})

// ---------- casos ----------
// registro compartilhado: todos os autenticados veem todos os casos, com autoria.
const promote = (snapshot = {}) => ({
  case_ref: snapshot.id || null,
  scene_label: snapshot.sceneLabel || null,
  scene_lat: snapshot.scene?.lat ?? null,
  scene_lon: snapshot.scene?.lon ?? null,
  score_total: snapshot.scoreTotal ?? null,
  score_band: snapshot.band || null,
  recommendation: snapshot.recommendation || null,
  hospital_name: snapshot.hospitalName || null,
  air_total_min: snapshot.mission?.airTotal ?? null,
  ground_total_min: snapshot.mission?.groundTotal ?? null,
  delta_min: snapshot.mission?.delta ?? null,
  gates_ok: snapshot.gatesOk ?? null,
  notes: snapshot.notes || null,
})

// Identificador do caso quando o regulador não digita um: AAAA-MMDD-NNNN,
// sequencial do dia (hora de Salvador). ponytail: count() dentro da transação
// — duas criações no mesmo instante podem repetir o número; se acontecer,
// trocar por UNIQUE(case_ref) + retry.
async function nextCaseRef(client) {
  const { rows } = await client.query(
    `SELECT to_char(now() AT TIME ZONE 'America/Bahia', 'YYYY-MMDD') AS dia,
            count(*) AS n
       FROM cases
      WHERE (created_at AT TIME ZONE 'America/Bahia')::date = (now() AT TIME ZONE 'America/Bahia')::date`
  )
  return `${rows[0].dia}-${String(Number(rows[0].n) + 1).padStart(4, '0')}`
}

// Passado é só de admin e gestor. Operador e regulador enxergam a operação
// corrente: casos criados hoje (Salvador) ou com missão ainda ativa no grupo.
// Vale para a lista e para TODA rota /api/cases/:id (ler, editar, ficha,
// horários, excluir) — fora disso, 404. Token de serviço (sem usuário) não entra.
const CASO_DE_HOJE = `((c.created_at AT TIME ZONE 'America/Bahia')::date = (now() AT TIME ZONE 'America/Bahia')::date
   OR EXISTS (SELECT 1 FROM mission_chat mo WHERE mo.case_id = c.id AND mo.status = 'ativa'))`

app.use('/api/cases/:id', async (req, res, next) => {
  if (!soHoje(req.user)) return next()
  if (!/^\d+$/.test(req.params.id)) return res.status(404).json({ error: 'caso não encontrado' })
  const { rows } = await query(`SELECT 1 FROM cases c WHERE c.id = $1 AND ${CASO_DE_HOJE}`, [req.params.id])
  if (!rows[0]) return res.status(404).json({ error: 'caso não encontrado' })
  next()
})

app.get('/api/cases', allowService, async (_req, res) => {
  const { rows } = await query(
    `SELECT c.id, c.case_ref, c.scene_label, c.scene_lat, c.scene_lon,
            c.score_total, c.score_band, c.recommendation, c.hospital_name,
            c.air_total_min, c.ground_total_min, c.delta_min, c.gates_ok,
            c.created_at, c.updated_at,
            c.snapshot->>'caseTag' AS case_tag, c.snapshot->'scenePlace' AS scene_place,
            -- origem do acionamento (SAMU, CER, PULSAR) e quantas vítimas
            c.snapshot->>'origemCaso' AS origem_caso,
            CASE WHEN jsonb_typeof(c.snapshot->'vitimas') = 'array' THEN jsonb_array_length(c.snapshot->'vitimas') ELSE 1 END AS n_vitimas,
            -- ocorrências emendadas: o app sugere decolar de onde o caso
            -- anterior pousou (ver src/lib/origem.js)
            c.snapshot->'landingPoint' AS landing_point,
            -- "mesma equipe do caso anterior" na tela do caso
            c.snapshot->'crew' AS crew,
            c.snapshot->'events'->>'pouso_destino' AS pouso_destino_at,
            c.snapshot->'events'->>'cancelado' AS cancelado_at,
            cp.data->>'sexo' AS vit_sexo, cp.data->>'nascimento' AS vit_nasc, cp.data->>'idade' AS vit_idade,
            cu.username AS created_by_username, cu.full_name AS created_by_name
       FROM cases c
       LEFT JOIN users cu ON cu.id = c.created_by
       LEFT JOIN case_patient cp ON cp.case_id = c.id
      ${soHoje(_req.user) ? `WHERE ${CASO_DE_HOJE}` : ''}
      ORDER BY c.updated_at DESC
      LIMIT 500`
  )
  // "vítima" na lista: sexo e idade, o bastante para achar o caso sem expor
  // a ficha; integração por token de serviço não recebe nem isso
  const idade = (n) => { const d = new Date(n + 'T00:00:00'); if (isNaN(d)) return null; const a = Math.floor((Date.now() - d) / 31557600000); return a >= 0 && a < 150 ? a : null }
  for (const r of rows) {
    const partes = _req.user ? [r.vit_sexo, /^\d+$/.test(String(r.vit_idade || '').trim()) ? Number(r.vit_idade) : r.vit_nasc ? idade(r.vit_nasc) : null].filter((x) => x != null && x !== '') : []
    r.vitima = partes.length ? partes.map((x) => (typeof x === 'number' ? `${x}a` : x)).join(', ') : null
    delete r.vit_sexo; delete r.vit_nasc; delete r.vit_idade
  }
  res.json({ cases: rows })
})

// Estatísticas (tela "Estatísticas"): uma linha enxuta por caso, sem ficha do
// paciente nem texto livre (observações, intercorrências) — só o que entra na
// conta. Diagnóstico e agregação ficam no cliente (src/lib/stats.js): com
// dezenas de casos é mais simples filtrar por período lá do que aqui.
app.get('/api/stats', requireStaff, async (_req, res) => {
  const casos = await query(
    `SELECT c.id, c.case_ref, c.created_at, coalesce(cu.full_name, cu.username) AS autor,
            c.snapshot->>'caseTag' AS tag, c.score_band AS band, c.score_total AS score,
            c.hospital_name AS hospital, c.scene_label, c.snapshot->'scenePlace'->>'cidade' AS cidade,
            c.scene_lat, c.scene_lon, c.snapshot->'events' AS events, c.events_by,
            c.air_total_min, c.ground_total_min, c.gates_ok,
            c.snapshot->'manualChecked' AS checked,
            CASE WHEN jsonb_typeof(c.snapshot->'intercorrencias') = 'array'
                 THEN jsonb_array_length(c.snapshot->'intercorrencias') ELSE 0 END AS interc
       FROM cases c LEFT JOIN users cu ON cu.id = c.created_by
      ORDER BY c.created_at`
  )
  const acion = await query(
    `SELECT created_at, central, tipo, completo_at IS NOT NULL AS completo, wa_status
       FROM acionamento ORDER BY created_at`
  )
  const cases = casos.rows.map(({ events_by, checked, ...r }) => ({
    ...r,
    // events_by: só QUANDO cada horário foi marcado (registro ao vivo × depois)
    marcado_em: Object.fromEntries(Object.entries(events_by || {}).map(([k, v]) => [k, v?.at ?? null])),
    criterios: Object.entries(checked || {}).filter(([, v]) => v === true).map(([k]) => k),
  }))
  res.json({ cases, acionamentos: acion.rows })
})

app.get('/api/cases/:id', requireAuth, async (req, res) => {
  // mission_status ('ativa' | 'encerrada' | null) para o app mostrar, ao reabrir
  // um caso, se o grupo da missão já foi acionado
  const { rows } = await query(
    `SELECT c.*, m.status AS mission_status,
            coalesce(cu.full_name, cu.username) AS created_by_name,
            coalesce(uu.full_name, uu.username) AS updated_by_name
       FROM cases c LEFT JOIN mission_chat m ON m.case_id = c.id
       LEFT JOIN users cu ON cu.id = c.created_by
       LEFT JOIN users uu ON uu.id = c.updated_by
      WHERE c.id = $1`,
    [req.params.id]
  )
  if (!rows[0]) return res.status(404).json({ error: 'caso não encontrado' })
  res.json({ case: rows[0] })
})

// Estado ao vivo do caso aberto: o mínimo que várias telas precisam ver uma da
// outra durante a ocorrência. A regulação no PC, o médico no celular e o piloto
// no modo navegação olham o MESMO caso — quando alguém toca "Decolagem da
// base", tem que aparecer em todas as telas, não só no grupo do Telegram.
// Resposta enxuta de propósito: isto roda a cada 5 s por tela aberta.
app.get('/api/cases/:id/live', requireAuth, async (req, res) => {
  const { rows } = await query(
    `SELECT c.snapshot, c.updated_at, c.updated_by_client,
            uu.full_name AS updated_by_name, uu.username AS updated_by_username,
            m.status AS mission_status,
            p.updated_at AS patient_at,
            (SELECT count(*)::int FROM case_patient_conflict x
              WHERE x.case_id = c.id AND x.status = 'pendente') AS patient_conflicts
       FROM cases c
       LEFT JOIN users uu ON uu.id = c.updated_by
       LEFT JOIN mission_chat m ON m.case_id = c.id
       LEFT JOIN case_patient p ON p.case_id = c.id
      WHERE c.id = $1`,
    [req.params.id]
  )
  if (!rows[0]) return res.status(404).json({ error: 'caso não encontrado' })
  const r = rows[0]
  const base = {
    updatedAt: r.updated_at,
    updatedBy: r.updated_by_name || r.updated_by_username || null,
    updatedByClient: r.updated_by_client || null,
    // o status do grupo muda sem tocar no caso (o bot encerra a missão por
    // conta própria), então vai SEMPRE, mesmo na resposta curta
    missionStatus: r.mission_status || null,
    // Quando a ficha do paciente mudou pela última vez — só o carimbo, nunca o
    // conteúdo: PII não entra num poll que roda a cada 5 s por tela aberta. A
    // tela rebusca /patient só quando este valor anda. Vai no `base` pelo mesmo
    // motivo que missionStatus: a ficha muda sem tocar em cases.updated_at, e
    // na resposta curta ela ficaria invisível para sempre.
    patientAt: r.patient_at || null,
    // divergências de ficha esperando decisão: só a CONTAGEM, pelo mesmo motivo
    patientConflicts: r.patient_conflicts || 0,
  }
  // nada mudou desde a última consulta desta tela: responde curto. Numa
  // ocorrência de 40 min são ~480 consultas por tela aberta, e a esmagadora
  // maioria não tem novidade nenhuma para contar.
  if (req.query.since && String(r.updated_at.toISOString()) === String(req.query.since)) {
    return res.json({ ...base, unchanged: true })
  }
  res.json({ ...base, snapshot: r.snapshot || {} })
})

// Gravação POR CAMPO da tela ao vivo.
//
// O PUT grava o snapshot inteiro: com duas pessoas na mesma ocorrência, quem
// gravasse por último apagava o que a outra tinha acabado de escrever — a
// médica escreve a observação, o regulador troca o destino 1 s depois, e a
// observação some. Aqui cada tela manda só os campos que ELA mudou, e o merge
// é do servidor, com a linha travada para dois PATCH simultâneos não se
// perderem. Mesma ideia do POST /events, que já grava um marco de cada vez.
app.patch('/api/cases/:id/live', requireAuth, async (req, res) => {
  const fields = req.body?.fields
  if (!fields || typeof fields !== 'object' || Array.isArray(fields))
    return res.status(400).json({ error: 'campos obrigatórios' })
  // os marcos têm caminho próprio (POST /events), que é quem avisa o grupo
  delete fields.events
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const cur = await client.query('SELECT snapshot, case_ref FROM cases WHERE id = $1 FOR UPDATE', [req.params.id])
    if (!cur.rows[0]) { await client.query('ROLLBACK'); return res.status(404).json({ error: 'caso não encontrado' }) }
    const merged = { ...(cur.rows[0].snapshot || {}), ...fields }
    const p = promote(merged)
    const { rows } = await client.query(
      `UPDATE cases SET
         case_ref=$2, updated_by=$3, updated_at=now(), scene_label=$4, scene_lat=$5, scene_lon=$6,
         score_total=$7, score_band=$8, recommendation=$9, hospital_name=$10,
         air_total_min=$11, ground_total_min=$12, delta_min=$13, gates_ok=$14, notes=$15,
         snapshot=$16, updated_by_client=$17
       WHERE id=$1 RETURNING updated_at`,
      [req.params.id, p.case_ref, req.user.id, p.scene_label, p.scene_lat, p.scene_lon,
       p.score_total, p.score_band, p.recommendation, p.hospital_name,
       p.air_total_min, p.ground_total_min, p.delta_min, p.gates_ok, p.notes, merged,
       typeof req.body?.clientId === 'string' ? req.body.clientId.slice(0, 40) : null]
    )
    // auditoria coalescida: a tela grava sozinha o tempo todo e uma linha por
    // gravação afogaria o rastro de quem fez o quê
    const recente = await client.query(
      `SELECT 1 FROM case_audit
        WHERE case_id = $1 AND user_id = $2 AND at > now() - interval '5 minutes' LIMIT 1`,
      [req.params.id, req.user.id]
    )
    if (!recente.rows[0]) {
      await client.query(
        'INSERT INTO case_audit (case_id, user_id, action, case_ref) VALUES ($1,$2,$3,$4)',
        [req.params.id, req.user.id, 'autosave', p.case_ref]
      )
    }
    await client.query('COMMIT')
    res.json({ ok: true, updated_at: rows[0].updated_at })
  } catch (e) {
    await client.query('ROLLBACK')
    console.error('patch case:', e)
    res.status(500).json({ error: 'erro ao gravar alteração' })
  } finally {
    client.release()
  }
})

// Autoria de cada horário marcado — vai para o documento impresso ("Acionamento
// autorizado 21:25 · por Fulano"). Falha aqui não derruba a gravação do horário.
async function autorMarcos(caseId, ids, user) {
  if (!ids.length) return
  const quem = { uid: user.id, by: user.full_name || user.username, at: Date.now() }
  await query(
    `UPDATE cases SET events_by = coalesce(events_by, '{}'::jsonb) || $2::jsonb WHERE id = $1`,
    [caseId, JSON.stringify(Object.fromEntries(ids.map((id) => [id, quem])))]
  ).catch((e) => console.error('autoria dos marcos:', e.message))
}

app.post('/api/cases', requireAuth, async (req, res) => {
  const snapshot = req.body?.snapshot
  if (!snapshot || typeof snapshot !== 'object')
    return res.status(400).json({ error: 'snapshot obrigatório' })
  // opId: caso criado sem rede é reenviado até ter resposta — o mesmo opId
  // devolve o caso que já existe em vez de criar outro
  const opId = typeof req.body?.opId === 'string' && req.body.opId ? req.body.opId.slice(0, 80) : null
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    if (opId) {
      const ja = await client.query('SELECT id, created_at, case_ref FROM cases WHERE client_op_id = $1', [opId])
      if (ja.rows[0]) {
        await client.query('ROLLBACK')
        return res.json({ ...ja.rows[0], duplicate: true })
      }
    }
    if (!snapshot.id) snapshot.id = await nextCaseRef(client)
    const p = promote(snapshot)
    const { rows } = await client.query(
      `INSERT INTO cases
         (case_ref, created_by, updated_by, scene_label, scene_lat, scene_lon,
          score_total, score_band, recommendation, hospital_name,
          air_total_min, ground_total_min, delta_min, gates_ok, notes, snapshot,
          updated_by_client, client_op_id)
       VALUES ($1,$2,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)
       RETURNING id, created_at`,
      [p.case_ref, req.user.id, p.scene_label, p.scene_lat, p.scene_lon,
       p.score_total, p.score_band, p.recommendation, p.hospital_name,
       p.air_total_min, p.ground_total_min, p.delta_min, p.gates_ok, p.notes, snapshot,
       typeof req.body?.clientId === 'string' ? req.body.clientId.slice(0, 40) : null, opId]
    )
    await client.query(
      'INSERT INTO case_audit (case_id, user_id, action, case_ref) VALUES ($1,$2,$3,$4)',
      [rows[0].id, req.user.id, 'create', p.case_ref]
    )
    await client.query('COMMIT')
    res.status(201).json({ id: rows[0].id, created_at: rows[0].created_at, case_ref: p.case_ref })

    // caso que JÁ nasce com o acionamento autorizado: o médico marcou o marco
    // antes de salvar (com o caso ainda só local, o marco não vai ao servidor).
    // Sem isto o grupo ficaria mudo de novo, por outra porta.
    const marcados = Object.entries(snapshot.events || {})
      .filter(([, ts]) => ts)
      .map(([id, ts]) => ({ id, ts, edited: false }))
    await autorMarcos(rows[0].id, marcados.map((m) => m.id), req.user)
    if (marcados.some((m) => m.id === 'decisao')) {
      echoMilestones(rows[0].id, marcados, req.user)
        .catch((e) => console.error('bot acionamento na criação:', e.message))
    }
  } catch (e) {
    await client.query('ROLLBACK')
    console.error('create case:', e)
    res.status(500).json({ error: 'erro ao salvar caso' })
  } finally {
    client.release()
  }
})

app.put('/api/cases/:id', requireAuth, async (req, res) => {
  const snapshot = req.body?.snapshot
  if (!snapshot || typeof snapshot !== 'object')
    return res.status(400).json({ error: 'snapshot obrigatório' })
  const p = promote(snapshot)
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    // eventos anteriores: o bot ecoa no grupo só os horários novos/ajustados
    const prev = await client.query(`SELECT snapshot->'events' AS events FROM cases WHERE id = $1`, [req.params.id])
    const { rows } = await client.query(
      `UPDATE cases SET
         case_ref=$2, updated_by=$3, updated_at=now(), scene_label=$4, scene_lat=$5, scene_lon=$6,
         score_total=$7, score_band=$8, recommendation=$9, hospital_name=$10,
         air_total_min=$11, ground_total_min=$12, delta_min=$13, gates_ok=$14, notes=$15, snapshot=$16,
         updated_by_client=$17
       WHERE id=$1 RETURNING id, updated_at`,
      [req.params.id, p.case_ref, req.user.id, p.scene_label, p.scene_lat, p.scene_lon,
       p.score_total, p.score_band, p.recommendation, p.hospital_name,
       p.air_total_min, p.ground_total_min, p.delta_min, p.gates_ok, p.notes, snapshot,
       typeof req.body?.clientId === 'string' ? req.body.clientId.slice(0, 40) : null]
    )
    if (!rows[0]) { await client.query('ROLLBACK'); return res.status(404).json({ error: 'caso não encontrado' }) }
    await client.query(
      'INSERT INTO case_audit (case_id, user_id, action, case_ref) VALUES ($1,$2,$3,$4)',
      [req.params.id, req.user.id, 'update', p.case_ref]
    )
    await client.query('COMMIT')
    res.json({ id: rows[0].id, updated_at: rows[0].updated_at })

    // fora da transação e sem bloquear a resposta
    const before = prev.rows[0]?.events || {}
    const after = snapshot.events || {}
    const changed = Object.entries(after)
      .filter(([id, ts]) => ts && before[id] !== ts)
      .map(([id, ts]) => ({ id, ts, edited: before[id] != null }))
    // mesma regra do POST /events: se o 'decisao' chega por aqui (marcado sem
    // sinal e sincronizado no "Atualizar caso"), ele também aciona o grupo
    await autorMarcos(req.params.id, changed.map((m) => m.id), req.user)
    if (changed.length) {
      echoMilestones(req.params.id, changed, req.user)
        .catch((e) => console.error('bot milestones:', e.message))
    }
  } catch (e) {
    await client.query('ROLLBACK')
    console.error('update case:', e)
    res.status(500).json({ error: 'erro ao atualizar caso' })
  } finally {
    client.release()
  }
})

app.delete('/api/cases/:id', requireAuth, async (req, res) => {
  const { rows } = await query('SELECT case_ref FROM cases WHERE id = $1', [req.params.id])
  if (!rows[0]) return res.status(404).json({ error: 'caso não encontrado' })
  await query('DELETE FROM cases WHERE id = $1', [req.params.id])
  await query(
    'INSERT INTO case_audit (case_id, user_id, action, case_ref) VALUES ($1,$2,$3,$4)',
    [req.params.id, req.user.id, 'delete', rows[0].case_ref]
  )
  res.json({ ok: true })
})

// ---------- ficha do paciente (prontuário) ----------
//
// DADO IDENTIFICÁVEL. Fica fora do snapshot de propósito (ver comentário da
// tabela case_patient em db/schema.sql) e por isso tem caminho próprio: a PII
// só trafega em quem pede explicitamente por ela, nunca no poll de 5 s nem no
// briefing do bot.
//
// Todo acesso — leitura inclusive — vai para a auditoria, coalescido por
// usuário a cada 5 min. Sem coalescer, o rebusque da tela ao vivo afogaria a
// tabela e o rastro de quem leu o quê ficaria ilegível de tão grande.
async function auditaFicha(client, caseId, userId, action) {
  const recente = await client.query(
    `SELECT 1 FROM case_audit
      WHERE case_id = $1 AND user_id = $2 AND action = $3
        AND at > now() - interval '5 minutes' LIMIT 1`,
    [caseId, userId, action]
  )
  if (recente.rows[0]) return
  const ref = await client.query('SELECT case_ref FROM cases WHERE id = $1', [caseId])
  await client.query(
    'INSERT INTO case_audit (case_id, user_id, action, case_ref) VALUES ($1,$2,$3,$4)',
    [caseId, userId, action, ref.rows[0]?.case_ref || null]
  )
}

app.get('/api/cases/:id/patient', requireAuth, async (req, res) => {
  const client = await pool.connect()
  try {
    const { rows } = await client.query(
      `SELECT p.data, p.updated_at, p.updated_by_client, p.version,
              uu.full_name AS updated_by_name, uu.username AS updated_by_username
         FROM case_patient p
         LEFT JOIN users uu ON uu.id = p.updated_by
        WHERE p.case_id = $1`,
      [req.params.id]
    )
    const r = rows[0]
    // caso sem ficha ainda não é erro: é ficha em branco
    if (r) await auditaFicha(client, req.params.id, req.user.id, 'patient_read')
    res.json({
      patient: r?.data || null,
      updatedAt: r?.updated_at || null,
      updatedBy: r?.updated_by_name || r?.updated_by_username || null,
      updatedByClient: r?.updated_by_client || null,
      version: r?.version ?? 0,
    })
  } catch (e) {
    console.error('get patient:', e.message)
    res.status(500).json({ error: 'erro ao ler a ficha' })
  } finally {
    client.release()
  }
})

// Gravação POR CAMPO, pelo mesmo motivo do PATCH /cases/:id/live: o médico
// escreve a hipótese no celular enquanto a regulação preenche os vitais no PC.
// Quem mandasse a ficha inteira apagaria o campo que o outro acabou de digitar.
// Aceita dois formatos:
//   { fields }                               cliente antigo: o que vem, entra
//   { changes, base, baseVersion, opId, clientTs }   caixa de saída offline:
//       fusão de três pontas por campo (src/patient-merge.js). Campo que o
//       aparelho e o servidor mudaram para valores diferentes NÃO é aplicado e
//       vira linha em case_patient_conflict, para um usuário escolher depois.
app.patch('/api/cases/:id/patient', requireAuth, async (req, res) => {
  const b = req.body || {}
  const fields = b.changes ?? b.fields
  if (!fields || typeof fields !== 'object' || Array.isArray(fields))
    return res.status(400).json({ error: 'campos obrigatórios' })
  const limpos = sanitizePatient(fields)
  if (!Object.keys(limpos).length)
    return res.status(400).json({ error: 'nenhum campo de ficha reconhecido' })
  const base = b.base && typeof b.base === 'object' && !Array.isArray(b.base) ? sanitizePatient(b.base) : null
  const baseVersion = Number.isInteger(b.baseVersion) && b.baseVersion >= 0 ? b.baseVersion : null
  const opId = typeof b.opId === 'string' && b.opId ? b.opId.slice(0, 80) : null
  const cts = Number(b.clientTs)
  const clientTs = Number.isFinite(cts) && cts > 0 ? new Date(cts) : null
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const existe = await client.query('SELECT 1 FROM cases WHERE id = $1', [req.params.id])
    if (!existe.rows[0]) { await client.query('ROLLBACK'); return res.status(404).json({ error: 'caso não encontrado' }) }
    // trava a linha da ficha (ou cria vazia, versão 0) antes de mesclar, para
    // dois PATCH simultâneos não se perderem
    await client.query(
      `INSERT INTO case_patient (case_id, data, version) VALUES ($1, '{}'::jsonb, 0)
       ON CONFLICT (case_id) DO NOTHING`,
      [req.params.id]
    )
    const cur = await client.query(
      'SELECT data, version, updated_at, updated_by FROM case_patient WHERE case_id = $1 FOR UPDATE', [req.params.id]
    )
    const atual = cur.rows[0]
    // estado dos campos enviados como ficou no servidor: o aparelho adota isto
    // como nova base (e passa a mostrar o valor do servidor no campo em disputa)
    const eco = (data) => Object.fromEntries(Object.keys(limpos).map((k) => [k, data[k] ?? '']))
    const pendentes = async () => (await client.query(
      `SELECT count(*)::int AS n FROM case_patient_conflict WHERE case_id = $1 AND status = 'pendente'`,
      [req.params.id]
    )).rows[0].n

    // reenvio de um envio já processado (a resposta se perdeu no caminho)
    if (opId) {
      const novoOp = await client.query(
        'INSERT INTO case_patient_op (op_id, case_id) VALUES ($1, $2) ON CONFLICT (op_id) DO NOTHING RETURNING op_id',
        [opId, req.params.id]
      )
      if (!novoOp.rows[0]) {
        const n = await pendentes()
        await client.query('COMMIT')
        return res.json({
          ok: true, duplicate: true, updatedAt: atual.updated_at, version: atual.version,
          fields: eco(atual.data || {}), conflicts: [], pendingConflicts: n,
        })
      }
    }

    const m = mergePatient({ server: atual.data || {}, serverVersion: atual.version, base, baseVersion, changes: limpos })
    let updatedAt = atual.updated_at
    let version = atual.version
    if (m.applied.length || atual.version === 0) {
      const { rows } = await client.query(
        `UPDATE case_patient
            SET data = $2, updated_at = now(), updated_by = $3, updated_by_client = $4, version = version + 1
          WHERE case_id = $1 RETURNING updated_at, version`,
        [req.params.id, m.data, req.user.id,
         typeof b.clientId === 'string' ? b.clientId.slice(0, 40) : null]
      )
      updatedAt = rows[0].updated_at
      version = rows[0].version
      await auditaFicha(client, req.params.id, req.user.id, 'patient_write')
    }
    for (const c of m.conflicts) {
      await client.query(
        `INSERT INTO case_patient_conflict
           (case_id, field, server_value, client_value, base_value,
            server_user_id, server_at, client_user_id, client_ts, op_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
        [req.params.id, c.field, c.server_value, c.client_value, c.base_value,
         atual.updated_by, atual.updated_at, req.user.id, clientTs, opId]
      )
    }
    if (m.conflicts.length) {
      const ref = await client.query('SELECT case_ref FROM cases WHERE id = $1', [req.params.id])
      await client.query(
        'INSERT INTO case_audit (case_id, user_id, action, case_ref) VALUES ($1,$2,$3,$4)',
        [req.params.id, req.user.id, 'patient_conflict', ref.rows[0]?.case_ref || null]
      )
    }
    const n = await pendentes()
    await client.query('COMMIT')
    res.json({
      ok: true, updatedAt, version, fields: eco(m.data),
      conflicts: m.conflicts.map((c) => c.field), pendingConflicts: n,
    })
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {})
    // só a mensagem: o objeto de erro do pg pode carregar valores da ficha
    console.error('patch patient:', e.message)
    res.status(500).json({ error: 'erro ao gravar a ficha' })
  } finally {
    client.release()
  }
})

// Divergências pendentes da ficha. PII: mesma fronteira e mesma auditoria da
// leitura da ficha. "Valor do servidor" é o que está na ficha AGORA (o campo
// pode ter andado depois que a divergência foi registrada).
app.get('/api/cases/:id/patient/conflicts', requireAuth, async (req, res) => {
  const client = await pool.connect()
  try {
    const { rows } = await client.query(
      `SELECT x.id, x.field, coalesce(p.data->>x.field, '') AS server_value,
              x.client_value, x.base_value, x.client_ts, x.created_at,
              coalesce(pu.full_name, pu.username, su.full_name, su.username) AS server_by,
              coalesce(p.updated_at, x.server_at) AS server_at,
              coalesce(cu.full_name, cu.username) AS client_by
         FROM case_patient_conflict x
         LEFT JOIN case_patient p ON p.case_id = x.case_id
         LEFT JOIN users pu ON pu.id = p.updated_by
         LEFT JOIN users su ON su.id = x.server_user_id
         LEFT JOIN users cu ON cu.id = x.client_user_id
        WHERE x.case_id = $1 AND x.status = 'pendente'
        ORDER BY x.id`,
      [req.params.id]
    )
    if (rows.length) await auditaFicha(client, req.params.id, req.user.id, 'patient_read')
    res.json({
      conflicts: rows.map((r) => ({
        id: Number(r.id), field: r.field,
        serverValue: r.server_value, serverBy: r.server_by || null, serverAt: r.server_at,
        clientValue: r.client_value, clientBy: r.client_by || null, clientAt: r.client_ts || r.created_at,
        baseValue: r.base_value,
      })),
    })
  } catch (e) {
    console.error('list conflicts:', e.message)
    res.status(500).json({ error: 'erro ao ler as divergências' })
  } finally {
    client.release()
  }
})

// Resolve uma divergência: { chosen: 'server' | 'client' }. 'client' grava o
// valor do aparelho na ficha; 'server' mantém o que está lá. A escolha fica na
// própria linha (quem, quando, qual) e na trilha do caso — sem coalescer.
app.post('/api/cases/:id/patient/conflicts/:cid/resolve', requireAuth, async (req, res) => {
  const chosen = req.body?.chosen
  if (chosen !== 'server' && chosen !== 'client')
    return res.status(400).json({ error: 'escolha inválida' })
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    await client.query('SELECT 1 FROM case_patient WHERE case_id = $1 FOR UPDATE', [req.params.id])
    const { rows } = await client.query(
      `SELECT id, field, client_value, status FROM case_patient_conflict
        WHERE id = $1 AND case_id = $2 FOR UPDATE`,
      [req.params.cid, req.params.id]
    )
    const c = rows[0]
    if (!c) { await client.query('ROLLBACK'); return res.status(404).json({ error: 'divergência não encontrada' }) }
    if (c.status !== 'pendente') { await client.query('ROLLBACK'); return res.status(409).json({ error: 'divergência já resolvida' }) }
    if (chosen === 'client' && PATIENT_KEYS.includes(c.field)) {
      await client.query(
        `UPDATE case_patient
            SET data = jsonb_set(data, ARRAY[$2::text], to_jsonb($3::text), true),
                updated_at = now(), updated_by = $4, updated_by_client = NULL, version = version + 1
          WHERE case_id = $1`,
        [req.params.id, c.field, c.client_value, req.user.id]
      )
    }
    await client.query(
      `UPDATE case_patient_conflict
          SET status = 'resolvido', chosen = $2, resolved_by = $3, resolved_at = now()
        WHERE id = $1`,
      [c.id, chosen, req.user.id]
    )
    const ref = await client.query('SELECT case_ref FROM cases WHERE id = $1', [req.params.id])
    await client.query(
      'INSERT INTO case_audit (case_id, user_id, action, case_ref) VALUES ($1,$2,$3,$4)',
      [req.params.id, req.user.id, 'patient_conflict_resolve', ref.rows[0]?.case_ref || null]
    )
    const n = await client.query(
      `SELECT count(*)::int AS n FROM case_patient_conflict WHERE case_id = $1 AND status = 'pendente'`,
      [req.params.id]
    )
    await client.query('COMMIT')
    res.json({ ok: true, pendingConflicts: n.rows[0].n })
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {})
    console.error('resolve conflict:', e.message)
    res.status(500).json({ error: 'erro ao resolver a divergência' })
  } finally {
    client.release()
  }
})

// ---------- bot da missão ----------
// marco do acompanhamento marcado/ajustado no app: grava direto no snapshot
// do servidor e ecoa no grupo NA HORA — sem depender do "Atualizar caso"
const MILESTONE_IDS = new Set(MILESTONES.map((m) => m.id))
app.post('/api/cases/:id/events', requireAuth, async (req, res) => {
  const { event, ts } = req.body || {}
  const nota = str(req.body?.nota, 300)   // motivo do cancelamento, para o aviso no grupo
  const t = Number(ts)
  if (!MILESTONE_IDS.has(event)) return res.status(400).json({ error: 'marco inválido' })
  if (!Number.isFinite(t) || t <= 0) return res.status(400).json({ error: 'horário inválido' })
  try {
    const prev = await query(
      `SELECT case_ref, snapshot->'events'->>$2 AS old_ts FROM cases WHERE id = $1`,
      [req.params.id, event]
    )
    if (!prev.rows[0]) return res.status(404).json({ error: 'caso não encontrado' })
    const old = prev.rows[0].old_ts != null ? Number(prev.rows[0].old_ts) : null
    if (old === t) return res.json({ ok: true, unchanged: true })
    await query(
      `UPDATE cases SET
         snapshot = jsonb_set(
           jsonb_set(snapshot, '{events}', coalesce(snapshot->'events', '{}'::jsonb), true),
           ARRAY['events', $2::text], to_jsonb($3::bigint), true),
         updated_at = now(), updated_by = $4
       WHERE id = $1`,
      [req.params.id, event, t, req.user.id]
    )
    await query(
      'INSERT INTO case_audit (case_id, user_id, action, case_ref) VALUES ($1,$2,$3,$4)',
      [req.params.id, req.user.id, 'update', prev.rows[0].case_ref]
    )
    await autorMarcos(req.params.id, [event], req.user)
    // o horário JÁ está gravado: uma falha do Telegram daqui em diante não pode
    // virar 500 (o cliente reenfileiraria e o marco piscaria como não salvo).
    // Vira aviso na resposta, para o médico ver que o grupo não foi acionado.
    let mission = null
    let missionError = null
    try {
      mission = await echoMilestones(req.params.id, [{ id: event, ts: t, edited: old != null }], req.user, nota)
    } catch (e) {
      console.error('bot milestone:', e.message)
      if (event === 'decisao') { mission = 'erro'; missionError = e.message }
    }
    res.json({ ok: true, mission, missionError })
  } catch (e) {
    console.error('save event:', e)
    res.status(500).json({ error: 'erro ao registrar horário' })
  }
})

// aciona o grupo: briefing + preparação do encontro + cobrança da passagem
app.post('/api/cases/:id/notify', requireAuth, async (req, res) => {
  const { rows } = await query('SELECT id, snapshot FROM cases WHERE id = $1', [req.params.id])
  if (!rows[0]) return res.status(404).json({ error: 'caso não encontrado' })
  try {
    await notifyMission(rows[0], rows[0].snapshot || {}, req.user)
    res.json({ ok: true })
  } catch (e) {
    console.error('notify mission:', e.message)
    res.status(409).json({ error: e.message })
  }
})

// ---------- pontos de pouso da comunidade ----------
// qualquer usuário logado sugere; admin valida ('aprovado') ou rejeita.
// rejeitados só aparecem para o admin e para o próprio autor.
app.get('/api/community-lz', requireAuth, async (req, res) => {
  const { rows } = await query(
    `SELECT z.id, z.name, z.description, z.municipio, z.lat, z.lon, z.status,
            z.created_at, z.created_by, z.reviewed_at, z.review_note,
            cu.username AS created_by_username, cu.full_name AS created_by_name,
            ru.username AS reviewed_by_username, ru.full_name AS reviewed_by_name,
            -- contagem + capa numa passada só: o mapa mostra o selo de "tem foto"
            -- sem uma requisição por ponto
            (SELECT count(*)::int FROM lz_photo p WHERE p.point_ref = 'com/' || z.id) AS photo_count
       FROM community_lz z
       LEFT JOIN users cu ON cu.id = z.created_by
       LEFT JOIN users ru ON ru.id = z.reviewed_by
      WHERE z.status <> 'rejeitado' OR z.created_by = $1 OR $2
      ORDER BY (z.status = 'pendente') DESC, z.created_at DESC`,
    [req.user.id, req.user.role === 'admin']
  )
  res.json({ points: rows })
})

app.post('/api/community-lz', requireAuth, async (req, res) => {
  const { name, lat, lon, municipio, description } = req.body || {}
  const la = Number(lat), lo = Number(lon)
  if (!name || !String(name).trim()) return res.status(400).json({ error: 'nome do local é obrigatório' })
  if (!Number.isFinite(la) || !Number.isFinite(lo) || Math.abs(la) > 90 || Math.abs(lo) > 180)
    return res.status(400).json({ error: 'coordenadas inválidas' })
  try {
    const { rows } = await query(
      `INSERT INTO community_lz (name, description, municipio, lat, lon, created_by)
       VALUES ($1,$2,$3,$4,$5,$6) RETURNING id, created_at`,
      [String(name).trim().slice(0, 120), description ? String(description).slice(0, 500) : null,
       municipio ? String(municipio).trim().slice(0, 80) : null, la, lo, req.user.id]
    )
    res.status(201).json({ id: rows[0].id, created_at: rows[0].created_at })
  } catch (e) {
    console.error('create community-lz:', e)
    res.status(500).json({ error: 'erro ao registrar sugestão' })
  }
})

// validação/rejeição e ajuste fino (nome/coordenadas) — admin ou gestor
app.patch('/api/community-lz/:id', requireStaff, async (req, res) => {
  const { status, review_note, name, description, municipio, lat, lon } = req.body || {}
  const sets = [], vals = []
  const add = (col, v) => { vals.push(v); sets.push(`${col} = $${vals.length}`) }
  if (status !== undefined) {
    if (!['pendente', 'aprovado', 'rejeitado'].includes(status))
      return res.status(400).json({ error: 'status inválido' })
    add('status', status)
    add('reviewed_by', req.user.id)
    sets.push('reviewed_at = now()')
  }
  if (review_note !== undefined) add('review_note', review_note ? String(review_note).slice(0, 500) : null)
  if (name !== undefined) {
    if (!String(name).trim()) return res.status(400).json({ error: 'nome do local é obrigatório' })
    add('name', String(name).trim().slice(0, 120))
  }
  if (description !== undefined) add('description', description ? String(description).slice(0, 500) : null)
  if (municipio !== undefined) add('municipio', municipio ? String(municipio).trim().slice(0, 80) : null)
  if (lat !== undefined || lon !== undefined) {
    const la = Number(lat), lo = Number(lon)
    if (!Number.isFinite(la) || !Number.isFinite(lo) || Math.abs(la) > 90 || Math.abs(lo) > 180)
      return res.status(400).json({ error: 'coordenadas inválidas' })
    add('lat', la); add('lon', lo)
  }
  if (!sets.length) return res.status(400).json({ error: 'nada para atualizar' })
  vals.push(req.params.id)
  const { rows } = await query(
    `UPDATE community_lz SET ${sets.join(', ')} WHERE id = $${vals.length}
     RETURNING id, status`, vals
  )
  if (!rows[0]) return res.status(404).json({ error: 'ponto não encontrado' })
  res.json({ point: rows[0] })
})

// autor exclui a própria sugestão enquanto pendente; admin exclui qualquer uma
app.delete('/api/community-lz/:id', requireAuth, async (req, res) => {
  const { rows } = await query('SELECT created_by, status FROM community_lz WHERE id = $1', [req.params.id])
  if (!rows[0]) return res.status(404).json({ error: 'ponto não encontrado' })
  const own = rows[0].created_by === req.user.id
  if (!isStaff(req.user) && !(own && rows[0].status === 'pendente'))
    return res.status(403).json({ error: 'apenas o admin (ou o autor, enquanto pendente) pode excluir' })
  await query('DELETE FROM community_lz WHERE id = $1', [req.params.id])
  res.json({ ok: true })
})

// ---------- fotos dos pontos de pouso ----------
// "como o local é": quem já pousou fotografa o ponto e anexa; quem for pousar
// depois vê o terreno antes de chegar. Vale para QUALQUER ponto de pouso do
// mapa — heliponto ANAC, hospital, heliponto de apoio, ponto da comunidade ou
// área do OSM — identificado pelo mesmo `ref` que o app usa nos candidatos a
// LZ ('cat/SBSV', 'hosp/hge', 'pad/iml', 'com/12', 'way/123').
// Qualquer usuário logado anexa (é o conhecimento da equipe que interessa);
// apagar, só quem enviou ou o admin. A imagem já chega reduzida do navegador.
const PHOTO_MIMES = new Set(['image/jpeg', 'image/webp', 'image/png'])
const MAX_PHOTO_BYTES = 2 * 1024 * 1024
const MAX_PHOTOS_PER_LZ = 12
const REF_RE = /^[a-z]+\/[A-Za-z0-9_.-]{1,64}$/

// data URL -> {mime, buf}; rejeita qualquer coisa fora do formato esperado
const decodeDataUrl = (s) => {
  const m = /^data:([\w/+.-]+);base64,([A-Za-z0-9+/=\s]+)$/.exec(String(s || ''))
  if (!m || !PHOTO_MIMES.has(m[1])) return null
  const buf = Buffer.from(m[2], 'base64')
  return buf.length ? { mime: m[1], buf } : null
}

// 'com/12' -> 12 (as únicas fotos com linha no banco, para o CASCADE valer)
const communityIdOf = (ref) => {
  const m = /^com\/(\d{1,18})$/.exec(ref)
  return m ? Number(m[1]) : null
}

// quantas fotos cada ponto tem — uma chamada só alimenta o selo de câmera de
// todos os marcadores do mapa (senão seria uma requisição por heliponto)
app.get('/api/lz-photos/counts', requireAuth, async (_req, res) => {
  const { rows } = await query(
    `SELECT point_ref AS ref, count(*)::int AS n FROM lz_photo
      WHERE point_ref IS NOT NULL GROUP BY point_ref`
  )
  res.json({ counts: Object.fromEntries(rows.map((r) => [r.ref, r.n])) })
})

app.get('/api/lz-photos', requireAuth, async (req, res) => {
  const ref = String(req.query.ref || '')
  if (!REF_RE.test(ref)) return res.status(400).json({ error: 'ponto inválido' })
  const { rows } = await query(
    `SELECT p.id, p.mime, p.size_bytes, p.width, p.height, p.caption,
            p.taken_at, p.created_at, p.created_by,
            u.username AS created_by_username, u.full_name AS created_by_name
       FROM lz_photo p
       LEFT JOIN users u ON u.id = p.created_by
      WHERE p.point_ref = $1
      ORDER BY p.created_at`,
    [ref]
  )
  res.json({ photos: rows })
})

// bytes da imagem. O <img> manda o cookie de sessão sozinho (mesma origem);
// o conteúdo nunca muda, então pode ficar em cache privado por bastante tempo.
app.get('/api/lz-photos/:pid', requireAuth, async (req, res) => {
  const { rows } = await query('SELECT mime, bytes FROM lz_photo WHERE id = $1', [req.params.pid])
  if (!rows[0]) return res.status(404).json({ error: 'foto não encontrada' })
  res.set('Content-Type', rows[0].mime)
  res.set('Cache-Control', 'private, max-age=604800, immutable')
  res.send(rows[0].bytes)
})

app.post('/api/lz-photos', requireAuth, async (req, res) => {
  const { ref, name, dataUrl, caption, width, height, takenAt } = req.body || {}
  if (!REF_RE.test(String(ref || ''))) return res.status(400).json({ error: 'ponto inválido' })
  const img = decodeDataUrl(dataUrl)
  if (!img) return res.status(400).json({ error: 'imagem inválida — envie JPEG, WebP ou PNG' })
  if (img.buf.length > MAX_PHOTO_BYTES) return res.status(413).json({ error: 'imagem muito grande' })
  try {
    // ponto da comunidade precisa existir; catálogo/OSM não moram no banco
    const lzId = communityIdOf(ref)
    if (lzId != null) {
      const lz = await query('SELECT id FROM community_lz WHERE id = $1', [lzId])
      if (!lz.rows[0]) return res.status(404).json({ error: 'ponto não encontrado' })
    }
    const n = await query('SELECT count(*)::int AS n FROM lz_photo WHERE point_ref = $1', [ref])
    if (n.rows[0].n >= MAX_PHOTOS_PER_LZ)
      return res.status(409).json({ error: `limite de ${MAX_PHOTOS_PER_LZ} fotos por ponto` })
    const int = (v) => (Number.isFinite(Number(v)) ? Math.trunc(Number(v)) : null)
    const when = takenAt && Number.isFinite(Number(takenAt)) ? new Date(Number(takenAt)) : null
    const { rows } = await query(
      `INSERT INTO lz_photo (point_ref, point_name, lz_id, mime, bytes, size_bytes,
                             width, height, caption, taken_at, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id, created_at`,
      [ref, name ? String(name).slice(0, 120) : null, lzId, img.mime, img.buf, img.buf.length,
       int(width), int(height), caption ? String(caption).slice(0, 200) : null, when, req.user.id]
    )
    res.status(201).json({ id: rows[0].id, created_at: rows[0].created_at })
  } catch (e) {
    console.error('upload lz photo:', e)
    res.status(500).json({ error: 'erro ao salvar foto' })
  }
})

app.delete('/api/lz-photos/:pid', requireAuth, async (req, res) => {
  const { rows } = await query('SELECT created_by FROM lz_photo WHERE id = $1', [req.params.pid])
  if (!rows[0]) return res.status(404).json({ error: 'foto não encontrada' })
  if (!isStaff(req.user) && rows[0].created_by !== req.user.id)
    return res.status(403).json({ error: 'apenas quem enviou (ou o admin) pode excluir a foto' })
  await query('DELETE FROM lz_photo WHERE id = $1', [req.params.pid])
  res.json({ ok: true })
})

// ---------- rastreamento da aeronave ----------
// o modo navegação do piloto reporta; qualquer autenticado consulta.
app.post('/api/aircraft/position', requireAuth, async (req, res) => {
  const { lat, lon, gsKmh, track, accM } = req.body || {}
  const la = Number(lat), lo = Number(lon)
  if (!Number.isFinite(la) || !Number.isFinite(lo) || Math.abs(la) > 90 || Math.abs(lo) > 180)
    return res.status(400).json({ error: 'coordenadas inválidas' })
  const num = (v) => (v == null || !Number.isFinite(Number(v)) ? null : Number(v))
  try {
    await query(
      `INSERT INTO aircraft_position (aircraft_id, lat, lon, gs_kmh, track, acc_m, reported_by, reported_at)
       VALUES ('goa', $1, $2, $3, $4, $5, $6, now())
       ON CONFLICT (aircraft_id) DO UPDATE SET
         lat = EXCLUDED.lat, lon = EXCLUDED.lon, gs_kmh = EXCLUDED.gs_kmh,
         track = EXCLUDED.track, acc_m = EXCLUDED.acc_m,
         reported_by = EXCLUDED.reported_by, reported_at = now()`,
      [la, lo, num(gsKmh), num(track), num(accM), req.user.id]
    )
    res.json({ ok: true })
  } catch (e) {
    console.error('report aircraft:', e)
    res.status(500).json({ error: 'erro ao registrar posição' })
  }
})

app.get('/api/aircraft/position', allowService, async (_req, res) => {
  const { rows } = await query(
    `SELECT a.lat, a.lon, a.gs_kmh, a.track, a.acc_m, a.reported_at,
            u.username AS reported_by_username, u.full_name AS reported_by_name
       FROM aircraft_position a
       LEFT JOIN users u ON u.id = a.reported_by
      WHERE a.aircraft_id = 'goa'`
  )
  res.json({ position: rows[0] || null })
})

// ---------- IA: sugestão de critérios a partir da história ----------
// Cada chamada custa dinheiro e uma ocorrência precisa de uma ou duas: limite
// conservador por usuário e no total, para clique nervoso não virar conta.
const rlIa = { byUser: new Map(), global: [] }
const IA_USER_MAX = 3, IA_USER_WINDOW_MS = 5 * 60_000      // 3 por usuário a cada 5 min
const IA_USER_HORA_MAX = 10                                // e 10 por usuário por hora
const IA_GLOBAL_MAX = 30, IA_GLOBAL_WINDOW_MS = 60 * 60_000 // 30 no total por hora
function rateLimitIa(req, res, next) {
  const now = Date.now()
  const k = req.user.id
  const hits = (rlIa.byUser.get(k) || []).filter((t) => now - t < IA_GLOBAL_WINDOW_MS)
  const recentes = hits.filter((t) => now - t < IA_USER_WINDOW_MS)
  rlIa.global = rlIa.global.filter((t) => now - t < IA_GLOBAL_WINDOW_MS)
  if (recentes.length >= IA_USER_MAX || hits.length >= IA_USER_HORA_MAX || rlIa.global.length >= IA_GLOBAL_MAX) {
    const esperaMs = recentes.length >= IA_USER_MAX ? IA_USER_WINDOW_MS - (now - recentes[0]) : IA_GLOBAL_WINDOW_MS - (now - (hits[0] ?? rlIa.global[0]))
    res.set('Retry-After', String(Math.ceil(esperaMs / 1000)))
    return res.status(429).json({ error: `limite de sugestões atingido — tente de novo em ${Math.ceil(esperaMs / 60000)} min` })
  }
  hits.push(now); rlIa.byUser.set(k, hits); rlIa.global.push(now)
  next()
}
app.get('/api/ia/status', requireAuth, (_req, res) => res.json({ disponivel: iaDisponivel() }))
app.post('/api/ia/criterios', requireAuth, rateLimitIa, async (req, res) => {
  const historia = String(req.body?.historia || '').trim().slice(0, 4000)
  const opcoes = Array.isArray(req.body?.opcoes) ? req.body.opcoes.slice(0, 60) : []
  if (historia.length < 15) return res.status(400).json({ error: 'história curta demais para sugerir critérios' })
  if (!opcoes.every((o) => o && typeof o.id === 'string' && typeof o.label === 'string'))
    return res.status(400).json({ error: 'opções inválidas' })
  try {
    res.json(await sugerirCriterios(historia, opcoes.map((o) => ({ id: o.id.slice(0, 40), label: o.label.slice(0, 120), grupo: o.grupo ? String(o.grupo).slice(0, 40) : null }))))
  } catch (e) {
    console.error('ia criterios:', e.status || '', e.message)
    res.status(e.status || 502).json({ error: e.status ? e.message : 'IA indisponível: ' + e.message })
  }
})

// ---------- contatos das centrais SAMU ----------
// ---------- checklist da base GOA (app checklists.mnrs.com.br) ----------
app.get('/api/checklist-goa', requireAuth, async (_req, res) => {
  try { res.json(await checklist.carregar()) }
  catch (e) { res.status(e.status || 502).json({ error: e.message }) }
})

app.post('/api/checklist-goa', requireAuth, async (req, res) => {
  const items = Array.isArray(req.body?.items) ? req.body.items : []
  const doctorName = String(req.body?.doctorName || req.user.full_name || req.user.username).trim().slice(0, 120)
  try {
    const r = await checklist.enviar({
      doctorName, items,
      doctorId: req.body?.doctorId, occupancyId: req.body?.occupancyId, shiftLabel: req.body?.shiftLabel,
    })
    res.json(r)
  } catch (e) { res.status(e.status || 502).json({ error: e.message }) }
})

const falhaChecklist = (res, e) => res.status(e.status || 502).json({ error: e.message })

app.get('/api/checklist-goa/history', requireAuth, async (_req, res) => {
  try { res.json(await checklist.historico()) } catch (e) { falhaChecklist(res, e) }
})

app.get('/api/checklist-goa/nc', requireAuth, async (_req, res) => {
  try { res.json(await checklist.inconformidades()) } catch (e) { falhaChecklist(res, e) }
})

app.get('/api/checklist-goa/nc/photo/:id', requireAuth, async (req, res) => {
  if (!/^[0-9a-f-]{36}$/i.test(req.params.id)) return res.status(404).json({ error: 'não encontrada' })
  try {
    const f = await checklist.fotoInconformidade(req.params.id)
    res.set('Content-Type', f.tipo).set('Cache-Control', 'private, max-age=86400').send(f.bytes)
  } catch (e) { falhaChecklist(res, e) }
})

app.post('/api/checklist-goa/nc', requireAuth, async (req, res) => {
  const description = String(req.body?.description || '').trim().slice(0, 500)
  const photo = String(req.body?.photo || '')
  if (description.length < 3 || !photo.startsWith('data:image/')) return res.status(400).json({ error: 'Foto e descrição são obrigatórias.' })
  const doctorName = String(req.body?.doctorName || req.user.full_name || req.user.username).trim().slice(0, 120)
  try { res.json(await checklist.enviarInconformidade({ doctorName, description, photo })) } catch (e) { falhaChecklist(res, e) }
})

// ler e cadastrar: admin, gestor e internos (acesso_portal); editar e
// excluir: só admin/gestor
const podeVerContatos = (u) => isStaff(u) || Boolean(u?.acesso_portal)
function requireContatos(req, res, next) {
  if (!req.user) return res.status(401).json({ error: 'não autenticado' })
  if (!podeVerContatos(req.user)) return res.status(403).json({ error: 'contatos restritos à coordenação e aos internos' })
  next()
}
app.get('/api/samu-contacts', requireContatos, async (_req, res) => {
  const { rows } = await query('SELECT id, samu, person, phone FROM samu_contact ORDER BY lower(samu), lower(coalesce(person, \'\'))')
  res.json({ contacts: rows })
})

const cleanContact = (b = {}) => ({
  samu: String(b.samu || '').trim().slice(0, 120),
  person: String(b.person || '').trim().slice(0, 120) || null,
  phone: String(b.phone || '').trim().slice(0, 40),
})

app.post('/api/samu-contacts', requireContatos, async (req, res) => {
  const c = cleanContact(req.body)
  if (!c.samu || !c.phone) return res.status(400).json({ error: 'SAMU e telefone são obrigatórios' })
  const { rows } = await query(
    `INSERT INTO samu_contact (samu, person, phone, created_by) VALUES ($1,$2,$3,$4)
     RETURNING id, samu, person, phone`, [c.samu, c.person, c.phone, req.user.id]
  )
  res.status(201).json({ contact: rows[0] })
})

app.put('/api/samu-contacts/:id', requireStaff, async (req, res) => {
  const c = cleanContact(req.body)
  if (!c.samu || !c.phone) return res.status(400).json({ error: 'SAMU e telefone são obrigatórios' })
  const { rows } = await query(
    `UPDATE samu_contact SET samu = $1, person = $2, phone = $3, updated_at = now()
      WHERE id = $4 RETURNING id, samu, person, phone`, [c.samu, c.person, c.phone, req.params.id]
  )
  if (!rows[0]) return res.status(404).json({ error: 'contato não encontrado' })
  res.json({ contact: rows[0] })
})

app.delete('/api/samu-contacts/:id', requireStaff, async (req, res) => {
  await query('DELETE FROM samu_contact WHERE id = $1', [req.params.id])
  res.json({ ok: true })
})

// ---------- cadastro de aeronaves e tripulantes ----------
// O caso guarda cópia (snapshot.crew); isto aqui é só a lista de onde a tela
// escolhe. Leitura e escrita para qualquer login (ver schema.sql).
const CREW_KINDS = ['aeronave', 'piloto', 'tripulante', 'medico', 'enfermeiro']
const cleanCrew = (b = {}) => ({
  kind: CREW_KINDS.includes(b.kind) ? b.kind : null,
  name: String(b.name || '').trim().slice(0, 120),
  reg: String(b.reg || '').trim().slice(0, 60) || null,
})

app.get('/api/crew', requireAuth, async (_req, res) => {
  const { rows } = await query('SELECT id, kind, name, reg FROM crew_member ORDER BY kind, lower(name)')
  res.json({ members: rows })
})

app.post('/api/crew', requireAuth, async (req, res) => {
  const c = cleanCrew(req.body)
  if (!c.kind || !c.name) return res.status(400).json({ error: 'função e nome são obrigatórios' })
  // mesmo nome na mesma função: devolve o que já existe (o "+ cadastrar" da
  // tela do caso pode ser tocado em duas telas ao mesmo tempo)
  const dup = await query('SELECT id, kind, name, reg FROM crew_member WHERE kind = $1 AND lower(name) = lower($2)', [c.kind, c.name])
  if (dup.rows[0]) return res.json({ member: dup.rows[0] })
  const { rows } = await query(
    `INSERT INTO crew_member (kind, name, reg, created_by) VALUES ($1,$2,$3,$4)
     RETURNING id, kind, name, reg`, [c.kind, c.name, c.reg, req.user.id]
  )
  res.status(201).json({ member: rows[0] })
})

app.put('/api/crew/:id', requireAuth, async (req, res) => {
  const c = cleanCrew(req.body)
  if (!c.kind || !c.name) return res.status(400).json({ error: 'função e nome são obrigatórios' })
  const { rows } = await query(
    `UPDATE crew_member SET kind = $1, name = $2, reg = $3, updated_at = now()
      WHERE id = $4 RETURNING id, kind, name, reg`, [c.kind, c.name, c.reg, req.params.id]
  )
  if (!rows[0]) return res.status(404).json({ error: 'cadastro não encontrado' })
  res.json({ member: rows[0] })
})

app.delete('/api/crew/:id', requireAuth, async (req, res) => {
  await query('DELETE FROM crew_member WHERE id = $1', [req.params.id])
  res.json({ ok: true })
})

// ---------- escala dos internos ----------
// O admin e os internos (acesso_portal) alocam, tiram e trocam; o gestor só
// consulta. Toda mudança fica em escala_log, visível na própria tela. Regulador
// e operador sem a marca não veem — a escala é assunto da coordenação com os
// internos. Ver schema.sql (escala_interno).
const TURNOS_ESCALA = ['manha', 'tarde', 'diurno']
const podeVerEscala = (u) => isStaff(u) || Boolean(u?.acesso_portal)
const podeEditarEscala = (u) => u?.role === 'admin' || Boolean(u?.acesso_portal)
function requireEscala(req, res, next) {
  if (!req.user) return res.status(401).json({ error: 'não autenticado' })
  if (!podeVerEscala(req.user)) return res.status(403).json({ error: 'escala restrita aos internos e à coordenação' })
  next()
}
function requireEditarEscala(req, res, next) {
  if (!req.user) return res.status(401).json({ error: 'não autenticado' })
  if (!podeEditarEscala(req.user)) return res.status(403).json({ error: 'só o admin e os internos editam a escala' })
  next()
}
// AAAA-MM-DD que existe no calendário (31/02 não passa) — validado aqui para
// a data inválida não virar erro do Postgres numa rota async sem catch
const diaValido = (s) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false
  const t = Date.parse(s + 'T00:00:00Z')
  return !Number.isNaN(t) && new Date(t).toISOString().slice(0, 10) === s
}
const NOME_U = 'coalesce(u.full_name, u.username)'

// trilha da escala (escala_log): grava na mesma transação da mudança, com
// nome/login copiados do momento
const escalaNome = async (c, id) =>
  (await c.query(`SELECT ${NOME_U} AS nome FROM users u WHERE u.id = $1`, [id])).rows[0]?.nome || null
async function logEscala(c, ator, { acao, dia, turno, saiId = null, entraId = null }) {
  await c.query(
    `INSERT INTO escala_log (ator_id, ator_login, ator_nome, acao, dia, turno, sai_id, sai_nome, entra_id, entra_nome)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
    [ator.id, ator.username, ator.full_name || null, acao, dia, turno,
      saiId, saiId ? await escalaNome(c, saiId) : null,
      entraId, entraId ? await escalaNome(c, entraId) : null]
  )
}
// interno ativo e sem conflito no dia ("diurno" não soma com nenhum outro
// turno); `ignorar` = plantão que está saindo numa troca. Devolve o erro ou null.
async function checaEscalavel(c, { dia, turno, userId, ignorar = null }) {
  const u = (await c.query('SELECT acesso_portal, active FROM users WHERE id = $1', [userId])).rows[0]
  if (!u || !u.acesso_portal || !u.active) return [400, 'usuário não é interno ativo']
  const ja = (await c.query(
    'SELECT turno FROM escala_interno WHERE dia = $1 AND user_id = $2 AND id IS DISTINCT FROM $3',
    [dia, userId, ignorar])).rows.map((r) => r.turno)
  if (ja.includes(turno) || (ja.length && (turno === 'diurno' || ja.includes('diurno'))))
    return [409, 'interno já escalado neste dia']
  return null
}
async function emTransacao(fn) {
  const c = await pool.connect()
  try {
    await c.query('BEGIN')
    const r = await fn(c)
    await c.query('COMMIT')
    return r
  } catch (e) {
    await c.query('ROLLBACK').catch(() => {})
    throw e
  } finally { c.release() }
}
class Recusa extends Error { constructor(status, msg) { super(msg); this.status = status } }

app.get('/api/escala', requireEscala, async (req, res) => {
  const de = String(req.query.de || ''), ate = String(req.query.ate || '')
  if (!diaValido(de) || !diaValido(ate) || ate < de) return res.status(400).json({ error: 'período inválido (de/ate em AAAA-MM-DD)' })
  if ((Date.parse(ate) - Date.parse(de)) / 86400_000 > 62) return res.status(400).json({ error: 'período máximo de 62 dias' })
  try {
    const { rows: plantoes } = await query(
      `SELECT e.id, e.dia::text AS dia, e.turno, e.user_id, ${NOME_U} AS nome
         FROM escala_interno e JOIN users u ON u.id = e.user_id
        WHERE e.dia BETWEEN $1 AND $2
        ORDER BY e.dia, e.turno, lower(${NOME_U})`, [de, ate]
    )
    // quem edita (admin e internos): de quem pode alocar. Interno: os próximos
    // plantões dele, que podem cair fora da semana aberta na tela.
    const internos = podeEditarEscala(req.user)
      ? (await query(`SELECT u.id, ${NOME_U} AS nome FROM users u WHERE u.acesso_portal AND u.active ORDER BY lower(${NOME_U})`)).rows
      : []
    const proximos = req.user.acesso_portal
      ? (await query(
          `SELECT id, dia::text AS dia, turno FROM escala_interno
            WHERE user_id = $1 AND dia >= (now() AT TIME ZONE 'America/Bahia')::date
            ORDER BY dia, turno LIMIT 8`, [req.user.id])).rows
      : []
    // trilha das mudanças nos dias do período, para todos que veem a escala
    const { rows: historico } = await query(
      `SELECT id, at, ator_login, ator_nome, acao, dia::text AS dia, turno, sai_id, sai_nome, entra_id, entra_nome
         FROM escala_log WHERE dia BETWEEN $1 AND $2
        ORDER BY at DESC, id DESC LIMIT 300`, [de, ate]
    )
    res.json({ plantoes, internos, proximos, historico })
  } catch (e) {
    console.error('escala get:', e)
    res.status(500).json({ error: 'erro ao carregar a escala' })
  }
})

const falhaEscala = (res, e, oque) => {
  if (e instanceof Recusa) return res.status(e.status).json({ error: e.message })
  if (e.code === '23505') return res.status(409).json({ error: 'interno já escalado neste turno' })
  console.error(`escala ${oque}:`, e)
  res.status(500).json({ error: 'erro ao gravar a escala' })
}

app.post('/api/escala', requireEditarEscala, async (req, res) => {
  const dia = String(req.body?.dia || ''), turno = String(req.body?.turno || '')
  const userId = Number(req.body?.user_id)
  if (!diaValido(dia)) return res.status(400).json({ error: 'dia inválido' })
  if (!TURNOS_ESCALA.includes(turno)) return res.status(400).json({ error: 'turno inválido' })
  if (!Number.isSafeInteger(userId) || userId <= 0) return res.status(400).json({ error: 'interno inválido' })
  try {
    const plantao = await emTransacao(async (c) => {
      const erro = await checaEscalavel(c, { dia, turno, userId })
      if (erro) throw new Recusa(...erro)
      const { rows } = await c.query(
        `INSERT INTO escala_interno (dia, turno, user_id, created_by) VALUES ($1,$2,$3,$4)
         RETURNING id, dia::text AS dia, turno, user_id`, [dia, turno, userId, req.user.id]
      )
      await logEscala(c, req.user, { acao: 'escalou', dia, turno, entraId: userId })
      return rows[0]
    })
    res.status(201).json({ plantao })
  } catch (e) { falhaEscala(res, e, 'post') }
})

// troca: tira quem está no plantão e põe outro interno no mesmo turno, numa
// operação só — fica na trilha como "tirou X e colocou Y"
app.put('/api/escala/:id', requireEditarEscala, async (req, res) => {
  if (!/^\d+$/.test(req.params.id)) return res.status(404).json({ error: 'plantão não encontrado' })
  const userId = Number(req.body?.user_id)
  if (!Number.isSafeInteger(userId) || userId <= 0) return res.status(400).json({ error: 'interno inválido' })
  try {
    const plantao = await emTransacao(async (c) => {
      const p = (await c.query(
        'SELECT id, dia::text AS dia, turno, user_id FROM escala_interno WHERE id = $1 FOR UPDATE', [req.params.id])).rows[0]
      if (!p) throw new Recusa(404, 'plantão não encontrado')
      if (Number(p.user_id) === userId) throw new Recusa(400, 'é a mesma pessoa')
      const erro = await checaEscalavel(c, { dia: p.dia, turno: p.turno, userId, ignorar: p.id })
      if (erro) throw new Recusa(...erro)
      const { rows } = await c.query(
        `UPDATE escala_interno SET user_id = $1, created_by = $2, created_at = now() WHERE id = $3
         RETURNING id, dia::text AS dia, turno, user_id`, [userId, req.user.id, p.id]
      )
      await logEscala(c, req.user, { acao: 'trocou', dia: p.dia, turno: p.turno, saiId: p.user_id, entraId: userId })
      return rows[0]
    })
    res.json({ plantao })
  } catch (e) { falhaEscala(res, e, 'put') }
})

app.delete('/api/escala/:id', requireEditarEscala, async (req, res) => {
  if (!/^\d+$/.test(req.params.id)) return res.status(404).json({ error: 'plantão não encontrado' })
  try {
    await emTransacao(async (c) => {
      const p = (await c.query(
        'DELETE FROM escala_interno WHERE id = $1 RETURNING dia::text AS dia, turno, user_id', [req.params.id])).rows[0]
      if (p) await logEscala(c, req.user, { acao: 'tirou', dia: p.dia, turno: p.turno, saiId: p.user_id })
    })
    res.json({ ok: true })
  } catch (e) { falhaEscala(res, e, 'delete') }
})

// ---------- admin de usuários ----------
app.get('/api/users', requireAdmin, async (_req, res) => {
  const { rows } = await query(
    'SELECT id, username, full_name, role, active, acesso_portal, created_at, last_login_at FROM users ORDER BY username'
  )
  res.json({ users: rows })
})

app.post('/api/users', requireAdmin, async (req, res) => {
  const { username, password, full_name, role } = req.body || {}
  if (!username || !password) return res.status(400).json({ error: 'usuário e senha obrigatórios' })
  const r = ['admin', 'gestor', 'regulador', 'operador', 'simulador'].includes(role) ? role : 'regulador'
  if (String(password).length < SENHA_MIN(r)) return res.status(400).json({ error: `senha deve ter ao menos ${SENHA_MIN(r)} caracteres` })
  try {
    const { rows } = await query(
      `INSERT INTO users (username, password_hash, full_name, role)
       VALUES ($1,$2,$3,$4) RETURNING id, username, full_name, role, active, created_at`,
      [String(username).trim(), hashPassword(password), full_name || null, r]
    )
    res.status(201).json({ user: rows[0] })
  } catch (e) {
    if (e.code === '23505') return res.status(409).json({ error: 'usuário já existe' })
    console.error('create user:', e)
    res.status(500).json({ error: 'erro ao criar usuário' })
  }
})

app.patch('/api/users/:id', requireAdmin, async (req, res) => {
  const { active, role, password, full_name, acesso_portal } = req.body || {}
  const sets = [], vals = []
  if (active !== undefined) { vals.push(active); sets.push(`active = $${vals.length}`) }
  if (typeof acesso_portal === 'boolean') { vals.push(acesso_portal); sets.push(`acesso_portal = $${vals.length}`) }
  if (role && ['admin', 'gestor', 'regulador', 'operador', 'simulador'].includes(role)) { vals.push(role); sets.push(`role = $${vals.length}`) }
  if (full_name !== undefined) { vals.push(full_name); sets.push(`full_name = $${vals.length}`) }
  if (password) {
    if (String(password).length < 8) return res.status(400).json({ error: 'senha deve ter ao menos 8 caracteres' })
    vals.push(hashPassword(password)); sets.push(`password_hash = $${vals.length}`)
  }
  if (!sets.length) return res.status(400).json({ error: 'nada para atualizar' })
  vals.push(req.params.id)
  const { rows } = await query(
    `UPDATE users SET ${sets.join(', ')} WHERE id = $${vals.length}
     RETURNING id, username, full_name, role, active, acesso_portal`, vals
  )
  if (!rows[0]) return res.status(404).json({ error: 'usuário não encontrado' })
  if (active === false || password) // sessões deixam de valer ao desativar/trocar senha
    await query('DELETE FROM sessions WHERE user_id = $1', [req.params.id])
  res.json({ user: rows[0] })
})

// ---------- PULSAR (IAM com supra) ----------
// Municípios da Bahia com o hospital de referência e o polo da ambulância
// terrestre (src/pulsar.js). Só dado territorial e de rede — o perfil de
// simulação também lê (SIMULADOR_PODE). A tela guarda a última cópia.
// ?v=<versão guardada no aparelho>: sem mudança, a resposta é só { igual: true }.
app.get('/api/pulsar', requireAuth, async (req, res) => {
  try {
    res.json(await listarPulsar(query, typeof req.query.v === 'string' ? req.query.v : null))
  } catch (e) {
    console.error('pulsar:', e)
    res.status(500).json({ error: 'falha ao ler a rede do PULSAR' })
  }
})

const PORT = Number(process.env.PORT || 3012)
startSessionGC()
startBot()
wa.startWhatsApp()
app.listen(PORT, '127.0.0.1', () => console.log(`skyrescue-api ouvindo em 127.0.0.1:${PORT}`))
