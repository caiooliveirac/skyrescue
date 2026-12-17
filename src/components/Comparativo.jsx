// Comparativo de destino: o mesmo paciente levado a um ou outro hospital,
// aéreo × terrestre lado a lado. Serve à tela do caso e à do PULSAR — cada
// uma calcula a missão do seu jeito (computeMission) e entrega as linhas.
import { useEffect, useRef, useState } from 'react'
import { groundRoute } from '../lib/api.js'
import { fmtMin } from '../lib/geo.js'
import { recursosChips } from '../lib/referencias.js'
import { IconHeli, IconAmbulance } from './Icons.jsx'

// Rotas terrestres de `de` até cada hospital. `pronta(h)` devolve a rota já
// conhecida (a do destino atual, a pré-calculada do PULSAR) e evita pedido;
// as outras vão ao serviço de rotas uma vez por ponto (cache da tela).
// `dep` muda quando o que `pronta` sabe mudou.
export function useRotas(de, hospitais, gKey, pronta = () => null, dep = '') {
  const [rotas, setRotas] = useState({}) // id -> { r } | { err } | null (calculando)
  const cache = useRef(new Map())
  const prontaRef = useRef(pronta)
  prontaRef.current = pronta
  const deKey = de ? `${de.lat.toFixed(5)},${de.lon.toFixed(5)}` : ''
  const ids = hospitais.map((h) => `${h.id}@${h.lat.toFixed(4)},${h.lon.toFixed(4)}`).join('|')
  useEffect(() => {
    if (!de) { setRotas({}); return undefined }
    let vivo = true
    const out = {}
    for (const h of hospitais) {
      const p = prontaRef.current(h)
      if (p) { out[h.id] = { r: p }; continue }
      const ck = `${deKey}|${h.id}|${h.lat},${h.lon}`
      if (cache.current.has(ck)) { out[h.id] = { r: cache.current.get(ck) }; continue }
      out[h.id] = null
      groundRoute(de, h, gKey)
        .then((r) => { cache.current.set(ck, r); if (vivo) setRotas((o) => ({ ...o, [h.id]: { r } })) })
        .catch((e) => { if (vivo) setRotas((o) => ({ ...o, [h.id]: { err: e.message || String(e) } })) })
    }
    setRotas(out)
    return () => { vivo = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deKey, ids, gKey, dep])
  return rotas
}

// linhas: [{ id, nome, sub, recursos, air, gnd, atual, gndCarregando, gndErro, aviso }]
export default function Comparativo({ linhas, onUsar, opcoesExtra = [], onAdd, onRemove, nota }) {
  if (!linhas?.length) return null
  const airs = linhas.map((l) => l.air).filter((v) => v != null)
  const gnds = linhas.map((l) => l.gnd).filter((v) => v != null)
  const melhorAir = airs.length ? Math.min(...airs) : null
  const melhorGnd = gnds.length ? Math.min(...gnds) : null
  return (
    <div className="cmp">
      <div className="cmp-head">
        <span>Hospital</span>
        <span><IconHeli size={13} /> Aéreo</span>
        <span><IconAmbulance size={13} /> Terrestre</span>
        <span>Aéreo ganha</span>
      </div>
      {linhas.map((l) => {
        const ganho = l.air != null && l.gnd != null ? l.gnd - l.air : null
        return (
          <div key={l.id} className={'cmp-row' + (l.atual ? ' atual' : '')}>
            <div className="cmp-h">
              <b>{l.nome}</b>
              <span className="cmp-sub">
                {l.sub}{l.atual ? <em> · destino atual</em> : null}
              </span>
              {recursosChips(l.recursos).length > 0 && (
                <span className="cmp-rc">{recursosChips(l.recursos).map((c) => <i key={c.k} className={c.nivel}>{c.label}</i>)}</span>
              )}
              {l.aviso && <span className="cmp-aviso">{l.aviso}</span>}
            </div>
            <div className={'cmp-t' + (l.air != null && l.air === melhorAir && linhas.length > 1 ? ' melhor' : '')}>{l.air != null ? fmtMin(l.air) : '—'}</div>
            <div className={'cmp-t' + (l.gnd != null && l.gnd === melhorGnd && linhas.length > 1 ? ' melhor' : '')}>
              {l.gnd != null ? fmtMin(l.gnd) : l.gndCarregando ? <span className="spin" /> : <span title={l.gndErro || 'sem ETA da ambulância'}>—</span>}
            </div>
            <div className={'cmp-t ' + (ganho == null ? '' : ganho >= 0 ? 'air' : 'gnd')}>
              {ganho == null ? '—' : ganho >= 0 ? `${fmtMin(ganho)}` : `−${fmtMin(-ganho)}`}
            </div>
            <div className="cmp-acoes">
              {!l.atual && onUsar && <button className="btn xs" onClick={() => onUsar(l.id)}>usar</button>}
              {!l.atual && l.extra && onRemove && <button className="btn xs ghost" onClick={() => onRemove(l.id)} title="Tirar do comparativo">×</button>}
            </div>
          </div>
        )
      })}
      {onAdd && opcoesExtra.length > 0 && (
        <div className="cmp-add">
          <select value="" onChange={(e) => e.target.value && onAdd(e.target.value)}>
            <option value="">+ comparar com outro hospital…</option>
            {opcoesExtra.map((g) => (
              <optgroup key={g.grupo} label={g.grupo}>
                {g.itens.map((h) => <option key={h.id} value={h.id}>{h.nome}</option>)}
              </optgroup>
            ))}
          </select>
        </div>
      )}
      <div className="small cmp-nota">
        Mesmo paciente, mesma decolagem e mesma ambulância; muda só o hospital. “Aéreo ganha” = terrestre − aéreo
        (negativo: a ambulância chega antes).{nota ? ' ' + nota : ''}
      </div>
    </div>
  )
}
