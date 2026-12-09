import { useEffect, useRef, useState } from 'react';
import QRCode from 'qrcode';
import { useAuth } from '../lib/auth';
import { Modal } from './ui';
import { Photo, type StuFull } from './StudentProfile';

// Credencial de la alumna con QR (para pasar lista escaneándola) y el lector de credenciales.
export const qrText = (id: string) => `ESGILA:${id}`;
export const idFromQr = (t: string) => { const m = t.trim().match(/^ESGILA:([0-9a-f-]{36})$/i); return m ? m[1] : null; };

export function CredentialModal({ s, onClose }: { s: StuFull; onClose: () => void }) {
  const { companies } = useAuth(); const [qr, setQr] = useState('');
  useEffect(() => { QRCode.toDataURL(qrText(s.id), { margin: 1, width: 360 }).then(setQr); }, [s.id]);
  const co = companies.find(c => c.id === s.company_id)?.trade_name ?? 'ESGILA';
  return (
    <Modal title="Credencial" onClose={onClose}>
      <div className="mx-auto w-[340px] overflow-hidden rounded-2xl border-2 border-brand/30 bg-white text-center shadow print:shadow-none" id="credencial">
        <div className="bg-brand px-4 py-2 text-sm font-bold tracking-wide text-white">{co.toUpperCase()}</div>
        <div className="space-y-2 p-4">
          <div className="flex justify-center"><Photo path={s.photo_path} size={96} /></div>
          <p className="text-lg font-semibold leading-tight">{s.full_name}</p>
          {s.evo_id && <p className="text-xs text-slate-500">ID {s.evo_id}</p>}
          {qr && <img src={qr} alt="QR" className="mx-auto h-40 w-40" />}
          <p className="text-[11px] text-slate-500">Muéstrala al llegar para registrar tu asistencia.{s.emergency_phone ? ` Emergencias: ${s.emergency_phone}` : ''}</p>
        </div>
      </div>
      <div className="flex justify-center gap-2 print:hidden">
        <button className="rounded-xl bg-brand px-4 py-2 text-sm text-white" onClick={() => window.print()}>🖨️ Imprimir</button>
        {qr && <a className="rounded-xl border px-4 py-2 text-sm" href={qr} download={`credencial-${s.full_name}.png`}>Descargar QR</a>}
      </div>
    </Modal>
  );
}

/** Lector: usa la cámara (BarcodeDetector) donde el navegador lo permite; si no, se escribe o pega el código. */
export function QrScanner({ onCode, onClose }: { onCode: (id: string) => void; onClose: () => void }) {
  const video = useRef<HTMLVideoElement>(null); const [err, setErr] = useState<string | null>(null); const [manual, setManual] = useState(''); const [last, setLast] = useState('');
  useEffect(() => {
    let stream: MediaStream | null = null; let stop = false; let timer = 0;
    const BD = (window as unknown as { BarcodeDetector?: new (o: { formats: string[] }) => { detect: (v: HTMLVideoElement) => Promise<{ rawValue: string }[]> } }).BarcodeDetector;
    if (!BD) { setErr('Este navegador no puede leer QR con la cámara (en iPhone usa la cámara del teléfono o escribe el código). En Chrome de Android sí funciona.'); return; }
    const det = new BD({ formats: ['qr_code'] });
    navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } }).then(s => {
      stream = s; if (video.current) { video.current.srcObject = s; video.current.play(); }
      const tick = async () => {
        if (stop || !video.current) return;
        try { const r = await det.detect(video.current); const id = r[0] && idFromQr(r[0].rawValue); if (id && id !== last) { setLast(id); onCode(id); } } catch { /* cuadro sin QR */ }
        timer = window.setTimeout(tick, 350);
      };
      tick();
    }).catch(() => setErr('No se pudo abrir la cámara. Revisa el permiso del navegador.'));
    return () => { stop = true; clearTimeout(timer); stream?.getTracks().forEach(t => t.stop()); };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <Modal title="Escanear credencial" onClose={onClose}>
      {!err && <video ref={video} playsInline muted className="mx-auto aspect-square w-full max-w-sm rounded-xl bg-black object-cover" />}
      {err && <p className="rounded-lg bg-amber-50 p-2 text-sm text-amber-800">{err}</p>}
      <form className="flex gap-2" onSubmit={e => { e.preventDefault(); const id = idFromQr(manual); if (id) { onCode(id); setManual(''); } }}>
        <input className="flex-1 rounded-xl border px-3 py-2 text-sm" placeholder="ESGILA:… (lector USB o pegar)" value={manual} onChange={e => setManual(e.target.value)} autoFocus={!!err} />
        <button className="rounded-xl border px-3 py-2 text-sm">Registrar</button></form>
      <p className="text-xs text-slate-500">Cada credencial leída se marca como llegada con la hora actual en la clase elegida. Un lector de códigos USB también funciona: se escribe solo en el campo.</p>
    </Modal>
  );
}
