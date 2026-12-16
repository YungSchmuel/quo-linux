'use strict';

const SCHEMES = ['tel:', 'callto:', 'sip:'];

// Pull a dialable number out of a tel:/callto:/sip: URL.
// Returns null when the argument isn't a phone link.
function parsePhoneLink(raw) {
  if (typeof raw !== 'string') return null;
  const arg = raw.trim();
  const lower = arg.toLowerCase();
  const scheme = SCHEMES.find((s) => lower.startsWith(s));
  if (!scheme) return null;

  let rest = arg.slice(scheme.length).replace(/^\/\//, '');
  try { rest = decodeURIComponent(rest); } catch { /* keep as-is */ }

  // sip:+15551234567@host -> user part only
  if (scheme === 'sip:') rest = rest.split('@')[0];

  // Drop RFC 3966 parameters (;phone-context=..., ;ext=...) and query strings,
  // but remember an extension if there is one.
  let ext = null;
  const extMatch = rest.match(/;ext=([0-9]+)/i) || rest.match(/(?:x|ext\.?)\s*([0-9]+)\s*$/i);
  if (extMatch) ext = extMatch[1];
  rest = rest.split(/[;?]/)[0];
  rest = rest.replace(/(?:x|ext\.?)\s*[0-9]+\s*$/i, '');

  const plus = rest.trim().startsWith('+');
  const digits = rest.replace(/[^0-9]/g, '');
  if (digits.length < 3) return null;

  return { number: (plus ? '+' : '') + digits, ext };
}

function findPhoneLinkInArgv(argv) {
  for (const a of argv || []) {
    const parsed = parsePhoneLink(a);
    if (parsed) return parsed;
  }
  return null;
}

module.exports = { parsePhoneLink, findPhoneLinkInArgv };
