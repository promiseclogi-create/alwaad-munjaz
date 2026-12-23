import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Eraser } from 'lucide-react';
import { Button } from './ui';

const W = 600;
const H = 220;

/** Draw-to-sign box (finger, pen or mouse). Calls onSave with a PNG data URL. */
export default function SignaturePad({ onSave, onCancel, saving }: { onSave: (png: string) => void; onCancel: () => void; saving?: boolean }) {
  const { t } = useTranslation();
  const canvas = useRef<HTMLCanvasElement>(null);
  const drawing = useRef(false);
  const [empty, setEmpty] = useState(true);

  useEffect(() => {
    const ctx = canvas.current?.getContext('2d');
    if (!ctx) return;
    ctx.lineWidth = 3; ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.strokeStyle = '#1D1D1B';
  }, []);

  const point = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    return { x: ((e.clientX - r.left) / r.width) * W, y: ((e.clientY - r.top) / r.height) * H };
  };
  const down = (e: React.PointerEvent<HTMLCanvasElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    const ctx = e.currentTarget.getContext('2d')!; const p = point(e);
    drawing.current = true; ctx.beginPath(); ctx.moveTo(p.x, p.y); ctx.lineTo(p.x + 0.1, p.y + 0.1); ctx.stroke();
  };
  const move = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!drawing.current) return;
    const ctx = e.currentTarget.getContext('2d')!; const p = point(e);
    ctx.lineTo(p.x, p.y); ctx.stroke(); setEmpty(false);
  };
  const up = () => { drawing.current = false; };
  const clear = () => { const c = canvas.current!; c.getContext('2d')!.clearRect(0, 0, W, H); setEmpty(true); };

  return (
    <div>
      <p className="text-sm text-ink-2 mb-2">{t('statement.drawHint')}</p>
      <canvas ref={canvas} width={W} height={H} aria-label={t('statement.signHere')}
        className="w-full rounded-lg border-2 border-dashed border-line bg-white touch-none cursor-crosshair"
        style={{ aspectRatio: `${W} / ${H}` }}
        onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerLeave={up} onPointerCancel={up} />
      <div className="flex flex-wrap gap-2 mt-3">
        <Button loading={saving} disabled={empty} onClick={() => onSave(canvas.current!.toDataURL('image/png'))}>{t('statement.saveSignature')}</Button>
        <Button variant="secondary" icon={<Eraser className="size-4" />} onClick={clear}>{t('statement.clear')}</Button>
        <Button variant="ghost" onClick={onCancel}>{t('common.cancel')}</Button>
      </div>
      <p className="text-xs text-ink-3 mt-2">{t('statement.signFinal')}</p>
    </div>
  );
}
