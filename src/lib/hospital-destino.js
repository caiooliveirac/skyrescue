// Hospital de destino FORA da lista da Config (ex.: Hospital Regional
// Vicentina Goulart, em Jacobina). A Config é local do navegador: um hospital
// criado lá só existe naquele aparelho, e o caso gravava só o id dele — ao
// reabrir em outra tela (ou depois de limpar o navegador) o destino virava o
// HGE, e a gravação automática ainda regravava o HGE no servidor.
//
// Agora o hospital avulso viaja DENTRO do caso (campo `hospitalCustom` do
// snapshot), com nome e posição: qualquer tela que abrir o caso calcula os
// mesmos tempos.

// só o necessário para calcular e desenhar; sem heliponto próprio por padrão
// (pouso em LZ próxima + transbordo) — o regulador marca se tiver
export function novoHospitalDestino({ name, lat, lon, addr, heliponto = false }) {
  return {
    id: 'x' + Date.now().toString(36),
    name: (name || 'Hospital de destino').trim(),
    addr: addr || '',
    lat: +lat, lon: +lon,
    heliponto: !!heliponto,
    helipadIds: [],
    tags: [],
    verified: true,
    avulso: true,
  }
}

// cópia enxuta de um hospital para ir no caso
export function hospitalParaCaso(h) {
  if (!h) return null
  return {
    id: h.id, name: h.name, addr: h.addr || '', lat: +h.lat, lon: +h.lon,
    heliponto: !!h.heliponto, helipadIds: h.helipadIds || [], tags: h.tags || [],
    verified: h.verified !== false, avulso: true,
  }
}

// o hospital é dos padrões do app (existe em qualquer aparelho)?
export function ehPadrao(h, defaultsHospitals) {
  return !!h && defaultsHospitals.some((d) => d.id === h.id)
}

// Ao abrir um caso: qual hospital avulso ele traz, se algum.
//  1. o próprio campo hospitalCustom (casos novos);
//  2. caso antigo cujo hospital não está na lista desta tela: se o pouso foi
//     no próprio hospital (sem heliponto de apoio), o landingPoint guarda
//     nome e posição — dá para reconstruir.
export function hospitalAvulsoDoCaso(c, hospitaisDaTela) {
  if (!c) return null
  if (c.hospitalCustom && c.hospitalCustom.lat != null) return c.hospitalCustom
  if (!c.hospitalId || hospitaisDaTela.some((h) => h.id === c.hospitalId)) return null
  const lp = c.landingPoint
  if (c.hospitalName && lp && lp.lat != null && lp.name === c.hospitalName) {
    return { ...novoHospitalDestino({ name: c.hospitalName, lat: lp.lat, lon: lp.lon }), id: c.hospitalId }
  }
  return null
}

// lista que a tela usa: a da Config + o avulso do caso (se não estiver nela)
export function hospitaisComAvulso(lista, avulso) {
  if (!avulso || lista.some((h) => h.id === avulso.id)) return lista
  return [...lista, avulso]
}
