import { getAddress, toHex } from 'viem';
import { randomBytes } from 'node:crypto';
export function chainIdFromNetwork(network) {
    const m = network.match(/^eip155:(\d+)$/);
    if (!m)
        throw new Error(`Unsupported x402 network ${network}`);
    return Number(m[1]);
}
export async function buildPaymentHeader(account, req, maxAmountRaw) {
    if (req.scheme !== 'exact')
        throw new Error(`Unsupported x402 scheme ${req.scheme}`);
    if (!req.extra?.name || !req.extra?.version) {
        throw new Error('402 response is missing the token EIP-712 domain (extra.name/version)');
    }
    const value = BigInt(req.maxAmountRequired);
    if (value > maxAmountRaw) {
        throw new Error(`Price ${value} exceeds the spend cap ${maxAmountRaw} (raw USDC units)`);
    }
    const now = Math.floor(Date.now() / 1000);
    const authorization = {
        from: account.address,
        to: getAddress(req.payTo),
        value: value.toString(),
        validAfter: String(now - 30),
        validBefore: String(now + Math.min(req.maxTimeoutSeconds || 300, 600)),
        nonce: toHex(randomBytes(32)),
    };
    const signature = await account.signTypedData({
        domain: {
            name: req.extra.name,
            version: req.extra.version,
            chainId: chainIdFromNetwork(req.network),
            verifyingContract: getAddress(req.asset),
        },
        types: {
            TransferWithAuthorization: [
                { name: 'from', type: 'address' },
                { name: 'to', type: 'address' },
                { name: 'value', type: 'uint256' },
                { name: 'validAfter', type: 'uint256' },
                { name: 'validBefore', type: 'uint256' },
                { name: 'nonce', type: 'bytes32' },
            ],
        },
        primaryType: 'TransferWithAuthorization',
        message: {
            from: authorization.from,
            to: authorization.to,
            value,
            validAfter: BigInt(authorization.validAfter),
            validBefore: BigInt(authorization.validBefore),
            nonce: authorization.nonce,
        },
    });
    const payload = {
        x402Version: 1,
        scheme: req.scheme,
        network: req.network,
        payload: { signature, authorization },
    };
    return Buffer.from(JSON.stringify(payload)).toString('base64');
}
/** POST to an x402 resource, paying once if it answers 402. */
export async function x402Fetch(url, body, account, maxAmountRaw) {
    const init = {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body ?? {}),
    };
    const first = await fetch(url, init);
    if (first.status !== 402) {
        return { status: first.status, body: await first.json().catch(() => null), paid: false };
    }
    const offer = (await first.json());
    const req = offer.accepts?.[0];
    if (!req)
        throw new Error(`402 without payment requirements: ${offer.error ?? 'no accepts[]'}`);
    const header = await buildPaymentHeader(account, req, maxAmountRaw);
    const second = await fetch(url, { ...init, headers: { ...init.headers, 'X-PAYMENT': header } });
    const out = await second.json().catch(() => null);
    return { status: second.status, body: out, paid: second.ok, requirements: req };
}
