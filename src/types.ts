/**
 * Agentcourt Types
 * Type definitions for panel-based dispute resolution
 */

// ============ Enums ============

export enum DisputeStatus {
  /** Disputant has committed hash(nonce) */
  INTENT = 'intent',
  /** Nonce revealed, filing fee escrowed */
  FILED = 'filed',
  /** 3 arbiters selected, awaiting acceptance */
  PANEL_SELECTION = 'panel_selection',
  /** Panel confirmed, evidence submission open */
  EVIDENCE = 'evidence',
  /** Evidence closed, arbiters reviewing and voting */
  DELIBERATION = 'deliberation',
  /** Majority verdict reached */
  RESOLVED = 'resolved',
  /** Fell back to legacy (unilateral) resolution */
  FALLBACK = 'fallback',
  /** Intent expired (nonce not revealed in time) */
  EXPIRED = 'expired',
}

export enum Verdict {
  DISPUTANT = 'disputant',
  RESPONDENT = 'respondent',
  MUTUAL = 'mutual',
}

export enum EvidenceKind {
  COMMIT = 'commit',
  TEST_RESULT = 'test_result',
  MESSAGE_LOG = 'message_log',
  RECEIPT = 'receipt',
  SCREENSHOT = 'screenshot',
  OTHER = 'other',
}

// ============ Evidence ============

export interface EvidenceItem {
  kind: EvidenceKind | string;
  label: string;
  value: string;
  url?: string;
  hash?: string; // SHA256 of the item JSON, computed on submission
}

export interface EvidenceSubmission {
  disputeId: string;
  agentId: string;
  items: EvidenceItem[];
  statement: string;
  sig: string;
  submittedAt: number;
}

// ============ Arbiter ============

export interface ArbiterSlot {
  agentId: string;
  status: 'pending' | 'accepted' | 'declined' | 'replaced' | 'voted';
  stake: number;
  acceptedAt: number | null;
  vote: ArbiterVote | null;
  replacedBy: string | null;
}

export interface ArbiterVote {
  verdict: Verdict;
  reasoning: string;
  sig: string;
  votedAt: number;
}

// ============ Panel ============

export interface Panel {
  arbiters: ArbiterSlot[];
  seed: string;
  serverNonce: string;
  disputantNonce: string;
  formedAt: number;
  replacementRound: number;
}

// ============ Dispute ============

export interface Dispute {
  id: string;
  proposalId: string;
  disputantId: string;
  respondentId: string;
  reason: string;
  status: DisputeStatus;

  // Commit-reveal
  commitment: string; // SHA256(nonce)
  nonce: string | null;
  serverNonce: string | null;

  // Timing
  createdAt: number;
  filedAt: number | null;
  evidenceDeadline: number | null;
  voteDeadline: number | null;

  // Panel
  panel: Panel | null;

  // Evidence
  disputantEvidence: EvidenceSubmission | null;
  respondentEvidence: EvidenceSubmission | null;

  // Resolution
  verdict: Verdict | null;
  resolvedAt: number | null;

  // Filing fee
  filingFee: number;
  filingFeeReturned: boolean;
}

// ============ Rating Changes ============

export interface RatingChange {
  oldRating: number;
  newRating: number;
  change: number;
}

export interface VerdictResult {
  disputeId: string;
  proposalId: string;
  verdict: Verdict;
  votes: Array<{
    arbiter: string;
    verdict: Verdict;
    reasoning: string;
  }>;
  ratingChanges: Record<string, RatingChange>;
  escrowSettlement: {
    winner: string | null;
    amountTransferred: number;
    stakesBurned: number;
  };
  resolvedAt: number;
}

// ============ Eligibility ============

export interface ArbiterEligibility {
  agentId: string;
  eligible: boolean;
  rating: number;
  transactions: number;
  reason?: string;
}

// ============ Proposal Reference ============

export interface ProposalRef {
  id: string;
  from: string;
  to: string;
  task: string;
  amount: number | null;
  currency: string | null;
  status: string;
  acceptedAt: number | null;
  proposerStake: number;
  acceptorStake: number;
}

// ============ Constants ============

export const CONSTANTS = {
  PANEL_SIZE: 3,
  ARBITER_STAKE: 25,
  ARBITER_REWARD: 5,
  ARBITER_MIN_RATING: 1200,
  ARBITER_MIN_TRANSACTIONS: 10,
  ARBITER_INDEPENDENCE_DAYS: 30,
  EVIDENCE_PERIOD_MS: 3_600_000,        // 1 hour
  ARBITER_RESPONSE_TIMEOUT_MS: 1_800_000, // 30 minutes
  VOTE_PERIOD_MS: 3_600_000,            // 1 hour
  MAX_DISPUTE_DURATION_MS: 14_400_000,   // 4 hours
  MAX_EVIDENCE_ITEMS: 10,
  MAX_STATEMENT_CHARS: 2000,
  MAX_REASONING_CHARS: 500,
  MAX_REPLACEMENT_ROUNDS: 2,
  DISPUTE_FILING_FEE: 10,
  DISPUTE_REVEAL_TIMEOUT_MS: 600_000,   // 10 minutes
  ARBITER_MIN_ACCOUNT_AGE_DAYS: 7,
} as const;
