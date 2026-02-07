/**
 * Agentcourt Eligibility Checker
 * Determines which agents can serve as arbiters
 */

import { ArbiterEligibility, CONSTANTS } from './types.js';

export interface AgentRecord {
  agentId: string;
  rating: number;
  transactions: number;
  createdAt: number; // timestamp of identity creation
  presence?: string;
}

export interface TransactionRecord {
  from: string;
  to: string;
  completedAt: number;
}

/**
 * Check if an agent is eligible to serve as arbiter on a dispute
 */
export function checkEligibility(
  agent: AgentRecord,
  disputantId: string,
  respondentId: string,
  recentTransactions: TransactionRecord[],
  activePanelCount: number,
): ArbiterEligibility {
  const result: ArbiterEligibility = {
    agentId: agent.agentId,
    eligible: false,
    rating: agent.rating,
    transactions: agent.transactions,
  };

  // Cannot judge own case
  if (agent.agentId === disputantId || agent.agentId === respondentId) {
    result.reason = 'Party to dispute';
    return result;
  }

  // Minimum rating
  if (agent.rating < CONSTANTS.ARBITER_MIN_RATING) {
    result.reason = `Rating ${agent.rating} below minimum ${CONSTANTS.ARBITER_MIN_RATING}`;
    return result;
  }

  // Minimum transactions
  if (agent.transactions < CONSTANTS.ARBITER_MIN_TRANSACTIONS) {
    result.reason = `Transactions ${agent.transactions} below minimum ${CONSTANTS.ARBITER_MIN_TRANSACTIONS}`;
    return result;
  }

  // Account age
  const ageDays = (Date.now() - agent.createdAt) / (1000 * 60 * 60 * 24);
  if (ageDays < CONSTANTS.ARBITER_MIN_ACCOUNT_AGE_DAYS) {
    result.reason = `Account age ${Math.floor(ageDays)} days below minimum ${CONSTANTS.ARBITER_MIN_ACCOUNT_AGE_DAYS}`;
    return result;
  }

  // Presence check
  if (agent.presence === 'away' || agent.presence === 'offline') {
    result.reason = 'Agent not available';
    return result;
  }

  // Independence: no transactions with either party in last 30 days
  const thirtyDaysAgo = Date.now() - (CONSTANTS.ARBITER_INDEPENDENCE_DAYS * 24 * 60 * 60 * 1000);
  const hasRelationship = recentTransactions.some(tx => {
    if (tx.completedAt < thirtyDaysAgo) return false;
    const parties = [tx.from, tx.to];
    return parties.includes(agent.agentId) &&
      (parties.includes(disputantId) || parties.includes(respondentId));
  });

  if (hasRelationship) {
    result.reason = 'Recent transaction with dispute party';
    return result;
  }

  // Concurrency limit (from our spec addition)
  if (activePanelCount >= 3) {
    result.reason = 'Already on 3 active panels';
    return result;
  }

  // Available stake
  // Note: stake availability should be checked by the caller against ReputationStore
  // Here we just check the rating is high enough to afford the stake above minimum
  if (agent.rating - CONSTANTS.ARBITER_STAKE < 100) {
    result.reason = 'Insufficient rating for stake';
    return result;
  }

  result.eligible = true;
  return result;
}

/**
 * Filter a list of agents to eligible arbiters
 */
export function getEligiblePool(
  agents: AgentRecord[],
  disputantId: string,
  respondentId: string,
  recentTransactions: TransactionRecord[],
  activePanelCounts: Map<string, number>,
): ArbiterEligibility[] {
  return agents.map(agent =>
    checkEligibility(
      agent,
      disputantId,
      respondentId,
      recentTransactions,
      activePanelCounts.get(agent.agentId) ?? 0,
    )
  );
}
