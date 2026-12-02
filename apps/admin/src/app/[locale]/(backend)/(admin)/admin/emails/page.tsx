import { Container } from "@/components/ui/container";
import { EmailManagement } from "@/components/layout/backend/admin/emails/email-management";

export default function AdminEmailsPage() {
  return <Container size="wide" className="py-6"><EmailManagement /></Container>;
}
