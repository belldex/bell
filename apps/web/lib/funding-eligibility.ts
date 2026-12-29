export type FundingRegion = 'available' | 'restricted' | 'unknown';
const timeout = 8_000;
export const eligibilityLifetime = 5 * 60_000;

// Bind each result to this request, including when the site is served from a static export.
export async function checkFundingRegion(): Promise<FundingRegion> {
  try {
    const check = crypto.randomUUID();
    const started = Date.now();
    const response = await fetch('/funding-region', {
      method: 'POST', headers: { 'X-Funding-Check': check }, credentials: 'omit',
      mode: 'same-origin', cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(timeout),
    });
    if (response.status !== 200 || !response.headers.get('content-type')?.startsWith('application/json')) return 'unknown';
    const result = await response.json();
    const age = Date.now() - started;
    if (age < 0 || age >= timeout || result?.check !== check) return 'unknown';
    if (result.region === 'available' || result.region === 'restricted') return result.region;
  } catch { /* An offline or static-only site cannot verify a region. */ }
  return 'unknown';
}

export type FundingConsent = { wallet: string; checkedAt: number; eligibility_confirmed: true };

export function canFund(consent: FundingConsent | null, wallet: string) {
  if (consent?.eligibility_confirmed !== true || consent.wallet !== wallet) return false;
  const age = Date.now() - consent.checkedAt;
  return age >= 0 && age < eligibilityLifetime;
}

// The SDK can reconcile pending activity between beforeSubmit and onSubmit.
// Bind a single fresh decision to the same declaration across both callbacks.
export async function authorizeFunding(consent: FundingConsent | null, wallet: string) {
  if (!consent || !canFund(consent, wallet)) return null;
  const started = Date.now();
  if (await checkFundingRegion() !== 'available') return null;
  return (current: FundingConsent | null) => {
    const age = Date.now() - started;
    return current === consent && canFund(current, wallet) && age >= 0 && age < timeout;
  };
}
