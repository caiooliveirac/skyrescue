// ------------------------------------------------------------------
// Impressão do caso em PDF, com escolha do que sai.
//
// Um documento só para o voo e para o paciente: cada bloco é uma seção que
// quem imprime marca ou desmarca no modal (PrintModal). O PDF é gerado no
// próprio aparelho (jsPDF) e aberto no navegador — no celular vai direto ao
// visualizador de PDF, sem passar pelo diálogo de impressão.
//
// Linha sem valor não entra (pedido de 22/07: o documento não fica poluído
// de "—"); seção sem nenhuma linha aparece desabilitada no modal.
// ------------------------------------------------------------------
import { fmtMin, fmtClock, fmtCoords, fmtCoordsDDM, haversineKm } from './geo.js'
import { idadeTexto } from './patient.js'
import { MILESTONES, CANCELADO } from '../components/Tracking.jsx'
import { wxHora } from '../components/Results.jsx'
import { lzRotulo } from './origem.js'
import { crewLinhas } from './crew.js'
import { origemCasoLabel } from './origem-caso.js'
import { ANEIS, recursosTexto } from './referencias.js'

// grupo, título, se vem marcada no padrão
export const PRINT_SECTIONS = [
  { id: 'pendencias', grupo: 'doc', title: 'Pendências de documentação', padrao: true },
  { id: 'responsaveis', grupo: 'doc', title: 'Responsáveis', padrao: true },
  { id: 'ocorrencia', grupo: 'voo', title: 'Ocorrência', padrao: true },
  { id: 'vitimas', grupo: 'voo', title: 'Vítimas da ocorrência', padrao: true },
  { id: 'equipe', grupo: 'voo', title: 'Aeronave e equipe', padrao: true },
  { id: 'score', grupo: 'voo', title: 'Pontuação e critérios', padrao: true },
  { id: 'tempos', grupo: 'voo', title: 'Tempos e destino', padrao: true },
  { id: 'comparativo', grupo: 'voo', title: 'Comparativo de destinos', padrao: true },
  { id: 'trechos', grupo: 'voo', title: 'Tempos por trecho (estimados)', padrao: true },
  { id: 'pouso', grupo: 'voo', title: 'Pouso (LZ e heliponto)', padrao: true },
  { id: 'croqui', grupo: 'voo', title: 'Croqui da operação (mapa com alcance)', padrao: true },
  { id: 'condicoes', grupo: 'voo', title: 'Meteorologia e gates', padrao: false },
  { id: 'cronologia', grupo: 'voo', title: 'Cronologia da missão', padrao: true },
  { id: 'intervalos', grupo: 'voo', title: 'Intervalos da missão', padrao: true },
  { id: 'intercorrencias', grupo: 'voo', title: 'Intercorrências do voo', padrao: true },
  { id: 'obs', grupo: 'voo', title: 'Observações', padrao: true },
  { id: 'p_ident', grupo: 'paciente', title: 'Identificação', padrao: true },
  { id: 'p_docs', grupo: 'paciente', title: 'Documentos (CPF, CNS, mãe)', padrao: false },
  { id: 'p_clinico', grupo: 'paciente', title: 'Quadro clínico', padrao: true },
  { id: 'p_conduta', grupo: 'paciente', title: 'Avaliação e conduta', padrao: true },
  { id: 'assinatura', grupo: 'doc', title: 'Assinaturas (médico e comandante)', padrao: true },
]

export const PRINT_PRESETS = [
  { id: 'padrao', label: 'Padrão', ids: PRINT_SECTIONS.filter((s) => s.padrao).map((s) => s.id) },
  { id: 'completo', label: 'Operação completa', ids: PRINT_SECTIONS.map((s) => s.id) },
  { id: 'voo', label: 'Só voo', ids: PRINT_SECTIONS.filter((s) => s.grupo !== 'paciente').map((s) => s.id) },
  { id: 'paciente', label: 'Só paciente', ids: PRINT_SECTIONS.filter((s) => s.grupo !== 'voo').map((s) => s.id) },
]
// Relatório para os bombeiros do GOA: o voo, sem nada do paciente. Fica de
// fora também o texto livre das observações (pode citar o paciente), as
// pendências internas de documentação e as assinaturas.
export const PRINT_GOA = ['responsaveis', 'ocorrencia', 'vitimas', 'equipe', 'score', 'tempos', 'comparativo', 'trechos', 'pouso', 'croqui', 'condicoes', 'cronologia', 'intervalos', 'intercorrencias']

