import { haversineKm } from './geo.js'
import { fonteTransbordo } from './route-check.js'

// ---------------- Modelo de tempos ----------------
// AÉREO  = acionamento + [pickup equipe] + voo(origem→cena) + embarque
//          + voo(cena→ponto de pouso) + desembarque (heliponto próprio)
//          OU transbordo (heliponto de apoio / LZ → ambulância → hospital)
// TERRESTRE = ETA ambulância→cena + atendimento na cena + rota(cena→hospital)×fator trânsito
// transferRoute: rota terrestre heliponto de desembarque → hospital (quando o
// hospital não tem heliponto). Sem ela, vale o transbordoMin fixo da Config.
// origin: de onde a aeronave decola quando NÃO é da base — ocorrências
// emendadas (deixou o paciente no HS e segue de lá) ou desvio em voo. Sem ele
// o voo de ida saía sempre de Simões Filho e o tempo aéreo ficava
// superestimado. O retorno no fim da missão continua sendo para a base.
export function computeMission({ cfg, scene, origin, hospital, lzPoint, landingHelipad, groundRoute, transferRoute, ambulanceEtaMin, acionamentoMin = 0 }) {
  if (!scene) return null
  const { base, aircraft: ac, times: t, ground, ops } = cfg
  const p1 = lzPoint || scene
  const from = origin || base
  const legs = []

  // ponto onde a aeronave pousa no destino:
  // heliponto do próprio hospital > heliponto de apoio > o próprio hospital (LZ genérica + transbordo)
  const landing = hospital ? (hospital.heliponto ? hospital : landingHelipad || hospital) : null

  let dOut = 0
  let flightOutMin = 0
  let pickup = null
  // a equipe SAMU embarca no heliponto intermediário só quando a aeronave sai
  // da base: emendando ocorrências, ela já está a bordo
  if (!origin && ops.pickupEnabled && ops.pickupHospitalId) {
    pickup = cfg.hospitals.find((h) => h.id === ops.pickupHospitalId && h.heliponto) || null
  }
  if (pickup) {
    const d1 = haversineKm(base, pickup) * ac.routeFactor
    const d2 = haversineKm(pickup, p1) * ac.routeFactor
    dOut = d1 + d2
    flightOutMin = (dOut / ac.cruiseKmh) * 60 + t.pickupStopMin
    legs.push({ k: 'voo_pickup', label: `Voo base → ${pickup.name} (equipe SAMU)`, min: (d1 / ac.cruiseKmh) * 60, km: d1 })
    legs.push({ k: 'pickup', label: 'Embarque da equipe SAMU', min: t.pickupStopMin })
    legs.push({ k: 'voo_ida', label: 'Voo → cena', min: (d2 / ac.cruiseKmh) * 60, km: d2 })
  } else {
    dOut = haversineKm(from, p1) * ac.routeFactor
    flightOutMin = (dOut / ac.cruiseKmh) * 60
    legs.push({ k: 'voo_ida', label: `Voo ${origin ? origin.name : 'base'} → cena`, min: flightOutMin, km: dOut })
  }
  // já em voo (desvio de rota): não há acionamento → decolagem a esperar
  const acionMin = origin?.airborne ? 0 : t.acionamentoMin

  const dSH = landing ? haversineKm(p1, landing) * ac.routeFactor : null
  const flightBackMin = dSH != null ? (dSH / ac.cruiseKmh) * 60 : null
  // transbordo = desembarque no heliponto + ambulância até o hospital pela rota
  // real (o traço reto subestimava: IML → HGE não é linha reta). Sem rota
  // (OSRM fora, LZ genérica) cai no transbordoMin fixo.
  // a estimativa pela linha reta (rota do mapa descartada) já usa velocidade
  // urbana: não leva o fator de trânsito do OSRM por cima
  const xferMin = transferRoute
    ? t.desembarqueMin + transferRoute.durMin * (transferRoute.traffic || transferRoute.estimada ? 1 : ground.trafficFactor)
    : null
  const finalMin = hospital ? (hospital.heliponto ? t.desembarqueMin : xferMin ?? t.transbordoMin) : null

  const airTotal =
    hospital != null && flightBackMin != null
      ? acionMin + flightOutMin + t.embarqueMin + flightBackMin + finalMin
      : null

  const allLegs = [
    { k: 'acionamento', label: origin?.airborne ? 'Aeronave já em voo — sem tempo de decolagem' : 'Acionamento → decolagem', min: acionMin },
    ...legs,
    { k: 'embarque', label: 'Pouso na cena + embarque do paciente', min: t.embarqueMin },
  ]
  if (hospital) {
    const dest = hospital.heliponto ? hospital.name : landingHelipad ? landingHelipad.name : hospital.name
    allLegs.push({ k: 'voo_volta', label: `Voo cena → ${dest}`, min: flightBackMin, km: dSH })
    allLegs.push({
      k: 'final',
      label: hospital.heliponto
        ? 'Desembarque no heliponto do hospital'
        : landingHelipad
          ? `Transbordo ${landingHelipad.name} → ${hospital.name} (${fonteTransbordo(transferRoute)})` // o km vai no campo km (tabela e PDF)
          : 'Pouso em LZ + transbordo terrestre até o hospital',
      min: finalMin,
      km: transferRoute?.distKm ?? undefined,
    })
  }

  // terrestre — rota traffic-aware (Google) já embute o trânsito;
  // o fator manual só se aplica ao OSRM (sem trânsito em tempo real)
  const gFactor = groundRoute?.traffic ? 1 : ground.trafficFactor
  const gToHospMin = groundRoute ? groundRoute.durMin * gFactor : null
  const eta = ambulanceEtaMin != null && ambulanceEtaMin !== '' ? Number(ambulanceEtaMin) : null
  // acionamento do terrestre por outra central (CER: ~1 h até a equipe sair)
  const acion = Number(acionamentoMin) || 0
  const gTotal = eta != null && gToHospMin != null ? acion + eta + t.cenaMin + gToHospMin : null
  const gPartial = gToHospMin != null ? acion + t.cenaMin + gToHospMin : null // sem ETA da ambulância

  const delta = airTotal != null && gTotal != null ? gTotal - airTotal : null
  // sem ponto de pouso resolvido, assume retorno da cena (piso realista p/ autonomia)
  const dReturn = landing ? haversineKm(landing, base) * ac.routeFactor : origin ? haversineKm(p1, base) * ac.routeFactor : dOut
  const missionKm = dOut + (dSH || 0) + dReturn
  const returnMin = (dReturn / ac.cruiseKmh) * 60
  const missionEndMin = airTotal != null ? airTotal + returnMin : null // aeronave de volta à base

  return {
    legs: allLegs,
    airTotal,
    returnMin,
    missionEndMin,
    flightOutMin,
    origin: origin ? { name: origin.name, lat: origin.lat, lon: origin.lon } : null,
    pickup,
    landing: landing ? { lat: landing.lat, lon: landing.lon, name: landing.name, isHelipad: !!(hospital?.heliponto || landingHelipad) } : null,
    landingHelipad: landingHelipad || null,
    ground: { acionamentoMin: acion, etaMin: eta, cenaMin: t.cenaMin, toHospMin: gToHospMin, total: gTotal, partial: gPartial, distKm: groundRoute?.distKm ?? null, traffic: !!groundRoute?.traffic },
    finalMin,
    delta,
    missionKm,
    dOut,
    dSH,
  }
}

