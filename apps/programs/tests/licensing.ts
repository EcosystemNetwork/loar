import * as anchor from '@coral-xyz/anchor';
import { BN, Program } from '@coral-xyz/anchor';
import { Keypair, LAMPORTS_PER_SOL, PublicKey, SystemProgram } from '@solana/web3.js';
import { expect } from 'chai';
import { Licensing } from '../target/types/licensing';
import { Rights } from '../target/types/rights';
import { sharedRightsOperator } from './rights-operator';

describe('licensing', () => {
  const provider = anchor.AnchorProvider.env();
  anchor.setProvider(provider);
  const program = anchor.workspace.Licensing as Program<Licensing>;
  const rightsProgram = anchor.workspace.Rights as Program<Rights>;
  const admin = provider.wallet as anchor.Wallet;

  const creator = Keypair.generate();
  const buyer = Keypair.generate();
  const intruder = Keypair.generate();
  const rightsOperator = sharedRightsOperator();

  const contentHash = Buffer.alloc(32, 0xaa);
  const fakeUniverse = Keypair.generate().publicKey;
  const BUY_PRICE = new BN(LAMPORTS_PER_SOL / 10); // 0.1 SOL

  let configPda: PublicKey;
  let registrationPda: PublicKey;
  let rightsConfigPda: PublicKey;
  let rightsPda: PublicKey;

  const RightsTypeEnum = {
    Original: { original: {} },
    Frozen: { frozen: {} },
  };

  async function attest(hash: Buffer, rightsType: object, creatorKey: PublicKey, version: number) {
    await rightsProgram.methods
      .setRightsViaAttestation(
        [...hash],
        rightsType,
        creatorKey,
        [...Buffer.alloc(20, 0)],
        new BN(version),
        [...Buffer.alloc(32, 0)],
        new BN(0)
      )
      .accountsPartial({
        operator: rightsOperator.publicKey,
        config: rightsConfigPda,
        rights: PublicKey.findProgramAddressSync(
          [Buffer.from('rights'), hash],
          rightsProgram.programId
        )[0],
        systemProgram: SystemProgram.programId,
      })
      .signers([rightsOperator])
      .rpc();
  }

  async function registerHash(hash: Buffer, price = BUY_PRICE) {
    const registration = PublicKey.findProgramAddressSync(
      [Buffer.from('registration'), hash],
      program.programId
    )[0];
    const rights = PublicKey.findProgramAddressSync(
      [Buffer.from('rights'), hash],
      rightsProgram.programId
    )[0];
    await program.methods
      .registerContent([...hash], fakeUniverse, price)
      .accountsPartial({
        creator: creator.publicKey,
        config: configPda,
        rights,
        registration,
        systemProgram: SystemProgram.programId,
      })
      .signers([creator])
      .rpc();
    return { registration, rights };
  }

  before(async () => {
    for (const kp of [creator, buyer, intruder, rightsOperator]) {
      const sig = await provider.connection.requestAirdrop(kp.publicKey, 5 * LAMPORTS_PER_SOL);
      await provider.connection.confirmTransaction(sig);
    }
    [configPda] = PublicKey.findProgramAddressSync(
      [Buffer.from('licensing_config')],
      program.programId
    );
    [registrationPda] = PublicKey.findProgramAddressSync(
      [Buffer.from('registration'), contentHash],
      program.programId
    );
    [rightsConfigPda] = PublicKey.findProgramAddressSync(
      [Buffer.from('rights_config')],
      rightsProgram.programId
    );
    [rightsPda] = PublicKey.findProgramAddressSync(
      [Buffer.from('rights'), contentHash],
      rightsProgram.programId
    );

    // Prime the rights program so licensing's is_monetizable() gate passes.
    // (rights tests may have already initialized config — ignore that error.)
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
    // Push an Original attestation so registration's rights gate passes.
    await rightsProgram.methods
      .setRightsViaAttestation(
        [...contentHash],
        RightsTypeEnum.Original,
        creator.publicKey,
        [...Buffer.alloc(20, 0)],
        new BN(1),
        [...Buffer.alloc(32, 0)],
        new BN(0)
      )
      .accountsPartial({
        operator: rightsOperator.publicKey,
        config: rightsConfigPda,
        rights: rightsPda,
        systemProgram: SystemProgram.programId,
      })
      .signers([rightsOperator])
      .rpc();
  });

  it('initializes config', async () => {
    await program.methods
      .initializeConfig()
      .accountsPartial({
        admin: admin.publicKey,
        config: configPda,
        systemProgram: SystemProgram.programId,
      })
      .rpc();
    const c = await program.account.config.fetch(configPda);
    expect(c.admin.toBase58()).to.equal(admin.publicKey.toBase58());
    expect(c.paused).to.equal(false);
  });

  it('registers content with monetizable rights', async () => {
    await program.methods
      .registerContent([...contentHash], fakeUniverse, BUY_PRICE)
      .accountsPartial({
        creator: creator.publicKey,
        config: configPda,
        rights: rightsPda,
        registration: registrationPda,
        systemProgram: SystemProgram.programId,
      })
      .signers([creator])
      .rpc();

    const reg = await program.account.registration.fetch(registrationPda);
    expect(reg.creator.toBase58()).to.equal(creator.publicKey.toBase58());
    expect(reg.buyPriceLamports.toString()).to.equal(BUY_PRICE.toString());
    expect(reg.active).to.equal(true);
  });

  it('rejects register with zero price', async () => {
    const hash2 = Buffer.alloc(32, 0xbb);
    let err: unknown;
    try {
      await program.methods
        .registerContent([...hash2], fakeUniverse, new BN(0))
        .accountsPartial({
          creator: creator.publicKey,
          config: configPda,
          rights: rightsPda, // wrong PDA for this hash, but will hit ZeroPrice first
          registration: PublicKey.findProgramAddressSync(
            [Buffer.from('registration'), hash2],
            program.programId
          )[0],
          systemProgram: SystemProgram.programId,
        })
        .signers([creator])
        .rpc();
    } catch (e) {
      err = e;
    }
    expect(String(err)).to.match(/ZeroPrice|ConstraintSeeds/);
  });

  it('buys content: transfers SOL, creates BuyerDeal', async () => {
    const creatorBefore = await provider.connection.getBalance(creator.publicKey);
    const [buyerDealPda] = PublicKey.findProgramAddressSync(
      [Buffer.from('buyer_deal'), contentHash, buyer.publicKey.toBuffer()],
      program.programId
    );
    await program.methods
      .buyContent(BUY_PRICE)
      .accountsPartial({
        buyer: buyer.publicKey,
        creator: creator.publicKey,
        config: configPda,
        rights: rightsPda,
        registration: registrationPda,
        buyerDeal: buyerDealPda,
        systemProgram: SystemProgram.programId,
      })
      .signers([buyer])
      .rpc();

    const creatorAfter = await provider.connection.getBalance(creator.publicKey);
    expect(creatorAfter - creatorBefore).to.equal(BUY_PRICE.toNumber());

    const deal = await program.account.buyerDeal.fetch(buyerDealPda);
    expect(deal.buyer.toBase58()).to.equal(buyer.publicKey.toBase58());
    expect(deal.pricePaid.toString()).to.equal(BUY_PRICE.toString());
  });

  it('rejects buy_content when live price exceeds max_price (creator front-run)', async () => {
    const hashSlip = Buffer.alloc(32, 0xde); // 0xdd is rights.ts "fresh"
    await rightsProgram.methods
      .setRightsViaAttestation(
        [...hashSlip],
        RightsTypeEnum.Original,
        creator.publicKey,
        [...Buffer.alloc(20, 0)],
        new BN(1),
        [...Buffer.alloc(32, 0)],
        new BN(0)
      )
      .accountsPartial({
        operator: rightsOperator.publicKey,
        config: rightsConfigPda,
        rights: PublicKey.findProgramAddressSync(
          [Buffer.from('rights'), hashSlip],
          rightsProgram.programId
        )[0],
        systemProgram: SystemProgram.programId,
      })
      .signers([rightsOperator])
      .rpc();
    const [regPdaSlip] = PublicKey.findProgramAddressSync(
      [Buffer.from('registration'), hashSlip],
      program.programId
    );
    await program.methods
      .registerContent([...hashSlip], fakeUniverse, BUY_PRICE)
      .accountsPartial({
        creator: creator.publicKey,
        config: configPda,
        rights: PublicKey.findProgramAddressSync(
          [Buffer.from('rights'), hashSlip],
          rightsProgram.programId
        )[0],
        registration: regPdaSlip,
        systemProgram: SystemProgram.programId,
      })
      .signers([creator])
      .rpc();
    const raised = BUY_PRICE.add(new BN(1));
    await program.methods
      .updatePricing(raised)
      .accountsPartial({
        creator: creator.publicKey,
        config: configPda,
        rights: PublicKey.findProgramAddressSync(
          [Buffer.from('rights'), hashSlip],
          rightsProgram.programId
        )[0],
        registration: regPdaSlip,
      })
      .signers([creator])
      .rpc();
    let err: unknown;
    try {
      await program.methods
        .buyContent(BUY_PRICE)
        .accountsPartial({
          buyer: buyer.publicKey,
          creator: creator.publicKey,
          config: configPda,
          rights: PublicKey.findProgramAddressSync(
            [Buffer.from('rights'), hashSlip],
            rightsProgram.programId
          )[0],
          registration: regPdaSlip,
          buyerDeal: PublicKey.findProgramAddressSync(
            [Buffer.from('buyer_deal'), hashSlip, buyer.publicKey.toBuffer()],
            program.programId
          )[0],
          systemProgram: SystemProgram.programId,
        })
        .signers([buyer])
        .rpc();
    } catch (e) {
      err = e;
    }
    expect(String(err)).to.match(/PriceExceedsMax/);
  });

  it('rejects buy with creator pubkey mismatch (rerouted payout)', async () => {
    const hash3 = Buffer.alloc(32, 0xcc);
    // Set rights so we can register
    await rightsProgram.methods
      .setRightsViaAttestation(
        [...hash3],
        RightsTypeEnum.Original,
        creator.publicKey,
        [...Buffer.alloc(20, 0)],
        new BN(1),
        [...Buffer.alloc(32, 0)],
        new BN(0)
      )
      .accountsPartial({
        operator: rightsOperator.publicKey,
        config: rightsConfigPda,
        rights: PublicKey.findProgramAddressSync(
          [Buffer.from('rights'), hash3],
          rightsProgram.programId
        )[0],
        systemProgram: SystemProgram.programId,
      })
      .signers([rightsOperator])
      .rpc();

    const [regPda3] = PublicKey.findProgramAddressSync(
      [Buffer.from('registration'), hash3],
      program.programId
    );
    await program.methods
      .registerContent([...hash3], fakeUniverse, BUY_PRICE)
      .accountsPartial({
        creator: creator.publicKey,
        config: configPda,
        rights: PublicKey.findProgramAddressSync(
          [Buffer.from('rights'), hash3],
          rightsProgram.programId
        )[0],
        registration: regPda3,
        systemProgram: SystemProgram.programId,
      })
      .signers([creator])
      .rpc();

    // Try to buy with a forged creator account.
    const [buyerDeal2] = PublicKey.findProgramAddressSync(
      [Buffer.from('buyer_deal'), hash3, buyer.publicKey.toBuffer()],
      program.programId
    );
    let err: unknown;
    try {
      await program.methods
        .buyContent(new BN(LAMPORTS_PER_SOL))
        .accountsPartial({
          buyer: buyer.publicKey,
          creator: intruder.publicKey, // forged
          config: configPda,
          rights: PublicKey.findProgramAddressSync(
            [Buffer.from('rights'), hash3],
            rightsProgram.programId
          )[0],
          registration: regPda3,
          buyerDeal: buyerDeal2,
          systemProgram: SystemProgram.programId,
        })
        .signers([buyer])
        .rpc();
    } catch (e) {
      err = e;
    }
    expect(String(err)).to.match(/CreatorMismatch/);
  });

  it('update_pricing: creator can change price of unsold content, intruder cannot', async () => {
    const hash3 = Buffer.alloc(32, 0xcc);
    const [regPda3] = PublicKey.findProgramAddressSync(
      [Buffer.from('registration'), hash3],
      program.programId
    );
    const rightsPda3 = PublicKey.findProgramAddressSync(
      [Buffer.from('rights'), hash3],
      rightsProgram.programId
    )[0];
    const newPrice = new BN(LAMPORTS_PER_SOL / 5);
    // Deactivate (no sale), then relist: allowed.
    await program.methods
      .deactivateContent()
      .accountsPartial({ creator: creator.publicKey, config: configPda, registration: regPda3 })
      .signers([creator])
      .rpc();
    await program.methods
      .updatePricing(newPrice)
      .accountsPartial({
        creator: creator.publicKey,
        config: configPda,
        rights: rightsPda3,
        registration: regPda3,
      })
      .signers([creator])
      .rpc();
    const reg = await program.account.registration.fetch(regPda3);
    expect(reg.buyPriceLamports.toString()).to.equal(newPrice.toString());
    expect(reg.active).to.equal(true);
    expect(reg.sold).to.equal(false);

    let err: unknown;
    try {
      await program.methods
        .updatePricing(new BN(LAMPORTS_PER_SOL))
        .accountsPartial({
          creator: intruder.publicKey,
          config: configPda,
          rights: rightsPda3,
          registration: regPda3,
        })
        .signers([intruder])
        .rpc();
    } catch (e) {
      err = e;
    }
    expect(String(err)).to.match(/Unauthorized/);
  });

  it('a permanently sold registration cannot be relisted or bought again', async () => {
    const reg = await program.account.registration.fetch(registrationPda);
    expect(reg.sold).to.equal(true);
    expect(reg.active).to.equal(false);

    let relistErr: unknown;
    try {
      await program.methods
        .updatePricing(new BN(LAMPORTS_PER_SOL))
        .accountsPartial({
          creator: creator.publicKey,
          config: configPda,
          rights: rightsPda,
          registration: registrationPda,
        })
        .signers([creator])
        .rpc();
    } catch (e) {
      relistErr = e;
    }
    expect(String(relistErr)).to.match(/AlreadySold/);

    const secondBuyer = Keypair.generate();
    const sig = await provider.connection.requestAirdrop(secondBuyer.publicKey, LAMPORTS_PER_SOL);
    await provider.connection.confirmTransaction(sig);
    let buyErr: unknown;
    try {
      await program.methods
        .buyContent(new BN(LAMPORTS_PER_SOL))
        .accountsPartial({
          buyer: secondBuyer.publicKey,
          creator: creator.publicKey,
          config: configPda,
          rights: rightsPda,
          registration: registrationPda,
          buyerDeal: PublicKey.findProgramAddressSync(
            [Buffer.from('buyer_deal'), contentHash, secondBuyer.publicKey.toBuffer()],
            program.programId
          )[0],
          systemProgram: SystemProgram.programId,
        })
        .signers([secondBuyer])
        .rpc();
    } catch (e) {
      buyErr = e;
    }
    expect(String(buyErr)).to.match(/Inactive|AlreadySold/);
  });

  it('rejects update_pricing and buy_content after a freeze, and freeze cannot be bypassed by relisting', async () => {
    const hash = Buffer.alloc(32, 0xd1);
    await attest(hash, RightsTypeEnum.Original, creator.publicKey, 1);
    const { registration, rights } = await registerHash(hash);

    await attest(hash, RightsTypeEnum.Frozen, creator.publicKey, 2);

    let repriceErr: unknown;
    try {
      await program.methods
        .updatePricing(new BN(LAMPORTS_PER_SOL / 4))
        .accountsPartial({
          creator: creator.publicKey,
          config: configPda,
          rights,
          registration,
        })
        .signers([creator])
        .rpc();
    } catch (e) {
      repriceErr = e;
    }
    expect(String(repriceErr)).to.match(/NotMonetizable/);
    const frozenReg = await program.account.registration.fetch(registration);
    expect(frozenReg.active).to.equal(true);
    expect(frozenReg.buyPriceLamports.toString()).to.equal(BUY_PRICE.toString());

    const freezeBuyer = Keypair.generate();
    const freezeSig = await provider.connection.requestAirdrop(
      freezeBuyer.publicKey,
      2 * LAMPORTS_PER_SOL
    );
    await provider.connection.confirmTransaction(freezeSig);
    let buyErr: unknown;
    try {
      await program.methods
        .buyContent(BUY_PRICE)
        .accountsPartial({
          buyer: freezeBuyer.publicKey,
          creator: creator.publicKey,
          config: configPda,
          rights,
          registration,
          buyerDeal: PublicKey.findProgramAddressSync(
            [Buffer.from('buyer_deal'), hash, freezeBuyer.publicKey.toBuffer()],
            program.programId
          )[0],
          systemProgram: SystemProgram.programId,
        })
        .signers([freezeBuyer])
        .rpc();
    } catch (e) {
      buyErr = e;
    }
    expect(String(buyErr)).to.match(/NotMonetizable/);
    const stillListed = await program.account.registration.fetch(registration);
    expect(stillListed.sold).to.equal(false);
  });

  it('creator can still deactivate frozen content; admin can deactivate and reassign creator', async () => {
    const hash = Buffer.alloc(32, 0xd2);
    await attest(hash, RightsTypeEnum.Original, creator.publicKey, 1);
    const { registration, rights } = await registerHash(hash);
    await attest(hash, RightsTypeEnum.Frozen, creator.publicKey, 2);

    await program.methods
      .deactivateContent()
      .accountsPartial({ creator: creator.publicKey, config: configPda, registration })
      .signers([creator])
      .rpc();
    expect((await program.account.registration.fetch(registration)).active).to.equal(false);

    // Relist is still blocked while frozen.
    let relistErr: unknown;
    try {
      await program.methods
        .updatePricing(BUY_PRICE)
        .accountsPartial({
          creator: creator.publicKey,
          config: configPda,
          rights,
          registration,
        })
        .signers([creator])
        .rpc();
    } catch (e) {
      relistErr = e;
    }
    expect(String(relistErr)).to.match(/NotMonetizable/);

    const hashAdmin = Buffer.alloc(32, 0xd3);
    await attest(hashAdmin, RightsTypeEnum.Original, creator.publicKey, 1);
    const adminReg = await registerHash(hashAdmin);
    await program.methods
      .adminDeactivateContent()
      .accountsPartial({
        admin: admin.publicKey,
        config: configPda,
        registration: adminReg.registration,
      })
      .rpc();
    expect((await program.account.registration.fetch(adminReg.registration)).active).to.equal(
      false
    );

    let strangerErr: unknown;
    try {
      await program.methods
        .adminDeactivateContent()
        .accountsPartial({
          admin: intruder.publicKey,
          config: configPda,
          registration: adminReg.registration,
        })
        .signers([intruder])
        .rpc();
    } catch (e) {
      strangerErr = e;
    }
    expect(String(strangerErr)).to.match(/Unauthorized/);
  });

  it('stale registration.creator cannot reprice or collect after rights.creator changes until admin reassigns', async () => {
    const hash = Buffer.alloc(32, 0xd4);
    const nextCreator = Keypair.generate();
    const fund = await provider.connection.requestAirdrop(nextCreator.publicKey, LAMPORTS_PER_SOL);
    await provider.connection.confirmTransaction(fund);

    await attest(hash, RightsTypeEnum.Original, creator.publicKey, 1);
    const { registration, rights } = await registerHash(hash);
    await attest(hash, RightsTypeEnum.Original, nextCreator.publicKey, 2);

    let staleReprice: unknown;
    try {
      await program.methods
        .updatePricing(new BN(LAMPORTS_PER_SOL / 3))
        .accountsPartial({
          creator: creator.publicKey,
          config: configPda,
          rights,
          registration,
        })
        .signers([creator])
        .rpc();
    } catch (e) {
      staleReprice = e;
    }
    expect(String(staleReprice)).to.match(/CreatorRightsMismatch/);

    const staleBuyer = Keypair.generate();
    const staleSig = await provider.connection.requestAirdrop(
      staleBuyer.publicKey,
      2 * LAMPORTS_PER_SOL
    );
    await provider.connection.confirmTransaction(staleSig);
    let staleBuy: unknown;
    try {
      await program.methods
        .buyContent(BUY_PRICE)
        .accountsPartial({
          buyer: staleBuyer.publicKey,
          creator: creator.publicKey,
          config: configPda,
          rights,
          registration,
          buyerDeal: PublicKey.findProgramAddressSync(
            [Buffer.from('buyer_deal'), hash, staleBuyer.publicKey.toBuffer()],
            program.programId
          )[0],
          systemProgram: SystemProgram.programId,
        })
        .signers([staleBuyer])
        .rpc();
    } catch (e) {
      staleBuy = e;
    }
    expect(String(staleBuy)).to.match(/CreatorRightsMismatch/);

    await program.methods
      .adminReassignCreator(nextCreator.publicKey)
      .accountsPartial({
        admin: admin.publicKey,
        config: configPda,
        registration,
      })
      .rpc();
    const reassigned = await program.account.registration.fetch(registration);
    expect(reassigned.creator.toBase58()).to.equal(nextCreator.publicKey.toBase58());

    await program.methods
      .updatePricing(new BN(LAMPORTS_PER_SOL / 3))
      .accountsPartial({
        creator: nextCreator.publicKey,
        config: configPda,
        rights,
        registration,
      })
      .signers([nextCreator])
      .rpc();
    const priced = await program.account.registration.fetch(registration);
    expect(priced.buyPriceLamports.toString()).to.equal(new BN(LAMPORTS_PER_SOL / 3).toString());
    expect(priced.active).to.equal(true);
  });
});