// ---------------- conteúdo ----------------
const val = (v) => (v == null ? '' : String(v).trim())
const rows = (...pares) => pares.filter(([, v]) => val(v)).map(([k, v]) => [k, val(v)])
const hhmm = (ms) => new Date(ms).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })
const STATUS = { ok: 'OK', warn: 'ATENÇÃO', fail: 'IMPEDITIVO' }
// intervalos que a gestão acompanha, entre marcos da cronologia
const INTERVALOS = [
  ['decisao', 'decolagem', 'Resposta (acionamento → decolagem)'],
  ['decolagem', 'pouso_cena', 'Deslocamento até a cena'],
  ['pouso_cena', 'decolagem2', 'Tempo na cena'],
  ['decolagem2', 'pouso_destino', 'Transporte aéreo ao destino'],
  ['pouso_destino', 'entrega', 'Passagem ao hospital'],
  ['decisao', 'entrega', 'Total (acionamento → paciente acolhido)'],
]
const ONDE_PEND = { caso: 'caso', fatores: 'gates', paciente: 'ficha do paciente', equipe: 'aeronave e equipe', missao: 'horários' }
const MISSAO = { ativa: 'acionado (missão em curso)', encerrada: 'acionado (missão encerrada)' }

// as seções do paciente para UMA ficha (a da vítima 1 ou de outra vítima)
function secoesPaciente(p) {
  const nasc = p.nascimento ? new Date(p.nascimento + 'T00:00:00').toLocaleDateString('pt-BR') : ''
  const vitais = [
    p.pa && `PA ${p.pa}`, p.fc && `FC ${p.fc}`, p.fr && `FR ${p.fr}`,
    p.spo2 && `SpO2 ${p.spo2}%`, p.tax && `Tax ${p.tax} °C`, p.hgt && `HGT ${p.hgt}`,
    p.gcs && `GCS ${p.gcs}`, p.dor && `Dor ${p.dor}/10`,
  ].filter(Boolean).join(' · ')
  return {
    p_ident: rows(
      ['Nome', p.nome],
      ['Idade', p.idade ? idadeTexto(p) : [nasc, idadeTexto(p)].filter(Boolean).join(' · ')],
      ['Sexo', p.sexo],
      ['Município', p.municipio],
    ),
    p_docs: rows(['Nome da mãe', p.nomeMae], ['CPF', p.cpf], ['CNS (Cartão SUS)', p.cns]),
    p_clinico: rows(
      ['Queixa / mecanismo', p.queixa],
      ['Sinais vitais', vitais],
      ['Alergias', p.alergias],
      ['Comorbidades', p.comorbidades],
      ['Medicação em uso', p.medUso],
    ),
    p_conduta: rows(
      ['Hipótese diagnóstica', p.hipotese],
      ['CID-10', p.cid],
      ['Classificação de risco', p.risco],
      ['Procedimentos realizados', p.procedimentos],
      ['Medicações administradas', p.medicacoes],
      ['Intercorrências no transporte', p.intercorrencias],
    ),
  }
}

