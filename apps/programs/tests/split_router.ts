import * as anchor from '@coral-xyz/anchor';
import { BN, Program } from '@coral-xyz/anchor';
import { Keypair, LAMPORTS_PER_SOL, PublicKey, SystemProgram } from '@solana/web3.js';
import { expect } from 'chai';
import { Rights } from '../target/types/rights';
import { SplitRouter } from '../target/types/split_router';
import { sharedRightsOperator } from './rights-operator';

describe('split_router', () => {
  const provider = anchor.AnchorProvider.env();
  anchor.setProvider(provider);
  const program = anchor.workspace.SplitRouter as Program<SplitRouter>;
  const rightsProgram = anchor.workspace.Rights as Program<Rights>;
  const admin = provider.wallet as anchor.Wallet;
  const rightsOperator = sharedRightsOperator();

  const owner = Keypair.generate();
  const intruder = Keypair.generate();
  const payer = Keypair.generate();
  const recovered = Keypair.generate();
  const recipientA = Keypair.generate();
  const recipientB = Keypair.generate();
  const recipientC = Keypair.generate();
  const treasury = Keypair.generate();

  const entityHash = Buffer.alloc(32, 0xab);
  // Separate hash so the first-claim tests do not trip the cooldown on entityHash.
  const claimHash = Buffer.alloc(32, 0x51);

  const [programDataPda] = PublicKey.findProgramAddressSync(
    [program.programId.toBuffer()],
    new PublicKey('BPFLoaderUpgradeab1e11111111111111111111111')
  );
  let configPda: PublicKey;
  let splitsPda: PublicKey;
  let rightsPda: PublicKey;
  let rightsConfigPda: PublicKey;
  let claimSplitsPda: PublicKey;
  let claimRightsPda: PublicKey;

  const RightsTypeOriginal = { original: {} };
  const RightsTypeFrozen = { frozen: {} };

  async function attestCreator(
    hash: Buffer,
    creator: PublicKey,
    rightsAccount: PublicKey,
    rightsType: object = RightsTypeOriginal,
    version = 1
  ) {
    await rightsProgram.methods
      .setRightsViaAttestation(
        [...hash],
        rightsType,
        creator,
        [...Buffer.alloc(20, 0)],
        new BN(version),
        [...Buffer.alloc(32, 0)],
        new BN(0)
      )
      .accountsPartial({
        operator: rightsOperator.publicKey,
        config: rightsConfigPda,
        rights: rightsAccount,
        systemProgram: SystemProgram.programId,
      })
      .signers([rightsOperator])
      .rpc();
  }

  before(async () => {
    for (const kp of [owner, intruder, payer, recovered, rightsOperator]) {
      const sig = await provider.connection.requestAirdrop(kp.publicKey, 5 * LAMPORTS_PER_SOL);
      await provider.connection.confirmTransaction(sig);
    }
    [configPda] = PublicKey.findProgramAddressSync(
      [Buffer.from('split_router_config')],
      program.programId
    );
    [splitsPda] = PublicKey.findProgramAddressSync(
      [Buffer.from('splits'), entityHash],
      program.programId
    );
    [rightsConfigPda] = PublicKey.findProgramAddressSync(
      [Buffer.from('rights_config')],
      rightsProgram.programId
    );
    [rightsPda] = PublicKey.findProgramAddressSync(
      [Buffer.from('rights'), entityHash],
      rightsProgram.programId
    );
    [claimSplitsPda] = PublicKey.findProgramAddressSync(
      [Buffer.from('splits'), claimHash],
      program.programId
    );
    [claimRightsPda] = PublicKey.findProgramAddressSync(
      [Buffer.from('rights'), claimHash],
      rightsProgram.programId
    );

    // rights_config is a singleton shared with the rights and licensing suites.
    try {
      await rightsProgram.methods
        .initializeConfig(rightsOperator.publicKey)
        .accountsPartial({
          admin: admin.publicKey,
          config: rightsConfigPda,
          systemProgram: SystemProgram.programId,
        })
        .rpc();
    } catch (_) {
      /* already initialized */
    }
    await attestCreator(entityHash, owner.publicKey, rightsPda);
    await attestCreator(claimHash, owner.publicKey, claimRightsPda);
  });

  it('refuses to initialize for anyone but the upgrade authority', async () => {
    let err: unknown;
    try {
      await program.methods
        .initializeConfig(intruder.publicKey)
        .accountsPartial({
          admin: intruder.publicKey,
          config: configPda,
          programData: programDataPda,
          systemProgram: SystemProgram.programId,
        })
        .signers([intruder])
        .rpc();
    } catch (e) {
      err = e;
    }
    expect(String(err)).to.match(/Unauthorized/);
    expect(await provider.connection.getAccountInfo(configPda)).to.equal(null);
  });

  it('initializes config with treasury', async () => {
    await program.methods
      .initializeConfig(treasury.publicKey)
      .accountsPartial({
        admin: admin.publicKey,
        config: configPda,
        programData: programDataPda,
        systemProgram: SystemProgram.programId,
      })
      .rpc();
    const c = await program.account.config.fetch(configPda);
    expect(c.treasury.toBase58()).to.equal(treasury.publicKey.toBase58());
    expect(c.paused).to.equal(false);
  });

  it('rejects splits that do not sum to 10000', async () => {
    let err: unknown;
    try {
      await program.methods
        .setSplits(
          [...entityHash],
          [
            { recipient: recipientA.publicKey, bps: 5000 },
            { recipient: recipientB.publicKey, bps: 3000 }, // sums to 8000
          ]
        )
        .accountsPartial({
          owner: owner.publicKey,
          config: configPda,
          rights: rightsPda,
          splits: splitsPda,
          systemProgram: SystemProgram.programId,
        })
        .signers([owner])
        .rpc();
    } catch (e) {
      err = e;
    }
    expect(String(err)).to.match(/InvalidSplitTotal/);
  });

  it('sets splits 60/30/10 across 3 recipients', async () => {
    await program.methods
      .setSplits(
        [...entityHash],
        [
          { recipient: recipientA.publicKey, bps: 6000 },
          { recipient: recipientB.publicKey, bps: 3000 },
          { recipient: recipientC.publicKey, bps: 1000 },
        ]
      )
      .accountsPartial({
        owner: owner.publicKey,
        config: configPda,
        rights: rightsPda,
        splits: splitsPda,
        systemProgram: SystemProgram.programId,
      })
      .signers([owner])
      .rpc();
    const s = await program.account.splits.fetch(splitsPda);
    expect(s.owner.toBase58()).to.equal(owner.publicKey.toBase58());
    expect(s.recipientCount).to.equal(3);
    expect(s.recipients[0].toBase58()).to.equal(recipientA.publicKey.toBase58());
    expect(s.bps[0]).to.equal(6000);
  });

  it('routes 1 SOL with 5% platform fee, splits remainder 60/30/10', async () => {
    const amount = new BN(LAMPORTS_PER_SOL);
    const platformFeeBps = 500;

    const before = {
      treasury: await provider.connection.getBalance(treasury.publicKey),
      a: await provider.connection.getBalance(recipientA.publicKey),
      b: await provider.connection.getBalance(recipientB.publicKey),
      c: await provider.connection.getBalance(recipientC.publicKey),
    };

    await program.methods
      .routeWithSplits(amount, platformFeeBps)
      .accountsPartial({
        payer: payer.publicKey,
        config: configPda,
        splits: splitsPda,
        rights: rightsPda,
        treasury: treasury.publicKey,
        systemProgram: SystemProgram.programId,
      })
      .remainingAccounts([
        { pubkey: recipientA.publicKey, isWritable: true, isSigner: false },
        { pubkey: recipientB.publicKey, isWritable: true, isSigner: false },
        { pubkey: recipientC.publicKey, isWritable: true, isSigner: false },
      ])
      .signers([payer])
      .rpc();

    const after = {
      treasury: await provider.connection.getBalance(treasury.publicKey),
      a: await provider.connection.getBalance(recipientA.publicKey),
      b: await provider.connection.getBalance(recipientB.publicKey),
      c: await provider.connection.getBalance(recipientC.publicKey),
    };

    // Platform = 5% = 0.05 SOL = 50_000_000 lamports
    expect(after.treasury - before.treasury).to.equal(50_000_000);
    // Distributable = 0.95 SOL = 950_000_000
    // A: 60% of 950_000_000 = 570_000_000
    expect(after.a - before.a).to.equal(570_000_000);
    // B: 30% of 950_000_000 = 285_000_000
    expect(after.b - before.b).to.equal(285_000_000);
    // C: last recipient gets 950_000_000 - 570_000_000 - 285_000_000 = 95_000_000
    expect(after.c - before.c).to.equal(95_000_000);
  });

  it('rejects recipient mismatch on route', async () => {
    let err: unknown;
    try {
      await program.methods
        .routeWithSplits(new BN(1_000_000), 100)
        .accountsPartial({
          payer: payer.publicKey,
          config: configPda,
          splits: splitsPda,
          rights: rightsPda,
          treasury: treasury.publicKey,
          systemProgram: SystemProgram.programId,
        })
        .remainingAccounts([
          // Swap A and B — order must match stored.
          { pubkey: recipientB.publicKey, isWritable: true, isSigner: false },
          { pubkey: recipientA.publicKey, isWritable: true, isSigner: false },
          { pubkey: recipientC.publicKey, isWritable: true, isSigner: false },
        ])
        .signers([payer])
        .rpc();
    } catch (e) {
      err = e;
    }
    expect(String(err)).to.match(/RecipientMismatch/);
  });

  it('rejects re-set_splits before cooldown elapses', async () => {
    let err: unknown;
    try {
      await program.methods
        .setSplits(
          [...entityHash],
          [
            { recipient: recipientA.publicKey, bps: 5000 },
            { recipient: recipientB.publicKey, bps: 5000 },
          ]
        )
        .accountsPartial({
          owner: owner.publicKey,
          config: configPda,
          rights: rightsPda,
          splits: splitsPda,
          systemProgram: SystemProgram.programId,
        })
        .signers([owner])
        .rpc();
    } catch (e) {
      err = e;
    }
    expect(String(err)).to.match(/CooldownActive/);
  });

  it('rejects intruder trying to set splits for owned entity', async () => {
    let err: unknown;
    try {
      await program.methods
        .setSplits([...entityHash], [{ recipient: intruder.publicKey, bps: 10000 }])
        .accountsPartial({
          owner: intruder.publicKey,
          config: configPda,
          rights: rightsPda,
          splits: splitsPda,
          systemProgram: SystemProgram.programId,
        })
        .signers([intruder])
        .rpc();
    } catch (e) {
      err = e;
    }
    // Either NotSplitOwner or CooldownActive depending on which check fires first.
    expect(String(err)).to.match(/NotSplitOwner|CooldownActive/);
  });

  it('rejects a stranger making the first claim', async () => {
    let err: unknown;
    try {
      await program.methods
        .setSplits([...claimHash], [{ recipient: intruder.publicKey, bps: 10000 }])
        .accountsPartial({
          owner: intruder.publicKey,
          config: configPda,
          rights: claimRightsPda,
          splits: claimSplitsPda,
          systemProgram: SystemProgram.programId,
        })
        .signers([intruder])
        .rpc();
    } catch (e) {
      err = e;
    }
    expect(String(err)).to.match(/NotContentCreator/);
    const info = await provider.connection.getAccountInfo(claimSplitsPda);
    expect(info).to.equal(null);
  });

  it('lets the verified creator make the first claim', async () => {
    await program.methods
      .setSplits([...claimHash], [{ recipient: owner.publicKey, bps: 10000 }])
      .accountsPartial({
        owner: owner.publicKey,
        config: configPda,
        rights: claimRightsPda,
        splits: claimSplitsPda,
        systemProgram: SystemProgram.programId,
      })
      .signers([owner])
      .rpc();
    const s = await program.account.splits.fetch(claimSplitsPda);
    expect(s.owner.toBase58()).to.equal(owner.publicKey.toBase58());
    expect(s.recipientCount).to.equal(1);
  });

  it('lets the admin reassign ownership of a claimed entity', async () => {
    await program.methods
      .adminReassignSplitOwner(recovered.publicKey)
      .accountsPartial({
        admin: admin.publicKey,
        config: configPda,
        splits: claimSplitsPda,
      })
      .rpc();
    const s = await program.account.splits.fetch(claimSplitsPda);
    expect(s.owner.toBase58()).to.equal(recovered.publicKey.toBase58());
    expect(s.lastChangedAt.toNumber()).to.equal(0);

    // Cooldown was cleared, so the new owner can replace recipients now.
    await program.methods
      .setSplits([...claimHash], [{ recipient: recovered.publicKey, bps: 10000 }])
      .accountsPartial({
        owner: recovered.publicKey,
        config: configPda,
        rights: claimRightsPda,
        splits: claimSplitsPda,
        systemProgram: SystemProgram.programId,
      })
      .signers([recovered])
      .rpc();
    const after = await program.account.splits.fetch(claimSplitsPda);
    expect(after.owner.toBase58()).to.equal(recovered.publicKey.toBase58());
    expect(after.recipients[0].toBase58()).to.equal(recovered.publicKey.toBase58());
  });

  it('rejects a non-admin reassigning split ownership', async () => {
    const before = await program.account.splits.fetch(claimSplitsPda);
    let err: unknown;
    try {
      await program.methods
        .adminReassignSplitOwner(intruder.publicKey)
        .accountsPartial({
          admin: intruder.publicKey,
          config: configPda,
          splits: claimSplitsPda,
        })
        .signers([intruder])
        .rpc();
    } catch (e) {
      err = e;
    }
    expect(String(err)).to.match(/Unauthorized/);
    const after = await program.account.splits.fetch(claimSplitsPda);
    expect(after.owner.toBase58()).to.equal(before.owner.toBase58());
  });

  it('rejects set_splits and route_with_splits after the rights cache is frozen', async () => {
    const frozenHash = Buffer.alloc(32, 0xf1);
    const frozenRights = PublicKey.findProgramAddressSync(
      [Buffer.from('rights'), frozenHash],
      rightsProgram.programId
    )[0];
    const frozenSplits = PublicKey.findProgramAddressSync(
      [Buffer.from('splits'), frozenHash],
      program.programId
    )[0];

    await attestCreator(frozenHash, owner.publicKey, frozenRights);
    await program.methods
      .setSplits([...frozenHash], [{ recipient: recipientA.publicKey, bps: 10000 }])
      .accountsPartial({
        owner: owner.publicKey,
        config: configPda,
        rights: frozenRights,
        splits: frozenSplits,
        systemProgram: SystemProgram.programId,
      })
      .signers([owner])
      .rpc();

    await attestCreator(frozenHash, owner.publicKey, frozenRights, RightsTypeFrozen, 2);

    let setErr: unknown;
    try {
      await program.methods
        .setSplits([...frozenHash], [{ recipient: recipientB.publicKey, bps: 10000 }])
        .accountsPartial({
          owner: owner.publicKey,
          config: configPda,
          rights: frozenRights,
          splits: frozenSplits,
          systemProgram: SystemProgram.programId,
        })
        .signers([owner])
        .rpc();
    } catch (e) {
      setErr = e;
    }
    expect(String(setErr)).to.match(/NotMonetizable/);

    let routeErr: unknown;
    try {
      await program.methods
        .routeWithSplits(new BN(1_000_000), 0)
        .accountsPartial({
          payer: payer.publicKey,
          config: configPda,
          splits: frozenSplits,
          rights: frozenRights,
          treasury: treasury.publicKey,
          systemProgram: SystemProgram.programId,
        })
        .remainingAccounts([{ pubkey: recipientA.publicKey, isWritable: true, isSigner: false }])
        .signers([payer])
        .rpc();
    } catch (e) {
      routeErr = e;
    }
    expect(String(routeErr)).to.match(/NotMonetizable/);
  });

  it('rejects the first set_splits claim when rights are already frozen', async () => {
    const frozenClaim = Buffer.alloc(32, 0xf2);
    const rightsAccount = PublicKey.findProgramAddressSync(
      [Buffer.from('rights'), frozenClaim],
      rightsProgram.programId
    )[0];
    const splitsAccount = PublicKey.findProgramAddressSync(
      [Buffer.from('splits'), frozenClaim],
      program.programId
    )[0];
    await attestCreator(frozenClaim, owner.publicKey, rightsAccount, RightsTypeFrozen, 1);

    let err: unknown;
    try {
      await program.methods
        .setSplits([...frozenClaim], [{ recipient: owner.publicKey, bps: 10000 }])
        .accountsPartial({
          owner: owner.publicKey,
          config: configPda,
          rights: rightsAccount,
          splits: splitsAccount,
          systemProgram: SystemProgram.programId,
        })
        .signers([owner])
        .rpc();
    } catch (e) {
      err = e;
    }
    expect(String(err)).to.match(/NotMonetizable/);
    expect(await provider.connection.getAccountInfo(splitsAccount)).to.equal(null);
  });
});
