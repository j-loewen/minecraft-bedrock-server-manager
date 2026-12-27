/** Copies text. Browsers only offer `navigator.clipboard` on HTTPS and localhost, and this app is mostly opened by plain HTTP. */
export async function copyText(text: string) {
  if (window.isSecureContext) return navigator.clipboard.writeText(text);
  const before = document.activeElement;
  const area = document.createElement('textarea');
  area.value = text;
  area.readOnly = true;
  area.style.cssText = 'position: fixed; top: 0; opacity: 0';
  // Inside an open dialog, which would take the focus back from elements outside it.
  (before?.parentElement ?? document.body).append(area);
  area.select();
  const ok = document.execCommand('copy');
  area.remove();
  if (before instanceof HTMLElement) before.focus();
  if (!ok) throw new Error('The browser did not allow copying');
}
