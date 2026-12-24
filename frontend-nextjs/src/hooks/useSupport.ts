import { useQuery } from '@tanstack/react-query';
import type { SupportConfig, SupportInterval, SupportSession } from '@/lib/support';

const API_BASE_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3000';

/** Limits, presets and the portal link for /support (GET /api/support/config). */
export function useSupportConfig() {
  return useQuery<SupportConfig>({
    queryKey: ['support-config'],
    queryFn: async ({ signal }) => {
      const response = await fetch(`${API_BASE_URL}/api/support/config`, { signal });
      if (!response.ok) throw new Error('Failed to load support settings');
      return response.json();
    },
    staleTime: 5 * 60 * 1000,
    refetchOnWindowFocus: false,
  });
}

/** What the thank-you page shows about its payment; null when the id is missing. */
export function useSupportSession(sessionId: string | null) {
  return useQuery<SupportSession>({
    queryKey: ['support-session', sessionId],
    queryFn: async ({ signal }) => {
      const response = await fetch(`${API_BASE_URL}/api/support/session/${encodeURIComponent(sessionId ?? '')}`, { signal, cache: 'no-store' });
      if (!response.ok) throw new Error(`Session lookup failed (${response.status})`);
      return response.json();
    },
    enabled: Boolean(sessionId),
    retry: 1,
    staleTime: Infinity,
    refetchOnWindowFocus: false,
  });
}

/** Starts a gift: resolves to Stripe Checkout's URL, or throws an Error whose message can be shown. */
export async function startCheckout(amountCents: number, interval: SupportInterval): Promise<string> {
  let response: Response;
  try {
    response = await fetch(`${API_BASE_URL}/api/support/checkout`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ amountCents, interval }),
    });
  } catch {
    throw new Error('Could not reach VEX Scouting. Check your connection and try again.');
  }
  const body = await response.json().catch(() => ({}));
  if (response.ok && typeof body.url === 'string') return body.url;
  if (response.status === 429) throw new Error('Too many attempts. Please wait a few minutes and try again.');
  if (response.status === 404) throw new Error('Support is not open right now. Please try again later.');
  if (response.status === 400 && body.error) throw new Error(body.error);
  throw new Error('Could not start the payment. Please try again.');
}