// checks automáticos do checklist a partir da missão calculada
export function autoChecks(mission) {
  if (!mission) return { t_60: null, t_reduz: null }
  const g = mission.ground
  const gKnown = g.total != null ? g.total : g.partial
  const t60 = gKnown != null ? gKnown > 60 : null
  let reduz = null
  if (mission.airTotal != null && g.total != null) {
    reduz = g.total - mission.airTotal >= 20 || mission.airTotal <= 0.7 * g.total
  }
  return { t_60: t60, t_reduz: reduz }
}

// ---------------- Meteorologia ----------------
const TS_CODES = [95, 96, 99]
const HEAVY_CODES = [65, 67, 82, 86]
const FOG_CODES = [45, 48]

export const WMO_LABEL = {
  0: 'Céu limpo', 1: 'Predomínio de sol', 2: 'Parcialmente nublado', 3: 'Nublado',
  45: 'Nevoeiro', 48: 'Nevoeiro c/ gelo', 51: 'Garoa leve', 53: 'Garoa', 55: 'Garoa intensa',
  61: 'Chuva leve', 63: 'Chuva moderada', 65: 'Chuva forte', 80: 'Pancadas leves',
  81: 'Pancadas moderadas', 82: 'Pancadas fortes', 95: 'Trovoada', 96: 'Trovoada c/ granizo', 99: 'Trovoada severa',
}

