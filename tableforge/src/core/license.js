import { CONFIG } from './config.js';

const POLAR_ACTIVATE_URL = 'https://api.polar.sh/v1/customer-portal/license-keys/activate';
const POLAR_VALIDATE_URL = 'https://api.polar.sh/v1/customer-portal/license-keys/validate';

const DEFAULT_REVALIDATE_INTERVAL_MS = 24 * 60 * 60 * 1000;

/**
 * Resolve the Dodo Payments API base URL for the given environment.
 * @param {'live_mode' | 'test_mode'} [environment=CONFIG.DODO_ENV]
 * @returns {string}
 */
function getDodoBaseUrl(environment = CONFIG.DODO_ENV) {
  return environment === 'test_mode'
    ? 'https://test.dodopayments.com'
    : 'https://live.dodopayments.com';
}

/**
 * Safely parse JSON response text without throwing.
 * @param {Response} response
 * @returns {Promise<Record<string, any> | null>}
 */
async function safeJson(response) {
  try {
    return await response.json();
  } catch {
    return null;
  }
}

/**
 * Extract a human-readable error message from an API payload.
 * @param {Record<string, any> | null} payload
 * @param {number} status
 * @returns {string}
 */
function extractApiError(payload, status) {
  if (payload) {
    if (typeof payload.detail === 'string') return payload.detail;
    if (typeof payload.message === 'string') return payload.message;
    if (typeof payload.error === 'string') return payload.error;
  }
  return `License server responded with HTTP ${status}`;
}

/**
 * Determine whether an HTTP status represents an explicit license rejection rather than a transient outage.
 * @param {number} status
 * @returns {boolean}
 */
function isHardRejectionStatus(status) {
  return status >= 400 && status < 500 && status !== 408 && status !== 429;
}

/**
 * Check whether a Polar license payload represents a valid/active grant.
 * @param {Record<string, any> | null} data
 * @returns {boolean}
 */
function isPolarPayloadActive(data) {
  if (!data || typeof data !== 'object') return false;
  const status = data.status ?? data.license_key?.status;
  if (status === 'revoked' || status === 'disabled' || status === 'expired') {
    return false;
  }
  if (data.valid === false) {
    return false;
  }
  return Boolean(
    status === 'granted' ||
      status === 'active' ||
      data.valid === true ||
      data.id ||
      data.license_key_id
  );
}

/**
 * Check whether a Dodo Payments license payload represents a valid/active grant.
 * @param {Record<string, any> | null} data
 * @returns {boolean}
 */
function isDodoPayloadActive(data) {
  if (!data || typeof data !== 'object') return false;
  if (data.valid === false) return false;
  if (data.status === 'disabled' || data.status === 'expired' || data.status === 'revoked') {
    return false;
  }
  return Boolean(data.valid === true || data.status === 'active' || data.id);
}

/**
 * Activate a Pro license key against Polar or Dodo Payments using public customer-portal endpoints.
 * @param {{
 *   key: string,
 *   provider?: 'polar' | 'dodo',
 *   environment?: 'live_mode' | 'test_mode',
 *   orgId?: string,
 *   productId?: string,
 *   label?: string,
 *   fetchImpl?: typeof fetch,
 *   nowMs?: number
 * }} params
 * @returns {Promise<{ ok: boolean, record?: Record<string, any>, error?: string, status?: number }>}
 */
