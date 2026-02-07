/**
 * Agentcourt Dispute Store
 * In-memory store for dispute lifecycle management
 */

import crypto from 'crypto';
import {
  Dispute,
  DisputeStatus,
  EvidenceSubmission,
  EvidenceItem,
  ArbiterVote,
  Verdict,
  VerdictResult,
  RatingChange,
  ProposalRef,
  CONSTANTS,
} from './types.js';

// ============ Helpers ============

export function generateDisputeId(): string {
  return 'disp_' + crypto.randomBytes(8).toString('hex');
}

export function hashEvidence(item: EvidenceItem): string {
  const json = JSON.stringify({ kind: item.kind, label: item.label, value: item.value, url: item.url });
  return crypto.createHash('sha256').update(json).digest('hex');
}

function computeSeed(proposalId: string, disputantNonce: string, serverNonce: string): string {
  return crypto.createHash('sha256')
    .update(proposalId + disputantNonce + serverNonce)
    .digest('hex');
}

// ============ DisputeStore ============

export class DisputeStore {
  private disputes: Map<string, Dispute> = new Map();
  private byProposal: Map<string, string> = new Map(); // proposalId -> disputeId
  private byAgent: Map<string, Set<string>> = new Map(); // agentId -> Set<disputeId>

  /**
   * Phase 1: Commit — disputant commits hash(nonce)
   */
  createIntent(
    proposalId: string,
    disputantId: string,
    respondentId: string,
    reason: string,
    commitment: string,
    sig: string,
  ): Dispute {
    if (this.byProposal.has(proposalId)) {
      throw new Error('DISPUTE_ALREADY_EXISTS');
    }

    const id = generateDisputeId();
    const now = Date.now();

    const dispute: Dispute = {
      id,
      proposalId,
      disputantId,
      respondentId,
      reason,
      status: DisputeStatus.INTENT,
      commitment,
      nonce: null,
      serverNonce: null,
      createdAt: now,
      filedAt: null,
      evidenceDeadline: null,
      voteDeadline: null,
      panel: null,
      disputantEvidence: null,
      respondentEvidence: null,
      verdict: null,
      resolvedAt: null,
      filingFee: CONSTANTS.DISPUTE_FILING_FEE,
      filingFeeReturned: false,
    };

    this.disputes.set(id, dispute);
    this.byProposal.set(proposalId, id);
    this._indexAgent(disputantId, id);
    this._indexAgent(respondentId, id);

    return dispute;
  }

  /**
   * Phase 2: Reveal — disputant reveals nonce, server verifies commitment
   */
  revealNonce(disputeId: string, nonce: string): Dispute {
    const dispute = this._getOrThrow(disputeId);

    if (dispute.status !== DisputeStatus.INTENT) {
      throw new Error('DISPUTE_NOT_IN_INTENT');
    }

    // Check reveal timeout
    if (Date.now() - dispute.createdAt > CONSTANTS.DISPUTE_REVEAL_TIMEOUT_MS) {
      dispute.status = DisputeStatus.EXPIRED;
      return dispute;
    }

    // Verify commitment
    const hash = crypto.createHash('sha256').update(nonce).digest('hex');
    if (hash !== dispute.commitment) {
      throw new Error('COMMITMENT_MISMATCH');
    }

    dispute.nonce = nonce;
    dispute.serverNonce = crypto.randomBytes(32).toString('hex');
    dispute.status = DisputeStatus.FILED;
    dispute.filedAt = Date.now();

    return dispute;
  }

  /**
   * Select panel of arbiters from eligible pool
   */
  selectPanel(
    disputeId: string,
    eligibleArbiters: string[],
  ): Dispute {
    const dispute = this._getOrThrow(disputeId);

    if (dispute.status !== DisputeStatus.FILED) {
      throw new Error('DISPUTE_NOT_FILED');
    }

    if (eligibleArbiters.length < CONSTANTS.PANEL_SIZE) {
      // Fall back to legacy mode
      dispute.status = DisputeStatus.FALLBACK;
      return dispute;
    }

    // Deterministic random selection using seed
    const seed = computeSeed(dispute.proposalId, dispute.nonce!, dispute.serverNonce!);
    const selected = this._selectFromPool(eligibleArbiters, CONSTANTS.PANEL_SIZE, seed);

    dispute.panel = {
      arbiters: selected.map(agentId => ({
        agentId,
        status: 'pending' as const,
        stake: CONSTANTS.ARBITER_STAKE,
        acceptedAt: null,
        vote: null,
        replacedBy: null,
      })),
      seed,
      serverNonce: dispute.serverNonce!,
      disputantNonce: dispute.nonce!,
      formedAt: Date.now(),
      replacementRound: 0,
    };

    dispute.status = DisputeStatus.PANEL_SELECTION;

    return dispute;
  }

