// Origem do acionamento do caso: SAMU 192 (ocorrência primária), CER
// (Central Estadual de Regulação, que aciona o GOA para uma unidade do
// interior) ou PULSAR (IAM com supra — o caso nasce da tela do PULSAR).
// Caso antigo, sem o campo, é SAMU.
export const ORIGENS_CASO = [
  { k: 'samu', label: 'SAMU 192', d: 'ocorrência primária' },
  { k: 'cer', label: 'CER', d: 'central estadual de regulação' },
  { k: 'pulsar', label: 'PULSAR', d: 'IAM com supra' },
]
const LONGO = { samu: 'SAMU 192 (ocorrência primária)', cer: 'CER — Central Estadual de Regulação', pulsar: 'PULSAR (IAM com supra)' }
export const origemCasoLabel = (k) => LONGO[k || 'samu'] || LONGO.samu
export const origemCasoCurto = (k) => ORIGENS_CASO.find((o) => o.k === (k || 'samu'))?.label || 'SAMU 192'

// A CER informa ~1 h entre ela acionar o terrestre, a equipe responder e sair
// da base: entra no tempo terrestre do caso da CER (o regulador ajusta no caso)
export const ACIONAMENTO_CER_MIN = 60
export function acionamentoTerrestre(origemCaso, cer) {
  if (origemCaso !== 'cer') return 0
  const v = cer?.acionamento
  return v == null || v === '' || !Number.isFinite(Number(v)) ? ACIONAMENTO_CER_MIN : Math.max(0, Number(v))
}
