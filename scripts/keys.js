#!/usr/bin/env node
/**
 * Gera as chaves e segredos do Slowmail. NÃO precisa de `npm install`:
 *   node scripts/keys.js
 * Copie os valores para o .env (ou para as variáveis de ambiente do Render).
 */
const crypto = require('crypto');

// Chaves VAPID = par de chaves EC P-256, em base64url (formato exigido pelo Web Push).
const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
const priv = privateKey.export({ format: 'jwk' });
const pub = publicKey.export({ format: 'jwk' });
const vapidPublic = Buffer.concat([Buffer.from([4]), Buffer.from(pub.x, 'base64url'), Buffer.from(pub.y, 'base64url')]).toString('base64url');

console.log('# Cole estas linhas no .env / variáveis do Render\n');
console.log(`VAPID_PUBLIC_KEY=${vapidPublic}`);
console.log(`VAPID_PRIVATE_KEY=${priv.d}`);
console.log('VAPID_SUBJECT=mailto:troque-por-seu-email@exemplo.com');
console.log(`SESSION_SECRET=${crypto.randomBytes(32).toString('hex')}`);
console.log(`CRON_SECRET=${crypto.randomBytes(16).toString('hex')}`);
console.log('\n# Guarde a VAPID_PRIVATE_KEY em segredo. Se trocar as chaves depois, cada pessoa precisa reativar os avisos.');
