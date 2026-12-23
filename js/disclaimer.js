// Safety disclaimer: shown on first visit and must be acknowledged; reopened from the credit line.
// Bump KEY when the wording changes so everyone sees the new text once.
const KEY = 'waveSafe.disclaimerAck.v1';

function acknowledged() {
  try { return localStorage.getItem(KEY) === '1'; } catch { return false; }
}

export function initDisclaimer() {
  const dlg = document.getElementById('disclaimer-dialog');
  document.getElementById('disclaimer-ok').addEventListener('click', () => {
    try { localStorage.setItem(KEY, '1'); } catch { /* private mode: ask again next visit */ }
    dlg.close();
  });
  // Escape may not dismiss it until it has been acknowledged once.
  dlg.addEventListener('cancel', (e) => { if (!acknowledged()) e.preventDefault(); });
  document.getElementById('open-disclaimer').addEventListener('click', () => dlg.showModal());
  if (!acknowledged()) dlg.showModal();
}
