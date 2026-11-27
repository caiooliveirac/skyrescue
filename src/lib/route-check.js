import { haversineKm } from './geo.js'

// Conferência da rota do TRANSBORDO (ponto de pouso no destino → hospital).
//
// O transbordo é um trecho curto de ambulância. Quando a rota do mapa sai
// muitas vezes maior que a linha reta, quase sempre é erro de encaixe na via:
// o ponto "gruda" numa rodovia sem retorno ou numa rua do outro lado da serra
// ou do rio, e um trecho de 5 km vira 70 km. Esse tempo entra inteiro no
// tempo aéreo e faz o helicóptero parecer não valer a pena (caso real: LZ
// perto do Hospital Regional Vicentina Goulart, em Jacobina).
//
// Regra: rota com mais de 3× a linha reta (e mais de 5 km acima dela) é
// descartada. Se veio do Google, o OSRM dá a segunda opinião; se as duas
// forem absurdas, vale uma estimativa pela linha reta. O motivo sempre vai
// para a tela (campo `descartada`).
export const XFER_MAX_FATOR = 3        // até 3× a linha reta é normal em cidade
export const XFER_FOLGA_KM = 5         // folga p/ trechos curtíssimos (contorno de quarteirão, mão única)
export const XFER_FATOR_VIARIO = 1.4   // linha reta → percurso viário típico
export const XFER_KMH_ESTIMADA = 30    // ambulância em área urbana, sem rota

export function limiteKm(retaKm) {
  return Math.max(retaKm * XFER_MAX_FATOR, retaKm + XFER_FOLGA_KM)
}

// sem distância informada não há o que julgar: aceita
export function rotaPlausivel(rota, retaKm) {
  if (!rota || !(rota.distKm > 0)) return true
  return rota.distKm <= limiteKm(retaKm)
}

export function estimativaPelaReta(retaKm) {
  const distKm = retaKm * XFER_FATOR_VIARIO
  return { durMin: (distKm / XFER_KMH_ESTIMADA) * 60, distKm, geo: null, traffic: false, estimada: true }
}

// principal: rota normal (Google c/ trânsito, OSRM reserva) — se lançar, o
// erro sobe e o app segue com o transbordo fixo da Config, como antes.
// reserva: OSRM, chamado só quando a principal veio do Google e é absurda.
export async function conferirTransbordo(a, b, { principal, reserva }) {
  const retaKm = haversineKm(a, b)
  const r = await principal()
  if (rotaPlausivel(r, retaKm)) return r
  const descartada = { distKm: r.distKm, durMin: r.durMin, traffic: !!r.traffic, retaKm }
  if (r.traffic && reserva) {
    try {
      const o = await reserva()
      if (rotaPlausivel(o, retaKm)) return { ...o, descartada }
    } catch (e) { /* sem segunda opinião: vale a estimativa */ }
  }
  return { ...estimativaPelaReta(retaKm), descartada }
}

// texto curto da fonte do tempo do transbordo (legenda e alerta)
export function fonteTransbordo(r) {
  if (!r) return 'estimativa fixa'
  if (r.estimada) return 'estimativa pela linha reta'
  return r.traffic ? 'rota c/ trânsito' : 'rota OSRM'
}
