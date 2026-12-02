"use client";

import * as React from "react";
import { useDateTime } from "@platform/frontend-shared/date-time";
import { toast } from "@platform/frontend-shared/toast";

import {
  adminSecretOnlySchema,
  type AdminBillingReconciliation,
  type AdminBillingReconciliationIssue,
} from "@platform/contracts";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { FormMessage as ValidationMessage } from "@/components/ui/form-message";
import { Label } from "@/components/ui/label";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useRouter } from "@/i18n/navigation";
import {
  acknowledgeBillingReconciliationIssueApi,
  reopenBillingReconciliationIssueApi,
} from "@/lib/api/admin";

type BillingReconciliationPanelProps = {
  reconciliation: AdminBillingReconciliation;
  status: "open" | "acknowledged" | "resolved";
};

/**
 * A run that repaired everything it found is healthy; one that left work behind is not, and the
 * distinction is the whole point of showing runs at all.
 */
function runTone(unresolvedCount: number) {
  return unresolvedCount > 0 ? "destructive" : "secondary";
}

export function BillingReconciliationPanel({ reconciliation, status }: BillingReconciliationPanelProps) {
  const router = useRouter();
  const { formatDateTime: formatDate } = useDateTime();
  const [pendingIssue, setPendingIssue] = React.useState<AdminBillingReconciliationIssue | null>(null);
  const [adminSecret, setAdminSecret] = React.useState("");
  const [note, setNote] = React.useState("");
  const [submitting, setSubmitting] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  const { latestRun, recentRuns, issues, total } = reconciliation;
  const isAcknowledged = pendingIssue?.status === "acknowledged";

  function closeDialog() {
    setPendingIssue(null);
    setAdminSecret("");
    setNote("");
    setError(null);
  }

  async function submit() {
    if (!pendingIssue) return;
    const parsed = adminSecretOnlySchema.safeParse({ secret: adminSecret });
    if (!parsed.success) {
      setError("Enter the admin secret.");
      return;
    }

    setError(null);
    setSubmitting(true);
    try {
      const result = isAcknowledged
        ? await reopenBillingReconciliationIssueApi(pendingIssue.id, parsed.data.secret)
        : await acknowledgeBillingReconciliationIssueApi(pendingIssue.id, parsed.data.secret, note.trim() || undefined);
      if (!result.success) throw new Error(result.error || "Failed to update reconciliation issue");
      toast.success(isAcknowledged ? "Issue reopened." : "Issue acknowledged.");
      closeDialog();
      router.refresh();
    } catch (submitError) {
      const message = submitError instanceof Error ? submitError.message : "Failed to update reconciliation issue";
      setError(message);
      toast.error(message);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader>
          <CardTitle>Latest reconciliation run</CardTitle>
          <CardDescription>
            {latestRun
              ? `Provider ${latestRun.provider}, checked ${formatDate(latestRun.checkedAt)}. ${latestRun.issueCount} issue(s) found, ${latestRun.repairsSucceeded} repaired automatically.`
              : "The reconciliation job has not recorded a run yet."}
          </CardDescription>
        </CardHeader>
        {latestRun ? (
          <CardContent className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <Metric label="Needs an operator" value={latestRun.unresolvedCount} tone={runTone(latestRun.unresolvedCount)} />
            <Metric label="No automatic repair" value={latestRun.repairsUnrepairable} />
            <Metric label="Repairs failed" value={latestRun.repairsFailed} />
            <Metric label="Repairs succeeded" value={latestRun.repairsSucceeded} />
          </CardContent>
        ) : null}
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Drift queue</CardTitle>
          <CardDescription>
            Showing {issues.length} of {total} {status} issue(s). Unrepairable rows will never clear on their own - a
            retry cannot fix them, only an operator can.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>First seen</TableHead>
                  <TableHead>Last seen</TableHead>
                  <TableHead>Type</TableHead>
                  <TableHead>Resource</TableHead>
                  <TableHead>Detail</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead className="text-right">Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {issues.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={7} className="py-10 text-center text-muted-foreground">
                      No {status} reconciliation issues.
                    </TableCell>
                  </TableRow>
                ) : (
                  issues.map((issue) => (
                    <TableRow key={issue.id}>
                      <TableCell className="whitespace-nowrap">{formatDate(issue.firstSeenAt)}</TableCell>
                      <TableCell className="whitespace-nowrap">{formatDate(issue.lastSeenAt)}</TableCell>
                      <TableCell className="font-mono text-xs">{issue.type}</TableCell>
                      <TableCell className="max-w-56 truncate font-mono text-xs" title={issue.resourceId}>
                        {issue.resourceId}
                      </TableCell>
                      <TableCell className="max-w-80 truncate" title={issue.message}>
                        {issue.message}
                      </TableCell>
                      <TableCell className="space-x-1 whitespace-nowrap">
                        <Badge variant={issue.status === "open" ? "destructive" : "secondary"}>{issue.status}</Badge>
                        {issue.unrepairable ? <Badge variant="outline">manual</Badge> : null}
                      </TableCell>
                      <TableCell className="text-right">
                        <Button size="sm" variant="outline" onClick={() => setPendingIssue(issue)}>
                          {issue.status === "acknowledged" ? "Reopen" : "Acknowledge"}
                        </Button>
                      </TableCell>
                    </TableRow>
                  ))
                )}
              </TableBody>
            </Table>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Run history</CardTitle>
          <CardDescription>
            The job runs hourly. A gap in this list means reconciliation itself stopped, which no drift count can show.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Checked</TableHead>
                  <TableHead>Provider</TableHead>
                  <TableHead>Issues</TableHead>
                  <TableHead>Unresolved</TableHead>
                  <TableHead>Repaired</TableHead>
                  <TableHead>Failed</TableHead>
                  <TableHead>Manual</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {recentRuns.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={7} className="py-10 text-center text-muted-foreground">
                      No reconciliation runs recorded yet.
                    </TableCell>
                  </TableRow>
                ) : (
                  recentRuns.map((run) => (
                    <TableRow key={run.id}>
                      <TableCell className="whitespace-nowrap">{formatDate(run.checkedAt)}</TableCell>
                      <TableCell>{run.provider}</TableCell>
                      <TableCell>{run.issueCount}</TableCell>
                      <TableCell>
                        <Badge variant={runTone(run.unresolvedCount)}>{run.unresolvedCount}</Badge>
                      </TableCell>
                      <TableCell>{run.repairsSucceeded}</TableCell>
                      <TableCell>{run.repairsFailed}</TableCell>
                      <TableCell>{run.repairsUnrepairable}</TableCell>
                    </TableRow>
                  ))
                )}
              </TableBody>
            </Table>
          </div>
        </CardContent>
      </Card>

      <Dialog open={!!pendingIssue} onOpenChange={(open) => !open && closeDialog()}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{isAcknowledged ? "Reopen reconciliation issue" : "Acknowledge reconciliation issue"}</DialogTitle>
            <DialogDescription>
              {isAcknowledged
                ? "Puts the issue back in the open queue so the next operator sees it."
                : "Acknowledging records that you are handling this drift. It stays tracked until a run stops reporting it."}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div className="rounded-lg bg-muted p-3 text-xs">
              <p className="font-mono">{pendingIssue?.type}</p>
              <p className="mt-1 font-mono text-muted-foreground">{pendingIssue?.resourceId}</p>
              <p className="mt-2">{pendingIssue?.message}</p>
            </div>
            {isAcknowledged ? null : (
              <div className="space-y-2">
                <Label htmlFor="reconciliation-note">Note (optional)</Label>
                <Input
                  id="reconciliation-note"
                  maxLength={3000}
                  value={note}
                  onChange={(event) => setNote(event.target.value)}
                />
              </div>
            )}
            <div className="space-y-2">
              <Label htmlFor="reconciliation-admin-secret">Admin secret</Label>
              <Input
                aria-describedby={error ? "reconciliation-admin-secret-error" : undefined}
                aria-invalid={Boolean(error)}
                id="reconciliation-admin-secret"
                maxLength={255}
                type="password"
                value={adminSecret}
                onChange={(event) => {
                  setAdminSecret(event.target.value);
                  setError(null);
                }}
              />
              <ValidationMessage id="reconciliation-admin-secret-error">{error}</ValidationMessage>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={closeDialog}>Cancel</Button>
            <Button disabled={submitting} onClick={submit}>
              {submitting ? "Submitting…" : isAcknowledged ? "Reopen" : "Acknowledge"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function Metric({ label, value, tone }: { label: string; value: number; tone?: "destructive" | "secondary" }) {
  return (
    <div className="rounded-lg border p-3">
      <p className="text-sm text-muted-foreground">{label}</p>
      <p className="mt-1 text-2xl font-semibold">
        {tone ? <Badge variant={tone}>{value}</Badge> : value}
      </p>
    </div>
  );
}
