// ------------------------------------------------------------------
// Centros de referência do interior (AVC / IAM) — lista passada pela
// regulação em 17/12/2026, por cidade, com o que cada hospital oferece:
// trombolítico, tomografia (TC) e hemodinâmica (24 h, com restrição de dias
// ou hoje inoperante).
//
// É a fonte única desses hospitais no front: entram na lista de hospitais da
// Config (config.js), no seletor de destino agrupados por cidade, na tela do
// PULSAR, no comparativo de tempos e nos pinos com nome do mapa. O que cada
// um oferece é lido daqui (recursosDe), não da Config do aparelho — a Config
// guardada no navegador não recebe campo novo de hospital que já existia.
//
// `pulsarId` liga o hospital ao da lista do PULSAR (server/db/
// pulsar-referencias.json), que usa ids próprios.
// `cidade` é onde o hospital fica (nome no mapa); `grupo` é a cidade de
// referência sob a qual a regulação o lista (o HAN, em Salvador, é a
// hemodinâmica da referência de Camaçari).
// ------------------------------------------------------------------
import { haversineKm } from './geo.js'

export const HOSPITAIS_REF = [
  { id: 'hg-camacari', pulsarId: 'hg-camacari', sigla: 'HGC', name: 'Hospital Geral de Camaçari', cidade: 'Camaçari', grupo: 'Camaçari',
    lat: -12.7031913, lon: -38.3014254, recursos: { trombolitico: true, tc: true, hemodinamica: null } },
  { id: 'ananery', sigla: 'HAN', name: 'Hospital Ana Nery', cidade: 'Salvador', grupo: 'Camaçari', lado: 'o',
    lat: -12.957342119006197, lon: -38.49581480026246, recursos: { trombolitico: false, tc: false, hemodinamica: 'sim' } },
  { id: 'hgpv', pulsarId: 'jequie', sigla: 'HGPV', name: 'Hospital Geral Prado Valadares', cidade: 'Jequié', grupo: 'Jequié',
    lat: -13.854, lon: -40.0791, recursos: { trombolitico: true, tc: true, hemodinamica: '24h' } },
  { id: 'hecb', sigla: 'HECB', name: 'Hospital Estadual Costa das Baleias', cidade: 'Teixeira de Freitas', grupo: 'Teixeira de Freitas',
    lat: -17.5493166, lon: -39.7304969, recursos: { trombolitico: true, tc: true, hemodinamica: 'restrita' } },
  { id: 'hrlem', pulsarId: 'hrlem', sigla: 'HRLEM', name: 'Hospital Regional Deputado Luís Eduardo Magalhães', cidade: 'Porto Seguro', grupo: 'Porto Seguro',
    lat: -16.4222236, lon: -39.1012462, recursos: { trombolitico: true, tc: true, hemodinamica: null } },
  { id: 'ames', sigla: 'AMES', name: 'Hospital Ames', cidade: 'Eunápolis', grupo: 'Porto Seguro', verified: false,
    lat: -16.3754422, lon: -39.5818796, recursos: { trombolitico: false, tc: false, hemodinamica: 'sim' },
    nota: 'Posição do Hospital Ames de Eunápolis (OpenStreetMap) — a lista diz só "Ames": confirmar se é esta a unidade de hemodinâmica da referência de Porto Seguro.' },
  { id: 'mario-dourado', pulsarId: 'mario-dourado', sigla: 'HRMDS', name: 'Hospital Regional Dr. Mário Dourado Sobrinho', cidade: 'Irecê', grupo: 'Irecê', lado: 'o',
    lat: -11.3055431, lon: -41.8547329, recursos: { trombolitico: true, tc: true, hemodinamica: 'inoperante' } },
  { id: 'vicentina-goulart', pulsarId: 'vicentina-goulart', sigla: 'HRVG', name: 'Hospital Regional Vicentina Goulart', cidade: 'Jacobina', grupo: 'Jacobina',
    lat: -11.190199, lon: -40.5163649, recursos: { trombolitico: true, tc: true, hemodinamica: null } },
  { id: 'dantas-biao', pulsarId: 'dantas-biao', sigla: 'HRDB', name: 'Hospital Regional Dantas Bião', cidade: 'Alagoinhas', grupo: 'Alagoinhas',
    lat: -12.1382252, lon: -38.4167256, recursos: { trombolitico: true, tc: true, hemodinamica: null } },
  { id: 'litoral-norte', pulsarId: 'litoral-norte', sigla: 'HELN', name: 'Hospital Estadual do Litoral Norte', cidade: 'Alagoinhas', grupo: 'Alagoinhas', lado: 'o', verified: false,
    lat: -12.1745, lon: -38.4138, recursos: { trombolitico: true, tc: true, hemodinamica: 'restrita' },
    nota: 'Posição aproximada: BR-110, km 3, ao lado da UNEB.' },
  { id: 'santa-tereza', pulsarId: 'santa-tereza', sigla: 'HGST', name: 'Hospital Geral Santa Tereza', cidade: 'Ribeira do Pombal', grupo: 'Ribeira do Pombal',
    lat: -10.8369785, lon: -38.5392782, recursos: { trombolitico: true, tc: true, hemodinamica: null } },
]

