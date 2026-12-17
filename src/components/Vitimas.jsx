// Vítimas da ocorrência: uma linha por vítima com rótulo curto, cor da
// triagem, transporte e destino. Nada de nome aqui (vai para o snapshot do
// caso, que alimenta lista, bot e relatório): identificação e quadro clínico
// de cada uma ficam na ficha do paciente — botão "ficha".
import { CORES, TRANSPORTES, vitimasDoCaso, novaVitima, resumoVitimas } from '../lib/vitimas.js'
import { MAX_VITIMAS } from '../lib/patient.js'
import { IconPlus, IconUsers } from './Icons.jsx'

export default function Vitimas({ vitimas, onChange, hospitals, hospital, fichaDe, onFicha, onRemover }) {
  const lista = vitimasDoCaso(vitimas)
  const muda = (n, campo, valor) => onChange(lista.map((v) => (v.n === n ? { ...v, [campo]: valor } : v)))
  const add = () => { const nova = novaVitima(lista); if (nova) onChange(nova) }
  const resumo = resumoVitimas(lista)
  return (
    <div className="card" id="v-vitimas">
      <h2>
        <IconUsers size={15} /> Vítimas
        <span className="badge">{lista.length}</span>
        {resumo && <span className="small" style={{ fontWeight: 500 }}>{resumo}</span>}
      </h2>
      {lista.length === 1 && (
        <div className="small" style={{ marginBottom: 8 }}>
          Mais de uma vítima na mesma ocorrência? Acrescente aqui — cada uma tem cor de triagem, transporte, destino e a sua ficha.
        </div>
      )}
      <div className="vit-lista">
        {lista.map((v) => {
          const ficha = fichaDe(v.n)
          return (
            <div key={v.n} className={'vit' + (v.cor ? ' cor-' + v.cor : '')}>
              <div className="vit-top">
                <b className="vit-n">V{v.n}</b>
                <input type="text" value={v.rotulo} maxLength={40} onChange={(e) => muda(v.n, 'rotulo', e.target.value)}
                  placeholder="rótulo curto — ex.: condutor, carona (sem nome)" />
                <button className={'btn xs ' + (ficha.ok ? 'sec' : '')} onClick={() => onFicha(v.n)}
                  title="Identificação, quadro clínico e conduta desta vítima (prontuário)">
                  ficha{ficha.texto ? ` · ${ficha.texto}` : ''}
                </button>
                {v.n > 1 && <button className="btn xs ghost" onClick={() => onRemover(v.n)} title="Tirar esta vítima do caso">×</button>}
              </div>
              <div className="vit-campos">
                <div className="vit-cores" role="group" aria-label="Cor da triagem">
                  {CORES.map((c) => (
                    <button key={c.k} className={'vit-cor ' + c.k + (v.cor === c.k ? ' on' : '')}
                      onClick={() => muda(v.n, 'cor', v.cor === c.k ? '' : c.k)} title={`Triagem: ${c.label}`}>{c.label}</button>
                  ))}
                </div>
                <select value={v.transporte} onChange={(e) => muda(v.n, 'transporte', e.target.value)} aria-label="Transporte">
                  <option value="">transporte a definir</option>
                  {TRANSPORTES.map((t) => <option key={t.k} value={t.k}>{t.label}</option>)}
                </select>
                {!['nao', 'obito'].includes(v.transporte) && (
                  <select value={v.hospitalId} aria-label="Destino"
                    onChange={(e) => {
                      const h = hospitals.find((x) => x.id === e.target.value)
                      onChange(lista.map((x) => (x.n === v.n ? { ...x, hospitalId: e.target.value, hospitalNome: h?.name || '' } : x)))
                    }}>
                    <option value="">{v.transporte === 'goa' && hospital ? `destino do caso — ${hospital.name}` : 'destino a definir'}</option>
                    {hospitals.map((h) => <option key={h.id} value={h.id}>{h.name}{h.cidade ? ` — ${h.cidade}` : ''}</option>)}
                  </select>
                )}
                <input type="text" value={v.obs} maxLength={120} onChange={(e) => muda(v.n, 'obs', e.target.value)}
                  placeholder="observação curta (sem dado pessoal)" />
              </div>
            </div>
          )
        })}
      </div>
      <button className="btn sec" style={{ marginTop: 8 }} onClick={add} disabled={lista.length >= MAX_VITIMAS}>
        <IconPlus size={13} /> Acrescentar vítima{lista.length >= MAX_VITIMAS ? ` (máximo ${MAX_VITIMAS})` : ''}
      </button>
    </div>
  )
}
