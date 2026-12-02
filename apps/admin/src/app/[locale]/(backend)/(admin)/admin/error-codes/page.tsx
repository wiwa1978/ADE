import { getTranslations } from "next-intl/server";
import { Container } from "@/components/ui/container";
import { ErrorCodeReference } from "@/components/layout/backend/admin/logs/error-code-reference";

export default async function ErrorCodesPage() {
  const t = await getTranslations("admin.errorCodes");
  return <Container size="wide" className="space-y-6 py-6">
    <div><h1 className="text-3xl font-bold">{t("title")}</h1><p className="mt-2 text-muted-foreground">{t("description")}</p></div>
    <ErrorCodeReference />
  </Container>;
}
