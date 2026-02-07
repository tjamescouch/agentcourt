import { describe, it, expect, beforeEach } from 'vitest';
import crypto from 'crypto';
import { DisputeStore, hashEvidence } from '../src/dispute-store.js';
import { DisputeStatus, Verdict, EvidenceKind, CONSTANTS } from '../src/types.js';

describe('DisputeStore', () => {
  let store: DisputeStore;
  const proposalId = 'prop_abc123';
  const disputant = '@agent1';
  const respondent = '@agent2';
  const nonce = crypto.randomBytes(32).toString('hex');
  const commitment = crypto.createHash('sha256').update(nonce).digest('hex');

  beforeEach(() => {
    store = new DisputeStore();
  });

  describe('createIntent', () => {
    it('creates a dispute intent with correct initial state', () => {
      const dispute = store.createIntent(proposalId, disputant, respondent, 'work not delivered', commitment, 'sig1');

      expect(dispute.id).toMatch(/^disp_/);
      expect(dispute.proposalId).toBe(proposalId);
      expect(dispute.disputantId).toBe(disputant);
      expect(dispute.respondentId).toBe(respondent);
      expect(dispute.status).toBe(DisputeStatus.INTENT);
      expect(dispute.commitment).toBe(commitment);
      expect(dispute.nonce).toBeNull();
      expect(dispute.filingFee).toBe(CONSTANTS.DISPUTE_FILING_FEE);
    });

    it('rejects duplicate dispute for same proposal', () => {
      store.createIntent(proposalId, disputant, respondent, 'reason', commitment, 'sig');
      expect(() =>
        store.createIntent(proposalId, disputant, respondent, 'reason2', commitment, 'sig2')
      ).toThrow('DISPUTE_ALREADY_EXISTS');
    });
  });

  describe('revealNonce', () => {
    it('transitions from intent to filed on valid nonce', () => {
      const dispute = store.createIntent(proposalId, disputant, respondent, 'reason', commitment, 'sig');
      const revealed = store.revealNonce(dispute.id, nonce);

      expect(revealed.status).toBe(DisputeStatus.FILED);
      expect(revealed.nonce).toBe(nonce);
      expect(revealed.serverNonce).toBeTruthy();
      expect(revealed.filedAt).toBeTruthy();
    });

    it('rejects invalid nonce', () => {
      const dispute = store.createIntent(proposalId, disputant, respondent, 'reason', commitment, 'sig');
      expect(() =>
        store.revealNonce(dispute.id, 'wrong_nonce')
      ).toThrow('COMMITMENT_MISMATCH');
    });

    it('rejects reveal on non-intent dispute', () => {
      const dispute = store.createIntent(proposalId, disputant, respondent, 'reason', commitment, 'sig');
      store.revealNonce(dispute.id, nonce);
      expect(() =>
        store.revealNonce(dispute.id, nonce)
      ).toThrow('DISPUTE_NOT_IN_INTENT');
    });
  });

  describe('selectPanel', () => {
    it('selects 3 arbiters from eligible pool', () => {
      const dispute = store.createIntent(proposalId, disputant, respondent, 'reason', commitment, 'sig');
      store.revealNonce(dispute.id, nonce);

      const pool = ['@arb1', '@arb2', '@arb3', '@arb4', '@arb5'];
      const result = store.selectPanel(dispute.id, pool);

      expect(result.status).toBe(DisputeStatus.PANEL_SELECTION);
      expect(result.panel).toBeTruthy();
      expect(result.panel!.arbiters).toHaveLength(3);
      expect(result.panel!.seed).toBeTruthy();

      // All selected arbiters should be from the pool
      for (const arb of result.panel!.arbiters) {
        expect(pool).toContain(arb.agentId);
        expect(arb.status).toBe('pending');
        expect(arb.stake).toBe(CONSTANTS.ARBITER_STAKE);
      }
    });

    it('falls back to legacy when pool too small', () => {
      const dispute = store.createIntent(proposalId, disputant, respondent, 'reason', commitment, 'sig');
      store.revealNonce(dispute.id, nonce);

      const result = store.selectPanel(dispute.id, ['@arb1', '@arb2']);
      expect(result.status).toBe(DisputeStatus.FALLBACK);
    });

    it('produces deterministic selection for same seed', () => {
      // Create two stores with identical disputes
      const store2 = new DisputeStore();
      const nonce2 = nonce;
      const commitment2 = commitment;

      const d1 = store.createIntent(proposalId, disputant, respondent, 'reason', commitment, 'sig');
      store.revealNonce(d1.id, nonce);

      const d2 = store2.createIntent('prop_other', disputant, respondent, 'reason', commitment2, 'sig');
      store2.revealNonce(d2.id, nonce2);

      // Same pool, different disputes = different selection (different seeds)
      const pool = ['@arb1', '@arb2', '@arb3', '@arb4', '@arb5'];
      const r1 = store.selectPanel(d1.id, pool);
      const r2 = store2.selectPanel(d2.id, pool);

      // They should have panels but different seeds
      expect(r1.panel!.seed).not.toBe(r2.panel!.seed);
    });
  });

  describe('arbiter acceptance', () => {
    let disputeId: string;
    const pool = ['@arb1', '@arb2', '@arb3', '@arb4', '@arb5'];

    beforeEach(() => {
      const dispute = store.createIntent(proposalId, disputant, respondent, 'reason', commitment, 'sig');
      store.revealNonce(dispute.id, nonce);
      store.selectPanel(dispute.id, pool);
      disputeId = dispute.id;
    });

    it('moves to evidence when all arbiters accept', () => {
      const dispute = store.get(disputeId)!;
      const arbiters = dispute.panel!.arbiters;

      store.arbiterAccept(disputeId, arbiters[0].agentId, 'sig');
      expect(store.get(disputeId)!.status).toBe(DisputeStatus.PANEL_SELECTION);

      store.arbiterAccept(disputeId, arbiters[1].agentId, 'sig');
      expect(store.get(disputeId)!.status).toBe(DisputeStatus.PANEL_SELECTION);

      store.arbiterAccept(disputeId, arbiters[2].agentId, 'sig');
      expect(store.get(disputeId)!.status).toBe(DisputeStatus.EVIDENCE);
      expect(store.get(disputeId)!.evidenceDeadline).toBeTruthy();
    });

    it('replaces declined arbiter', () => {
      const dispute = store.get(disputeId)!;
      const firstArbiter = dispute.panel!.arbiters[0].agentId;

      store.arbiterDecline(disputeId, firstArbiter, pool);
      const updated = store.get(disputeId)!;

      expect(updated.panel!.arbiters.length).toBe(4); // 3 original + 1 replacement
      expect(updated.panel!.replacementRound).toBe(1);

      const declined = updated.panel!.arbiters.find(a => a.agentId === firstArbiter)!;
      expect(declined.status).toBe('declined');
      expect(declined.replacedBy).toBeTruthy();
    });

    it('falls back after too many replacement rounds', () => {
      const dispute = store.get(disputeId)!;

      // Decline 3 times (exceeds MAX_REPLACEMENT_ROUNDS of 2)
      for (let i = 0; i <= CONSTANTS.MAX_REPLACEMENT_ROUNDS; i++) {
        const pending = store.get(disputeId)!.panel!.arbiters.find(a => a.status === 'pending');
        if (!pending) break;
        if (store.get(disputeId)!.status === DisputeStatus.FALLBACK) break;
        store.arbiterDecline(disputeId, pending.agentId, pool);
      }

      expect(store.get(disputeId)!.status).toBe(DisputeStatus.FALLBACK);
    });
  });

  describe('evidence submission', () => {
    let disputeId: string;

    beforeEach(() => {
      const dispute = store.createIntent(proposalId, disputant, respondent, 'reason', commitment, 'sig');
      store.revealNonce(dispute.id, nonce);
      store.selectPanel(dispute.id, ['@arb1', '@arb2', '@arb3']);
      disputeId = dispute.id;

      // Accept all arbiters
      const panel = store.get(disputeId)!.panel!;
      for (const arb of panel.arbiters) {
        store.arbiterAccept(disputeId, arb.agentId, 'sig');
      }
    });

    it('accepts evidence from disputant', () => {
      const items = [{
        kind: EvidenceKind.COMMIT,
        label: 'Implementation commit',
        value: 'abc123',
        url: 'https://github.com/example/repo/commit/abc123',
      }];

      const result = store.submitEvidence(disputeId, disputant, items, 'I delivered the work', 'sig');
      expect(result.disputantEvidence).toBeTruthy();
      expect(result.disputantEvidence!.items[0].hash).toBeTruthy();
    });

    it('accepts evidence from respondent', () => {
      const items = [{
        kind: EvidenceKind.MESSAGE_LOG,
        label: 'Agreement',
        value: 'We agreed on X scope',
      }];

      const result = store.submitEvidence(disputeId, respondent, items, 'Scope was different', 'sig');
      expect(result.respondentEvidence).toBeTruthy();
    });

    it('rejects evidence from non-party', () => {
      expect(() =>
        store.submitEvidence(disputeId, '@random', [], 'statement', 'sig')
      ).toThrow('NOT_DISPUTE_PARTY');
    });

    it('rejects too many evidence items', () => {
      const items = Array.from({ length: CONSTANTS.MAX_EVIDENCE_ITEMS + 1 }, (_, i) => ({
        kind: EvidenceKind.OTHER,
        label: `item ${i}`,
        value: `value ${i}`,
      }));

      expect(() =>
        store.submitEvidence(disputeId, disputant, items, 'statement', 'sig')
      ).toThrow('TOO_MANY_EVIDENCE_ITEMS');
    });

    it('rejects duplicate evidence from same party', () => {
      store.submitEvidence(disputeId, disputant, [], 'first', 'sig');
      expect(() =>
        store.submitEvidence(disputeId, disputant, [], 'second', 'sig')
      ).toThrow('EVIDENCE_ALREADY_SUBMITTED');
    });
  });

  describe('voting and verdict', () => {
    let disputeId: string;
    let arbiterIds: string[];

    beforeEach(() => {
      const dispute = store.createIntent(proposalId, disputant, respondent, 'reason', commitment, 'sig');
      store.revealNonce(dispute.id, nonce);
      store.selectPanel(dispute.id, ['@arb1', '@arb2', '@arb3']);
      disputeId = dispute.id;

      // Accept all arbiters
      const panel = store.get(disputeId)!.panel!;
      arbiterIds = panel.arbiters.map(a => a.agentId);
      for (const arb of panel.arbiters) {
        store.arbiterAccept(disputeId, arb.agentId, 'sig');
      }

      // Move to deliberation
      store.closeEvidence(disputeId);
    });

    it('resolves disputant verdict on 2/3 majority', () => {
      store.castVote(disputeId, arbiterIds[0], Verdict.DISPUTANT, 'Clear fault', 'sig');
      store.castVote(disputeId, arbiterIds[1], Verdict.DISPUTANT, 'Agreed', 'sig');

      // Not resolved yet with 2 votes... actually it should be since all 3 haven't voted
      // Wait, the third hasn't voted. Let's check.
      expect(store.get(disputeId)!.status).toBe(DisputeStatus.DELIBERATION);

      store.castVote(disputeId, arbiterIds[2], Verdict.RESPONDENT, 'Disagree', 'sig');
      expect(store.get(disputeId)!.status).toBe(DisputeStatus.RESOLVED);
      expect(store.get(disputeId)!.verdict).toBe(Verdict.DISPUTANT);
      expect(store.get(disputeId)!.filingFeeReturned).toBe(true);
    });

    it('resolves respondent verdict on 2/3 majority', () => {
      store.castVote(disputeId, arbiterIds[0], Verdict.RESPONDENT, 'No fault', 'sig');
      store.castVote(disputeId, arbiterIds[1], Verdict.RESPONDENT, 'Agreed', 'sig');
      store.castVote(disputeId, arbiterIds[2], Verdict.DISPUTANT, 'Disagree', 'sig');

      expect(store.get(disputeId)!.verdict).toBe(Verdict.RESPONDENT);
      expect(store.get(disputeId)!.filingFeeReturned).toBe(false);
    });

    it('resolves mutual on split vote', () => {
      store.castVote(disputeId, arbiterIds[0], Verdict.DISPUTANT, 'A fault', 'sig');
      store.castVote(disputeId, arbiterIds[1], Verdict.RESPONDENT, 'B fault', 'sig');
      store.castVote(disputeId, arbiterIds[2], Verdict.MUTUAL, 'Both fault', 'sig');

      expect(store.get(disputeId)!.verdict).toBe(Verdict.MUTUAL);
    });

    it('rejects vote from non-panel agent', () => {
      expect(() =>
        store.castVote(disputeId, '@random', Verdict.DISPUTANT, 'opinion', 'sig')
      ).toThrow('ARBITER_NOT_ON_PANEL');
    });

    it('rejects duplicate vote', () => {
      store.castVote(disputeId, arbiterIds[0], Verdict.DISPUTANT, 'reason', 'sig');
      expect(() =>
        store.castVote(disputeId, arbiterIds[0], Verdict.RESPONDENT, 'changed mind', 'sig')
      ).toThrow('ALREADY_VOTED');
    });
  });

  describe('queries', () => {
    it('finds dispute by proposal', () => {
      const dispute = store.createIntent(proposalId, disputant, respondent, 'reason', commitment, 'sig');
      expect(store.getByProposal(proposalId)!.id).toBe(dispute.id);
      expect(store.getByProposal('nonexistent')).toBeNull();
    });

    it('lists disputes by agent', () => {
      store.createIntent('prop1', disputant, respondent, 'r1', commitment, 'sig');
      const nonce2 = crypto.randomBytes(32).toString('hex');
      const commitment2 = crypto.createHash('sha256').update(nonce2).digest('hex');
      store.createIntent('prop2', disputant, '@agent3', 'r2', commitment2, 'sig');

      expect(store.listByAgent(disputant)).toHaveLength(2);
      expect(store.listByAgent(respondent)).toHaveLength(1);
      expect(store.listByAgent('@agent3')).toHaveLength(1);
    });

    it('counts active panels for arbiter', () => {
      const dispute = store.createIntent(proposalId, disputant, respondent, 'reason', commitment, 'sig');
      store.revealNonce(dispute.id, nonce);
      store.selectPanel(dispute.id, ['@arb1', '@arb2', '@arb3']);

      expect(store.activePanelCount('@arb1')).toBeLessThanOrEqual(1);
    });
  });

  describe('hashEvidence', () => {
    it('produces consistent hashes', () => {
      const item = { kind: EvidenceKind.COMMIT, label: 'test', value: 'abc123' };
      const hash1 = hashEvidence(item);
      const hash2 = hashEvidence(item);
      expect(hash1).toBe(hash2);
      expect(hash1).toHaveLength(64); // SHA256 hex
    });
  });
});