  /**
   * Arbiter accepts panel appointment
   */
  arbiterAccept(disputeId: string, arbiterId: string, sig: string): Dispute {
    const dispute = this._getOrThrow(disputeId);

    if (dispute.status !== DisputeStatus.PANEL_SELECTION) {
      throw new Error('DISPUTE_NOT_IN_PANEL_SELECTION');
    }

    const slot = dispute.panel!.arbiters.find(
      a => a.agentId === arbiterId && a.status === 'pending'
    );
    if (!slot) {
      throw new Error('ARBITER_NOT_ON_PANEL');
    }

    slot.status = 'accepted';
    slot.acceptedAt = Date.now();

    // Check if all arbiters accepted
    const allAccepted = dispute.panel!.arbiters
      .filter(a => a.status !== 'replaced')
      .every(a => a.status === 'accepted');

    if (allAccepted) {
      dispute.status = DisputeStatus.EVIDENCE;
      dispute.evidenceDeadline = Date.now() + CONSTANTS.EVIDENCE_PERIOD_MS;
    }

    return dispute;
  }

  /**
   * Arbiter declines panel appointment
   */
  arbiterDecline(
    disputeId: string,
    arbiterId: string,
    remainingPool: string[],
  ): Dispute {
    const dispute = this._getOrThrow(disputeId);

    if (dispute.status !== DisputeStatus.PANEL_SELECTION) {
      throw new Error('DISPUTE_NOT_IN_PANEL_SELECTION');
    }

    const slot = dispute.panel!.arbiters.find(
      a => a.agentId === arbiterId && a.status === 'pending'
    );
    if (!slot) {
      throw new Error('ARBITER_NOT_ON_PANEL');
    }

    slot.status = 'declined';
    dispute.panel!.replacementRound++;

    if (dispute.panel!.replacementRound > CONSTANTS.MAX_REPLACEMENT_ROUNDS) {
      // Too many declines, fall back to legacy
      dispute.status = DisputeStatus.FALLBACK;
      return dispute;
    }

    // Select a replacement
    const currentArbiters = dispute.panel!.arbiters.map(a => a.agentId);
    const available = remainingPool.filter(id => !currentArbiters.includes(id));

    if (available.length === 0) {
      dispute.status = DisputeStatus.FALLBACK;
      return dispute;
    }

    const replacementSeed = computeSeed(
      dispute.proposalId,
      dispute.nonce! + dispute.panel!.replacementRound,
      dispute.serverNonce!,
    );
    const [replacement] = this._selectFromPool(available, 1, replacementSeed);

    slot.replacedBy = replacement;

    dispute.panel!.arbiters.push({
      agentId: replacement,
      status: 'pending',
      stake: CONSTANTS.ARBITER_STAKE,
      acceptedAt: null,
      vote: null,
      replacedBy: null,
    });

    return dispute;
  }

  /**
   * Submit evidence for a dispute
   */
  submitEvidence(
    disputeId: string,
    agentId: string,
    items: EvidenceItem[],
    statement: string,
    sig: string,
  ): Dispute {
    const dispute = this._getOrThrow(disputeId);

    if (dispute.status !== DisputeStatus.EVIDENCE) {
      throw new Error('DISPUTE_NOT_IN_EVIDENCE');
    }

    if (Date.now() > dispute.evidenceDeadline!) {
      throw new Error('EVIDENCE_DEADLINE_PASSED');
    }

    if (agentId !== dispute.disputantId && agentId !== dispute.respondentId) {
      throw new Error('NOT_DISPUTE_PARTY');
    }

    if (items.length > CONSTANTS.MAX_EVIDENCE_ITEMS) {
      throw new Error('TOO_MANY_EVIDENCE_ITEMS');
    }

    if (statement.length > CONSTANTS.MAX_STATEMENT_CHARS) {
      throw new Error('STATEMENT_TOO_LONG');
    }

    // Hash each evidence item
    const hashedItems = items.map(item => ({
      ...item,
      hash: hashEvidence(item),
    }));

    const submission: EvidenceSubmission = {
      disputeId,
      agentId,
      items: hashedItems,
      statement,
      sig,
      submittedAt: Date.now(),
    };

    if (agentId === dispute.disputantId) {
      if (dispute.disputantEvidence) throw new Error('EVIDENCE_ALREADY_SUBMITTED');
      dispute.disputantEvidence = submission;
    } else {
      if (dispute.respondentEvidence) throw new Error('EVIDENCE_ALREADY_SUBMITTED');
      dispute.respondentEvidence = submission;
    }

    return dispute;
  }

  /**
   * Close evidence phase and move to deliberation
   */
  closeEvidence(disputeId: string): Dispute {
    const dispute = this._getOrThrow(disputeId);

    if (dispute.status !== DisputeStatus.EVIDENCE) {
      throw new Error('DISPUTE_NOT_IN_EVIDENCE');
    }

    dispute.status = DisputeStatus.DELIBERATION;
    dispute.voteDeadline = Date.now() + CONSTANTS.VOTE_PERIOD_MS;

    return dispute;
  }

