import { config } from '../config';
import { AppError } from '../errors';

/**
 * Simulated payment provider. No real integration (assignment constraint).
 *
 * Deterministic control for tests/demos, honored ONLY when NODE_ENV != 'production':
 *   X-Simulate-Payment: success | fail | timeout
 *   X-Simulate-Payment-Delay-Ms: <0..10000>   (slow provider)
 * Otherwise PAYMENT_FAILURE_RATE (default 0 = never fails) decides.
 */
export interface PaymentSimulation {
  outcome?: 'success' | 'fail' | 'timeout';
  delayMs?: number;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function simulationFromHeaders(get: (h: string) => string | undefined): PaymentSimulation | undefined {
  if (config.nodeEnv === 'production') return undefined; // never let clients steer payments in prod
  const outcome = get('X-Simulate-Payment');
  const delay = Number(get('X-Simulate-Payment-Delay-Ms'));
  return {
    outcome: outcome === 'success' || outcome === 'fail' || outcome === 'timeout' ? outcome : undefined,
    delayMs: Number.isFinite(delay) && delay > 0 ? Math.min(delay, 10_000) : undefined,
  };
}

/**
 * Resolves on success; throws 402 PAYMENT_FAILED otherwise.
 * A provider timeout is treated as a FAILURE here (the caller rolls back). A real provider
 * would leave the true outcome unknown after a timeout and need a status lookup / webhook
 * reconciliation before releasing the tickets (documented in the README).
 */
export async function simulatePayment(
  _amountCents: number,
  sim: PaymentSimulation | undefined,
  timeoutMs: number,
): Promise<void> {
  const delay = sim?.outcome === 'timeout' ? Infinity : (sim?.delayMs ?? 0);
  if (delay > timeoutMs) {
    await sleep(timeoutMs);
    throw new AppError(402, 'PAYMENT_FAILED', 'Payment provider timed out; you were not charged', true);
  }
  if (delay > 0) await sleep(delay);

  const failed = sim?.outcome ? sim.outcome === 'fail' : Math.random() < config.paymentFailureRate;
  if (failed) throw new AppError(402, 'PAYMENT_FAILED', 'Payment was declined; you were not charged', true);
}
