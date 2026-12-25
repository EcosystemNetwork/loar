import { describe, expect, it } from 'vitest';
import {
  LOAR_NETWORKS,
  NETWORK_KEYS,
  anchorableNetworks,
  explorerAddressUrl,
  networkByChainId,
  networkFromChainRef,
  resolveUniverseNetwork,
  toChainRef,
} from './networks';

const key = (a: ReturnType<typeof resolveUniverseNetwork>) =>
  a.mode === 'onchain' ? a.network.key : a.mode;

describe('LOAR_NETWORKS', () => {
  it('has unique chain ids / clusters and round-trips through ChainRef', () => {
    const ids = NETWORK_KEYS.map((k) => LOAR_NETWORKS[k].chainId).filter(Boolean);
    expect(new Set(ids).size).toBe(ids.length);
    for (const k of NETWORK_KEYS) {
      expect(networkFromChainRef(toChainRef(LOAR_NETWORKS[k]))?.key).toBe(k);
    }
  });

  it('covers the three product families', () => {
    const fams = new Set(NETWORK_KEYS.map((k) => LOAR_NETWORKS[k].family));
    expect([...fams].sort()).toEqual(['ethereum', 'robinhood', 'solana']);
  });

  it('maps Robinhood testnet 46630', () => {
    expect(networkByChainId(46630)?.key).toBe('robinhood-testnet');
  });

  it('only offers networks with anchoring enabled', () => {
    expect(anchorableNetworks().every((n) => n.anchoringEnabled)).toBe(true);
    expect(anchorableNetworks({ testnet: true }).map((n) => n.key)).toContain('sepolia');
  });

  it('builds Solana explorer links with the cluster query', () => {
    expect(explorerAddressUrl(LOAR_NETWORKS['solana-devnet'], 'Abc')).toBe(
      'https://explorer.solana.com/address/Abc?cluster=devnet'
    );
  });
});

describe('resolveUniverseNetwork', () => {
  const evm = '0x36a903899f51096e8a59d5bee018966c995888c1';

  it.each([
    ['explicit offchain', { network: 'offchain' }, 'offchain'],
    ['explicit network', { network: 'robinhood-testnet' }, 'robinhood-testnet'],
    ['createForFun row', { chainNamespace: 'offchain', address: 'fun_abc' }, 'offchain'],
    ['fun_ id, no namespace', { address: 'fun_abc' }, 'offchain'],
    ['solana default cluster', { chainNamespace: 'solana', address: 'PDA' }, 'solana-devnet'],
    ['solana mainnet', { chainNamespace: 'solana', solanaCluster: 'mainnet-beta' }, 'solana'],
    ['evm with chainId', { chainNamespace: 'eip155', chainId: 1, address: evm }, 'ethereum'],
    ['legacy eip155, no chainId', { chainNamespace: 'eip155', address: evm }, 'sepolia'],
    ['legacy no namespace + mint tx', { address: evm, mintTxHash: '0x1' }, 'sepolia'],
    ['bare 0x id, no mint, no namespace', { address: evm }, 'offchain'],
    ['nothing at all', {}, 'offchain'],
  ])('%s', (_label, fields, expected) => {
    expect(key(resolveUniverseNetwork(fields))).toBe(expected);
  });

  it('flags unmappable chains as unknown instead of guessing', () => {
    expect(resolveUniverseNetwork({ chainId: 8453 }).mode).toBe('unknown');
    expect(resolveUniverseNetwork({ network: 'base' }).mode).toBe('unknown');
  });
});