// Monta { id: [[rótulo, valor], ...] } a partir do estado do caso.
export function printContent(c) {
  const p = c.patient || {}
  const hits = Object.values(c.score.perSection).flatMap((s) => s.hits)
  const m = c.mission
  const coord = (pt) => (pt ? `${fmtCoordsDDM(pt)} (dec ${fmtCoords(pt)})` : '')
  const w = c.wxScene
  const reg = c.registro || {}
  const por = (id) => reg.events_by?.[id]?.by
  const forcados = c.gates.rows.filter((g) => g.override)
  const km = (v) => (v != null ? ` · ${Number(v).toFixed(1)} km` : '')
  const g = m?.ground
  return {
    // agrupadas pela tela onde se resolvem — uma linha por item enchia meia página
    pendencias: Object.entries((c.pend || []).reduce((acc, x) => {
      (acc[x.onde] ||= []).push(x.label.replace(/^(Paciente|Horário|Equipe): /, ''))
      return acc
    }, {})).map(([onde, itens]) => [`Falta (${ONDE_PEND[onde] || onde})`, itens.join('; ')]),
    responsaveis: rows(
      ['Caso aberto por', reg.created_by_name],
      ['Última alteração por', reg.updated_by_name],
      ['Acionamento autorizado por', por('decisao')],
      ['Médico regulador', c.assinante && !c.assinante.ok ? '' : [p.medico || c.medico, p.crm].filter(Boolean).join(' — ')],
      // fichas antigas: a equipe era texto livre na ficha (hoje: seção Aeronave e equipe)
      ['Equipe de transporte', p.equipe],
      ['Grupo da missão (Telegram)', c.events?.decisao || c.missionStatus ? (MISSAO[c.missionStatus] || 'não acionado') : ''],
    ),
    equipe: rows(...crewLinhas(c.crew)),
    ocorrencia: rows(
      ['Origem do acionamento', origemCasoLabel(c.origemCaso)],
      ['Solicitação da CER', c.origemCaso === 'cer' ? c.cer?.numero : ''],
      ['Unidade solicitante', c.origemCaso === 'cer' ? c.cer?.unidade : ''],
      ['PULSAR', c.origemCaso === 'pulsar' && c.pulsarInfo ? [c.pulsarInfo.municipio, c.pulsarInfo.regiao && `região de saúde de ${c.pulsarInfo.regiao}`, c.pulsarInfo.ambulancia].filter(Boolean).join(' · ') : ''],
      ['Local', c.sceneLabel],
      ['Caso', c.tag],
      ['Vítimas', c.resumoVitimas],
      ['Coordenadas', coord(c.scene)],
    ),
    vitimas: rows(...(c.vitimas || []).map((x) => [x.nome, x.linha || 'sem dados'])),
    comparativo: rows(...(c.comparativo || []).map((l) => [
      `${l.nome}${l.atual ? ' (destino)' : ''}`,
      [l.sub, l.recursos && recursosTexto(l.recursos),
        `aéreo ${l.air != null ? fmtMin(l.air) : '—'}`, `terrestre ${l.gnd != null ? fmtMin(l.gnd) : '—'}`,
        l.air != null && l.gnd != null ? (l.gnd - l.air >= 0 ? `aéreo ${fmtMin(l.gnd - l.air)} mais rápido` : `terrestre ${fmtMin(l.air - l.gnd)} mais rápido`) : '',
        l.aviso].filter(Boolean).join(' · '),
    ])),
    // o desenho sai no gerarPdf; a linha só diz que há o que desenhar
    croqui: c.croqui ? [['Croqui', 'mapa esquemático']] : [],
    croquiDados: c.croqui || null,
    // fichas das outras vítimas (a da vítima 1 são as seções p_* abaixo)
    tituloFicha1: (c.vitimas || []).length > 1 ? c.vitimas[0].nome : '',
    fichasExtras: (c.fichas || []).map((f) => ({ titulo: f.titulo, secoes: secoesPaciente(f.p) })),
    score: rows(
      ['Score', `${c.score.total} pts — ${c.score.band.label}`],
      ['Critérios marcados', hits.join('; ') || 'nenhum'],
      ['Recomendação', c.rec ? c.rec.title : ''],
      ['Impeditivos', c.gates.ok ? '' : c.gates.fails.map((f) => f.label).join('; ')],
      ...forcados.map((gt) => [
        `Alterado manualmente: ${gt.label}`,
        `automático ${STATUS[gt.status] || 'SEM DADO'} → forçado ${gt.override === 'ok' ? 'OK' : 'NÃO'}. Justificativa: ${val(c.gateJust?.[gt.id]) || 'NÃO INFORMADA'}`,
      ]),
    ),
    trechos: rows(
      ['Decolagem', c.decolagem],
      ...(m?.legs || []).filter((l) => l.min != null).map((l) => [l.label, `${fmtMin(l.min)}${km(l.km)}`]),
      ['Acionamento do terrestre pela CER', g?.acionamentoMin ? fmtMin(g.acionamentoMin) : ''],
      ['Ambulância (terrestre)', c.usa],
      ['Atendimento na cena (terrestre)', g?.toHospMin != null ? fmtMin(g.cenaMin) : ''],
      ['Rota cena → hospital (terrestre)', g?.toHospMin != null ? `${fmtMin(g.toHospMin)}${km(g.distKm)}${g.traffic ? ' · com trânsito' : ''}` : ''],
    ),
    tempos: rows(
      ['Meio de transporte', c.meio],
      ['Aeromédico (total)', m?.airTotal != null ? fmtMin(m.airTotal) : ''],
      ['Terrestre (total)', m?.ground?.total != null ? fmtMin(m.ground.total) : ''],
      ['Diferença', m?.delta != null ? (m.delta > 0 ? `aéreo ${fmtMin(m.delta)} mais rápido` : `terrestre ${fmtMin(-m.delta)} mais rápido`) : ''],
      ['Destino', c.hospital ? c.destinoLabel : ''],
    ),
    pouso: rows(
      ['LZ', c.lzPoint ? `${lzRotulo(c.lzPoint)}${c.lzFixada ? ' (fixada)' : ''} — ${coord(c.lzPoint)}` : ''],
      ['Heliponto de desembarque', c.landingHelipad ? `${c.landingHelipad.name} — ${coord(c.landingHelipad)}` : ''],
    ),
    condicoes: rows(
      [`Meteorologia (cena)${w?.at ? ' · aferida ' + wxHora(w) : ''}`, w ? `vento ${Math.round(w.windKmh || 0)} km/h · rajadas ${Math.round(w.gustKmh || 0)} km/h · vis ${w.visM != null ? (w.visM / 1000).toFixed(1) + ' km' : 's/ dado'} · precip ${w.precip ?? '—'} mm/h` : ''],
      ['METAR SBSV', c.metar],
      ['Janela diurna', c.daylight?.note],
      ['Gates', c.gates.rows.map((g) => `${g.label}: ${g.effective.toUpperCase()}`).join(' · ')],
    ),
    cronologia: rows(...[...MILESTONES, CANCELADO].map((mi) => [mi.label, c.events[mi.id] ? `${hhmm(c.events[mi.id])}${por(mi.id) ? ' · por ' + por(mi.id) : ''}` : ''])),
    intervalos: rows(...INTERVALOS.map(([a, b, label]) => {
      const ta = c.events[a], tb = c.events[b]
      return [label, ta && tb && tb >= ta ? fmtMin(Math.round((tb - ta) / 60000)) : '']
    })),
    intercorrencias: rows(...(c.intercorrencias || []).map((i) => [
      `${fmtClock(i.at)}${i.fase ? ` · após ${MILESTONES.find((mi) => mi.id === i.fase)?.label || i.fase}` : ''}`, i.texto,
    ])),
    obs: rows(['Observações', c.notes]),
    ...secoesPaciente(p),
    // a assinatura sempre "tem conteúdo": é o campo em branco para assinar
    // interno sem médico válido: o PrintModal barra a emissão (assinaturaBloqueada)
    assinaturaBloqueada: c.assinante && !c.assinante.ok ? c.assinante.motivo : '',
    assinatura: [
      ['Médico', (c.assinante && !c.assinante.ok ? '' : [p.medico || c.medico, p.crm].filter(Boolean).join(' — ')) || 'Médico regulador'],
      ['Comandante', 'Comandante da aeronave (GOA/CBMBA)'],
    ],
  }
}

