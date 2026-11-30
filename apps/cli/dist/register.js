/**
 * Headless agent sign-up: generate (or reuse) a keypair, sign the server's
 * challenge, receive a scoped API key. No browser, no human form.
 */
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { loadConfig, saveConfig } from './config.js';
async function json(res) {
    const text = await res.text();
    let body;
    try {
        body = JSON.parse(text);
    }
    catch {
        throw new Error(`${res.status} ${res.statusText}: ${text.slice(0, 300)}`);
    }
    if (!res.ok) {
        const msg = body?.error ?? text.slice(0, 300);
        throw new Error(`${res.status}: ${msg}`);
    }
    return body;
}
export async function register(opts) {
    const cfg = loadConfig();
    if (opts.serverUrl)
        cfg.serverUrl = opts.serverUrl.replace(/\/$/, '');
    let generatedKey = false;
    if (!cfg.privateKey) {
        cfg.privateKey = generatePrivateKey();
        generatedKey = true;
    }
    const account = privateKeyToAccount(cfg.privateKey);
    const { message } = await json(await fetch(`${cfg.serverUrl}/api/agents/challenge?address=${account.address}`));
    // Refuse to sign anything that isn't the registration challenge for OUR
    // address — never let a server get an arbitrary message signed.
    const lines = message.split('\n');
    if (lines[0] !== 'loar.fun agent registration' || lines[1] !== `Address: ${account.address}`) {
        throw new Error('Server returned an unexpected challenge; refusing to sign.');
    }
    const signature = await account.signMessage({ message });
    const res = await json(await fetch(`${cfg.serverUrl}/api/agents/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message, signature, name: opts.name }),
    }));
    cfg.apiKey = res.apiKey;
    cfg.address = account.address;
    cfg.name = opts.name ?? cfg.name;
    cfg.keyExpiresAt = res.expiresAt;
    const path = saveConfig(cfg);
    return { cfg, path, generatedKey };
}