export async function activateLicense({
  key,
  provider = CONFIG.MOR_PROVIDER,
  environment = CONFIG.DODO_ENV,
  orgId = CONFIG.POLAR_ORG_ID,
  productId = CONFIG.DODO_PRODUCT_ID,
  label = `${CONFIG.PRODUCT_NAME} Extension`,
  fetchImpl = globalThis.fetch,
  nowMs = Date.now(),
} = {}) {
  const trimmedKey = String(key ?? '').trim();
  if (!trimmedKey) {
    return { ok: false, error: 'Please enter a license key.' };
  }

  if (typeof fetchImpl !== 'function') {
    return { ok: false, error: 'Fetch implementation is unavailable.' };
  }

  if (provider !== 'polar' && provider !== 'dodo') {
    return { ok: false, error: `Unsupported license provider: ${provider}` };
  }

  if (provider === 'polar' && !String(orgId ?? '').trim()) {
    return { ok: false, error: 'Missing Polar organization ID.' };
  }

  const dodoBase = getDodoBaseUrl(environment);
  const url = provider === 'polar' ? POLAR_ACTIVATE_URL : `${dodoBase}/licenses/activate`;
  const body =
    provider === 'polar'
      ? {
          key: trimmedKey,
          organization_id: orgId,
          label,
        }
      : {
          license_key: trimmedKey,
          name: label,
        };

  try {
    const res = await fetchImpl(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify(body),
    });

    const data = await safeJson(res);
    if (!res.ok) {
      return {
        ok: false,
        status: res.status,
        error: extractApiError(data, res.status),
      };
    }

    const active = provider === 'polar' ? isPolarPayloadActive(data) : isDodoPayloadActive(data);
    if (!active) {
      return {
        ok: false,
        status: res.status,
        error: 'License key is not active.',
      };
    }

    if (
      provider === 'dodo' &&
      productId &&
      data?.product?.product_id &&
      data.product.product_id !== productId
    ) {
      return {
        ok: false,
        error: 'License key does not belong to this product.',
      };
    }

    const activationId = data?.id ?? data?.license_key_instance_id ?? null;
    const expiresAt = data?.expires_at ?? data?.license_key?.expires_at ?? null;

    return {
      ok: true,
      record: {
        active: true,
        provider,
        key: trimmedKey,
        activationId,
        validatedAt: nowMs,
        expiresAt,
        lastError: null,
      },
    };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Network error during license activation.',
    };
  }
}

/**
 * Revalidate an existing license record against its Merchant of Record.
 * Transient network or 5xx errors preserve existing offline grace without revoking.
 * @param {Record<string, any>} record
 * @param {{ environment?: 'live_mode' | 'test_mode', orgId?: string, fetchImpl?: typeof fetch, nowMs?: number }} [options]
 * @returns {Promise<{ ok: boolean, revoked?: boolean, transient?: boolean, record: Record<string, any>, error?: string }>}
 */
export async function validateLicense(
  record,
  {
    environment = CONFIG.DODO_ENV,
    orgId = CONFIG.POLAR_ORG_ID,
    fetchImpl = globalThis.fetch,
    nowMs = Date.now(),
  } = {}
) {
  if (!record || !String(record.key ?? '').trim()) {
    return {
      ok: false,
      revoked: true,
      record: { ...(record ?? {}), active: false },
      error: 'Missing license key.',
    };
  }

  const provider = record.provider ?? CONFIG.MOR_PROVIDER;
  if (typeof fetchImpl !== 'function') {
    return {
      ok: false,
      transient: true,
      record: { ...record, lastError: 'Fetch implementation is unavailable.' },
      error: 'Fetch implementation is unavailable.',
    };
  }

  if (provider === 'polar' && !String(orgId ?? '').trim()) {
    return {
      ok: false,
      transient: true,
      record: { ...record, lastError: 'Missing Polar organization ID.' },
      error: 'Missing Polar organization ID.',
    };
  }

  const dodoBase = getDodoBaseUrl(environment);
  const url = provider === 'polar' ? POLAR_VALIDATE_URL : `${dodoBase}/licenses/validate`;
  const body =
    provider === 'polar'
      ? {
          key: record.key,
          organization_id: orgId,
          ...(record.activationId ? { activation_id: record.activationId } : {}),
        }
      : {
          license_key: record.key,
          ...(record.activationId ? { license_key_instance_id: record.activationId } : {}),
        };

  try {
    const res = await fetchImpl(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify(body),
    });

    const data = await safeJson(res);
    if (!res.ok) {
      const msg = extractApiError(data, res.status);
      if (isHardRejectionStatus(res.status)) {
        return {
          ok: false,
          revoked: true,
          record: {
            ...record,
            active: false,
            validatedAt: nowMs,
            lastError: msg,
          },
          error: msg,
        };
      }
      return {
        ok: false,
        transient: true,
        record: { ...record, lastError: msg },
        error: msg,
      };
    }

    const active = provider === 'polar' ? isPolarPayloadActive(data) : isDodoPayloadActive(data);
    if (!active) {
      return {
        ok: false,
        revoked: true,
        record: {
          ...record,
          active: false,
          validatedAt: nowMs,
          lastError: 'License is no longer active.',
        },
        error: 'License is no longer active.',
      };
    }

    const expiresAt = data?.expires_at ?? data?.license_key?.expires_at ?? record.expiresAt ?? null;
    return {
      ok: true,
      record: {
        ...record,
        active: true,
        validatedAt: nowMs,
        expiresAt,
        lastError: null,
      },
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Network error during license validation.';
    return {
      ok: false,
      transient: true,
      record: { ...record, lastError: msg },
      error: msg,
    };
  }
}