// ---------------- PDF ----------------
// As fontes padrão do PDF (Helvetica) só cobrem o WinAnsi/Latin-1: acentos
// do português passam, mas "₂", "Δ", "≥", emoji etc. sairiam como lixo.
const CP1252 = '€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ'
const TROCA = { '₂': '2', 'Δ': 'dif. ', '≥': '>=', '≤': '<=', '→': '->', 'β': 'beta' }
const pdfText = (s) => Array.from(String(s ?? '').normalize('NFC'))
  .map((ch) => TROCA[ch] ?? ((ch.charCodeAt(0) <= 0xff || CP1252.includes(ch)) ? ch : ''))
  .join('')

// ---------------- croqui da operação ----------------
// Mapa esquemático em vetor (sem imagem de satélite, que o PDF não alcança):
// decolagem, cena/LZ, pouso, hospital, os centros de referência por perto e
// os anéis de 125/300 km em volta da decolagem. Projeção equirretangular —
// em poucas centenas de km o erro some no traço.
const RGB = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16))

// corta o segmento no retângulo (Liang–Barsky); null se fica fora
function cortar(x0, y0, x1, y1, xa, ya, xb, yb) {
  let t0 = 0, t1 = 1
  const dx = x1 - x0, dy = y1 - y0
  for (const [p, q] of [[-dx, x0 - xa], [dx, xb - x0], [-dy, y0 - ya], [dy, yb - y0]]) {
    if (p === 0) { if (q < 0) return null; continue }
    const r = q / p
    if (p < 0) { if (r > t1) return null; if (r > t0) t0 = r } else { if (r < t0) return null; if (r < t1) t1 = r }
  }
  return [x0 + t0 * dx, y0 + t0 * dy, x0 + t1 * dx, y0 + t1 * dy]
}

