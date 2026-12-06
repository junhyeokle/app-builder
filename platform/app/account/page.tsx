import { redirect } from 'next/navigation';
import { createClient } from '@/lib/supabase/server';
import { hasAdminClient } from '@/lib/supabase/admin';
import { DeleteAccountForm } from './delete-account-form';

// Account settings: for now, deleting the account (ISS-0013). Deletion needs
// the service-role key (lib/supabase/admin.ts); without it the page says so
// instead of offering a button that would fail or half-delete.
export default async function AccountPage() {
  const supabase = await createClient();
  const { data: userData } = await supabase.auth.getUser();
  if (!userData.user) redirect('/login');

  return <DeleteAccountForm email={userData.user.email ?? ''} available={hasAdminClient()} />;
}
