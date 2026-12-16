'use strict';
const assert = require('assert');
const { parsePhoneLink, findPhoneLinkInArgv } = require('../src/util');

const cases = [
  ['tel:+15551234567', '+15551234567'],
  ['tel:555-123-4567', '5551234567'],
  ['tel:(555)%20123-4567', '5551234567'],
  ['TEL:+1 (555) 123-4567', '+15551234567'],
  ['tel://5551234567', '5551234567'],
  ['tel:+1-555-123-4567;ext=89', '+15551234567'],
  ['tel:5551234567;phone-context=example.com', '5551234567'],
  ['callto:+15551234567', '+15551234567'],
  ['sip:+15551234567@sip.example.com', '+15551234567'],
  ['tel:+15551234567?foo=bar', '+15551234567'],
];
for (const [input, expected] of cases) {
  const r = parsePhoneLink(input);
  assert.ok(r, `expected a number for ${input}`);
  assert.strictEqual(r.number, expected, input);
}
assert.strictEqual(parsePhoneLink('tel:+1-555-123-4567;ext=89').ext, '89');
assert.strictEqual(parsePhoneLink('https://example.com'), null);
assert.strictEqual(parsePhoneLink('tel:'), null);
assert.strictEqual(parsePhoneLink('--no-sandbox'), null);
assert.strictEqual(findPhoneLinkInArgv(['/usr/bin/quo', '--flag', 'tel:5551234567']).number, '5551234567');
assert.strictEqual(findPhoneLinkInArgv(['/usr/bin/quo']), null);
console.log('util tests passed');
