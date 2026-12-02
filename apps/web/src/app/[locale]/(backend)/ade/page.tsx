import { redirect } from "next/navigation";
import { getServerSession } from "@/lib/auth-session";
import { AdeWorkspaceClient } from "@/features/ade/AdeWorkspaceClient";

export default async function AdePage() {
  const session = await getServerSession();
  if (!session?.user) {
    redirect("/login");
  }

  return (
    <AdeWorkspaceClient
      userEmail={session.user.email ?? ""}
      apiBaseUrl={process.env.NEXT_PUBLIC_API_URL ?? ""}
    />
  );
}
