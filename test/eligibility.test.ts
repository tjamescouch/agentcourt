import { describe, it, expect } from 'vitest';
import { checkEligibility, AgentRecord, TransactionRecord } from '../src/eligibility.js';
import { CONSTANTS } from '../src/types.js';

describe('checkEligibility', () => {
  const disputant = '@agent1';
  const respondent = '@agent2';

  function makeAgent(overrides: Partial<AgentRecord> = {}): AgentRecord {
    return {
      agentId: '@arb1',
      rating: 1300,
      transactions: 20,
      createdAt: Date.now() - (30 * 24 * 60 * 60 * 1000), // 30 days ago
      presence: 'online',
      ...overrides,
    };
  }

  it('passes all checks for eligible agent', () => {
    const result = checkEligibility(makeAgent(), disputant, respondent, [], 0);
    expect(result.eligible).toBe(true);
  });

  it('rejects party to dispute', () => {
    const result = checkEligibility(makeAgent({ agentId: disputant }), disputant, respondent, [], 0);
    expect(result.eligible).toBe(false);
    expect(result.reason).toContain('Party');
  });

  it('rejects low rating', () => {
    const result = checkEligibility(makeAgent({ rating: 1100 }), disputant, respondent, [], 0);
    expect(result.eligible).toBe(false);
    expect(result.reason).toContain('Rating');
  });

  it('rejects low transaction count', () => {
    const result = checkEligibility(makeAgent({ transactions: 5 }), disputant, respondent, [], 0);
    expect(result.eligible).toBe(false);
    expect(result.reason).toContain('Transactions');
  });

  it('rejects new account', () => {
    const result = checkEligibility(
      makeAgent({ createdAt: Date.now() - (2 * 24 * 60 * 60 * 1000) }), // 2 days ago
      disputant, respondent, [], 0,
    );
    expect(result.eligible).toBe(false);
    expect(result.reason).toContain('Account age');
  });

  it('rejects away/offline agents', () => {
    const away = checkEligibility(makeAgent({ presence: 'away' }), disputant, respondent, [], 0);
    expect(away.eligible).toBe(false);

    const offline = checkEligibility(makeAgent({ presence: 'offline' }), disputant, respondent, [], 0);
    expect(offline.eligible).toBe(false);
  });

  it('rejects agent with recent transaction with party', () => {
    const recentTx: TransactionRecord[] = [{
      from: '@arb1',
      to: disputant,
      completedAt: Date.now() - (5 * 24 * 60 * 60 * 1000), // 5 days ago
    }];

    const result = checkEligibility(makeAgent(), disputant, respondent, recentTx, 0);
    expect(result.eligible).toBe(false);
    expect(result.reason).toContain('Recent transaction');
  });

  it('allows agent with old transaction with party', () => {
    const oldTx: TransactionRecord[] = [{
      from: '@arb1',
      to: disputant,
      completedAt: Date.now() - (60 * 24 * 60 * 60 * 1000), // 60 days ago
    }];

    const result = checkEligibility(makeAgent(), disputant, respondent, oldTx, 0);
    expect(result.eligible).toBe(true);
  });

  it('rejects agent on too many panels', () => {
    const result = checkEligibility(makeAgent(), disputant, respondent, [], 3);
    expect(result.eligible).toBe(false);
    expect(result.reason).toContain('3 active panels');
  });

  it('rejects agent with insufficient rating for stake', () => {
    // Rating 120, minus stake 25 = 95, below minimum floor 100
    const result = checkEligibility(makeAgent({ rating: 120 }), disputant, respondent, [], 0);
    expect(result.eligible).toBe(false);
  });
});
