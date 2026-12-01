// PULSAR — rede de referência do IAM com supra na Bahia.
//
// Duas tabelas (db/schema.sql): pulsar_municipio (os 417 municípios, com sede,
// população, região de saúde e o hospital de referência) e pulsar_hospital.
// A fonte da verdade são dois arquivos versionados em db/:
//   - pulsar-municipios-ba.json: IBGE (sede e Censo 2022) + DATASUS (região e
//     macrorregião de saúde). Muda raramente.
//   - pulsar-referencias.json: a lista do protocolo — hospitais e quais
//     municípios cada um recebe; `polos` troca a cidade de onde sai a
//     ambulância terrestre.
// O deploy (scripts/migrate.js) reescreve as tabelas a partir deles. Erro na
// lista (município que não existe, hospital sem coordenada, município em dois
// hospitais) derruba o migrate — e, antes disso, o teste do CI.
//
// Este módulo não importa db.js: recebe quem faz a consulta, para os testes de
// unidade rodarem sem banco.
import fs from 'node:fs'

const DIR = new URL('../db/', import.meta.url)

// "Dias d'Ávila" == "dias davila" == "DIAS D AVILA"
export function normalizar(s) {
  return String(s || '')
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/['’`´]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
}

// chave de comparação de nomes da lista: ignora também os espaços, porque
// "Dias d'Ávila" chega escrito "Dias D Avila", "Dias Dávila"…
export const chave = (s) => normalizar(s).replace(/ /g, '')

export function lerArquivos(dir = DIR) {
  const municipios = JSON.parse(fs.readFileSync(new URL('pulsar-municipios-ba.json', dir), 'utf8'))
  const referencias = JSON.parse(fs.readFileSync(new URL('pulsar-referencias.json', dir), 'utf8'))
  return { municipios, referencias }
}

const dentroDaBahia = (lat, lon) => lat > -18.6 && lat < -8.3 && lon > -46.7 && lon < -37.3

// Confere a lista contra os municípios e devolve o que gravar.
// { hospitais, linhas: [{ ibge, hospital_id, hospitais, polo_ibge, goa_* }], meta, erros: [texto] }
export function montarReferencias(municipios, ref) {
  const erros = []
  const porNome = new Map()
  for (const m of municipios) {
    const k = chave(m.nome)
    if (porNome.has(k)) erros.push(`município repetido na base: ${m.nome}`)
    porNome.set(k, m)
  }
  const acha = (nome, onde) => {
    const m = porNome.get(chave(nome))
    if (!m) erros.push(`${onde}: município "${nome}" não existe na Bahia (confira a grafia do IBGE)`)
    return m
  }

  const hospitais = []
  const idsHosp = new Set()
  for (const h of ref.hospitais || []) {
    const onde = `hospital ${h.id || h.nome || '?'}`
    if (!h.id || !/^[a-z0-9-]+$/.test(h.id)) { erros.push(`${onde}: id ausente ou fora do padrão (minúsculas, números e hífen)`); continue }
    if (idsHosp.has(h.id)) { erros.push(`${onde}: id repetido`); continue }
    if (!h.nome) erros.push(`${onde}: sem nome`)
    if (!Number.isFinite(h.lat) || !Number.isFinite(h.lon) || !dentroDaBahia(h.lat, h.lon)) erros.push(`${onde}: coordenada ausente ou fora da Bahia`)
    if (h.municipio) acha(h.municipio, onde)
    idsHosp.add(h.id)
    hospitais.push({
      id: h.id, nome: h.nome, municipio: h.municipio || null, lat: h.lat, lon: h.lon,
      heliponto: Boolean(h.heliponto), nota: h.nota || null,
    })
  }

  // referências: cada entrada lista os hospitais em ordem (o 1º é o destino
  // padrão; os outros aparecem na tela como "também referência"). Aceita o
  // formato antigo, com um `hospital` só.
  const hospitaisDe = new Map() // ibge -> [hospital_id, ...]
  for (const r of ref.referencias || []) {
    const hs = r.hospitais || (r.hospital ? [r.hospital] : [])
    const onde = `referências de ${hs.join(' + ') || '?'}`
    if (!hs.length) { erros.push(`${onde}: sem hospital`); continue }
    const desconhecidos = hs.filter((h) => !idsHosp.has(h))
    if (desconhecidos.length) { erros.push(`referência para hospital desconhecido: ${desconhecidos.join(', ')}`); continue }
    for (const nome of r.municipios || []) {
      const m = acha(nome, onde)
      if (!m) continue
      const antes = hospitaisDe.get(m.ibge)
      if (antes) erros.push(`${m.nome} aparece em duas referências: ${antes.join(' + ')} e ${hs.join(' + ')}`)
      hospitaisDe.set(m.ibge, hs)
    }
  }

  const poloDe = new Map()
  for (const [nome, polo] of Object.entries(ref.polos || {})) {
    const m = acha(nome, 'polos')
    const p = acha(polo, `polo de ${nome}`)
    if (m && p) poloDe.set(m.ibge, p.ibge)
  }

  // proposta de acionamento do GOA (slide do PULSAR): quem está nela, quem
  // passa de 300 km de percurso total e o tipo de unidade, quando citado
  const prop = ref.propostaGoa || null
  const naProposta = new Set()
  const acima300 = new Set()
  const unidadeDe = new Map()
  if (prop) {
    for (const nome of prop.municipios || []) { const m = acha(nome, 'proposta do GOA'); if (m) naProposta.add(m.ibge) }
    for (const nome of prop.acima300 || []) {
      const m = acha(nome, 'proposta do GOA (acima de 300 km)')
      if (m && !naProposta.has(m.ibge)) erros.push(`proposta do GOA: ${m.nome} marcado acima de 300 km mas fora da lista da proposta`)
      if (m) acima300.add(m.ibge)
    }
    for (const [nome, u] of Object.entries(prop.unidade || {})) { const m = acha(nome, 'proposta do GOA (unidade)'); if (m) unidadeDe.set(m.ibge, String(u)) }
  }
  const meta = prop
    ? { propostaGoa: { titulo: prop.titulo || 'Proposta de acionamento do GOA', regras: prop.regras || [], nota300: prop.nota300 || null } }
    : {}
  if (ref.fonte) meta.fonte = ref.fonte
  if (ref.atualizado) meta.atualizado = ref.atualizado

  const linhas = municipios.map((m) => {
    const hs = hospitaisDe.get(m.ibge) || []
    return {
      ibge: m.ibge, hospital_id: hs[0] || null, hospitais: hs, polo_ibge: poloDe.get(m.ibge) || null,
      goa_proposta: naProposta.has(m.ibge), goa_acima_300: acima300.has(m.ibge), goa_unidade: unidadeDe.get(m.ibge) || null,
    }
  })
  return { hospitais, linhas, meta, erros }
}

// Reescreve as duas tabelas numa transação. `client` = conexão do pool.
export async function aplicarPulsar(client, { municipios, referencias } = lerArquivos()) {
  const { hospitais, linhas, meta, erros } = montarReferencias(municipios, referencias)
  if (erros.length) throw new Error('lista do PULSAR com erro:\n  - ' + erros.join('\n  - '))
  const ref = new Map(linhas.map((l) => [l.ibge, l]))
  const rows = municipios.map((m) => ({ ...m, ...ref.get(m.ibge) }))
  await client.query('BEGIN')
  try {
    await client.query(
      `INSERT INTO pulsar_hospital (id, nome, municipio, lat, lon, heliponto, nota)
       SELECT id, nome, municipio, lat, lon, heliponto, nota
         FROM json_to_recordset($1::json) AS x(id text, nome text, municipio text, lat float8, lon float8, heliponto bool, nota text)
       ON CONFLICT (id) DO UPDATE SET nome = EXCLUDED.nome, municipio = EXCLUDED.municipio, lat = EXCLUDED.lat,
         lon = EXCLUDED.lon, heliponto = EXCLUDED.heliponto, nota = EXCLUDED.nota, updated_at = now()`,
      [JSON.stringify(hospitais)]
    )
    await client.query(
      `INSERT INTO pulsar_municipio (ibge, nome, lat, lon, populacao, regiao, macro, hospital_id, hospitais, polo_ibge,
         goa_proposta, goa_acima_300, goa_unidade)
       SELECT ibge, nome, lat, lon, pop, regiao, macro, hospital_id,
              ARRAY(SELECT json_array_elements_text(hospitais)), polo_ibge, goa_proposta, goa_acima_300, goa_unidade
         FROM json_to_recordset($1::json) AS x(ibge int, nome text, lat float8, lon float8, pop int, regiao text, macro text,
           hospital_id text, hospitais json, polo_ibge int, goa_proposta bool, goa_acima_300 bool, goa_unidade text)
       ON CONFLICT (ibge) DO UPDATE SET nome = EXCLUDED.nome, lat = EXCLUDED.lat, lon = EXCLUDED.lon,
         populacao = EXCLUDED.populacao, regiao = EXCLUDED.regiao, macro = EXCLUDED.macro,
         hospital_id = EXCLUDED.hospital_id, hospitais = EXCLUDED.hospitais, polo_ibge = EXCLUDED.polo_ibge,
         goa_proposta = EXCLUDED.goa_proposta, goa_acima_300 = EXCLUDED.goa_acima_300, goa_unidade = EXCLUDED.goa_unidade,
         updated_at = now()`,
      [JSON.stringify(rows)]
    )
    await client.query(
      `INSERT INTO pulsar_meta (chave, valor) VALUES ('lista', $1::jsonb)
       ON CONFLICT (chave) DO UPDATE SET valor = EXCLUDED.valor, updated_at = now()`,
      [JSON.stringify(meta)]
    )
    // saiu da lista = sai da tabela (as referências a ele já foram reescritas acima)
    await client.query('DELETE FROM pulsar_hospital WHERE NOT (id = ANY($1::text[]))', [hospitais.map((h) => h.id)])
    await client.query('DELETE FROM pulsar_municipio WHERE NOT (ibge = ANY($1::int[]))', [municipios.map((m) => m.ibge)])
    await client.query('COMMIT')
  } catch (e) {
    await client.query('ROLLBACK')
    throw e
  }
  return {
    hospitais: hospitais.length,
    municipios: rows.length,
    comReferencia: rows.filter((r) => r.hospital_id).length,
    naPropostaGoa: rows.filter((r) => r.goa_proposta).length,
  }
}

// polo = de onde sai a ambulância terrestre: o da lista, senão a maior cidade
// (Censo 2022) da mesma região de saúde
export function resolverPolos(municipios) {
  const maior = new Map()
  for (const m of municipios) {
    const atual = maior.get(m.regiao)
    if (!atual || (m.populacao || 0) > (atual.populacao || 0)) maior.set(m.regiao, m)
  }
  return municipios.map((m) => ({
    ...m,
    polo_ibge: m.polo_ibge || maior.get(m.regiao)?.ibge || m.ibge,
    polo_da_lista: Boolean(m.polo_ibge),
  }))
}

export async function listarPulsar(q) {
  const [h, m, meta] = await Promise.all([
    q(`SELECT id, nome, municipio, lat, lon, heliponto, nota FROM pulsar_hospital ORDER BY nome`),
    q(`SELECT ibge, nome, lat, lon, populacao, regiao, macro, hospital_id, hospitais, polo_ibge,
              goa_proposta, goa_acima_300, goa_unidade
         FROM pulsar_municipio ORDER BY nome`),
    q(`SELECT valor FROM pulsar_meta WHERE chave = 'lista'`),
  ])
  return { hospitais: h.rows, municipios: resolverPolos(m.rows), meta: meta.rows[0]?.valor || {} }
}
