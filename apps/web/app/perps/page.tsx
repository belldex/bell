import type { Metadata } from 'next';
import deployment from '@/components/perps/deployment.json';
import { PerpsPage } from '@/components/perps/perps-page';

const title = 'BELL Perps | Trade the price of a GPU hour';
const description =
  'Perpetuals on Siliqua’s GPU Rent Index for H100, B200 and RTX 4090, live on Robinhood Chain' + (deployment.chainId === 4663 ? '' : ' testnet') + '. Orders fill within minutes at a value Siliqua’s operators sign, and every payout is reserved first.';

export const metadata: Metadata = {
  title,
  description,
  alternates: { canonical: '/perps/' },
  openGraph: { title, description, url: '/perps/', type: 'website' },
  twitter: { card: 'summary_large_image', title, description },
};

export default function Page() {
  return <PerpsPage />;
}
