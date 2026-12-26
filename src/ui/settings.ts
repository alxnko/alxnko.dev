// The settings dialog: open/close, RGB and scene choices. Theme and sound are bound in app.ts.
export interface SettingsDeps {
  dialog: HTMLDialogElement | null;
  rgb(): string;
  setRgb(spec: string): void;
  in3d(): boolean;
  canRun3d(): boolean;
  setScene(on: boolean): void;
}

export function bindSettings(d: SettingsDeps): void {
  const { dialog } = d;
  const opener = document.getElementById('settings-btn');
  if (!dialog || !opener) return;
  const check = (name: string, value: string) => {
    for (const r of dialog.querySelectorAll<HTMLInputElement>(`input[name="${name}"]`)) r.checked = r.value === value;
  };
  const sync = () => {
    const rgb = d.rgb();
    check('rgb', rgb);
    const state = document.getElementById('rgb-state');
    if (state) state.textContent = rgb;
    check('scene', d.in3d() ? '3d' : 'lite');
    const desk = dialog.querySelector<HTMLInputElement>('input[name="scene"][value="3d"]');
    if (desk) desk.disabled = !d.canRun3d();
  };
  opener.addEventListener('click', () => { sync(); dialog.showModal(); });
  // the backdrop is part of the dialog element: a click on it lands on the dialog itself
  dialog.addEventListener('click', (e) => { if (e.target === dialog) dialog.close(); });
  dialog.addEventListener('close', () => { if (document.body.dataset.noui === undefined) opener.focus(); });
  dialog.addEventListener('change', (e) => {
    const t = e.target as HTMLInputElement;
    if (t.name === 'rgb') { d.setRgb(t.value); sync(); }
    else if (t.name === 'scene') d.setScene(t.value === '3d');
  });
}
