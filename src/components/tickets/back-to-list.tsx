'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useSession } from 'next-auth/react';
import { lastTicketList } from '@/lib/page-memory';

/** The list the person came from, with its filters; every ticket list records itself. */
export function useLastTicketList(): string {
    const { data: session } = useSession();
    const userId = session?.user?.id;
    const [href, setHref] = useState('/tickets');
    useEffect(() => setHref(lastTicketList(userId)), [userId]);
    return href;
}

export function BackToListLink(props: Omit<React.ComponentProps<typeof Link>, 'href'>) {
    return <Link {...props} href={useLastTicketList()} />;
}
