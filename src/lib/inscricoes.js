import { sections } from '../../server/src/cosm2-fields.js'

// Inscrições do COSM 2: regras da tela (#inscricoes) e do HTML de impressão.
// Tudo aqui é função pura (scripts/test-inscricoes.js roda sem banco).

const TZ = 'America/Bahia'
const INICIO_CURSO = '2027-01-18'
export const TAF_AMBAS = 'Disponibilidade para ambas as datas'

// Respostas que a coordenação precisa olhar antes de selecionar. É só um
// destaque: não elimina ninguém.
const VERIFICAR = [
  ['nadar', 'Não sabe nadar'],
  ['atividade', 'Não pratica atividade física'],
  ['integral', 'Sem disponibilidade integral'],
  ['turnos', 'Sem disponibilidade dia e noite'],
  ['laudos', 'Não ciente do prazo dos laudos'],
  ['aprovacao', 'Não ciente de que o TAF é requisito'],
]
export const aVerificar = (i) => VERIFICAR.filter(([campo]) => i[campo] === 'Não').map(([, texto]) => texto)

// "Não sabe nadar; sem disponibilidade integral"
export const juntar = (itens) => itens.map((s, n) => (n ? s[0].toLowerCase() + s.slice(1) : s)).join('; ')

export const fmtCpf = (v) => String(v || '').replace(/^(\d{3})(\d{3})(\d{3})(\d{2})$/, '$1.$2.$3-$4')
// número nacional, sem o +55, para mostrar e para o link do WhatsApp
const nacional = (v) => {
  const d = String(v || '').replace(/\D/g, '')
  return d.length > 11 && d.startsWith('55') ? d.slice(2) : d
}
export const fmtTel = (v) => {
  const m = /^(\d{2})(\d{4,5})(\d{4})$/.exec(nacional(v))
  return m ? `(${m[1]}) ${m[2]}-${m[3]}` : String(v || '')
}
export const linkWhats = (v) => {
  const d = nacional(v)
  return 'https://wa.me/' + (d.length <= 11 ? '55' + d : d)
}
export const fmtData = (v) => String(v || '').replace(/^(\d{4})-(\d{2})-(\d{2})$/, '$3/$2/$1')
export const fmtQuando = (iso) => new Date(iso).toLocaleString('pt-BR', {
  timeZone: TZ, day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit',
}).replace(',', '')
export const idade = (nasc, em = INICIO_CURSO) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(nasc || '')) return null
  return Number(em.slice(0, 4)) - Number(nasc.slice(0, 4)) - (em.slice(5) < nasc.slice(5) ? 1 : 0)
}
export const tafCurto = (v) => (v === TAF_AMBAS ? '12 ou 13/01' : String(v || '').replace('/2027', ''))

// pergunta longa do formulário → rótulo curto da ficha (sem entrada aqui, vale o do formulário)
const ROTULOS = {
  emergenciaNome: 'Contato de emergência',
  emergenciaTelefone: 'Telefone de emergência',
  categoria: 'Categoria',
  conselho: 'Conselho (CRM/COREN)',
  instituicao: 'Instituição atual',
  municipio: 'Município de atuação',
  samu: 'Vínculo com o SAMU',
  cursos: 'Cursos',
  operacional: 'Curso operacional militar ou de resgate',
  motivacao: 'Por que deseja participar do COSM 2',
  atividade: 'Atividade física regular',
  nadar: 'Sabe nadar',
  taf: 'Preferência para o TAF',
  laudos: 'Ciente da entrega dos laudos em 08/01',
  aprovacao: 'Ciente de que o TAF é requisito',
  integral: 'Integral de 18 a 24/01/2027',
  turnos: 'Atividades diurnas e noturnas',
}
export const rotuloCurto = (name, label) => ROTULOS[name] || label

