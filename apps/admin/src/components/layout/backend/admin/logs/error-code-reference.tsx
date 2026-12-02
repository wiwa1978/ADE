"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { errorCodeAliases, errorCodeReference } from "@platform/contracts/wire";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Link } from "@/i18n/navigation";

export function ErrorCodeReference() {
  const t = useTranslations("admin.errorCodes");
  const [search, setSearch] = useState("");
  const query = search.replace(/[[\]]/g, "").trim().toLowerCase();
  const rows = Object.entries(errorCodeReference).filter(([code, entry]) =>
    `${code} ${entry.title} ${entry.guidance} ${Object.entries(errorCodeAliases).filter(([, target]) => target === code).map(([alias]) => alias).join(" ")}`
      .toLowerCase().includes(query));
  return <div className="space-y-4">
    <p className="text-sm text-muted-foreground">{t("diagnostics")}</p>
    <Input aria-label={t("search")} placeholder={t("search")} value={search} onChange={(event) => setSearch(event.target.value)} />
    <div className="overflow-x-auto"><Table aria-label={t("title")}>
      <TableHeader><TableRow><TableHead>{t("code")}</TableHead><TableHead>{t("meaning")}</TableHead><TableHead>{t("guidance")}</TableHead><TableHead>{t("logs")}</TableHead></TableRow></TableHeader>
      <TableBody>{rows.map(([code, entry]) => <TableRow key={code}>
        <TableCell className="align-top font-mono text-xs">[{code}]</TableCell>
        <TableCell className="align-top whitespace-normal">{entry.title}</TableCell>
        <TableCell className="min-w-72 whitespace-normal">{entry.guidance}</TableCell>
        <TableCell><Link className="text-primary underline" href={`/admin/logs?errorCode=${encodeURIComponent(code)}`}>{t("logs")}</Link></TableCell>
      </TableRow>)}
      {!rows.length && <TableRow><TableCell colSpan={4}>{t("empty")}</TableCell></TableRow>}</TableBody>
    </Table></div>
  </div>;
}