/**
 * Determine whether a stored license record grants Pro access at nowMs,
 * honoring CONFIG.OFFLINE_GRACE_MS.
 * @param {Record<string, any> | null | undefined} record
 * @param {number} [nowMs=Date.now()]
 * @returns {boolean}
 */
export function isProActive(record, nowMs = Date.now()) {
  if (!record || record.active !== true) {
    return false;
  }

  if (record.expiresAt) {
    const expiresMs = Date.parse(record.expiresAt);
    if (Number.isFinite(expiresMs) && nowMs > expiresMs) {
      return false;
    }
  }

  if (typeof record.validatedAt !== 'number' || !Number.isFinite(record.validatedAt)) {
    return false;
  }

  return nowMs - record.validatedAt <= CONFIG.OFFLINE_GRACE_MS;
}

/**
 * Check whether an active license record should be background-revalidated.
 * @param {Record<string, any> | null | undefined} record
 * @param {number} [nowMs=Date.now()]
 * @param {number} [intervalMs=DEFAULT_REVALIDATE_INTERVAL_MS]
 * @returns {boolean}
 */
export function needsRevalidation(
  record,
  nowMs = Date.now(),
  intervalMs = DEFAULT_REVALIDATE_INTERVAL_MS
) {
  if (!record || record.active !== true) {
    return false;
  }
  if (typeof record.validatedAt !== 'number' || !Number.isFinite(record.validatedAt)) {
    return true;
  }
  return nowMs - record.validatedAt >= intervalMs;
}

/**
 * Deactivate a Dodo Payments license instance remotely when removing a local license.
 * Gracefully ignores network or server failures so local removal never stalls.
 * @param {Record<string, any> | null | undefined} record
 * @param {{ fetchImpl?: typeof fetch, environment?: 'live_mode' | 'test_mode' }} [options]
 * @returns {Promise<{ ok: boolean, skipped?: boolean, status?: number, error?: string }>}
 */
export async function deactivateLicense(
  record,
  { fetchImpl = globalThis.fetch, environment = CONFIG.DODO_ENV } = {}
) {
  if (
    !record ||
    record.provider !== 'dodo' ||
    !String(record.key ?? '').trim() ||
    !record.activationId ||
    typeof fetchImpl !== 'function'
  ) {
    return { ok: false, skipped: true };
  }

  const dodoBase = getDodoBaseUrl(environment);
  try {
    const res = await fetchImpl(`${dodoBase}/licenses/deactivate`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({
        license_key: record.key,
        license_key_instance_id: record.activationId,
      }),
    });
    return { ok: res.ok, status: res.status };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Network error during license deactivation.',
    };
  }
}