// valor de um campo do formulário pronto para leitura
export function mostrar(name, type, value) {
  if (value === undefined || value === null || value === '') return '—'
  if (Array.isArray(value)) return value.join(', ')
  if (type === 'cpf') return fmtCpf(value)
  if (type === 'tel') return fmtTel(value)
  if (type === 'date') return fmtData(value) + (name === 'nascimento' ? ` (${idade(value)} anos)` : '')
  if (name === 'taf' && value === TAF_AMBAS) return '12 ou 13/01/2027'
  return String(value)
}

// nº da inscrição = ordem de chegada (a API já devolve nessa ordem)
export const numerar = (lista) => lista.map((i, n) => ({ ...i, numero: n + 1 }))

const semAcento = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()

export function filtrar(lista, { busca = '', categoria = '', taf = '', verificar = false, ordem = 'recentes' } = {}) {
  const termo = semAcento(busca).trim()
  // CPF e telefone também se acham pelos números, com ou sem pontuação
  const digitos = /^[\d\s().+-]+$/.test(termo) ? termo.replace(/\D/g, '') : ''
  const saida = lista.filter((i) =>
    (!categoria || i.categoria === categoria)
    && (!taf || i.taf === taf || i.taf === TAF_AMBAS)
    && (!verificar || aVerificar(i).length > 0)
    && (!termo
      || [i.nome, i.email, i.municipio, i.instituicao, i.conselho].some((v) => semAcento(v).includes(termo))
      || (digitos.length >= 3 && [i.cpf, nacional(i.telefone)].some((v) => String(v).includes(digitos)))))
  return ordem === 'nome'
    ? saida.sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR'))
    : saida.sort((a, b) => b.numero - a.numero)
}

export const resumo = (lista) => ({
  total: lista.length,
  medicos: lista.filter((i) => i.categoria === 'Médico(a)').length,
  enfermeiros: lista.filter((i) => i.categoria === 'Enfermeiro(a)').length,
  samu: lista.filter((i) => i.samu === 'Sim').length,
  verificar: lista.filter((i) => aVerificar(i).length > 0).length,
})

// ---------- HTML de impressão ----------
// Documento completo, aberto em outra aba, para imprimir ou salvar em PDF. O
// texto vem de um formulário público e a aba roda na origem do sistema com a
// sessão do admin: TODO valor passa por esc().
export const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))

