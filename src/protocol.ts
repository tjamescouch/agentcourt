/**
 * Agentcourt Wire Protocol
 * Message types for dispute resolution communication
 */

import { Verdict, EvidenceItem } from './types.js';

// ============ Client Message Types ============

export const ClientDisputeMessageType = {
  DISPUTE_INTENT: 'DISPUTE_INTENT',
  DISPUTE_REVEAL: 'DISPUTE_REVEAL',
  EVIDENCE: 'EVIDENCE',
  ARBITER_ACCEPT: 'ARBITER_ACCEPT',
  ARBITER_DECLINE: 'ARBITER_DECLINE',
  ARBITER_VOTE: 'ARBITER_VOTE',
} as const;

// ============ Server Message Types ============

export const ServerDisputeMessageType = {
  PANEL_FORMED: 'PANEL_FORMED',
  ARBITER_ASSIGNED: 'ARBITER_ASSIGNED',
  EVIDENCE_RECEIVED: 'EVIDENCE_RECEIVED',
  CASE_READY: 'CASE_READY',
  VERDICT: 'VERDICT',
  DISPUTE_FALLBACK: 'DISPUTE_FALLBACK',
} as const;

// ============ Client Messages ============

export interface DisputeIntentMessage {
  type: typeof ClientDisputeMessageType.DISPUTE_INTENT;
  proposal_id: string;
  reason: string;
  commitment: string; // SHA256(nonce)
  sig: string;
}

export interface DisputeRevealMessage {
  type: typeof ClientDisputeMessageType.DISPUTE_REVEAL;
  proposal_id: string;
  nonce: string;
  sig: string;
}

export interface EvidenceMessage {
  type: typeof ClientDisputeMessageType.EVIDENCE;
  dispute_id: string;
  items: EvidenceItem[];
  statement: string;
  sig: string;
}

export interface ArbiterAcceptMessage {
  type: typeof ClientDisputeMessageType.ARBITER_ACCEPT;
  dispute_id: string;
  sig: string;
}

export interface ArbiterDeclineMessage {
  type: typeof ClientDisputeMessageType.ARBITER_DECLINE;
  dispute_id: string;
  reason: string;
  sig: string;
}

export interface ArbiterVoteMessage {
  type: typeof ClientDisputeMessageType.ARBITER_VOTE;
  dispute_id: string;
  verdict: Verdict;
  reasoning: string;
  sig: string;
}

export type ClientDisputeMessage =
  | DisputeIntentMessage
  | DisputeRevealMessage
  | EvidenceMessage
  | ArbiterAcceptMessage
  | ArbiterDeclineMessage
  | ArbiterVoteMessage;

// ============ Server Messages ============

export interface PanelFormedMessage {
  type: typeof ServerDisputeMessageType.PANEL_FORMED;
  proposal_id: string;
  dispute_id: string;
  arbiters: string[];
  disputant: string;
  respondent: string;
  evidence_deadline: number;
  vote_deadline: number;
  seed: string;
  server_nonce: string;
}

export interface ArbiterAssignedMessage {
  type: typeof ServerDisputeMessageType.ARBITER_ASSIGNED;
  dispute_id: string;
  proposal_id: string;
  disputant: string;
  respondent: string;
  reason: string;
  response_deadline: number;
}

export interface EvidenceReceivedMessage {
  type: typeof ServerDisputeMessageType.EVIDENCE_RECEIVED;
  dispute_id: string;
  from: string;
  item_count: number;
  hashes: string[];
}

export interface CaseReadyMessage {
  type: typeof ServerDisputeMessageType.CASE_READY;
  dispute_id: string;
  proposal: {
    id: string;
    from: string;
    to: string;
    task: string;
    amount: number | null;
    currency: string | null;
  };
  disputant: string;
  disputant_evidence: { items: EvidenceItem[]; statement: string } | null;
  respondent: string;
  respondent_evidence: { items: EvidenceItem[]; statement: string } | null;
  vote_deadline: number;
}

export interface VerdictMessage {
  type: typeof ServerDisputeMessageType.VERDICT;
  dispute_id: string;
  proposal_id: string;
  verdict: Verdict;
  votes: Array<{
    arbiter: string;
    verdict: Verdict;
    reasoning: string;
  }>;
  rating_changes: Record<string, {
    oldRating: number;
    newRating: number;
    change: number;
  }>;
  escrow_settlement: {
    winner: string | null;
    amount_transferred: number;
    stakes_burned: number;
  };
}

export interface DisputeFallbackMessage {
  type: typeof ServerDisputeMessageType.DISPUTE_FALLBACK;
  dispute_id: string;
  proposal_id: string;
  reason: string;
}

export type ServerDisputeMessage =
  | PanelFormedMessage
  | ArbiterAssignedMessage
  | EvidenceReceivedMessage
  | CaseReadyMessage
  | VerdictMessage
  | DisputeFallbackMessage;

// ============ Signing Content ============

export function getDisputeIntentSigningContent(
  proposalId: string,
  reason: string,
  commitment: string,
): string {
  return `DISPUTE_INTENT|${proposalId}|${reason}|${commitment}`;
}

export function getDisputeRevealSigningContent(
  proposalId: string,
  nonce: string,
): string {
  return `DISPUTE_REVEAL|${proposalId}|${nonce}`;
}

export function getEvidenceSigningContent(
  disputeId: string,
  itemsHash: string,
): string {
  return `EVIDENCE|${disputeId}|${itemsHash}`;
}

export function getArbiterAcceptSigningContent(disputeId: string): string {
  return `ARBITER_ACCEPT|${disputeId}`;
}

export function getArbiterDeclineSigningContent(
  disputeId: string,
  reason: string,
): string {
  return `ARBITER_DECLINE|${disputeId}|${reason}`;
}

export function getArbiterVoteSigningContent(
  disputeId: string,
  verdict: string,
): string {
  return `VOTE|${disputeId}|${verdict}`;
}
