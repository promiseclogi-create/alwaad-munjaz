import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Trash2 } from 'lucide-react';
import { supabase } from '../lib/supabase';
import { Alert, Button, Modal } from './ui';

/** Undo one uploaded file (orders, hours or monthly payroll file) after a confirmation. */
export default function DeleteImportButton({ id, fileName, kind, onDone }: { id: string; fileName: string; kind: 'performance' | 'payroll'; onDone: (msg: string) => void }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async () => {
    setBusy(true); setError(null);
    const { data, error: e } = await supabase.rpc('delete_import', { p_import: id });
    setBusy(false);
    if (e) return setError(e.message);
    const d = data as { rows: number; approved_left: number };
    setOpen(false);
    onDone(t(`delImport.done.${kind}`, { rows: d.rows }) + (d.approved_left ? ' ' + t('delImport.approvedLeft', { count: d.approved_left }) : ''));
  };
  return (
    <>
      <button type="button" title={t('delImport.button')} className="p-1.5 text-ink-2 hover:text-danger" onClick={() => setOpen(true)}><Trash2 className="size-4" /></button>
      {open && (
        <Modal open onClose={() => setOpen(false)} title={t('delImport.title')}
          footer={<><Button variant="secondary" onClick={() => setOpen(false)}>{t('common.cancel')}</Button>
            <Button loading={busy} className="bg-danger hover:bg-danger/90" onClick={() => void run()}>{t('delImport.confirm')}</Button></>}>
          <p className="text-sm font-medium mb-2" dir="auto">{fileName}</p>
          <p className="text-sm text-ink-2">{t(`delImport.explain.${kind}`)}</p>
          {error && <div className="mt-3"><Alert>{error}</Alert></div>}
        </Modal>
      )}
    </>
  );
}
