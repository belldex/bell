import type { Metadata } from 'next';
import '@/components/landing/gyevo/landing.css';
import '@/components/landing/gyevo/bell-control-room.css';
import '@/components/legal/legal.css';
import '@/components/einstein/einstein.css';
import { V5Page } from '@/components/v5/v5-page';

const title = 'BELL v5 | Closing Bell and the full session';
const description = 'The market opens. The market closes. Onchain. Closing Bell is an onchain closing auction that gives every BELL stock a real close, and ties Opening Bell, the floor, Upstairs and the Specialist into one trading day.';

export const metadata: Metadata = {
  title,
  description,
  alternates: { canonical: '/v5/' },
  openGraph: { title, description, url: '/v5/', type: 'website', images: [{ url: '/og/einstein.png', width: 1200, height: 630, alt: 'BELL v5' }] },
  twitter: { card: 'summary_large_image', title, description, images: ['/og/einstein.png'] },
};

export default function Page() {
  return <V5Page />;
}
