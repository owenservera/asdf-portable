import { createHash, randomUUID } from 'node:crypto';

export const COMMAND_RECEIPT_SCHEMA = 'asdf.host.command-receipt/1';

const VALID_STATUSES = new Set([
  'admitted',
  'executed',
  'blocked',
  'uncertain',
  'stale_generation',
  'denied',
]);

/**
 * Compute lowercase hex SHA-256 digest of a Buffer, Uint8Array, or UTF-8 string.
 * @param {Buffer|Uint8Array|string} input
 * @returns {string}
 */
export function sha256Hex(input) {
  return createHash('sha256').update(input).digest('hex');
}

/**
 * Compute deterministic SHA-256 digest of any JSON-serializable value.
 * Object keys are sorted recursively to preserve canonical stability.
 * @param {unknown} value
 * @returns {string}
 */
export function sha256Canonical(value) {
  return sha256Hex(canonicalJson(value));
}

function canonicalJson(value) {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return '[' + value.map((item) => canonicalJson(item)).join(',') + ']';
  }
  const keys = Object.keys(value).sort();
  return (
    '{' +
    keys
      .filter((k) => value[k] !== undefined)
      .map((k) => JSON.stringify(k) + ':' + canonicalJson(value[k]))
      .join(',') +
    '}'
  );
}

/**
 * Create a Host CommandReceipt envelope conforming to asdf.host.command-receipt/1.
 * @param {object} opts
 * @returns {object}
 */
export function createCommandReceipt({
  request_id = randomUUID(),
  principal = 'host:exec',
  grant_ref = 'grant:workspace-scoped',
  capability,
  target_fence = { generation: 1 },
  status,
  reason = null,
  observed_at = new Date().toISOString(),
  evidence_sha256 = null,
}) {
  if (typeof capability !== 'string' || !capability) {
    throw new TypeError('CommandReceipt capability must be a non-empty string');
  }
  if (!VALID_STATUSES.has(status)) {
    throw new TypeError(`Invalid CommandReceipt status: ${String(status)}`);
  }
  const generation =
    typeof target_fence?.generation === 'number' && Number.isInteger(target_fence.generation)
      ? target_fence.generation
      : 1;

  return {
    schema: COMMAND_RECEIPT_SCHEMA,
    request_id: String(request_id),
    principal: String(principal),
    grant_ref: String(grant_ref),
    capability,
    target_fence: {
      ...target_fence,
      generation,
    },
    status,
    reason: reason == null ? null : String(reason),
    observed_at,
    evidence_sha256: evidence_sha256 ?? null,
  };
}
