import { useRef, useState, type DragEvent } from 'react';
import { Button, cx } from '../../ui';

interface DropZoneProps {
  onFile: (file: File) => void;
  /** The paste box is open. */
  pasting: boolean;
  onTogglePaste: () => void;
}

/** Where a .json file is dropped or chosen, or the paste box opened. */
export function DropZone({ onFile, pasting, onTogglePaste }: DropZoneProps) {
  const [over, setOver] = useState(false);
  const picker = useRef<HTMLInputElement>(null);
  const take = (file: File | undefined) => file && onFile(file);
  const drop = (e: DragEvent) => {
    e.preventDefault();
    setOver(false);
    take(e.dataTransfer.files[0]);
  };
  return (
    <div onDragOver={(e) => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)} onDrop={drop}
      className={cx('flex min-h-[72px] flex-wrap items-center justify-center gap-x-3 gap-y-2 rounded-[2px] border-[1.5px] border-dashed p-2.5 text-center', over ? 'border-accent bg-accent-soft' : 'border-rule bg-wash')}>
      <span className="text-ink-2">Drop a requirements file (.json) here, or</span>
      <input ref={picker} type="file" accept=".json,application/json" className="sr-only" aria-label="Choose a JSON file"
        onChange={(e) => { take(e.target.files?.[0]); e.target.value = ''; }} />
      <span className="flex gap-3">
        <Button size="sm" onClick={() => picker.current?.click()}>Choose file</Button>
        <Button size="sm" aria-expanded={pasting} onClick={onTogglePaste}>Paste JSON</Button>
      </span>
    </div>
  );
}
