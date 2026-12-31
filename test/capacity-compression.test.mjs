// Ranura única sin volumen oculto + compresión dentro de lo cifrado.
// Ejecutar con: node test/capacity-compression.test.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as c from '../js/crypto.js';

let passed = 0, failed = 0;
async function test(name, fn){
  try{ await fn(); console.log(`OK   ${name}`); passed++; }
  catch(e){ console.error(`FAIL ${name}\n     ${e.message}`); failed++; }
}
const PASS = 'frase-real-123', DECOY = 'frase-senuelo-1';
async function roundTrip(secretText, extra = {}){
  const built = await c.buildPayload({ secretText, realPass: PASS, hiddenEnabled: false, tier: 'mini', ...extra });
  const raw = c.rsEncodePayloadToRaw(built.payload, built.grid, built.parity);
  const { payload } = c.rsDecodeRawToPayload(c.colorIndicesToPayload(c.payloadToColorIndices(raw), raw.length), built.grid, built.parity);
  return { built, result: await c.tryDecryptPayload(payload, PASS), payload };
}

await test('capacidades: Mini 972 sin volumen oculto, 470 con él', () => {
  assert.equal(c.maxSecretBytes(24), 972);
  assert.equal(c.maxSecretBytes(24, c.RS_PARITY, true), 470);
  assert.equal(c.maxSecretBytes(40), 2828);
  assert.equal(c.maxSecretBytes(60), 6412);
});

await test('emojis, símbolos, acentos, saltos de línea y otros alfabetos vuelven idénticos', async () => {
  const text = 'Ñandú 🔐👨‍👩‍👧‍👦 ©®€¥ «»“”‘’ \t\n\r\n ½∑√≠ 漢字 العربية עברית   fin ';
  for (const t of [text, text.repeat(8), '🔥', ' ']) assert.equal((await roundTrip(t)).result.text, t);
});

await test('texto repetitivo mucho mayor que el cubo cabe gracias a la compresión', async () => {
  const text = 'Cuenta: usuario@ejemplo.com, contraseña Tr3s-Tigres! 🐯\n'.repeat(60);
  assert.ok(new TextEncoder().encode(text).length > 3000);
  assert.equal((await c.packText(text)).compressed, true);
  assert.equal((await roundTrip(text)).result.text, text);
});

await test('sin compresión se llena exactamente el máximo, y un byte más se rechaza', async () => {
  const Compression = globalThis.CompressionStream;
  globalThis.CompressionStream = undefined; // navegador que no sabe comprimir
  try{
    const full = 'a'.repeat(972);
    assert.equal((await roundTrip(full)).result.text, full);
    await assert.rejects(roundTrip(full + 'a'), /demasiado grande/);
  } finally { globalThis.CompressionStream = Compression; }
});

await test('con volumen oculto: cada ranura comprime por separado y ambas abren', async () => {
  const real = 'secreto real 🔐 '.repeat(100), decoy = 'nada importante 🙂 '.repeat(100);
  const { result, payload } = await roundTrip(real, { hiddenEnabled: true, decoyPass: DECOY, decoyText: decoy });
  assert.deepEqual([result.slot, result.text], ['oculto', real]);
  const d = await c.tryDecryptPayload(payload, DECOY);
  assert.deepEqual([d.slot, d.text], ['decoy', decoy]);
});

await test('la cabecera no cambia: mismos bits de flags que antes', async () => {
  const { built } = await roundTrip('a'.repeat(900));
  assert.equal(built.payload[3], 0);
});

await test('cubos generados con el formato anterior se siguen abriendo', async () => {
  const old = JSON.parse(fs.readFileSync(new URL('./fixtures/cubos-formato-v31.json', import.meta.url)));
  const bytes = b => new Uint8Array(Buffer.from(b, 'base64'));
  assert.equal((await c.tryDecryptPayload(bytes(old.unico), 'frase-vieja-1')).text, old.text);
  assert.equal((await c.tryDecryptPayload(bytes(old.oculto), 'frase-vieja-1')).text, old.text);
  assert.equal((await c.tryDecryptPayload(bytes(old.oculto), 'senuelo-viejo')).text, 'señuelo');
});

console.log(`\n${passed} OK, ${failed} fallidas`);
if (failed) process.exit(1);