function desenharCroqui(doc, d, x, y, w, h) {
  const pts = [d.decolagem, d.cena, d.lz, d.pouso, d.hospital].filter(Boolean)
  let minLat = Math.min(...pts.map((p) => p.lat)), maxLat = Math.max(...pts.map((p) => p.lat))
  let minLon = Math.min(...pts.map((p) => p.lon)), maxLon = Math.max(...pts.map((p) => p.lon))
  const latm = ((minLat + maxLat) / 2) * Math.PI / 180
  const kx = Math.cos(latm)
  // folga de 18% e no mínimo ~40 km de lado
  const minSpan = 40 / 111.2
  const cLat = (minLat + maxLat) / 2, cLon = (minLon + maxLon) / 2
  let sLat = Math.max(maxLat - minLat, minSpan) * 1.36
  let sLon = Math.max((maxLon - minLon) * kx, minSpan) * 1.36
  // mesma escala nos dois eixos, preenchendo a caixa
  if (sLon / sLat > w / h) sLat = sLon * h / w; else sLon = sLat * w / h
  minLat = cLat - sLat / 2; maxLat = cLat + sLat / 2
  const lon0 = cLon - sLon / kx / 2
  const px = (p) => [x + ((p.lon - lon0) * kx / sLon) * w, y + ((maxLat - p.lat) / sLat) * h]
  const dentro = ([a, b]) => a >= x && a <= x + w && b >= y && b <= y + h

  doc.setFont('helvetica', 'bold').setFontSize(9.5).setTextColor(20)
  doc.text(pdfText('Croqui da operação'), x, y - 1)
  doc.setDrawColor(170).setLineWidth(0.3).setFillColor(247, 249, 251)
  doc.rect(x, y, w, h, 'FD')

  const linha = (a, b, cor, larg, tracejado) => {
    const c = cortar(...px(a), ...px(b), x, y, x + w, y + h)
    if (!c) return
    doc.setDrawColor(...RGB(cor)).setLineWidth(larg)
    doc.setLineDashPattern(tracejado || [], 0)
    doc.line(...c)
    doc.setLineDashPattern([], 0)
  }
  // anéis de alcance (polígono de 96 lados, cortado na caixa)
  for (const a of ANEIS) {
    const r = a.km / 111.2
    let ant = null
    for (let i = 0; i <= 96; i++) {
      const t = (i / 96) * 2 * Math.PI
      const p = { lat: d.decolagem.lat + r * Math.sin(t), lon: d.decolagem.lon + (r * Math.cos(t)) / kx }
      if (ant) linha(ant, p, a.cor, 0.5, [1.6, 1.2])
      ant = p
    }
    // rótulo no ponto mais ao norte, se couber
    const topo = px({ lat: d.decolagem.lat + r, lon: d.decolagem.lon })
    if (dentro(topo)) {
      doc.setFont('helvetica', 'bold').setFontSize(7).setTextColor(...RGB(a.cor))
      doc.text(pdfText(a.rotulo), topo[0], topo[1] + 3, { align: 'center' })
    }
  }
  // trajeto: decolagem → cena/LZ (contínuo), → pouso (tracejado), pouso → hospital (transbordo)
  const p1 = d.lz || d.cena
  linha(d.decolagem, p1, '#0891b2', 0.8)
  if (d.pouso) linha(p1, d.pouso, '#0891b2', 0.8, [2, 1.4])
  if (d.pouso && d.hospital && haversineKm(d.pouso, d.hospital) > 0.05) linha(d.pouso, d.hospital, '#ea580c', 0.7, [0.6, 1])

  const rotulo = (q, txt, cor = [30, 30, 30], dx = 2.6, dy = -1.6) => {
    doc.setFont('helvetica', 'bold').setFontSize(7).setTextColor(...cor)
    doc.text(pdfText(txt), q[0] + dx, q[1] + dy)
  }
  // centros de referência que caem no desenho
  for (const r of d.refs || []) {
    const q = px(r)
    if (!dentro(q)) continue
    // o destino já tem marcador e nome próprios (com a sigla, abaixo)
    if (d.hospital && haversineKm(r, d.hospital) < 1) continue
    doc.setDrawColor(190, 18, 60).setLineWidth(0.6)
    doc.line(q[0] - 1.4, q[1], q[0] + 1.4, q[1]); doc.line(q[0], q[1] - 1.4, q[0], q[1] + 1.4)
    rotulo(q, `${r.cidade.toUpperCase()} · ${r.sigla}`, [150, 20, 50], r.lado === 'o' ? -2.6 - doc.getTextWidth(pdfText(`${r.cidade.toUpperCase()} · ${r.sigla}`)) : 2.6, r.lado === 's' ? 4 : -1.6)
  }
  const ponto = (p, fill, txt, raio = 1.6) => {
    if (!p) return
    const q = px(p)
    if (!dentro(q)) return
    doc.setDrawColor(255).setLineWidth(0.4).setFillColor(...RGB(fill))
    doc.circle(q[0], q[1], raio, 'FD')
    if (txt) rotulo(q, txt)
  }
  ponto(d.base, '#0e7490', d.decolagem === d.base ? 'Base GOA (decolagem)' : 'Base GOA')
  if (d.decolagem !== d.base) ponto(d.decolagem, '#7c3aed', `Decolagem: ${d.decolagem.name || ''}`)
  ponto(d.cena, '#e11d48', 'Ocorrência', 2)
  if (d.lz) ponto(d.lz, '#059669', 'LZ')
  if (d.pouso && d.hospital && haversineKm(d.pouso, d.hospital) > 0.05) ponto(d.pouso, '#7c3aed', `Pouso: ${d.pouso.name || ''}`)
  const refDest = d.hospital && (d.refs || []).find((r) => haversineKm(r, d.hospital) < 1)
  if (d.hospital) ponto(d.hospital, '#1d4ed8', refDest ? `${d.hospital.name} (${refDest.cidade.toUpperCase()} · ${refDest.sigla})` : d.hospital.name, 1.9)

  // escala e norte
  const kmPorMm = (sLat * 111.2) / h
  const alvo = kmPorMm * w * 0.18
  const passo = [1, 2, 5, 10, 20, 25, 50, 100, 200].find((v) => v >= alvo) || 200
  const larg = passo / kmPorMm
  doc.setDrawColor(40).setLineWidth(0.6)
  doc.line(x + 4, y + h - 4, x + 4 + larg, y + h - 4)
  doc.line(x + 4, y + h - 5.2, x + 4, y + h - 2.8); doc.line(x + 4 + larg, y + h - 5.2, x + 4 + larg, y + h - 2.8)
  doc.setFont('helvetica', 'normal').setFontSize(7).setTextColor(40)
  doc.text(`${passo} km`, x + 4 + larg / 2, y + h - 5.8, { align: 'center' })
  // norte no canto de baixo, longe dos rótulos
  const nx = x + w - 6, ny = y + h - 13
  doc.setFont('helvetica', 'bold').setFontSize(8)
  doc.text('N', nx, ny, { align: 'center' })
  doc.line(nx, ny + 1.5, nx, ny + 7)
  doc.line(nx, ny + 1.5, nx - 1.4, ny + 3.6); doc.line(nx, ny + 1.5, nx + 1.4, ny + 3.6)

  doc.setFont('helvetica', 'normal').setFontSize(7).setTextColor(90)
  const leg = doc.splitTextToSize(pdfText(
    'Linha contínua: voo até a cena/LZ · tracejada: voo ao destino · pontilhada laranja: transbordo de ambulância. ' +
    `Anéis tracejados: ${ANEIS.map((a) => a.rotulo).join(' e ')} em volta da decolagem. Cruz vermelha: centro de referência (cidade · sigla). Esquemático, sem escala de precisão.`
  ), w)
  doc.text(leg, x, y + h + 4)
  doc.setTextColor(0)
  return y + h + 4 + leg.length * 3
}

