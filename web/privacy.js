// Fills the contact address on the privacy policy page from the server's
// SUPPORT_EMAIL setting (config.js), so no address is written into the code.
(function () {
  const email = String((window.BILLDESK_CONFIG || {}).supportEmail || '').trim();
  if (!/^[^\s@<>"']+@[^\s@<>"']+\.[^\s@<>"']+$/.test(email)) return;
  for (const el of document.querySelectorAll('[data-support-email]')) {
    const a = document.createElement('a');
    a.href = 'mailto:' + email;
    a.textContent = email;
    el.replaceChildren(a);
  }
}());
