'use client';
import Link from 'next/link';
import { useContext, type ComponentProps } from 'react';
import { HiddenValues } from './privacy';
import { visibilityHref } from '@/domain/navigation';

export function PrivateLink({
  href,
  ...props
}: Omit<ComponentProps<typeof Link>, 'href'> & { href: string }) {
  const hidden = useContext(HiddenValues);
  return <Link {...props} href={visibilityHref(href, hidden)} />;
}