// cidades de referência, na ordem da lista da regulação
export const CENTROS = [...new Set(HOSPITAIS_REF.map((h) => h.grupo))]
  .map((grupo) => ({ grupo, hospitais: HOSPITAIS_REF.filter((h) => h.grupo === grupo) }))

const POR_ID = new Map(HOSPITAIS_REF.map((h) => [h.id, h]))
const POR_PULSAR = new Map(HOSPITAIS_REF.filter((h) => h.pulsarId).map((h) => [h.pulsarId, h]))

export const refDe = (id) => POR_ID.get(id) || null
export const refDoPulsar = (pulsarId) => POR_PULSAR.get(pulsarId) || null
export const recursosDe = (id) => POR_ID.get(id)?.recursos || null

// hemodinâmica que funciona hoje (com restrição de dias ainda conta: depende do dia)
export const temHemodinamica = (r) => Boolean(r?.hemodinamica) && r.hemodinamica !== 'inoperante'

const HEMO = {
  sim: 'Hemodinâmica',
  '24h': 'Hemodinâmica 24 h',
  restrita: 'Hemodinâmica (restrição de dias)',
  inoperante: 'Hemodinâmica inoperante',
}

// [{k, label, nivel}] — nivel: ok | warn | off
export function recursosChips(r) {
  if (!r) return []
  const out = []
  if (r.trombolitico) out.push({ k: 'tromb', label: 'Trombolítico', nivel: 'ok' })
  if (r.tc) out.push({ k: 'tc', label: 'TC', nivel: 'ok' })
  if (r.hemodinamica) {
    out.push({ k: 'hemo', label: HEMO[r.hemodinamica] || 'Hemodinâmica', nivel: r.hemodinamica === 'inoperante' ? 'off' : r.hemodinamica === 'restrita' ? 'warn' : 'ok' })
  }
  return out
}

export const recursosTexto = (r) => recursosChips(r).map((c) => c.label).join(' · ')

// Hospital no formato da Config (config.js → DEFAULTS.hospitals). Sem
// heliponto próprio conhecido: o cálculo pousa perto e soma o transbordo.
// Tags alimentam a ★ de "compatível com o perfil clínico" do seletor.
export function hospitalDaConfig(h) {
  const r = h.recursos
  const tags = []
  if (r.trombolitico && r.tc) tags.push('avc')
  if (r.trombolitico || temHemodinamica(r)) tags.push('iam')
  if (temHemodinamica(r)) tags.push('hemodinamica')
  return {
    id: h.id, name: h.name, tags, referencia: true, cidade: h.cidade,
    addr: `${h.name}, ${h.cidade} - BA`,
    lat: h.lat, lon: h.lon, heliponto: false, verified: h.verified !== false,
    note: `Centro de referência — ${h.grupo === h.cidade ? h.cidade : `${h.grupo} (fica em ${h.cidade})`}: ${recursosTexto(r)}.${h.nota ? ' ' + h.nota : ''}`,
  }
}

// ---------------- alcance da aeronave ----------------
// Anéis em volta de onde a aeronave decola: quase transparentes, só a cor
// marcando até onde vai cada faixa.
export const ANEIS = [
  { km: 125, cor: '#34d399', rotulo: '125 km' },
  { km: 300, cor: '#f59e0b', rotulo: '300 km' },
]

// ---------------- comparativo de destino ----------------
// Hospitais que valem comparar com o destino atual: os outros da mesma cidade
// de referência, os compatíveis com o perfil clínico (tags) mais próximos e,
// se nada disso, os centros de referência mais próximos. `max` inclui o atual.
export function candidatosComparar({ scene, atual, hospitals, tags = [], extras = [], max = 4 }) {
  if (!scene) return []
  const lista = hospitals || []
  const out = []
  const por = (id) => lista.find((h) => h.id === id)
  const pega = (h) => { if (h && !out.some((x) => x.id === h.id)) out.push(h) }
  pega(atual)
  for (const id of extras) pega(por(id))
  const ref = atual ? refDe(atual.id) : null
  if (ref) for (const h of HOSPITAIS_REF) if (h.grupo === ref.grupo) pega(por(h.id))
  const dist = (h) => haversineKm(scene, h)
  const want = new Set(tags)
  const compat = lista.filter((h) => !h.avulso && h.tags?.some((t) => want.has(t))).sort((a, b) => dist(a) - dist(b))
  const resto = want.size ? compat : lista.filter((h) => refDe(h.id)).sort((a, b) => dist(a) - dist(b))
  for (const h of resto) { if (out.length >= max) break; pega(h) }
  return out.slice(0, max + extras.length)
}
