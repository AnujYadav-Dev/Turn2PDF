import type { Format } from '../types';
import type { ComponentChildren, JSX } from 'preact';
import { useEffect, useMemo, useRef } from 'preact/hooks';

const PATHS = {
  plus: 'M12 5v14M5 12h14', play: 'M7 5l11 7-11 7z', pause: 'M9 5v14M15 5v14', stop: 'M6 6h12v12H6z', check: 'M5 12.5l4.5 4.5L19 7.5',
  back: 'M15 5l-7 7 7 7', next: 'M9 5l7 7-7 7', gear: 'M4 7h9M17 7h3M4 17h3M11 17h9M15 4.5v5M9 14.5v5', trash: 'M5 7h14M10 11v6M14 11v6M7 7l1 13h8l1-13M9 7V4h6v3',
  info: 'M12 3a9 9 0 100 18 9 9 0 000-18zM12 11v5M12 8v.01', warn: 'M12 4L2.8 20h18.4zM12 10v4M12 17v.01', file: 'M7 3h7l4 4v14H7zM14 3v4h4', folder: 'M3 6h6l2 2h10v11H3z',
  crop: 'M7 3v14h14M3 7h14v14', rotate: 'M20 11a8 8 0 10-2.3 6M20 5v6h-6', close: 'M6 6l12 12M18 6L6 18', grid: 'M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z', camera: 'M4 8h4l2-3h4l2 3h4v11H4zM12 10.5a3 3 0 100 6 3 3 0 000-6z', text: 'M5 6h14M5 11h14M5 16h9',
};
export type IconName = keyof typeof PATHS;
export const Icon = ({ name }: { name: IconName }) => <svg class="i" viewBox="0 0 24 24" aria-hidden="true"><path d={PATHS[name]} /></svg>;

type ButtonProps = JSX.IntrinsicElements['button'] & { kind?: string; icon?: IconName; busy?: boolean };
export function Button({ kind = '', icon, busy, children, disabled, ...rest }: ButtonProps) {
  return <button type="button" class={`btn ${kind}`} disabled={disabled || busy} {...rest}>{busy ? <i class="spin" /> : icon && <Icon name={icon} />}{children}</button>;
}

export function Note({ kind = '', children }: { kind?: '' | 'ok' | 'warn' | 'bad'; children: ComponentChildren }) {
  return <div class={`note ${kind}`} role={kind === 'bad' ? 'alert' : 'status'}><Icon name={kind === 'ok' ? 'check' : kind ? 'warn' : 'info'} /><div class="grow">{children}</div></div>;
}

export function Dialog({ title, onClose, large, children }: { title: string; onClose: () => void; large?: boolean; children: ComponentChildren }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { ref.current?.showModal(); }, []);
  return (
    <dialog ref={ref} class={large ? 'large' : ''} aria-label={title} onCancel={(e) => { e.preventDefault(); onClose(); }}>
      <div class="stack"><h2>{title}</h2>{children}</div>
    </dialog>
  );
}

export function BlobImage({ blob, ...rest }: { blob: Blob; alt: string; class?: string; loading?: 'lazy' }) {
  const src = useMemo(() => URL.createObjectURL(blob), [blob]);
  useEffect(() => () => URL.revokeObjectURL(src), [src]);
  return <img src={src} {...rest} />;
}

export function Options<T extends string>({ legend, name, value, items, onPick }: { legend: string; name: string; value: T | undefined; items: { id: T; label: string; hint?: string }[]; onPick: (v: T) => void }) {
  return (
    <fieldset class="options"><legend>{legend}</legend>
      {items.map((o) => <label class="option" key={o.id}><input type="radio" name={name} checked={value === o.id} onChange={() => onPick(o.id)} />{o.label}{o.hint && <span class="small muted">{o.hint}</span>}</label>)}
    </fieldset>
  );
}

export const Progress = ({ value, label }: { value: number; label: string }) => (
  <div class="bar" role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(value * 100)}><i style={{ width: `${value * 100}%` }} /></div>
);

export const bytes = (n: number) => (n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : n < 1024 ** 3 ? `${(n / 1024 ** 2).toFixed(1)} MB` : `${(n / 1024 ** 3).toFixed(1)} GB`);
export const duration = (ms: number) => { const s = Math.round(ms / 1000); return s < 60 ? `${Math.max(1, s)} sec` : s < 3600 ? `${Math.round(s / 60)} min` : `${Math.floor(s / 3600)} h ${Math.round((s % 3600) / 60)} min`; };
export const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

export const FORMATS: { id: Format; label: string; hint: string }[] = [{ id: 'pdf', label: 'PDF', hint: 'Looks like the book' }, { id: 'docx', label: 'Word (DOCX)', hint: 'Easy to edit' }];
export const WORD_NOTE = 'Text becomes editable, with headings and pictures. Columns, fonts and colours are not copied. You can still save a PDF later.';
