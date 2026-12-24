// The version line on the desk: a sheet over the plant, opened from the view buttons and closed like every other one.
import type { T } from '../readonly/parts.tsx';
import type { Versions as View } from '../views.ts';
import { Versions } from './Versions.tsx';
import './versions.css';

export function VersionsDesk({ v, t, open, close }: { v: View; t: T; open: (key: string) => void; close: () => void }) {
  return (
    <section className="panel on ver-desk" id="ov" data-testid="versions-desk">
      <h2>{t('版本线')}</h2>
      <button type="button" className="x" aria-label={t('关闭')} onClick={close}>
        ×
      </button>
      <Versions v={v} t={t} open={open} />
    </section>
  );
}
