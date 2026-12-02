"use client";

import * as React from "react";
import { useQuery } from "@tanstack/react-query";
import { useSearchParams } from "next/navigation";
import { Input } from "@/components/ui/input";
import { formatErrorMessage } from "@platform/frontend-shared/errors";

import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { getLogEntries, getLogFiles, type LogStream } from "@/lib/services/logs";
import { DataTable } from "@/components/ui/data-table";
import type { ColumnDef } from "@tanstack/react-table";

export function LogsViewer() {
  const [stream, setStream] = React.useState<LogStream>("app");
  const [selectedFile, setSelectedFile] = React.useState<string | undefined>();
  const searchParams = useSearchParams();
  const [search, setSearch] = React.useState(searchParams.get("errorCode") ?? "");

  const filesQuery = useQuery({
    queryKey: ["admin", "logs", "files", stream],
    queryFn: () => getLogFiles(stream),
  });

  const file = selectedFile ?? filesQuery.data?.selectedFile ?? undefined;

  const entriesQuery = useQuery({
    queryKey: ["admin", "logs", "entries", stream, file],
    queryFn: () => getLogEntries({ stream, file, limit: 200 }),
    enabled: !!file,
  });

  const columns = React.useMemo<ColumnDef<Record<string, unknown>>[]>(() => [
    {
      accessorKey: "timestamp",
      header: "Timestamp",
    },
    {
      accessorKey: "level",
      header: "Level",
      cell: ({ row }) => <Badge variant="outline">{String(row.original.level ?? "info")}</Badge>,
    },
    {
      accessorKey: "errorCode",
      header: "Error code",
      cell: ({ row }) => <span className="font-mono text-xs">{String(row.original.errorCode ?? "-")}</span>,
    },
    {
      accessorKey: "requestId",
      header: "Request ID",
    },
    {
      accessorKey: "message",
      header: "Message",
      cell: ({ row }) => <span className="line-clamp-1">{String(row.original.message ?? "")}</span>,
    },
  ], []);

  return (
    <Card>
      <CardHeader>
        <CardTitle>Structured Logs</CardTitle>
        <CardDescription>Browse daily app and audit JSONL logs.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="flex flex-col gap-3 sm:flex-row">
          <Select value={stream} onValueChange={(value) => { setStream(value as LogStream); setSelectedFile(undefined); }}>
            <SelectTrigger className="w-full sm:w-[180px]">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="app">App</SelectItem>
              <SelectItem value="audit">Audit</SelectItem>
            </SelectContent>
          </Select>

          <Select value={file} onValueChange={setSelectedFile}>
            <SelectTrigger className="w-full sm:w-[280px]">
              <SelectValue placeholder="Select log file" />
            </SelectTrigger>
            <SelectContent>
              {(filesQuery.data?.files ?? []).map((entry) => (
                <SelectItem key={entry} value={entry}>{entry}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <Input aria-label="Filter loaded logs by error code or request ID" placeholder="Error code or request ID" value={search} onChange={(event) => setSearch(event.target.value)} />
        <p className="text-xs text-muted-foreground">Filters the latest 200 entries in the selected file. Browser connectivity failures may have no server request; use the reported time and browser console.</p>
        {filesQuery.isError && <p role="alert" className="text-sm text-destructive">{formatErrorMessage("Log files could not be loaded.", filesQuery.error)}</p>}
        {entriesQuery.isError && <p role="alert" className="text-sm text-destructive">{formatErrorMessage("Log entries could not be loaded.", entriesQuery.error)}</p>}
        <DataTable
          columns={columns}
          data={(entriesQuery.data?.entries ?? []).filter((entry) => JSON.stringify(entry).toLowerCase().includes(search.trim().replace(/[[\]]/g, "").replace(/^API-/, "").toLowerCase()))}
          loading={filesQuery.isLoading || entriesQuery.isLoading}
          emptyText="No log entries found."
        />
      </CardContent>
    </Card>
  );
}
