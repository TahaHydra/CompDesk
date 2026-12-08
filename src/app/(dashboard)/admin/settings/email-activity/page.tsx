import { redirect } from 'next/navigation';

export default function EmailActivityPage() {
    redirect('/admin/logs?view=email');
}
