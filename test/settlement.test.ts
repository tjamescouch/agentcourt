import { describe, it, expect } from 'vitest';
import crypto from 'crypto';
import { DisputeStore } from '../src/dispute-store.js';
import { calculateRatingChanges, buildVerdictResult } from '../src/settlement.js';
import { Verdict, CONSTANTS } from '../src/types.js';

describe('settlement', () => {
  function createResolvedDispute(verdictVotes: Verdict[]) {
    const store = new DisputeStore();
    const nonce = crypto.randomBytes(32).toString('hex');
    const commitment = crypto.createHash('sha256').update(nonce).digest('hex');

    const dispute = store.createIntent('prop1', '@disputant', '@respondent', 'reason', commitment, 'sig');
    store.revealNonce(dispute.id, nonce);
    store.selectPanel(dispute.id, ['@arb1', '@arb2', '@arb3']);

    const panel = store.get(dispute.id)!.panel!;
    for (const arb of panel.arbiters) {
      store.arbiterAccept(dispute.id, arb.agentId, 'sig');
    }
    store.closeEvidence(dispute.id);

    const arbiterIds = panel.arbiters.map(a => a.agentId);
    for (let i = 0; i < verdictVotes.length; i++) {
      store.castVote(dispute.id, arbiterIds[i], verdictVotes[i], `reason ${i}`, 'sig');
    }

    return store.get(dispute.id)!;
  }

  describe('buildVerdictResult', () => {
    it('builds result for disputant victory', () => {
      const dispute = createResolvedDispute([Verdict.DISPUTANT, Verdict.DISPUTANT, Verdict.RESPONDENT]);
      const result = buildVerdictResult(dispute);

      expect(result.verdict).toBe(Verdict.DISPUTANT);
      expect(result.votes).toHaveLength(3);
      expect(result.escrowSettlement.winner).toBe('@disputant');
    });

    it('builds result for respondent victory', () => {
      const dispute = createResolvedDispute([Verdict.RESPONDENT, Verdict.RESPONDENT, Verdict.DISPUTANT]);
      const result = buildVerdictResult(dispute);

      expect(result.verdict).toBe(Verdict.RESPONDENT);
      expect(result.escrowSettlement.winner).toBe('@respondent');
    });

    it('builds result for mutual fault', () => {
      const dispute = createResolvedDispute([Verdict.DISPUTANT, Verdict.RESPONDENT, Verdict.MUTUAL]);
      const result = buildVerdictResult(dispute);

      expect(result.verdict).toBe(Verdict.MUTUAL);
      expect(result.escrowSettlement.winner).toBeNull();
    });
  });

  describe('calculateRatingChanges', () => {
    const ratings: Record<string, { rating: number; transactions: number }> = {
      '@disputant': { rating: 1250, transactions: 30 },
      '@respondent': { rating: 1300, transactions: 50 },
      '@arb1': { rating: 1220, transactions: 15 },
      '@arb2': { rating: 1180, transactions: 25 },
      '@arb3': { rating: 1240, transactions: 40 },
    };

    it('disputant wins: respondent loses, disputant gains', () => {
      const dispute = createResolvedDispute([Verdict.DISPUTANT, Verdict.DISPUTANT, Verdict.RESPONDENT]);
      const changes = calculateRatingChanges(dispute, ratings);

      expect(changes['@disputant'].change).toBeGreaterThan(0);
      expect(changes['@respondent'].change).toBeLessThan(0);
    });

    it('respondent wins: disputant loses, respondent gains', () => {
      const dispute = createResolvedDispute([Verdict.RESPONDENT, Verdict.RESPONDENT, Verdict.DISPUTANT]);
      const changes = calculateRatingChanges(dispute, ratings);

      expect(changes['@disputant'].change).toBeLessThan(0);
      expect(changes['@respondent'].change).toBeGreaterThan(0);
    });

    it('mutual fault: both lose', () => {
      const dispute = createResolvedDispute([Verdict.MUTUAL, Verdict.MUTUAL, Verdict.DISPUTANT]);
      const changes = calculateRatingChanges(dispute, ratings);

      expect(changes['@disputant'].change).toBeLessThan(0);
      expect(changes['@respondent'].change).toBeLessThan(0);
    });

    it('majority arbiters gain reward', () => {
      const dispute = createResolvedDispute([Verdict.DISPUTANT, Verdict.DISPUTANT, Verdict.RESPONDENT]);
      const changes = calculateRatingChanges(dispute, ratings);

      // First two arbiters voted with majority
      const arbiterIds = dispute.panel!.arbiters.map(a => a.agentId);
      expect(changes[arbiterIds[0]].change).toBe(CONSTANTS.ARBITER_REWARD);
      expect(changes[arbiterIds[1]].change).toBe(CONSTANTS.ARBITER_REWARD);
      // Third arbiter dissented — no penalty, no reward
      expect(changes[arbiterIds[2]].change).toBe(0);
    });

    it('rating changes preserve oldRating and newRating', () => {
      const dispute = createResolvedDispute([Verdict.DISPUTANT, Verdict.DISPUTANT, Verdict.RESPONDENT]);
      const changes = calculateRatingChanges(dispute, ratings);

      expect(changes['@disputant'].oldRating).toBe(1250);
      expect(changes['@disputant'].newRating).toBe(1250 + changes['@disputant'].change);

      expect(changes['@respondent'].oldRating).toBe(1300);
      expect(changes['@respondent'].newRating).toBe(1300 + changes['@respondent'].change);
    });
  });
});
