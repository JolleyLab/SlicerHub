/** Escaping for text the server writes into HTML (emails, small pages it serves itself). */

export function escapeHtml(value) {
    return String(value || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

export function escapeAttr(value) {
    return escapeHtml(value).replace(/'/g, '&#39;');
}
