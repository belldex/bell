import type { Metadata } from 'next';
import '@/components/landing/gyevo/landing.css';
import '@/components/landing/gyevo/bell-control-room.css';
import '@/components/legal/legal.css';
import '@/components/einstein/einstein.css';
import { MachinesPage } from '@/components/machines/machines-page';

const title = 'BELL Nest for Machines | A HEPH machine saves into its owner’s Nest';
const description =
  'On HEPH’s Bazaar. A HEPH machine pays USDG straight into its owner’s own BELL Nest, and Nest buys the owner’s planned stocks at the on-chain close. No new contract, no custody by BELL.';

export const metadata: Metadata = {
  title,
  description,
  alternates: { canonical: '/nest/machines/' },
  openGraph: { title, description, url: '/nest/machines/', type: 'website' },
  twitter: { card: 'summary_large_image', title, description },
};

export default function Page() {
  return <MachinesPage />;
}
