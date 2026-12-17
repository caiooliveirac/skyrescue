// ------------------------------------------------------------------
// Várias vítimas na mesma ocorrência.
//
// O caso guarda, em `snapshot.vitimas`, só o que é da OPERAÇÃO e não
// identifica ninguém: número, rótulo curto ("condutor", "carona"), cor da
// triagem, como foi transportada e para onde. Nome, idade, quadro clínico e
// conduta de cada uma ficam na ficha do paciente (tabela própria, PII), com as
// chaves da vítima 2 em diante prefixadas — `v2.nome`, `v3.queixa` (ver
// chaveVitima em lib/patient.js). A vítima 1 usa as chaves de sempre: caso
// antigo, de uma vítima só, continua igual.
//
// Lista vazia = caso de uma vítima só (o padrão).
// ------------------------------------------------------------------
import { MAX_VITIMAS } from './patient.js'

export const CORES = [
  { k: 'vermelho', label: 'Vermelho' },
  { k: 'amarelo', label: 'Amarelo' },
  { k: 'verde', label: 'Verde' },
  { k: 'preto', label: 'Preto' },
]
export const TRANSPORTES = [
  { k: 'goa', label: 'GOA (helicóptero)' },
  { k: 'usa', label: 'USA (suporte avançado)' },
  { k: 'usb', label: 'USB (suporte básico)' },
  { k: 'outro', label: 'Outro meio' },
  { k: 'nao', label: 'Não transportada' },
  { k: 'obito', label: 'Óbito no local' },
]
const COR = Object.fromEntries(CORES.map((c) => [c.k, c.label]))
const TRANSP = Object.fromEntries(TRANSPORTES.map((t) => [t.k, t.label]))
export const corLabel = (k) => COR[k] || ''
export const transporteLabel = (k) => TRANSP[k] || ''

const vazia = (n) => ({ n, rotulo: '', cor: '', transporte: '', hospitalId: '', hospitalNome: '', obs: '' })

// a lista que a tela mostra: nunca vazia (a vítima 1 existe sempre)
export function vitimasDoCaso(lista) {
  const ok = Array.isArray(lista) ? lista.filter((v) => v && Number.isInteger(v.n) && v.n >= 1 && v.n <= MAX_VITIMAS) : []
  return ok.length ? [...ok].sort((a, b) => a.n - b.n) : [vazia(1)]
}

export function novaVitima(lista) {
  const atuais = vitimasDoCaso(lista)
  const n = Math.max(...atuais.map((v) => v.n)) + 1
  return n > MAX_VITIMAS ? null : [...atuais, vazia(n)]
}

export const nomeVitima = (v) => `Vítima ${v.n}${String(v.rotulo || '').trim() ? ` — ${String(v.rotulo).trim()}` : ''}`

// para onde vai a vítima: escolhida, ou o destino do caso quando sobe no GOA
export function destinoVitima(v, hospitals, hospitalDoCaso) {
  if (v.hospitalId) return (hospitals || []).find((h) => h.id === v.hospitalId)?.name || v.hospitalNome || ''
  return v.transporte === 'goa' && hospitalDoCaso ? hospitalDoCaso.name : ''
}

// "3 vítimas · 1 no GOA · 2 terrestre" (nada quando é uma só)
export function resumoVitimas(lista) {
  const vs = vitimasDoCaso(lista)
  if (vs.length < 2) return ''
  const goa = vs.filter((v) => v.transporte === 'goa').length
  const terr = vs.filter((v) => ['usa', 'usb', 'outro'].includes(v.transporte)).length
  return [`${vs.length} vítimas`, goa && `${goa} no GOA`, terr && `${terr} terrestre`].filter(Boolean).join(' · ')
}

// uma linha por vítima (PDF e briefing) — sem dado pessoal
export function linhaVitima(v, hospitals, hospitalDoCaso) {
  const dest = destinoVitima(v, hospitals, hospitalDoCaso)
  return [corLabel(v.cor), transporteLabel(v.transporte) || 'transporte a definir', dest && `→ ${dest}`, String(v.obs || '').trim()]
    .filter(Boolean).join(' · ')
}
