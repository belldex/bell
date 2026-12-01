import type { Metadata } from 'next';
import '@/components/landing/gyevo/landing.css';
import '@/components/landing/gyevo/bell-control-room.css';
import '@/components/legal/legal.css';
import '@/components/einstein/einstein.css';
import { ClockRelayPage } from '@/components/clock-relay/clock-relay-page';

const title = 'BELL Clock Relay | The market clock on another chain';
const description = 'BELL sends its signed market clock, the session and the halt state of a stock, from Robinhood Chain to Base through LayerZero. A contract on Base can read it, and an old or expired state reads as closed. Every claim has a transaction.';

export const metadata: Metadata = {
  title,
  description,
  alternates: { canonical: '/clock-relay/' },
  openGraph: { title, description, url: '/clock-relay/', type: 'website', images: [{ url: '/og/einstein.png', width: 1200, height: 630, alt: 'BELL Clock Relay' }] },
  twitter: { card: 'summary_large_image', title, description, images: ['/og/einstein.png'] },
};

export default function Page() {
  return <ClockRelayPage />;
}