const CSS = `
@page { size: A4; margin: 12mm 13mm 15mm; @bottom-left { content: "COSM 2 · Documento com dados pessoais. Uso restrito à coordenação."; font: 7.5pt Inter, "Helvetica Neue", Arial, sans-serif; color: #5b6b7b; } @bottom-right { content: "Página " counter(page) " de " counter(pages); font: 7.5pt Inter, "Helvetica Neue", Arial, sans-serif; color: #5b6b7b; } }
* { box-sizing: border-box; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
html { color-scheme: light; }
body { margin: 0; background: #dfe5eb; color: #12273a; font: 10pt/1.42 Inter, "Helvetica Neue", Arial, sans-serif; }
.barra { position: sticky; top: 0; z-index: 2; display: flex; align-items: center; gap: 10px; flex-wrap: wrap; padding: 10px 16px; background: #0d2236; color: #fff; font-size: 14px; }
.barra span { flex: 1; min-width: 170px; }
.barra button { font: 600 15px inherit; font-family: inherit; min-height: 44px; padding: 0 18px; border: 0; border-radius: 8px; background: #9fe4d8; color: #0d2236; cursor: pointer; }
.barra button.sec { background: transparent; color: #fff; border: 1px solid #58718a; }
.folha { width: 210mm; max-width: calc(100% - 20px); margin: 14px auto; padding: 14mm 13mm; background: #fff; box-shadow: 0 2px 14px rgba(13, 34, 54, .18); overflow-x: auto; }
.topo { display: flex; justify-content: space-between; align-items: flex-end; gap: 16px; padding: 12px 16px; border-radius: 7px; background: #0d2236; color: #fff; }
.topo b { display: block; font-size: 17pt; line-height: 1.1; letter-spacing: -.03em; }
.topo small { display: block; color: #c9deea; font-size: 8.5pt; }
.topo div:last-child { text-align: right; }
.numeros { display: grid; grid-template-columns: repeat(5, 1fr); gap: 8px; margin: 12px 0 14px; }
.numeros div { border: 1px solid #d3dce4; border-radius: 6px; padding: 7px 10px; }
.numeros b { display: block; font-size: 15pt; line-height: 1.15; }
.numeros span { color: #4a5c6d; font-size: 8pt; }
table { width: 100%; border-collapse: collapse; font-size: 8.6pt; }
thead { display: table-header-group; }
th { text-align: left; padding: 5px 6px; border-bottom: 1.5px solid #0d2236; font-size: 8pt; color: #33475a; white-space: nowrap; }
td { padding: 6px; border-bottom: 1px solid #dde4ea; vertical-align: top; }
tr { break-inside: avoid; }
td small { display: block; color: #4a5c6d; font-size: 8pt; }
td.n { color: #4a5c6d; font-variant-numeric: tabular-nums; }
td.t { white-space: nowrap; font-variant-numeric: tabular-nums; }
.ver { color: #8a3b12; }
.ficha .nome { margin: 14px 0 1px; font-size: 16pt; line-height: 1.15; letter-spacing: -.02em; overflow-wrap: anywhere; }
.ficha .sub { margin: 0 0 4px; color: #4a5c6d; }
.aviso { margin: 8px 0 0; padding: 7px 10px; border-radius: 6px; background: #fdf1e7; color: #7a3410; font-size: 9pt; }
h2 { margin: 11px 0 5px; padding-bottom: 3px; border-bottom: 1px solid #b9c6d1; font-size: 10.5pt; color: #17555a; break-after: avoid; }
dl { display: grid; grid-template-columns: repeat(3, 1fr); gap: 6px 18px; margin: 0; }
dl div { break-inside: avoid; min-width: 0; }
dl .largo { grid-column: 1 / -1; break-inside: auto; }
dt { color: #4a5c6d; font-size: 8pt; line-height: 1.3; }
dd { margin: 0; font-weight: 600; overflow-wrap: anywhere; white-space: pre-line; }
dl .largo dd { font-weight: 400; }
ul { margin: 0; padding: 0; list-style: none; font-size: 8pt; line-height: 1.3; color: #33475a; columns: 2; column-gap: 18px; }
li { padding-left: 14px; position: relative; margin-bottom: 1.5px; break-inside: avoid; }
li::before { content: "✓"; position: absolute; left: 0; color: #17706a; font-weight: 700; }
@media screen and (max-width: 700px) { .barra span { flex-basis: 100%; } .folha { padding: 16px; } .numeros { grid-template-columns: 1fr 1fr; } dl { grid-template-columns: 1fr; } ul { columns: 1; } .topo b { font-size: 15pt; } }
@media print {
  body { background: #fff; }
  .barra { display: none; }
  .folha { width: auto; max-width: none; margin: 0; padding: 0; box-shadow: none; overflow: visible; }
  .folha + .folha { break-before: page; }
}`

const topo = (titulo, linha1, linha2) => `<div class="topo"><div><small>GOA · 2º Curso de Operador de Suporte Médico</small><b>${esc(titulo)}</b></div><div><small>${esc(linha1)}</small><small>${esc(linha2)}</small></div></div>`