// Gera o PDF e devolve um Blob. `sel` = ids das seções marcadas.
export async function gerarPdf(conteudo, sel, meta) {
  const [{ jsPDF }, { autoTable }] = await Promise.all([import('jspdf'), import('jspdf-autotable')])
  const doc = new jsPDF({ unit: 'mm', format: 'a4' })
  const M = 14
  const W = doc.internal.pageSize.getWidth()
  let y = 16

  doc.setFont('helvetica', 'bold').setFontSize(14)
  doc.text(pdfText('SkyRescue — Registro de acionamento aeromédico'), M, y)
  y += 6
  doc.setFont('helvetica', 'normal').setFontSize(9).setTextColor(80)
  const linhaMeta = [
    'SAMU 192 Salvador × GOA/CBMBA',
    meta.caseId && `Caso ${meta.caseId}`,
    `Avaliação ${new Date(meta.refMs).toLocaleString('pt-BR')}${meta.refFrozen ? '' : ' (em curso)'}`,
    `Emitido ${new Date().toLocaleString('pt-BR')}`,
  ].filter(Boolean).join(' · ')
  const metaLines = doc.splitTextToSize(pdfText(linhaMeta), W - 2 * M)
  doc.text(metaLines, M, y)
  y += metaLines.length * 4 + 2
  doc.setTextColor(0)

  // prontuário com campo em disputa (editado no servidor e num aparelho sem
  // rede): o documento sai, mas avisando que ainda pode mudar
  if (meta.divergencias > 0) {
    doc.setFont('helvetica', 'bold').setFontSize(9).setTextColor(180, 0, 0)
    const aviso = doc.splitTextToSize(pdfText(
      `ATENÇÃO: ${meta.divergencias} divergência(s) pendente(s) no prontuário deste caso. ` +
      'Há campo(s) da ficha do paciente com dois valores registrados aguardando decisão da equipe; ' +
      'este documento traz o valor atual do servidor e pode ser alterado.'), W - 2 * M)
    doc.text(aviso, M, y + 2)
    y += aviso.length * 4 + 4
    doc.setFont('helvetica', 'normal').setTextColor(0)
  }

  // Ordem do documento. As seções do paciente saem uma vez por vítima: a
  // ficha da vítima 1 e, em seguida, a de cada outra vítima que tem ficha.
  const blocos = []
  let pacienteFeito = false
  for (const s of PRINT_SECTIONS) {
    if (!sel.includes(s.id)) continue
    if (s.grupo !== 'paciente') { blocos.push({ s, linhas: conteudo[s.id] || [] }); continue }
    if (pacienteFeito) continue
    pacienteFeito = true
    const fichas = [{ titulo: conteudo.tituloFicha1 || '', secoes: conteudo }, ...(conteudo.fichasExtras || [])]
    for (const f of fichas) {
      let primeira = true
      for (const sp of PRINT_SECTIONS.filter((x) => x.grupo === 'paciente' && sel.includes(x.id))) {
        const linhas = f.secoes[sp.id] || []
        if (!linhas.length) continue
        blocos.push({ s: sp, linhas, sub: primeira ? f.titulo : '' })
        primeira = false
      }
    }
  }

  const grupos = { voo: 'Voo', paciente: 'Paciente' }
  let grupoAtual = null
  for (const { s, linhas, sub } of blocos) {
    if (!linhas.length) continue
    if (s.id === 'croqui') {
      if (!conteudo.croquiDados) continue
      const H = doc.internal.pageSize.getHeight()
      if (y > H - 150) { doc.addPage(); y = 16 }
      y = desenharCroqui(doc, conteudo.croquiDados, M, y + 4, W - 2 * M, 118) + 3
      continue
    }
    if (s.id === 'assinatura') {
      if (y > 250) { doc.addPage(); y = 20 }
      y += 22
      const col = (W - 2 * M - 10) / 2
      doc.setFont('helvetica', 'normal').setFontSize(10)
      linhas.forEach(([, nome], i) => {
        const x = M + i * (col + 10)
        doc.line(x, y, x + col, y)
        doc.text(doc.splitTextToSize(pdfText(nome), col), x, y + 5)
      })
      doc.setFontSize(8).setTextColor(90)
      const nota = doc.splitTextToSize(pdfText('Documento emitido para assinatura eletrônica no gov.br (assinador.iti.br): faça o upload deste PDF e assine com sua conta gov.br.'), W - 2 * M)
      doc.text(nota, M, y + 11)
      doc.setTextColor(0)
      y += 11 + nota.length * 3.5
      continue
    }
    if (s.grupo !== grupoAtual && grupos[s.grupo]) {
      grupoAtual = s.grupo
      if (y > 260) { doc.addPage(); y = 20 }
      y += 4
      doc.setFont('helvetica', 'bold').setFontSize(11).setTextColor(10, 90, 110)
      doc.text(pdfText(grupos[s.grupo].toUpperCase()), M, y)
      doc.setTextColor(0)
      y += 2
    }
    // várias vítimas: o nome da vítima antes da primeira seção da ficha dela
    if (sub) {
      if (y > doc.internal.pageSize.getHeight() - 40) { doc.addPage(); y = 16 }
      y += 4
      doc.setFont('helvetica', 'bold').setFontSize(10).setTextColor(150, 20, 60)
      doc.text(pdfText(sub), M, y)
      doc.setTextColor(0)
      y += 1
    }
    // título de seção sozinho no pé da página, com as linhas na seguinte, não
    if (y > doc.internal.pageSize.getHeight() - 35) { doc.addPage(); y = 14 }
    autoTable(doc, {
      startY: y + 2,
      margin: { left: M, right: M, bottom: 16 },
      head: [[{ content: pdfText(s.title), colSpan: 2 }]],
      body: linhas.map(([k, v]) => [pdfText(k), pdfText(v)]),
      theme: 'grid',
      styles: { font: 'helvetica', fontSize: 9, cellPadding: 1.8, lineColor: 190, lineWidth: 0.2, textColor: 20 },
      headStyles: s.id === 'pendencias'
        ? { fillColor: [253, 230, 200], textColor: [120, 50, 0], fontStyle: 'bold' }
        : { fillColor: [235, 240, 245], textColor: 20, fontStyle: 'bold' },
      columnStyles: { 0: { cellWidth: 52, fontStyle: 'bold' } },
      rowPageBreak: 'avoid',
    })
    y = doc.lastAutoTable.finalY + 3
  }

  doc.setFont('helvetica', 'normal').setFontSize(7).setTextColor(110)
  const rodape = doc.splitTextToSize(pdfText('Documento de apoio à decisão gerado pelo SkyRescue β. Estimativas indicativas; decisão final: médico regulador e comandante da aeronave.'), W - 2 * M)
  if (y > 280) { doc.addPage(); y = 20 }
  doc.text(rodape, M, y + 4)

  // rodapé em toda página: folha solta de um documento impresso tem que dizer
  // de qual caso é
  const n = doc.getNumberOfPages()
  const H = doc.internal.pageSize.getHeight()
  for (let i = 1; i <= n; i++) {
    doc.setPage(i)
    doc.setFont('helvetica', 'normal').setFontSize(7.5).setTextColor(110)
    doc.text(pdfText(`SkyRescue${meta.caseId ? ' · Caso ' + meta.caseId : ''}`), M, H - 8)
    doc.text(`pág. ${i}/${n}`, W - M, H - 8, { align: 'right' })
  }

  doc.setProperties({ title: `SkyRescue ${meta.caseId || 'caso'}` })
  return doc.output('blob')
}
