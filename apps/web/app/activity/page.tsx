import type { Metadata } from 'next';
import '@/components/landing/gyevo/landing.css';
import '@/components/landing/gyevo/bell-control-room.css';
import '@/components/legal/legal.css';
import '@/components/einstein/einstein.css';
import { ActivityPage } from '@/components/activity/activity-page';

const title = 'BELL Activity | Latest swaps in the BELL stock pools';
const description =
  'One row per swap in the BELL stock-token pools on Robinhood Chain, read from the PoolManager Swap events: time, pair, side, USDG, wallet and a link to the transaction.';

export const metadata: Metadata = {
  title,
  description,
  alternates: { canonical: '/activity/' },
  openGraph: { title, description, url: '/activity/', type: 'website' },
  twitter: { card: 'summary_large_image', title, description },
};

export default function Page() {
  return <ActivityPage />;
}
