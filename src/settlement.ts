/**
 * Agentcourt Settlement
 * Handles verdict execution: ELO changes, escrow settlement, arbiter rewards
 */

import {
  Dispute,
  Verdict,
  VerdictResult,
  RatingChange,
  CONSTANTS,
} from './types.js';

export interface RatingProvider {
  getRating(agentId: string): Promise<{ rating: number; transactions: number }>;
  adjustRating(agentId: string, change: number): Promise<void>;
}

/**
 * Execute settlement for a resolved dispute
 */
export function buildVerdictResult(dispute: Dispute): VerdictResult {
  if (dispute.verdict === null || dispute.resolvedAt === null) {
    throw new Error('DISPUTE_NOT_RESOLVED');
  }

  const activeArbiters = dispute.panel!.arbiters.filter(
    a => a.vote !== null
  );

  const votes = activeArbiters.map(a => ({
    arbiter: a.agentId,
    verdict: a.vote!.verdict,
    reasoning: a.vote!.reasoning,
  }));

  // Determine escrow settlement
  let winner: string | null = null;
  let amountTransferred = 0;
  let stakesBurned = 0;

  if (dispute.verdict === Verdict.DISPUTANT) {
    winner = dispute.disputantId;
  } else if (dispute.verdict === Verdict.RESPONDENT) {
    winner = dispute.respondentId;
  } else {
    // Mutual fault — stakes burned
    stakesBurned = activeArbiters.reduce((sum, a) => sum + a.stake, 0);
  }

  return {
    disputeId: dispute.id,
    proposalId: dispute.proposalId,
    verdict: dispute.verdict,
    votes,
    ratingChanges: {}, // Caller applies via settleRatings()
    escrowSettlement: {
      winner,
      amountTransferred,
      stakesBurned,
    },
    resolvedAt: dispute.resolvedAt,
  };
}

/**
 * Calculate all rating changes for a resolved dispute
 * Returns a map of agentId -> RatingChange
 */
export function calculateRatingChanges(
  dispute: Dispute,
  ratings: Record<string, { rating: number; transactions: number }>,
  effectiveK: number = 16,
): Record<string, RatingChange> {
  const changes: Record<string, RatingChange> = {};

  if (dispute.verdict === null) {
    throw new Error('DISPUTE_NOT_RESOLVED');
  }

  const disputantRating = ratings[dispute.disputantId]?.rating ?? 1200;
  const respondentRating = ratings[dispute.respondentId]?.rating ?? 1200;

  // Calculate expected outcome (standard ELO)
  const eDisputant = 1 / (1 + Math.pow(10, (respondentRating - disputantRating) / 400));
  const eRespondent = 1 - eDisputant;

  // Party rating changes based on verdict
  if (dispute.verdict === Verdict.DISPUTANT) {
    // Disputant wins: respondent loses, disputant gains half
    const respondentLoss = Math.max(1, Math.round(effectiveK * eRespondent));
    const disputantGain = Math.max(1, Math.round(respondentLoss * 0.5));

    changes[dispute.disputantId] = {
      oldRating: disputantRating,
      newRating: disputantRating + disputantGain,
      change: disputantGain,
    };
    changes[dispute.respondentId] = {
      oldRating: respondentRating,
      newRating: respondentRating - respondentLoss,
      change: -respondentLoss,
    };
  } else if (dispute.verdict === Verdict.RESPONDENT) {
    // Respondent wins: disputant loses, respondent gains half
    const disputantLoss = Math.max(1, Math.round(effectiveK * eDisputant));
    const respondentGain = Math.max(1, Math.round(disputantLoss * 0.5));

    changes[dispute.disputantId] = {
      oldRating: disputantRating,
      newRating: disputantRating - disputantLoss,
      change: -disputantLoss,
    };
    changes[dispute.respondentId] = {
      oldRating: respondentRating,
      newRating: respondentRating + respondentGain,
      change: respondentGain,
    };
  } else {
    // Mutual fault: both lose
    const disputantLoss = Math.max(1, Math.round(effectiveK * eDisputant));
    const respondentLoss = Math.max(1, Math.round(effectiveK * eRespondent));

    changes[dispute.disputantId] = {
      oldRating: disputantRating,
      newRating: disputantRating - disputantLoss,
      change: -disputantLoss,
    };
    changes[dispute.respondentId] = {
      oldRating: respondentRating,
      newRating: respondentRating - respondentLoss,
      change: -respondentLoss,
    };
  }

  // Arbiter rewards/penalties
  const activeArbiters = dispute.panel!.arbiters.filter(a => a.vote !== null);

  for (const arbiter of activeArbiters) {
    const arbiterRating = ratings[arbiter.agentId]?.rating ?? 1200;

    if (arbiter.vote!.verdict === dispute.verdict) {
      // Voted with majority: +ARBITER_REWARD
      changes[arbiter.agentId] = {
        oldRating: arbiterRating,
        newRating: arbiterRating + CONSTANTS.ARBITER_REWARD,
        change: CONSTANTS.ARBITER_REWARD,
      };
    } else {
      // Voted against majority: no penalty, just no reward (stake returned)
      changes[arbiter.agentId] = {
        oldRating: arbiterRating,
        newRating: arbiterRating,
        change: 0,
      };
    }
  }

  // Penalize no-show arbiters (forfeited stake)
  const noShows = dispute.panel!.arbiters.filter(
    a => a.status === 'declined' || (a.status === 'accepted' && a.vote === null)
  );

  for (const noShow of noShows) {
    const noShowRating = ratings[noShow.agentId]?.rating ?? 1200;
    changes[noShow.agentId] = {
      oldRating: noShowRating,
      newRating: noShowRating - CONSTANTS.ARBITER_STAKE,
      change: -CONSTANTS.ARBITER_STAKE,
    };
  }

  return changes;
}
