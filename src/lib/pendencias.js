// ------------------------------------------------------------------
// O que falta para o caso ficar DOCUMENTADO — não para decidir.
//
// A decisão de acionar nunca espera papel: nada aqui bloqueia salvar, marcar
// horário ou acionar o grupo. A lista aparece para quem preenche (card
// "Documentação do caso", selos no hub, campos com *) e sai impressa no PDF
// enquanto não zerar, para a cobrança ser visível também no papel.
//
// `onde` = tela do celular em que o item se resolve (ver VIEWS no App).
// ------------------------------------------------------------------
import { PATIENT_SECTIONS, chaveVitima, CASO_KEYS } from './patient.js'
import { vitimasDoCaso, nomeVitima } from './vitimas.js'
import { MILESTONES } from '../components/Tracking.jsx'
import { CREW_SLOTS, slotNome } from './crew.js'

const vazio = (v) => String(v ?? '').trim() === ''
export const REQ_PACIENTE = PATIENT_SECTIONS.flatMap((s) => s.fields.filter((f) => f.req))

export function pendencias({ scene, hits, gates, gateJust, patient, events, crew, vitimas }) {
  const out = []
  if (!scene) out.push({ id: 'cena', label: 'Local da ocorrência', onde: 'caso' })
  if (!hits.length) out.push({ id: 'criterios', label: 'Critérios de gravidade (nenhum marcado)', onde: 'caso' })
  for (const g of gates.rows) {
    if (g.override && vazio(gateJust?.[g.id])) {
      out.push({ id: 'just_' + g.id, label: `Justificativa de "${g.label}" forçado ${g.override === 'ok' ? 'OK' : 'NÃO'}`, onde: 'fatores' })
    }
  }
  for (const f of REQ_PACIENTE) {
    if (vazio(patient?.[f.k])) out.push({ id: 'p_' + f.k, label: `Paciente: ${f.label}`, onde: 'paciente' })
  }
  // as outras vítimas que subiram no GOA também precisam de ficha documentada
  for (const v of vitimasDoCaso(vitimas)) {
    if (v.n === 1 || v.transporte !== 'goa') continue
    for (const f of REQ_PACIENTE) {
      if (CASO_KEYS.includes(f.k)) continue
      if (vazio(patient?.[chaveVitima(v.n, f.k)])) out.push({ id: `p${v.n}_${f.k}`, label: `Paciente: ${nomeVitima(v)} — ${f.label}`, onde: 'paciente' })
    }
  }
  // horários só são cobrados depois que houve acionamento — caso que ficou no
  // terrestre não tem voo para documentar
  // envio cancelado: os marcos que não aconteceram não são pendência
  if (events?.decisao && !events.cancelado) {
    // quem voou: mesma regra dos horários — só existe depois do acionamento
    for (const sl of CREW_SLOTS) {
      if (sl.req && !slotNome(crew, sl.k)) out.push({ id: 'e_' + sl.k, label: `Equipe: ${sl.label}`, onde: 'equipe' })
    }
    for (const m of MILESTONES) {
      if (!events[m.id]) out.push({ id: 'h_' + m.id, label: `Horário: ${m.label}`, onde: 'missao' })
    }
  }
  return out
}
