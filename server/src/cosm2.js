import { fieldValue, registrationOpen, sections } from './cosm2-fields.js'
import { clientIp } from './acionamento-publico.js'

export function cosm2Registration(query, now = () => new Date()) {
  const attempts = new Map()
  let windowEnd = 0
  return async (req, res) => {
    res.set('Cache-Control', 'no-store')
    const timestamp = now()
    if (!registrationOpen(timestamp)) {
      return res.status(403).json({ error: 'O período de inscrições está fechado.' })
    }
    if (!req.is('application/json')) {
      return res.status(415).json({ error: 'Formato de inscrição inválido.' })
    }
    if (+timestamp >= windowEnd) {
      attempts.clear()
      windowEnd = +timestamp + 60_000
    }
    const ip = clientIp(req)
    const count = attempts.get(ip) || 0
    if (count >= 20 || (count === 0 && attempts.size >= 10_000)) {
      res.set('Retry-After', String(Math.ceil((windowEnd - +timestamp) / 1000)))
      return res.status(429).json({ error: 'Muitas tentativas. Aguarde um minuto e tente novamente.' })
    }
    attempts.set(ip, count + 1)
    const data = {}
    for (const [, fields] of sections) {
      for (const [name, , type, options] of fields) {
        const submitted = req.body?.[name]
        if (name === 'operacional' && (submitted === undefined || (typeof submitted === 'string' && !submitted.trim()))) continue
        const value = fieldValue(type, submitted, options)
        if (value === null) {
          return res.status(400).json({ error: 'Revise as informações e aceite todos os termos antes de enviar.' })
        }
        data[name] = value
      }
    }
    const { cpf, ...answers } = data
    try {
      await query(
        'INSERT INTO cosm2_inscricoes (cpf, respostas) VALUES ($1, $2) ON CONFLICT (cpf) DO NOTHING',
        [cpf, JSON.stringify(answers)],
      )
      return res.status(200).json({ ok: true })
    } catch (e) {
      console.error('cosm2: falha ao gravar inscrição', e.code)
      return res.status(503).json({ error: 'Não foi possível registrar a inscrição. Tente novamente.' })
    }
  }
}

// tela #inscricoes: só os campos do formulário, na ordem de chegada
export function cosm2List(query) {
  const names = sections.flatMap(([, entries]) => entries.map(([name]) => name)).filter((name) => name !== 'cpf')
  return async (_req, res) => {
    res.set('Cache-Control', 'no-store')
    try {
      const { rows } = await query('SELECT cpf, respostas, recebido_em FROM cosm2_inscricoes ORDER BY recebido_em, cpf')
      return res.json({
        inscricoes: rows.map(({ cpf, respostas, recebido_em }) => ({
          ...Object.fromEntries(names.map((name) => [name, respostas[name]])), cpf, recebido_em,
        })),
      })
    } catch (e) {
      console.error('cosm2: falha ao listar inscrições', e.code)
      return res.status(503).json({ error: 'Não foi possível carregar as inscrições.' })
    }
  }
}

function csvCell(value) {
  const text = Array.isArray(value) ? value.join(', ') : value === true ? 'Sim' : String(value ?? '')
  const safe = /^[\s\uFEFF]*[=+@-]|^[\t\r\n]/u.test(text) ? "'" + text : text
  return '"' + safe.replace(/"/g, '""') + '"'
}

export function cosm2Export(query) {
  const fields = sections.flatMap(([, entries]) => entries)
  const header = ['Recebido em (UTC)', ...fields.map(([, label]) => label)]
  return async (_req, res) => {
    res.set('Cache-Control', 'no-store')
    try {
      const { rows } = await query('SELECT cpf, respostas, recebido_em FROM cosm2_inscricoes ORDER BY recebido_em, cpf')
      const records = rows.map(({ cpf, respostas, recebido_em }) => [
        recebido_em.toISOString(),
        ...fields.map(([name]) => name === 'cpf' ? cpf : respostas[name]),
      ])
      const csv = [header, ...records].map((record) => record.map(csvCell).join(';')).join('\r\n')
      return res.attachment('inscricoes-cosm2.csv').type('text/csv').send('\uFEFF' + csv)
    } catch (e) {
      console.error('cosm2: falha ao exportar inscrições', e.code)
      return res.status(503).json({ error: 'Não foi possível exportar as inscrições.' })
    }
  }
}