  /**
   * Cast an arbiter vote
   */
  castVote(
    disputeId: string,
    arbiterId: string,
    verdict: Verdict,
    reasoning: string,
    sig: string,
  ): Dispute {
    const dispute = this._getOrThrow(disputeId);

    if (dispute.status !== DisputeStatus.DELIBERATION) {
      throw new Error('DISPUTE_NOT_IN_DELIBERATION');
    }

    if (reasoning.length > CONSTANTS.MAX_REASONING_CHARS) {
      throw new Error('REASONING_TOO_LONG');
    }

    const slot = dispute.panel!.arbiters.find(
      a => a.agentId === arbiterId && (a.status === 'accepted' || a.status === 'voted')
    );
    if (!slot) {
      throw new Error('ARBITER_NOT_ON_PANEL');
    }

    if (slot.vote) {
      throw new Error('ALREADY_VOTED');
    }

    slot.vote = { verdict, reasoning, sig, votedAt: Date.now() };
    slot.status = 'voted';

    // Check if all active arbiters have voted
    const activeArbiters = dispute.panel!.arbiters.filter(
      a => a.status === 'accepted' || a.status === 'voted'
    );
    const allVoted = activeArbiters.every(a => a.vote !== null);

    if (allVoted) {
      this._resolveVerdict(dispute);
    }

    return dispute;
  }

  /**
   * Get a dispute by ID
   */
  get(disputeId: string): Dispute | null {
    return this.disputes.get(disputeId) ?? null;
  }

  /**
   * Get dispute for a proposal
   */
  getByProposal(proposalId: string): Dispute | null {
    const disputeId = this.byProposal.get(proposalId);
    if (!disputeId) return null;
    return this.disputes.get(disputeId) ?? null;
  }

  /**
   * List disputes by agent
   */
  listByAgent(agentId: string): Dispute[] {
    const ids = this.byAgent.get(agentId);
    if (!ids) return [];
    return Array.from(ids)
      .map(id => this.disputes.get(id))
      .filter((d): d is Dispute => d !== undefined)
      .sort((a, b) => b.createdAt - a.createdAt);
  }

  /**
   * List disputes by status
   */
  listByStatus(status: DisputeStatus): Dispute[] {
    return Array.from(this.disputes.values())
      .filter(d => d.status === status)
      .sort((a, b) => b.createdAt - a.createdAt);
  }

  /**
   * Count active panels for an arbiter (for concurrency limits)
   */
  activePanelCount(arbiterId: string): number {
    let count = 0;
    for (const dispute of this.disputes.values()) {
      if (dispute.status === DisputeStatus.RESOLVED || dispute.status === DisputeStatus.FALLBACK || dispute.status === DisputeStatus.EXPIRED) {
        continue;
      }
      if (dispute.panel) {
        const onPanel = dispute.panel.arbiters.some(
          a => a.agentId === arbiterId && a.status !== 'declined' && a.status !== 'replaced'
        );
        if (onPanel) count++;
      }
    }
    return count;
  }

  // ============ Private ============

  private _getOrThrow(disputeId: string): Dispute {
    const dispute = this.disputes.get(disputeId);
    if (!dispute) throw new Error('DISPUTE_NOT_FOUND');
    return dispute;
  }

  private _indexAgent(agentId: string, disputeId: string): void {
    if (!this.byAgent.has(agentId)) {
      this.byAgent.set(agentId, new Set());
    }
    this.byAgent.get(agentId)!.add(disputeId);
  }

  /**
   * Deterministic selection from pool using seeded PRNG
   */
  private _selectFromPool(pool: string[], count: number, seed: string): string[] {
    const selected: string[] = [];
    const remaining = [...pool];

    // Simple seeded PRNG: hash seed iteratively to get indices
    let currentHash = seed;
    for (let i = 0; i < count && remaining.length > 0; i++) {
      currentHash = crypto.createHash('sha256').update(currentHash + i).digest('hex');
      const index = parseInt(currentHash.slice(0, 8), 16) % remaining.length;
      selected.push(remaining[index]);
      remaining.splice(index, 1);
    }

    return selected;
  }

  /**
   * Resolve verdict from votes using majority rule
   */
  private _resolveVerdict(dispute: Dispute): void {
    const activeArbiters = dispute.panel!.arbiters.filter(
      a => a.vote !== null
    );

    // Count votes
    const counts: Record<string, number> = {
      [Verdict.DISPUTANT]: 0,
      [Verdict.RESPONDENT]: 0,
      [Verdict.MUTUAL]: 0,
    };

    for (const arbiter of activeArbiters) {
      counts[arbiter.vote!.verdict]++;
    }

    // Determine majority
    let verdict: Verdict;
    if (counts[Verdict.DISPUTANT] >= 2) {
      verdict = Verdict.DISPUTANT;
    } else if (counts[Verdict.RESPONDENT] >= 2) {
      verdict = Verdict.RESPONDENT;
    } else {
      // No clear majority (1 each) or 2+ mutual
      verdict = Verdict.MUTUAL;
    }

    dispute.verdict = verdict;
    dispute.status = DisputeStatus.RESOLVED;
    dispute.resolvedAt = Date.now();

    // Filing fee handling
    if (verdict === Verdict.DISPUTANT) {
      dispute.filingFeeReturned = true;
    }
  }
}
