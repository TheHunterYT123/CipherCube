// El archivo descargado tiene que abrir el mismo cubo, y rechazar lo que no lo es.
import assert from 'node:assert/strict';
import * as c from '../js/crypto.js';
import { serializeCube, parseCubeFile } from '../js/cube-file.js';

const built = await c.buildPayload({ tier: 'mini', secretText: 'secreto ñ 123', realPass: 'frase-real-123', hiddenEnabled: true, decoyPass: 'frase-senuelo', decoyText: 'lista' });
const raw = c.rsEncodePayloadToRaw(built.payload, built.grid, built.parity);
const file = serializeCube(raw, 'mini');
assert.ok(!file.includes('secreto'), 'el archivo no lleva el texto en claro');
assert.equal((await c.tryDecryptPayload(parseCubeFile(file), 'frase-real-123')).text, 'secreto ñ 123');
assert.equal((await c.tryDecryptPayload(parseCubeFile(file), 'frase-senuelo')).text, 'lista');
for (const bad of ['', 'hola', '{}', '{"app":"CipherCube","capacidad":"mini","datos":"%%%"}', '{"app":"CipherCube","capacidad":"mini","datos":"AAAA"}'])
  assert.throws(() => parseCubeFile(bad));
console.log('OK archivo de cubo: ida y vuelta con las dos frases; rechaza lo inválido');
