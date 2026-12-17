// Camadas comuns aos dois mapas (operação e PULSAR): anéis de alcance em volta
// de onde a aeronave decola e os centros de referência com nome escrito.
import L from 'leaflet'
import { ANEIS, recursosChips } from './referencias.js'

const esc = (t) => String(t ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])
const crossSvg =
  '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.6" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>'

// Anéis de 125 e 300 km: preenchimento quase transparente, borda fina na
// mesma cor e o rótulo no topo. Não interativos — o clique passa para o
// mapa (marcar a cena continua funcionando dentro do anel).
export function desenharAneis(lay, centro, nome = '') {
  if (!centro) return
  for (const a of [...ANEIS].reverse()) {
    L.circle([centro.lat, centro.lon], {
      radius: a.km * 1000, color: a.cor, weight: 1.4, opacity: 0.55, dashArray: '6 6',
      fillColor: a.cor, fillOpacity: 0.035, interactive: false,
    }).addTo(lay)
    // rótulo no ponto mais ao norte do anel (1° de latitude ≈ 111 km)
    L.marker([centro.lat + a.km / 111.2, centro.lon], {
      icon: L.divIcon({ className: 'mk', html: `<div class="anel-rot" style="color:${a.cor};border-color:${a.cor}">${a.rotulo}${nome ? ` de ${esc(nome)}` : ''}</div>`, iconSize: null, iconAnchor: [0, 9] }),
      interactive: false, keyboard: false, zIndexOffset: -100,
    }).addTo(lay)
  }
}

// Pino do centro de referência: cruz + CIDADE em caixa alta + sigla; o nome
// inteiro e os recursos aparecem de perto (classe ref-perto no mapa).
// `lado`: onde fica o texto (l = direita, o = esquerda, s = abaixo) — para
// hospitais vizinhos (Alagoinhas, HAN × HGC) não escreverem um em cima do outro.
export function refIcon(ref, sel = false) {
  const chips = recursosChips(ref.recursos)
    .map((c) => `<s class="rc ${c.nivel}" title="${esc(c.label)}">${c.k === 'tromb' ? 'T' : c.k === 'tc' ? 'TC' : 'H'}</s>`).join('')
  return L.divIcon({
    className: 'mk',
    html: `<div class="mk-ref lado-${ref.lado || 'l'}${sel ? ' sel' : ''}"><span class="pin">${crossSvg}</span>` +
      `<span class="lbl"><b>${esc(ref.cidade)}</b><span class="sg">${esc(ref.sigla)}${chips}</span><em>${esc(ref.name)}</em></span></div>`,
    iconSize: [18, 18], iconAnchor: [9, 9],
  })
}

export const refTooltip = (ref) =>
  `<b>${esc(ref.name)}</b><br>${esc(ref.cidade)}${ref.grupo !== ref.cidade ? ` · referência de ${esc(ref.grupo)}` : ''}<br>` +
  `<small>${recursosChips(ref.recursos).map((c) => esc(c.label)).join(' · ')}</small>` +
  (ref.nota ? `<br><small>${esc(ref.nota)}</small>` : '')

// nome inteiro do hospital só de perto (zoom ≥ 9): de longe, cidade e sigla
export function vigiarZoom(m) {
  const marca = () => m.getContainer().classList.toggle('ref-perto', m.getZoom() >= 9)
  m.on('zoomend', marca)
  marca()
}
