import { CreditCard, Languages, LockKeyhole, ShieldCheck } from "lucide-react";
import { getTranslations, setRequestLocale } from "next-intl/server";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Link } from "@/i18n/navigation";

const featureIcons = [LockKeyhole, CreditCard, ShieldCheck, Languages];

export default async function Home({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  setRequestLocale(locale);
  const t = await getTranslations("landing");
  const features = t.raw("features") as { title: string; body: string }[];

  return (
    <main>
      <section className="relative overflow-hidden">
        <div
          aria-hidden
          className="pointer-events-none absolute inset-x-0 top-0 -z-10 h-[32rem] bg-[radial-gradient(60%_60%_at_50%_0%,color-mix(in_oklch,var(--primary)_18%,transparent),transparent)]"
        />
        <div className="mx-auto flex max-w-3xl flex-col items-center px-6 pb-20 pt-24 text-center sm:pt-32">
          <Badge variant="secondary" className="gap-1.5 px-3 py-1">
            <ShieldCheck className="size-3.5" />
            {t("badge")}
          </Badge>
          <h1 className="mt-6 text-balance text-4xl font-bold tracking-tight sm:text-6xl">{t("title")}</h1>
          <p className="mt-6 max-w-2xl text-balance text-lg text-muted-foreground">{t("subtitle")}</p>
          <div className="mt-10 flex flex-col gap-3 sm:flex-row">
            <Button asChild size="lg">
              <Link href="/signup">{t("primary")}</Link>
            </Button>
            <Button asChild size="lg" variant="outline">
              <Link href="/login">{t("secondary")}</Link>
            </Button>
          </div>
        </div>
      </section>

      <section className="mx-auto max-w-5xl px-6 py-16">
        <h2 className="text-center text-2xl font-semibold tracking-tight sm:text-3xl">{t("featuresTitle")}</h2>
        <ul className="mt-12 grid gap-6 sm:grid-cols-2">
          {features.map((feature, index) => {
            const Icon = featureIcons[index] ?? ShieldCheck;
            return (
              <li key={feature.title} className="rounded-xl border bg-card p-6 shadow-xs">
                <span className="inline-flex size-10 items-center justify-center rounded-lg bg-primary/10 text-primary">
                  <Icon className="size-5" />
                </span>
                <h3 className="mt-4 font-semibold">{feature.title}</h3>
                <p className="mt-2 text-sm text-muted-foreground">{feature.body}</p>
              </li>
            );
          })}
        </ul>
      </section>

      <section className="mx-auto max-w-5xl px-6 pb-24">
        <div className="rounded-2xl bg-primary px-6 py-14 text-center text-primary-foreground">
          <h2 className="text-2xl font-semibold tracking-tight sm:text-3xl">{t("ctaTitle")}</h2>
          <p className="mx-auto mt-3 max-w-md opacity-90">{t("ctaBody")}</p>
          <Button asChild size="lg" variant="secondary" className="mt-8">
            <Link href="/signup">{t("ctaButton")}</Link>
          </Button>
        </div>
      </section>
    </main>
  );
}
