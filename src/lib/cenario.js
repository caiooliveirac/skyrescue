// Regras do cenário que a tela de operação (App.jsx) e a de simulação
// (components/Simulador.jsx) dividem — os mesmos números e os mesmos avisos
// nas duas, sem cópia que um dia diverge.
import { haversineKm } from './geo.js'
import { rangeCheck } from './mission.js'
import { fonteTransbordo, limiteKm } from './route-check.js'

// condição "Local de pouso viável": LZ escolhida pelo usuário conta como ok
export function statusLz({ lzList, lzErr, manualLz, lzLock }) {
  if (manualLz || lzLock) return 'ok' // o regulador escolheu (e fixou) o ponto
  if (lzErr) return 'unknown'
  if (!lzList) return 'unknown'
  if (!lzList.length) return 'fail'
  return lzList.some((c) => c.suitKey !== 'restrita' && !c.obstFlag) ? 'ok' : 'warn'
}

// alertas de segurança do painel "Alertas de segurança"
// weather: status combinado da meteo (cena + base) — 'ok' | 'warn' | 'fail' | 'unknown'
export function alertasDoCenario({ cfg, hospital, landingHelipad, lzPoint, scene, daylight, weather, routeErr, mission, xferRoute, origin }) {
  const out = []
  if (!cfg.base.verified) out.push({ level: 'warn', text: 'Posição da base aérea é aproximada — ajuste em Config.' })
  if (hospital && !hospital.verified) out.push({ level: 'info', text: `Posição de ${hospital.name} é aproximada — ajuste em Config.` })
  if (hospital && !hospital.heliponto) {
    if (landingHelipad) {
      out.push({ level: 'info', text: `${hospital.name} sem heliponto próprio: desembarque no ${landingHelipad.name} + transbordo de ambulância (+${Math.round(mission?.finalMin ?? cfg.times.transbordoMin)} min, ${fonteTransbordo(xferRoute)}).${landingHelipad.kind === 'privado' ? ' Heliponto da rede privada — coordenar previamente o uso.' : ''}` })
      // rota do mapa absurda para um trecho curto: diz qual regra descartou e o que entrou no lugar
      const dx = xferRoute?.descartada
      if (dx) {
        out.push({ level: 'warn', text: `Rota do mapa ${landingHelipad.name} → ${hospital.name} deu ${dx.distKm.toFixed(1)} km para ${dx.retaKm.toFixed(1)} km em linha reta — descartada (limite ${limiteKm(dx.retaKm).toFixed(1)} km: 3× a linha reta, com folga mínima de 5 km — acima disso costuma ser erro de encaixe na via). O transbordo usa ${xferRoute.estimada ? `estimativa pela linha reta (${xferRoute.distKm.toFixed(1)} km a 30 km/h)` : `a rota OSRM (${xferRoute.distKm.toFixed(1)} km)`}. Confirme o trajeto com a equipe de solo.` })
      }
      // ponto de desembarque longe do hospital: posição errada na Config (ex.: heliponto novo que ficou na posição da base)
      const dLand = haversineKm(landingHelipad, hospital)
      if (dLand > 10) out.push({ level: 'warn', text: `${landingHelipad.name} fica a ${dLand.toFixed(0)} km de ${hospital.name} em linha reta — transbordo longo. Confira as posições em Config.` })
    } else {
      out.push({ level: 'info', text: `${hospital.name} sem heliponto operacional: previsto pouso em LZ + transbordo (+${cfg.times.transbordoMin} min).` })
    }
  }
  if (lzPoint && scene) {
    const d = Math.round(haversineKm(scene, lzPoint) * 1000)
    if (d > 800) out.push({ level: 'warn', text: `LZ selecionada a ${d} m do paciente — considerar tempo/meio de deslocamento da equipe.` })
  }
  if (lzPoint && lzPoint.obstFlag) out.push({ level: 'warn', text: `LZ selecionada tem ${lzPoint.obstWhat} a ~${lzPoint.obstNear} m — reconhecimento visual obrigatório.` })
  if (daylight.status === 'warn' || daylight.status === 'fail') out.push({ level: daylight.status === 'fail' ? 'fail' : 'warn', text: daylight.note })
  if (weather === 'warn') out.push({ level: 'warn', text: 'Meteorologia marginal — validar com o GOA/piloto antes de progredir.' })
  if (weather === 'fail') out.push({ level: 'fail', text: 'Meteorologia desfavorável detectada (ver painel).' })
  if (routeErr) out.push({ level: 'warn', text: 'Falha ao calcular rota terrestre (OSRM). Tempos terrestres indisponíveis.' })
  if (cfg.ops.pickupEnabled && scene && mission && !mission.pickup) out.push({ level: 'warn', text: 'Embarque de equipe SAMU habilitado, mas o heliponto de embarque configurado não é válido (hospital sem heliponto próprio?). Ajuste em Config.' })
  if (mission && mission.delta != null && mission.delta <= 0) out.push({ level: 'info', text: 'Neste cenário a via terrestre chega antes — o aéreo tende a não compensar.' })
  if (rangeCheck(mission?.missionKm, cfg.aircraft).status === 'fail') out.push({ level: 'fail', text: rangeCheck(mission.missionKm, cfg.aircraft).note })
  if (origin && scene) out.push({ level: 'info', text: `Decolagem de ${origin.name}, não da base: o voo de ida sai de lá${origin.airborne ? ' e sem tempo de decolagem (aeronave já em voo)' : ''}; o retorno no fim da missão segue para a base. Autonomia: o voo anterior não entra na conta — confirme o combustível com o comandante.` })
  return out
}