function htmlRelacao(lista, { recorte, agora }) {
  const r = resumo(lista)
  const kpi = (n, rotulo) => `<div><b>${n}</b><span>${rotulo}</span></div>`
  const linhas = lista.map((i) => {
    const ver = aVerificar(i)
    return `<tr><td class="n">${i.numero}</td>
<td><b>${esc(i.nome)}</b><small>${esc(i.categoria)}</small><small>${esc(i.conselho)}</small></td>
<td>${esc(i.instituicao)}<small>${esc(i.municipio)}${i.samu === 'Sim' ? ' · SAMU' : ''}</small></td>
<td class="t">${esc(fmtTel(i.telefone))}</td>
<td class="t">${esc(tafCurto(i.taf))}</td>
<td${ver.length ? ' class="ver"' : ''}>${ver.length ? esc(juntar(ver)) : '—'}</td></tr>`
  }).join('\n')
  return `<section class="folha">${topo('COSM 2 · Inscritos', recorte, `Emitido em ${agora}`)}
<div class="numeros">${kpi(r.total, r.total === 1 ? 'inscrito' : 'inscritos')}${kpi(r.medicos, r.medicos === 1 ? 'médico(a)' : 'médicos')}${kpi(r.enfermeiros, r.enfermeiros === 1 ? 'enfermeiro(a)' : 'enfermeiros')}${kpi(r.samu, 'com vínculo SAMU')}${kpi(r.verificar, 'com ponto a verificar')}</div>
<table><thead><tr><th>Nº</th><th style="width:27%">Candidato</th><th style="width:25%">Instituição e município</th><th>Telefone</th><th>TAF</th><th>A verificar</th></tr></thead><tbody>
${linhas}
</tbody></table></section>`
}

function htmlFicha(i) {
  const ver = aVerificar(i)
  const blocos = sections.map(([titulo, campos]) => {
    if (campos.every(([, , tipo]) => tipo === 'term')) {
      return `<h2>${esc(titulo)}</h2><ul>${campos.filter(([nome]) => i[nome] === true).map(([, rotulo]) => `<li>${esc(rotulo)}</li>`).join('')}</ul>`
    }
    // nome já é o título da ficha
    return `<h2>${esc(titulo)}</h2><dl>${campos.filter(([nome]) => nome !== 'nome').map(([nome, rotulo, tipo]) =>
      `<div${tipo === 'textarea' || tipo === 'multi' ? ' class="largo"' : ''}><dt>${esc(rotuloCurto(nome, rotulo))}</dt><dd>${esc(mostrar(nome, tipo, i[nome]))}</dd></div>`).join('')}</dl>`
  }).join('\n')
  return `<section class="folha ficha">${topo('COSM 2 · Ficha de inscrição', `Inscrição nº ${i.numero}`, `Recebida em ${fmtQuando(i.recebido_em)}`)}
<h1 class="nome">${esc(i.nome)}</h1><p class="sub">${esc(i.categoria)} · ${esc(i.conselho)} · ${esc(i.municipio)}</p>
${ver.length ? `<p class="aviso"><b>A verificar:</b> ${esc(juntar(ver))}.</p>` : ''}
${blocos}</section>`
}

// `tipo`: 'relacao' (uma linha por candidato, sem CPF) ou 'fichas' (uma por página)
export function htmlImpressao(lista, { tipo = 'relacao', recorte = 'Todos os inscritos', agora = new Date() } = {}) {
  const quando = fmtQuando(agora)
  const corpo = tipo === 'fichas' ? lista.map(htmlFicha).join('\n') : htmlRelacao(lista, { recorte, agora: quando })
  const titulo = tipo === 'fichas'
    ? (lista.length === 1 ? `COSM 2 - Ficha - ${lista[0].nome}` : 'COSM 2 - Fichas de inscrição')
    : 'COSM 2 - Relação de inscritos'
  return `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="referrer" content="no-referrer"><title>${esc(titulo)}</title><style>${CSS}</style></head><body>
<div class="barra"><span>Para guardar em PDF, toque em Imprimir e escolha “Salvar como PDF”.</span><button type="button" onclick="window.print()">Imprimir / salvar PDF</button><button type="button" class="sec" onclick="window.close()">Fechar</button></div>
${corpo}
</body></html>`
}