export function classifyWeather(w) {
  if (!w) return { level: 'unknown', reasons: ['Sem dados meteorológicos'] }
  const reasons = []
  let level = 'ok'
  const bump = (l) => { if (l === 'fail' || (l === 'warn' && level === 'ok')) level = l }

  if (TS_CODES.includes(w.code)) { reasons.push('Trovoada na área'); bump('fail') }
  if (w.visM != null && w.visM < 3000) { reasons.push(`Visibilidade ${(w.visM / 1000).toFixed(1)} km (<3 km)`); bump('fail') }
  else if (w.visM != null && w.visM < 5000) { reasons.push(`Visibilidade reduzida ${(w.visM / 1000).toFixed(1)} km`); bump('warn') }
  if (w.gustKmh != null && w.gustKmh > 65) { reasons.push(`Rajadas ${Math.round(w.gustKmh)} km/h (>35 kt)`); bump('fail') }
  else if (w.gustKmh != null && w.gustKmh >= 46) { reasons.push(`Rajadas ${Math.round(w.gustKmh)} km/h`); bump('warn') }
  if (w.precip != null && w.precip > 7) { reasons.push(`Chuva forte ${w.precip} mm/h`); bump('fail') }
  else if (w.precip != null && w.precip >= 2) { reasons.push(`Chuva ${w.precip} mm/h`); bump('warn') }
  if (HEAVY_CODES.includes(w.code)) { reasons.push(WMO_LABEL[w.code] || 'Precipitação forte'); bump('warn') }
  if (FOG_CODES.includes(w.code)) { reasons.push('Nevoeiro'); bump(w.visM != null && w.visM < 3000 ? 'fail' : 'warn') }
  if (w.cloud != null && w.cloud >= 90) { reasons.push(`Cobertura de nuvens ${w.cloud}%`); bump('warn') }

  if (!reasons.length) reasons.push('Sem restrições relevantes detectadas')
  return { level, reasons }
}

// pior condição entre cena e base
export function combinedWeatherStatus(wScene, wBase) {
  const order = { fail: 3, warn: 2, unknown: 1, ok: 0 }
  const a = classifyWeather(wScene)
  const b = classifyWeather(wBase)
  return order[a.level] >= order[b.level] ? a.level : b.level
}

// ---------------- Janela diurna (VFR) ----------------
// `refMs` é a hora de referência da avaliação — a hora do acionamento, não a
// hora em que a tela é redesenhada ou o registro é impresso. Sem essa âncora o
// mesmo caso vira "inviável" só por ser reimpresso mais tarde.
export function daylightCheck({ sunsetISO, airTotalMin, nightAllowed, marginMin, refMs }) {
  if (nightAllowed) return { status: 'ok', note: 'Operação noturna habilitada — verificar critérios específicos (LZ iluminada).' }
  if (!sunsetISO || airTotalMin == null) return { status: 'unknown', note: 'Sem dados de pôr do sol ou tempos.' }
  const ref = new Date(refMs ?? Date.now())
  const sunset = new Date(sunsetISO)
  const end = new Date(ref.getTime() + airTotalMin * 60000)
  const slackMin = (sunset - end) / 60000
  const base = `partida ~${fmtHM(ref)}`
  if (slackMin < marginMin) {
    return { status: 'fail', ref, sunset, end, slackMin, note: `${base}: aeronave pousaria de volta na base ~${fmtHM(end)}, pôr do sol ${fmtHM(sunset)} (margem < ${marginMin} min).` }
  }
  if (slackMin < marginMin + 40) {
    return { status: 'warn', ref, sunset, end, slackMin, note: `${base}: janela apertada — retorno à base ~${fmtHM(end)}, pôr do sol ${fmtHM(sunset)}.` }
  }
  return { status: 'ok', ref, sunset, end, slackMin, note: `${base}: pôr do sol ${fmtHM(sunset)} — janela suficiente.` }
}

function fmtHM(d) {
  return d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })
}

export function rangeCheck(missionKm, aircraft) {
  if (missionKm == null) return { status: 'unknown' }
  const limit = aircraft.rangeKm * 0.8
  return {
    status: missionKm <= limit ? 'ok' : 'fail',
    missionKm,
    limit,
    note: `Percurso total ~${Math.round(missionKm)} km (limite prudencial ${Math.round(limit)} km).`,
  }
}
