import type { Metadata } from 'next';
import '@/components/landing/gyevo/landing.css';
import '@/components/landing/gyevo/bell-control-room.css';
import '@/components/legal/legal.css';
import '@/components/einstein/einstein.css';
import { RevenuePage } from '@/components/revenue/revenue-page';

const title = 'BELL Protocol Revenue | Counted from the chain';
const description = 'Every pool service fee and Upstairs block fee BELL has received, with the transaction, the payer tag and the snapshot block. Swap fees go to LPs and are not protocol revenue.';

export const metadata: Metadata = {
  title,
  description,
  alternates: { canonical: '/revenue/' },
  openGraph: { title, description, url: '/revenue/', type: 'website', images: [{ url: '/og/einstein.png', width: 1200, height: 630, alt: 'BELL Protocol Revenue' }] },
  twitter: { card: 'summary_large_image', title, description, images: ['/og/einstein.png'] },
};

export default function Page() {
  return <RevenuePage />;
}
